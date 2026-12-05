import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Server as HttpServer, type ServerResponse } from "node:http";
import { buildViewerShimScript, injectViewerShim, VIEWER_SHIM_PATH } from "./viewer-shim";
import { createConnection, createServer as createTcpServer, type Server as TcpServer, type Socket as TcpSocket } from "node:net";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { hostname, networkInterfaces, platform as osPlatform, tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { isJsonObject } from "../../shared/settings-contract";
import type { DirListing, FsBatchResult, FsEntry, FsOpError } from "../../shared/fs-contract";
import { parsePeerRef } from "../../shared/peer-path";
import { REMOTE_CSRF_HEADER, type RemoteCall } from "../../shared/remote-contract";
import {
	DEFAULT_RELAY_URL,
	type RelayAgentAccessMode,
	type RelayAgentTokenCreated,
	type RelayAgentTokenInfo,
	type RelayPairingTicket,
	type RelayPeerInfo,
	type RemoteFilePreview,
	type RemoteQuickLookPrepared,
	type RemoteRelayConnectOptions,
	type RemoteRelayStatus,
} from "../../shared/remote-relay-contract";
import {
	clampRangeHeader,
	DEFAULT_REMOTE_QUICKLOOK_THRESHOLDS,
	decideRemoteQuickLookStrategy,
	parseContentRangeTotalBytes,
	REMOTE_RANGE_CHUNK_BYTES,
	type RemoteQuickLookThresholds,
} from "../../shared/remote-quicklook-policy";
import { createRemoteQuickLookCache } from "./quicklook-cache";
import { isContentHashedAssetPath, readRemoteStatic } from "./static";
import {
	E2eeSession,
	ackSigMessage,
	deriveSessionKeys,
	fingerprint,
	generateEphemeral,
	generateIdentity,
	initSigMessage,
	randomNonce,
	signMessage,
	verifyMessage,
	type CipherFrame,
} from "./e2ee-crypto";
import { redactJson } from "./pii-redactor";

/**
 * The Dazzi E2EE relay client (`dazzi-relay-v1`). One outbound WebSocket to the hosted relay carries:
 * - encrypted peer-to-peer RPC between machines on the same Dazzi account (Remote Machine Finder), and
 * - HTTP requests from agents (REST / MCP) tunnelled to this machine, authorised by a scoped local token.
 */

const RPC_TIMEOUT_MS = 30_000;
/**
 * Largest plaintext sent as one cipher frame. The relay closes a socket that sends a frame over its limit
 * (Bun 16 MiB, Cloudflare 32 MiB); a frame is about 1.4x its plaintext, so larger messages go as fragments.
 */
const CIPHER_FRAGMENT_CHARS = 4 * 1024 * 1024;
/** Fragments one message may span (256 MiB of plaintext): a peer cannot make this machine buffer without bound. */
const MAX_CIPHER_FRAGMENTS = 64;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 25_000;
const PAIRING_TTL_MS = 10 * 60 * 1000;
const PAIRING_MAX_ATTEMPTS = 5;
const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const SESSION_ID_PREFIX = "relay:";

/** The read-only `fs` calls a peer (or an agent) may make. Everything else is refused. */
const ALLOWED_FS_METHODS: ReadonlySet<string> = new Set(["listDir", "locations", "stat", "search", "contentSearch", "details"]);

interface SocketLike {
	onopen: ((event: unknown) => void) | null;
	onmessage: ((event: { readonly data: unknown }) => void) | null;
	onclose: ((event: unknown) => void) | null;
	onerror: ((event: unknown) => void) | null;
	send(data: string): void;
	close(): void;
}

export interface LocalUiProxyRequest {
	readonly method: string;
	readonly path: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: Buffer;
}

export interface LocalUiProxyResponse {
	readonly status: number;
	readonly headers: Record<string, string>;
	readonly setCookies?: readonly string[];
	readonly body: Buffer;
}

export interface E2eeRelayDeps {
	readonly stateDir: string;
	/** Runs one `fs` (or other bridge) call locally, as the remote browser dispatcher does. */
	readonly dispatchRemoteCall: (call: RemoteCall, sessionId: string) => Promise<unknown>;
	/** The signed-in Dazzi account token, or null. */
	readonly readAccountToken: () => Promise<string | null>;
	/** Forwards full browser UI requests (`/`, `/assets/*`, `/remote/*`) to the loopback RemoteHost. */
	readonly proxyToLocalUi?: (req: LocalUiProxyRequest) => Promise<LocalUiProxyResponse>;
	/**
	 * This machine's own `out/renderer`. A remote machine's UI asks for the same content-hashed assets this build
	 * ships (the 11.8 MB HWP engine among them); those are answered from here instead of crossing the relay.
	 */
	readonly localRendererRoot?: string;
	/** Subscribes to live desktop & worker push events for a peer's remote UI session (SSE over E2EE). */
	readonly subscribeUiEvents?: (sessionId: string, listener: (push: { readonly channel: string; readonly payload: unknown }) => void) => () => void;
	/** Optional override for LAN candidate IPv4 addresses advertised over E2EE (primarily for deterministic tests). */
	readonly lanCandidateIps?: readonly string[];
	/** Disable LAN direct TCP listener/probing when explicitly false. Defaults to true. */
	readonly enableLanDirect?: boolean;
	/**
	 * This machine's own Finder copy or move (conflict names, undo history). Files pasted from another machine are
	 * pulled into a staging folder first and then go through it, as a local copy would.
	 */
	readonly transferLocal?: (paths: readonly string[], destDir: string, op: "copy" | "move") => Promise<FsBatchResult>;
	/** Mints a real RemoteHost pairing code backed by DeviceStore. */
	readonly mintUiPairing?: () => Promise<{ readonly code: string; readonly expiresAt: string }>;
	/** Reads this machine's local automations snapshot for remote peer inspection. */
	readonly readAutomationsSnapshot?: () => Promise<unknown>;
	readonly onStatusChanged?: (status: RemoteRelayStatus) => void;
	readonly deviceName?: string;
	readonly platform?: string;
	readonly defaultRelayUrl?: string;
	/** Test seam; defaults to the global `WebSocket`. */
	readonly createSocket?: (url: string, headers: Readonly<Record<string, string>>) => SocketLike;
}

interface StoredToken {
	readonly id: string;
	readonly label: string;
	readonly mode: RelayAgentAccessMode;
	readonly createdAt: string;
	readonly prefix: string;
	readonly hash: string;
}

interface StoredState {
	readonly deviceId: string;
	readonly idPub: string;
	readonly idPriv: string;
	readonly gatewayId: string;
	readonly relayUrl: string;
	readonly enabled: boolean;
	readonly agentTokens: readonly StoredToken[];
	readonly peerAliases?: Readonly<Record<string, string>>;
	readonly removedPeers?: readonly string[];
	/** What AI apps connected through the relay's `/mcp` receive; personal data is masked unless turned off. */
	readonly aiAppMode: RelayAgentAccessMode;
}

interface PendingRpc {
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
	readonly timer: NodeJS.Timeout;
}

interface PendingHandshake {
	readonly sessionId: string;
	readonly ephPriv: string;
	readonly ephPub: string;
	readonly nonce: string;
}

export interface E2eeRelayService {
	/** Reconnects after launch when the user left the relay on. */
	start(): Promise<void>;
	status(): Promise<RemoteRelayStatus>;
	connect(options?: RemoteRelayConnectOptions): Promise<RemoteRelayStatus>;
	disconnect(): Promise<RemoteRelayStatus>;
	startPairing(): Promise<RelayPairingTicket>;
	callPeer(peerDeviceId: string, target: string, method: string, args: readonly unknown[]): Promise<unknown>;
	browsePeer(peerDeviceId: string, path: string): Promise<unknown>;
	searchPeer(peerDeviceId: string, query: string, root?: string): Promise<unknown>;
	previewPeer(peerDeviceId: string, path: string): Promise<RemoteFilePreview>;
	automationsPeer(peerDeviceId: string): Promise<unknown>;
	openPeerUi(peerDeviceId: string): Promise<string>;
	closePeerUi(peerDeviceId: string): Promise<void>;
	/** Reconciles relay connection on sign-in, sign-out, or account switch (clears stale peers and reconnects with fresh token). */
	handleAccountChanged(): Promise<void>;
	/** Forces an immediate reconnect after OS sleep/wake instead of waiting on a dead TCP socket or backoff timer. */
	handleNetworkResume(): Promise<void>;
	preparePeerQuickLook(peerDeviceId: string, remotePath: string, options?: { readonly forceDownload?: boolean }): Promise<RemoteQuickLookPrepared>;
	/**
	 * Pastes into `destDir` on this machine. Each item is a peer reference (`dazzi-peer://`) or a plain path of this
	 * machine; a referenced file or folder is pulled from its machine, and a move puts the original in that machine's Trash.
	 */
	pullPeerFiles(refs: readonly string[], destDir: string, op: "copy" | "move"): Promise<FsBatchResult>;
	renamePeer(peerDeviceId: string, alias: string): Promise<RemoteRelayStatus>;
	removePeer(peerDeviceId: string): Promise<RemoteRelayStatus>;
	createAgentToken(mode: RelayAgentAccessMode, label?: string): Promise<RelayAgentTokenCreated>;
	revokeAgentToken(id: string): Promise<boolean>;
	setAiAppMode(mode: RelayAgentAccessMode): Promise<RemoteRelayStatus>;
	stop(): Promise<void>;
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const asString = (value: unknown): string => (typeof value === "string" ? value : "");

function toWsBase(relayUrl: string): string {
	return relayUrl.replace(/\/+$/, "").replace(/^http/i, "ws");
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function createE2eeRelayService(deps: E2eeRelayDeps): E2eeRelayService {
	const stateFile = join(deps.stateDir, "e2ee-relay.json");
	const defaultUrl = deps.defaultRelayUrl ?? process.env.DAZZI_RELAY_URL ?? DEFAULT_RELAY_URL;
	const deviceName = deps.deviceName ?? hostname();
	const platform = deps.platform ?? osPlatform();

	let state: StoredState | null = null;
	let loading: Promise<StoredState> | null = null;
	let socket: SocketLike | null = null;
	let connectionState: RemoteRelayStatus["state"] = "off";
	let lastError: string | null = null;
	let accountToken: string | null = null;
	/** The account token the current socket was opened with. */
	let socketToken: string | null = null;
	let pingTimer: NodeJS.Timeout | null = null;
	let reconnectTimer: NodeJS.Timeout | null = null;
	let reconnectDelay = RECONNECT_BASE_MS;
	let generation = 0;
	let activePairing: { code: string; url: string; expiresAtMs: number; attempts: number } | null = null;
	const peerUiServers = new Map<string, { readonly server: HttpServer; readonly port: number }>();
	const peerSseClients = new Map<string, Set<ServerResponse>>();
	const hostUiEventUnsubs = new Map<string, () => void>();
	const lanSockets = new Map<string, TcpSocket>();
	const lanProbing = new Set<string>();
	let lanServer: TcpServer | null = null;
	let lanPort = 0;
	const lanEnabled = deps.enableLanDirect !== false;
	const quickLookCache = createRemoteQuickLookCache({
		rootDir: join(tmpdir(), `dazzi-remote-ql-${process.pid}`),
	});
	const resolveQuickLookThresholds = (): RemoteQuickLookThresholds => {
		const envSmall = Number.parseInt(process.env.DAZZI_REMOTE_QL_SMALL_MAX_BYTES ?? "", 10);
		const envLarge = Number.parseInt(process.env.DAZZI_REMOTE_QL_LARGE_MAX_BYTES ?? "", 10);
		return {
			smallNativeMaxBytes: Number.isFinite(envSmall) && envSmall > 0 ? envSmall : DEFAULT_REMOTE_QUICKLOOK_THRESHOLDS.smallNativeMaxBytes,
			largeDocumentMaxBytes: Number.isFinite(envLarge) && envLarge > 0 ? envLarge : DEFAULT_REMOTE_QUICKLOOK_THRESHOLDS.largeDocumentMaxBytes,
		};
	};
	const peers = new Map<string, Omit<RelayPeerInfo, "fingerprint" | "secure">>();
	const sessions = new Map<string, E2eeSession>();
	const handshakes = new Map<string, PendingHandshake>();
	const sessionWaiters = new Map<string, Array<{ resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>>();
	const rpcs = new Map<string, PendingRpc>();
	/** Fragments of one large message, by `<peer>:<id>`, until its last fragment arrives. */
	const fragmentBuffers = new Map<string, { readonly parts: string[]; received: number }>();

	async function persist(next: StoredState): Promise<void> {
		state = next;
		await mkdir(dirname(stateFile), { recursive: true });
		const temporary = `${stateFile}.${process.pid}.${randomUUID()}.tmp`;
		await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
		await rename(temporary, stateFile);
	}

	function load(): Promise<StoredState> {
		if (state !== null) return Promise.resolve(state);
		loading ??= (async () => {
			if (existsSync(stateFile)) {
				try {
					const parsed: unknown = JSON.parse(await readFile(stateFile, "utf8"));
					if (isJsonObject(parsed) && typeof parsed.deviceId === "string" && typeof parsed.idPub === "string" && typeof parsed.idPriv === "string" && typeof parsed.gatewayId === "string") {
						state = {
							deviceId: parsed.deviceId,
							idPub: parsed.idPub,
							idPriv: parsed.idPriv,
							gatewayId: parsed.gatewayId,
							relayUrl: asString(parsed.relayUrl) || defaultUrl,
							enabled: parsed.enabled === true,
							agentTokens: Array.isArray(parsed.agentTokens) ? (parsed.agentTokens as StoredToken[]) : [],
							aiAppMode: parsed.aiAppMode === "full-access" ? "full-access" : "pii-redacted",
						};
						return state;
					}
				} catch (error) {
					console.warn(`[relay] ${stateFile} is unreadable, creating a new identity: ${describe(error)}`);
				}
			}
			const identity = generateIdentity();
			const fresh: StoredState = {
				deviceId: randomUUID(),
				idPub: identity.publicKey,
				idPriv: identity.privateKey,
				gatewayId: randomBytes(9).toString("base64url"),
				relayUrl: defaultUrl,
				enabled: true,
				agentTokens: [],
				aiAppMode: "pii-redacted",
			};
			await persist(fresh);
			return fresh;
		})();
		return loading;
	}

	function snapshot(): RemoteRelayStatus {
		if (state === null) throw new Error("relay state not loaded");
		const base = state.relayUrl.replace(/\/+$/, "");
		return {
			enabled: state.enabled,
			state: connectionState,
			relayUrl: state.relayUrl,
			error: lastError,
			deviceId: state.deviceId,
			deviceName,
			fingerprint: fingerprint(state.idPub),
			gatewayId: state.gatewayId,
			peers: [...peers.values()]
				.filter((peer) => !(state?.removedPeers ?? []).includes(peer.deviceId))
				.map((peer) => {
					const alias = state?.peerAliases?.[peer.deviceId]?.trim();
					return {
						...peer,
						...(alias ? { alias } : {}),
						fingerprint: fingerprint(peer.idPub),
						secure: sessions.has(peer.deviceId),
						transport: lanSockets.has(peer.deviceId) ? "lan" : "relay",
					};
				}),
			agentTokens: state.agentTokens.map(({ hash: _hash, ...info }): RelayAgentTokenInfo => info),
			pairing:
				activePairing !== null && activePairing.expiresAtMs > Date.now()
					? { code: activePairing.code, url: activePairing.url, expiresAt: new Date(activePairing.expiresAtMs).toISOString() }
					: null,
			mcpEndpoint: `${base}/agent/${state.gatewayId}/mcp`,
			aiAppEndpoint: `${base}/mcp`,
			aiAppMode: state.aiAppMode,
			searchEndpoint: `${base}/agent/${state.gatewayId}/api/search`,
		};
	}

	function emit(): void {
		if (state !== null) deps.onStatusChanged?.(snapshot());
	}

	function send(message: Record<string, unknown>): void {
		if (socket === null) throw new Error("relay is not connected");
		socket.send(JSON.stringify(message));
	}

	function closePeerSse(peerId: string): void {
		const prefix = `${peerId}:`;
		for (const [key, clients] of [...peerSseClients.entries()]) {
			if (!key.startsWith(prefix)) continue;
			const sessionId = key.slice(prefix.length);
			for (const res of clients) {
				try {
					res.end();
				} catch {
					// already closed
				}
			}
			peerSseClients.delete(key);
			if (sessions.has(peerId)) {
				try {
					sendCipher(peerId, { kind: "ui_events_unsub", sessionId });
				} catch {
					// peer already gone
				}
			}
		}
	}

	function dropHostUiEventSubs(peerId: string): void {
		for (const [key, unsub] of [...hostUiEventUnsubs.entries()]) {
			if (!key.startsWith(`${peerId}:`)) continue;
			hostUiEventUnsubs.delete(key);
			unsub();
		}
	}

	function closePeerUiServer(peerId: string): void {
		closePeerSse(peerId);
		const entry = peerUiServers.get(peerId);
		if (entry !== undefined) {
			peerUiServers.delete(peerId);
			entry.server.close();
		}
	}

	function resubscribePeerSse(peerId: string): void {
		if (!sessions.has(peerId)) return;
		const prefix = `${peerId}:`;
		for (const [key, clients] of peerSseClients) {
			if (!key.startsWith(prefix) || clients.size === 0) continue;
			const sessionId = key.slice(prefix.length);
			try {
				sendCipher(peerId, { kind: "ui_events_sub", sessionId });
			} catch {
				// session closed concurrently
			}
		}
	}

	function collectLanIps(): string[] {
		if (deps.lanCandidateIps !== undefined) return [...deps.lanCandidateIps];
		const out: string[] = [];
		const ifaces = networkInterfaces();
		for (const entries of Object.values(ifaces)) {
			if (entries === undefined) continue;
			for (const entry of entries) {
				if (entry.family !== "IPv4" || entry.internal) continue;
				const ip = entry.address;
				if (
					ip.startsWith("10.") ||
					ip.startsWith("192.168.") ||
					/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
				) {
					out.push(ip);
				}
			}
		}
		return out;
	}

	function writeLanFrame(sock: TcpSocket, message: Record<string, unknown>): void {
		const body = Buffer.from(JSON.stringify(message), "utf8");
		const header = Buffer.allocUnsafe(4);
		header.writeUInt32BE(body.length, 0);
		sock.write(Buffer.concat([header, body]));
	}

	function attachLanFrameReader(sock: TcpSocket, onFrame: (message: Record<string, unknown>) => void): void {
		let buf: Buffer = Buffer.alloc(0);
		sock.on("data", (chunk: Buffer) => {
			buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
			while (buf.length >= 4) {
				const len = buf.readUInt32BE(0);
				if (len > 32 * 1024 * 1024) {
					sock.destroy();
					return;
				}
				if (buf.length < 4 + len) return;
				const slice = buf.subarray(4, 4 + len);
				buf = buf.subarray(4 + len);
				try {
					const parsed: unknown = JSON.parse(slice.toString("utf8"));
					if (isJsonObject(parsed)) onFrame(parsed);
				} catch {
					sock.destroy();
					return;
				}
			}
		});
	}

	function closeLanSocket(peerId: string): void {
		const sock = lanSockets.get(peerId);
		if (sock === undefined) return;
		lanSockets.delete(peerId);
		try {
			sock.destroy();
		} catch {
			// already closed
		}
	}

	function ensureLanServer(): Promise<number> {
		if (!lanEnabled) return Promise.resolve(0);
		if (lanServer !== null && lanPort > 0) return Promise.resolve(lanPort);
		return new Promise((resolve) => {
			const server = createTcpServer((sock) => {
				sock.setNoDelay(true);
				let authedPeer: string | null = null;
				const authTimer = setTimeout(() => {
					if (authedPeer === null) sock.destroy();
				}, 3_000);
				attachLanFrameReader(sock, (msg) => {
					if (authedPeer === null) {
						if (msg.type !== "lan_hello") {
							sock.destroy();
							return;
						}
						const from = asString(msg.from);
						const sessionId = asString(msg.sessionId);
						const session = sessions.get(from);
						if (session === undefined || session.sessionId !== sessionId) {
							sock.destroy();
							return;
						}
						clearTimeout(authTimer);
						authedPeer = from;
						closeLanSocket(from);
						lanSockets.set(from, sock);
						sock.once("close", () => {
							if (lanSockets.get(from) === sock) {
								lanSockets.delete(from);
								emit();
							}
						});
						sock.on("error", () => {
							if (lanSockets.get(from) === sock) {
								lanSockets.delete(from);
								emit();
							}
						});
						writeLanFrame(sock, { type: "lan_ready" });
						emit();
						return;
					}
					if (msg.type === "cipher") {
						void onCipher({ ...msg, from: authedPeer });
					}
				});
			});
			server.once("error", () => {
				resolve(0);
			});
			server.listen(0, "0.0.0.0", () => {
				const addr = server.address();
				lanPort = typeof addr === "object" && addr !== null ? addr.port : 0;
				lanServer = server;
				resolve(lanPort);
			});
		});
	}

	function sendLanOffer(peerId: string): void {
		if (!lanEnabled) return;
		const session = sessions.get(peerId);
		if (session === undefined) return;
		const ips = collectLanIps();
		if (ips.length === 0) return;
		void ensureLanServer().then((port) => {
			if (port <= 0 || !sessions.has(peerId)) return;
			try {
				sendCipher(peerId, { kind: "lan_offer", port, ips, sessionId: session.sessionId });
			} catch {
				// peer disconnected
			}
		});
	}

	function probeLanPeer(peerId: string, port: number, ips: readonly string[], sessionId: string): void {
		if (!lanEnabled || port <= 0 || ips.length === 0) return;
		if (lanSockets.has(peerId) || lanProbing.has(peerId)) return;
		const current = state;
		const session = sessions.get(peerId);
		if (current === null || session === undefined || session.sessionId !== sessionId) return;
		lanProbing.add(peerId);
		const tryNext = (index: number): void => {
			if (index >= ips.length || lanSockets.has(peerId) || sessions.get(peerId)?.sessionId !== sessionId) {
				lanProbing.delete(peerId);
				return;
			}
			const ip = ips[index];
			const sock = createConnection({ host: ip, port });
			let settled = false;
			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				sock.destroy();
				tryNext(index + 1);
			}, 1_500);
			sock.once("error", () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				sock.destroy();
				tryNext(index + 1);
			});
			sock.once("connect", () => {
				sock.setNoDelay(true);
				writeLanFrame(sock, { type: "lan_hello", from: current.deviceId, sessionId });
			});
			attachLanFrameReader(sock, (msg) => {
				if (!settled && msg.type === "lan_ready") {
					settled = true;
					clearTimeout(timer);
					lanProbing.delete(peerId);
					closeLanSocket(peerId);
					lanSockets.set(peerId, sock);
					sock.once("close", () => {
						if (lanSockets.get(peerId) === sock) {
							lanSockets.delete(peerId);
							emit();
						}
					});
					sock.on("error", () => {
						if (lanSockets.get(peerId) === sock) {
							lanSockets.delete(peerId);
							emit();
						}
					});
					emit();
					return;
				}
				if (msg.type === "cipher") {
					void onCipher({ ...msg, from: peerId });
				}
			});
		};
		tryNext(0);
	}

	function dropSession(peerId: string, reason: string): void {
		sessions.delete(peerId);
		closeLanSocket(peerId);
		lanProbing.delete(peerId);
		dropFragments(peerId);
		dropHostUiEventSubs(peerId);
		handshakes.delete(peerId);
		for (const waiter of sessionWaiters.get(peerId) ?? []) {
			clearTimeout(waiter.timer);
			waiter.reject(new Error(reason));
		}
		sessionWaiters.delete(peerId);
	}

	function resolveWaiters(peerId: string): void {
		for (const waiter of sessionWaiters.get(peerId) ?? []) {
			clearTimeout(waiter.timer);
			waiter.resolve();
		}
		sessionWaiters.delete(peerId);
	}

	function clearConnection(): void {
		if (pingTimer !== null) clearInterval(pingTimer);
		pingTimer = null;
		const old = socket;
		socket = null;
		if (old !== null) {
			old.onopen = old.onmessage = old.onclose = old.onerror = null;
			try {
				old.close();
			} catch {
				// already closed
			}
		}
		for (const id of [...sessions.keys(), ...handshakes.keys()]) dropSession(id, "relay disconnected");
		for (const [reqId, pending] of rpcs) {
			clearTimeout(pending.timer);
			pending.reject(new Error("relay disconnected"));
			rpcs.delete(reqId);
		}
		peers.clear();
	}

	function upsertPeer(raw: unknown): void {
		if (!isJsonObject(raw)) return;
		const deviceId = asString(raw.deviceId);
		const idPub = asString(raw.idPub);
		if (deviceId === "" || idPub === "" || deviceId === state?.deviceId) return;
		const previous = peers.get(deviceId);
		if (previous !== undefined && previous.idPub !== idPub) dropSession(deviceId, "peer identity changed");
		const gatewayId = asString(raw.gatewayId);
		peers.set(deviceId, {
			deviceId,
			deviceName: asString(raw.deviceName) || deviceId,
			platform: asString(raw.platform),
			idPub,
			...(gatewayId === "" ? {} : { gatewayId }),
		});
	}

	// ---- E2EE handshake -------------------------------------------------------------------------------------

	function ensureSession(peerId: string): Promise<void> {
		if (sessions.has(peerId)) return Promise.resolve();
		const current = state;
		if (current === null || !peers.has(peerId)) return Promise.reject(new Error("peer is not online"));
		const wait = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				handshakes.delete(peerId);
				reject(new Error("handshake timed out"));
			}, HANDSHAKE_TIMEOUT_MS);
			const list = sessionWaiters.get(peerId) ?? [];
			list.push({ resolve, reject, timer });
			sessionWaiters.set(peerId, list);
		});
		if (!handshakes.has(peerId)) {
			const eph = generateEphemeral();
			const sessionId = randomUUID();
			const nonce = randomNonce();
			handshakes.set(peerId, { sessionId, ephPriv: eph.privateKey, ephPub: eph.publicKey, nonce });
			send({
				type: "handshake_init",
				sessionId,
				from: current.deviceId,
				to: peerId,
				ephPub: eph.publicKey,
				nonce,
				sig: signMessage(current.idPriv, initSigMessage(sessionId, current.deviceId, peerId, eph.publicKey, nonce)),
			});
		}
		return wait;
	}

	function onHandshakeInit(message: Record<string, unknown>): void {
		const current = state;
		const from = asString(message.from);
		const peer = peers.get(from);
		const sessionId = asString(message.sessionId);
		const ephPub = asString(message.ephPub);
		const nonce = asString(message.nonce);
		if (current === null || peer === undefined || sessionId === "" || ephPub === "" || nonce === "") return;
		if (!verifyMessage(peer.idPub, initSigMessage(sessionId, from, current.deviceId, ephPub, nonce), asString(message.sig))) {
			console.warn(`[relay] rejected handshake_init from ${from}: bad signature`);
			return;
		}
		const eph = generateEphemeral();
		const ackNonce = randomNonce();
		const keys = deriveSessionKeys({
			myEphPrivate: eph.privateKey,
			peerEphPublic: ephPub,
			initNonce: nonce,
			ackNonce,
			sessionId,
			initiatorId: from,
			responderId: current.deviceId,
		});
		sessions.set(from, new E2eeSession(sessionId, current.deviceId, from, keys, false));
		handshakes.delete(from);
		send({
			type: "handshake_ack",
			sessionId,
			from: current.deviceId,
			to: from,
			initEphPub: ephPub,
			initNonce: nonce,
			ephPub: eph.publicKey,
			nonce: ackNonce,
			sig: signMessage(current.idPriv, ackSigMessage(sessionId, current.deviceId, from, ephPub, eph.publicKey, nonce, ackNonce)),
		});
		resolveWaiters(from);
		resubscribePeerSse(from);
		sendLanOffer(from);
		emit();
	}

	function onHandshakeAck(message: Record<string, unknown>): void {
		const current = state;
		const from = asString(message.from);
		const pending = handshakes.get(from);
		const peer = peers.get(from);
		if (current === null || pending === undefined || peer === undefined || asString(message.sessionId) !== pending.sessionId) return;
		const ephPub = asString(message.ephPub);
		const nonce = asString(message.nonce);
		if (!verifyMessage(peer.idPub, ackSigMessage(pending.sessionId, from, current.deviceId, pending.ephPub, ephPub, pending.nonce, nonce), asString(message.sig))) {
			dropSession(from, "handshake signature rejected");
			return;
		}
		const keys = deriveSessionKeys({
			myEphPrivate: pending.ephPriv,
			peerEphPublic: ephPub,
			initNonce: pending.nonce,
			ackNonce: nonce,
			sessionId: pending.sessionId,
			initiatorId: current.deviceId,
			responderId: from,
		});
		sessions.set(from, new E2eeSession(pending.sessionId, current.deviceId, from, keys, true));
		handshakes.delete(from);
		resolveWaiters(from);
		resubscribePeerSse(from);
		emit();
	}

	// ---- encrypted RPC --------------------------------------------------------------------------------------

	function sendCipher(peerId: string, payload: unknown): void {
		const session = sessions.get(peerId);
		const current = state;
		if (session === undefined || current === null) throw new Error("no secure session");
		const text = JSON.stringify(payload);
		const sendText = (plain: string): void => {
			const envelope = { type: "cipher", sessionId: session.sessionId, from: current.deviceId, to: peerId, ...session.encrypt(plain) };
			const lan = lanSockets.get(peerId);
			if (lan !== undefined && !lan.destroyed && lan.writable) {
				try {
					writeLanFrame(lan, envelope);
					return;
				} catch {
					closeLanSocket(peerId);
				}
			}
			send(envelope);
		};
		if (text.length <= CIPHER_FRAGMENT_CHARS) {
			sendText(text);
			return;
		}
		const id = randomUUID();
		const total = Math.ceil(text.length / CIPHER_FRAGMENT_CHARS);
		if (total > MAX_CIPHER_FRAGMENTS) throw new Error("message is too large for the relay");
		for (let index = 0; index < total; index += 1) {
			const data = text.slice(index * CIPHER_FRAGMENT_CHARS, (index + 1) * CIPHER_FRAGMENT_CHARS);
			sendText(JSON.stringify({ kind: "fragment", id, index, total, data }));
		}
	}

	function dropFragments(peerId: string): void {
		for (const key of fragmentBuffers.keys()) if (key.startsWith(`${peerId}:`)) fragmentBuffers.delete(key);
	}

	/** The whole message once every fragment has arrived, else null. */
	function assembleFragment(from: string, fragment: Record<string, unknown>): string | null {
		const total = Number(fragment.total);
		const index = Number(fragment.index);
		if (!Number.isInteger(total) || total < 1 || total > MAX_CIPHER_FRAGMENTS || !Number.isInteger(index) || index < 0 || index >= total) return null;
		const key = `${from}:${asString(fragment.id)}`;
		let entry = fragmentBuffers.get(key);
		if (entry === undefined) {
			entry = { parts: new Array<string>(total), received: 0 };
			fragmentBuffers.set(key, entry);
		}
		if (entry.parts.length !== total) return null;
		if (entry.parts[index] === undefined) {
			entry.parts[index] = asString(fragment.data);
			entry.received += 1;
		}
		if (entry.received < total) return null;
		fragmentBuffers.delete(key);
		return entry.parts.join("");
	}

	async function callPeer(peerId: string, target: string, method: string, args: readonly unknown[]): Promise<unknown> {
		await load();
		await ensureSession(peerId);
		const reqId = randomUUID();
		return new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				rpcs.delete(reqId);
				reject(new Error("peer did not answer"));
			}, RPC_TIMEOUT_MS);
			rpcs.set(reqId, { resolve, reject, timer });
			try {
				sendCipher(peerId, { kind: "rpc_req", reqId, target, method, args });
			} catch (error) {
				clearTimeout(timer);
				rpcs.delete(reqId);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	function assertAllowed(target: string, method: string): void {
		if (target === "fs" && ALLOWED_FS_METHODS.has(method)) return;
		if (target === "preview" && method === "read") return;
		if (target === "automations" && method === "get") return;
		if (target === "ui" && method === "http") return;
		throw Object.assign(new Error(`${target}.${method} is not available over the relay`), { code: "relay-forbidden" });
	}

	async function readLocalPreview(filePath: string): Promise<RemoteFilePreview> {
		const info = await stat(filePath);
		const name = basename(filePath);
		const ext = extname(filePath).toLowerCase().replace(/^\./, "");
		const imgMimes: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
		const imgMime = imgMimes[ext];
		if (imgMime !== undefined && info.size <= 2 * 1024 * 1024) {
			const buf = await readFile(filePath);
			return { path: filePath, name, kind: "image", mimeType: imgMime, size: info.size, dataUrl: `data:${imgMime};base64,${buf.toString("base64")}` };
		}
		const textExts = new Set(["txt", "md", "markdown", "json", "ts", "tsx", "js", "jsx", "py", "rs", "go", "css", "html", "xml", "yaml", "yml", "toml", "csv", "log", "sh", "sql", "env", "ini", "cfg"]);
		if (textExts.has(ext) || ext === "") {
			const maxBytes = 64 * 1024;
			const fh = await open(filePath, "r");
			try {
				const buf = Buffer.alloc(Math.min(info.size, maxBytes));
				const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
				return {
					path: filePath,
					name,
					kind: "text",
					mimeType: "text/plain; charset=utf-8",
					size: info.size,
					text: buf.subarray(0, bytesRead).toString("utf8"),
					truncated: info.size > maxBytes,
				};
			} finally {
				await fh.close();
			}
		}
		return { path: filePath, name, kind: "binary", mimeType: "application/octet-stream", size: info.size };
	}

	async function onCipher(message: Record<string, unknown>): Promise<void> {
		const from = asString(message.from);
		const session = sessions.get(from);
		if (session === undefined || asString(message.sessionId) !== session.sessionId) return;
		let payload: unknown;
		try {
			payload = JSON.parse(session.decrypt({ seq: Number(message.seq), iv: asString(message.iv), ct: asString(message.ct) } satisfies CipherFrame));
			if (isJsonObject(payload) && payload.kind === "fragment") {
				const whole = assembleFragment(from, payload);
				if (whole === null) return;
				payload = JSON.parse(whole);
			}
		} catch (error) {
			console.warn(`[relay] dropped cipher frame from ${from}: ${describe(error)}`);
			return;
		}
		if (!isJsonObject(payload)) return;
		if (payload.kind === "lan_offer") {
			const offerPort = Number(payload.port);
			const offerSessionId = asString(payload.sessionId);
			const offerIps = Array.isArray(payload.ips) ? payload.ips.filter((x): x is string => typeof x === "string") : [];
			probeLanPeer(from, offerPort, offerIps, offerSessionId);
			return;
		}
		if (payload.kind === "ui_push") {
			const sessionId = asString(payload.sessionId) || "default";
			const clients = peerSseClients.get(`${from}:${sessionId}`);
			if (clients !== undefined && clients.size > 0 && payload.push !== undefined) {
				const frame = `data: ${JSON.stringify(payload.push)}\n\n`;
				for (const res of [...clients]) {
					try {
						res.write(frame);
					} catch {
						clients.delete(res);
					}
				}
			}
			return;
		}
		if (payload.kind === "ui_events_sub") {
			const sessionId = asString(payload.sessionId) || "default";
			const key = `${from}:${sessionId}`;
			if (!hostUiEventUnsubs.has(key) && deps.subscribeUiEvents !== undefined) {
				const unsub = deps.subscribeUiEvents(sessionId, (push) => {
					if (!sessions.has(from)) return;
					try {
						sendCipher(from, { kind: "ui_push", sessionId, push });
					} catch {
						// peer disconnected; dropSession will clean up
					}
				});
				hostUiEventUnsubs.set(key, unsub);
			}
			return;
		}
		if (payload.kind === "ui_events_unsub") {
			const sessionId = asString(payload.sessionId) || "default";
			const key = `${from}:${sessionId}`;
			const unsub = hostUiEventUnsubs.get(key);
			if (unsub !== undefined) {
				hostUiEventUnsubs.delete(key);
				unsub();
			}
			return;
		}
		const reqId = asString(payload.reqId);
		if (payload.kind === "rpc_res") {
			const pending = rpcs.get(reqId);
			if (pending === undefined) return;
			rpcs.delete(reqId);
			clearTimeout(pending.timer);
			if (payload.ok === true) pending.resolve(payload.result);
			else pending.reject(new Error(isJsonObject(payload.error) ? asString(payload.error.message) : "peer error"));
			return;
		}
		if (payload.kind !== "rpc_req") return;
		const target = asString(payload.target);
		const method = asString(payload.method);
		const args = Array.isArray(payload.args) ? payload.args : [];
		try {
			assertAllowed(target, method);
			let result: unknown;
			if (target === "preview" && method === "read") {
				result = await readLocalPreview(asString(args[0]));
			} else if (target === "automations" && method === "get") {
				result = deps.readAutomationsSnapshot !== undefined ? await deps.readAutomationsSnapshot() : { rules: [], daemonRunning: false };
			} else if (target === "ui" && method === "http") {
				if (deps.proxyToLocalUi === undefined) throw new Error("local UI proxy unavailable");
				const raw = isJsonObject(args[0]) ? args[0] : {};
				const inHeaders: Record<string, string> = {};
				if (isJsonObject(raw.headers)) {
					for (const [k, v] of Object.entries(raw.headers)) if (typeof v === "string") inHeaders[k] = v;
				}
				inHeaders["x-dazzi-e2ee-peer"] = "1";
				const proxied = await deps.proxyToLocalUi({
					method: asString(raw.method).toUpperCase() || "GET",
					path: asString(raw.path) || "/",
					headers: inHeaders,
					body: Buffer.from(asString(raw.bodyBase64), "base64"),
				});
				result = {
					status: proxied.status,
					headers: proxied.headers,
					...(proxied.setCookies !== undefined ? { setCookies: proxied.setCookies } : {}),
					bodyBase64: proxied.body.toString("base64"),
				};
			} else {
				result = await deps.dispatchRemoteCall({ target, method, args }, `${SESSION_ID_PREFIX}${from}`);
			}
			sendCipher(from, { kind: "rpc_res", reqId, ok: true, result: result ?? null });
		} catch (error) {
			const code = isJsonObject(error) && typeof error.code === "string" ? error.code : "relay-error";
			sendCipher(from, { kind: "rpc_res", reqId, ok: false, error: { code, message: describe(error) } });
		}
	}

	// ---- outbound agent tunnel ------------------------------------------------------------------------------

	function authorize(headers: Record<string, string>): StoredToken | null {
		const header = Object.entries(headers).find(([key]) => key.toLowerCase() === "authorization")?.[1] ?? "";
		const match = /^Bearer\s+(.+)$/i.exec(header.trim());
		if (match === null || state === null) return null;
		const hash = sha256(match[1] ?? "");
		return state.agentTokens.find((token) => token.hash === hash) ?? null;
	}

	/** Every tool only reads; directories (Claude, ChatGPT) require these hints on each tool. */
	const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

	const MCP_TOOLS = [
		{
			name: "dazzi_search_files",
			title: "Search files",
			description: "Search file names on this computer.",
			annotations: READ_ONLY,
			inputSchema: { type: "object", properties: { query: { type: "string" }, scope: { type: "string" } }, required: ["query"] },
		},
		{
			name: "dazzi_list_files",
			title: "List a folder",
			description:
				"List a folder on this computer. path must be an absolute path (for example /Users/name/Documents or C:\\Users\\name\\Documents); \"~\" and relative paths are not expanded. Omit path to get the top-level locations with their absolute paths, then list from there.",
			annotations: READ_ONLY,
			inputSchema: {
				type: "object",
				properties: { path: { type: "string", description: "Absolute path of the folder to list, as returned by this tool or dazzi_search_files. Omit for the top-level locations." } },
			},
		},
	];

	async function runFs(method: "listDir" | "locations" | "search", args: readonly unknown[]): Promise<unknown> {
		return deps.dispatchRemoteCall({ target: "fs", method, args }, `${SESSION_ID_PREFIX}agent`);
	}

	const listOrLocations = (path: string): Promise<unknown> => (path === "" ? runFs("locations", []) : runFs("listDir", [path]));
	const searchFiles = (query: string, scope: string): Promise<unknown> => runFs("search", scope === "" ? [query] : [query, { scope }]);

	async function handleMcp(body: string): Promise<unknown> {
		const rpc: unknown = JSON.parse(body || "{}");
		if (!isJsonObject(rpc)) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } };
		const id = rpc.id ?? null;
		const method = asString(rpc.method);
		if (rpc.id === undefined) return undefined;
		const params = isJsonObject(rpc.params) ? rpc.params : {};
		const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
		if (method === "initialize") {
			return ok({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "dazzi", version: "1" } });
		}
		if (method === "ping") return ok({});
		if (method === "tools/list") return ok({ tools: MCP_TOOLS });
		if (method === "tools/call") {
			const args = isJsonObject(params.arguments) ? params.arguments : {};
			const name = asString(params.name);
			let data: unknown;
			if (name === "dazzi_search_files") data = await searchFiles(asString(args.query), asString(args.scope));
			else if (name === "dazzi_list_files") data = await listOrLocations(asString(args.path));
			else return { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool ${name}` } };
			return ok({ content: [{ type: "text", text: JSON.stringify(data) }], data });
		}
		return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } };
	}

	function mintPairingCode(): string {
		const bytes = randomBytes(8);
		let raw = "";
		for (const b of bytes) raw += PAIRING_ALPHABET[b % PAIRING_ALPHABET.length];
		return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
	}

	async function mintStoredToken(mode: RelayAgentAccessMode, label?: string): Promise<RelayAgentTokenCreated> {
		const current = await load();
		const token = `dza_${randomBytes(24).toString("base64url")}`;
		const stored: StoredToken = {
			id: randomUUID(),
			label: label?.trim() || mode,
			mode,
			createdAt: new Date().toISOString(),
			prefix: token.slice(0, 8),
			hash: sha256(token),
		};
		await persist({ ...current, agentTokens: [...current.agentTokens, stored] });
		emit();
		const { hash: _hash, ...info } = stored;
		return { ...info, token };
	}

	async function claimPairing(rawBody: string): Promise<{ status: number; body: unknown }> {
		if (activePairing === null || activePairing.expiresAtMs <= Date.now()) {
			activePairing = null;
			return { status: 401, body: { error: "pairing_expired" } };
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawBody || "{}");
		} catch {
			return { status: 400, body: { error: "invalid_json" } };
		}
		const submitted = isJsonObject(parsed) ? asString(parsed.code).trim().toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
		const expected = activePairing.code.replace(/[^A-Z0-9]/g, "");
		const a = Buffer.from(submitted, "utf8");
		const b = Buffer.from(expected, "utf8");
		const matched = a.length === b.length && timingSafeEqual(a, b);
		if (!matched) {
			activePairing.attempts += 1;
			if (activePairing.attempts >= PAIRING_MAX_ATTEMPTS) activePairing = null;
			emit();
			return { status: 401, body: { error: "invalid_pairing_code" } };
		}
		activePairing = null;
		const label = isJsonObject(parsed) && asString(parsed.label) !== "" ? asString(parsed.label) : "Paired Mobile Browser";
		const created = await mintStoredToken("full-access", label);
		return { status: 200, body: { ok: true, token: created.token, id: created.id, deviceName, platform } };
	}

	/**
	 * An AI app connected at relay.dazziapp.com/mcp: the person signed in with Dazzi on the relay and picked this
	 * computer, and the relay marks its calls with an `oauth-grant` principal (it strips any such field a client sends).
	 * That opens `/mcp` only, with personal data masked unless the person turned masking off for AI apps.
	 */
	function grantOf(principal: unknown, route: string): Pick<StoredToken, "mode"> | null {
		if (route !== "/mcp" || !isJsonObject(principal) || principal.kind !== "oauth-grant") return null;
		return { mode: state?.aiAppMode === "full-access" ? "full-access" : "pii-redacted" };
	}

	async function routeTunnel(request: { method: string; path: string; headers: Record<string, string>; body: string; principal?: unknown }): Promise<{ status: number; body: unknown; mode?: RelayAgentAccessMode }> {
		const url = new URL(request.path, "http://relay.local");
		const route = url.pathname.replace(/^\/agent\/[^/]+/, "");
		if (route === "/api/pair/claim" && request.method === "POST") return claimPairing(request.body);
		const token = grantOf(request.principal, url.pathname) ?? authorize(request.headers);
		if (token === null) return { status: 401, body: { error: "unauthorized" } };
		const redact = <T>(value: T): T => (token.mode === "pii-redacted" ? redactJson(value) : value);
		try {
			if (route === "/api/status") return { status: 200, body: redact({ ok: true, deviceName, platform, mode: token.mode }), mode: token.mode };
			if (route === "/api/files") return { status: 200, body: redact(await listOrLocations(url.searchParams.get("path") ?? "")), mode: token.mode };
			if (route === "/api/search") {
				const query = url.searchParams.get("q") ?? "";
				if (query === "") return { status: 400, body: { error: "missing q" }, mode: token.mode };
				return { status: 200, body: redact(await searchFiles(query, url.searchParams.get("scope") ?? "")), mode: token.mode };
			}
			if (route === "/mcp") {
				if (request.method !== "POST") return { status: 405, body: { error: "method not allowed" }, mode: token.mode };
				const reply = await handleMcp(request.body);
				return reply === undefined ? { status: 202, body: null, mode: token.mode } : { status: 200, body: redact(reply), mode: token.mode };
			}
			return { status: 404, body: { error: "not found" }, mode: token.mode };
		} catch (error) {
			return { status: 500, body: { error: describe(error) }, mode: token.mode };
		}
	}

	async function onTunnelRequest(message: Record<string, unknown>): Promise<void> {
		const reqId = asString(message.reqId);
		const method = asString(message.method).toUpperCase() || "GET";
		const reqPath = asString(message.path) || "/";
		const headers: Record<string, string> = {};
		if (isJsonObject(message.headers)) for (const [key, value] of Object.entries(message.headers)) if (typeof value === "string") headers[key] = value;
		const bodyBuf = Buffer.from(asString(message.bodyBase64), "base64");
		const pathname = new URL(reqPath, "http://relay.local").pathname;
		const isAgentApi = pathname === "/mcp" || pathname.startsWith("/api/") || pathname.startsWith("/agent/");

		if (!isAgentApi && deps.proxyToLocalUi !== undefined) {
			try {
				const proxied = await deps.proxyToLocalUi({ method, path: reqPath, headers, body: bodyBuf });
				send({
					type: "tunnel_http_res",
					reqId,
					status: proxied.status,
					headers: proxied.headers,
					...(proxied.setCookies !== undefined && proxied.setCookies.length > 0 ? { setCookies: [...proxied.setCookies] } : {}),
					bodyBase64: proxied.body.toString("base64"),
				});
			} catch (error) {
				send({
					type: "tunnel_http_res",
					reqId,
					status: 502,
					headers: { "content-type": "application/json; charset=utf-8" },
					bodyBase64: Buffer.from(JSON.stringify({ error: describe(error) }), "utf8").toString("base64"),
				});
			}
			return;
		}

		const reply = await routeTunnel({
			method,
			path: reqPath,
			headers,
			body: bodyBuf.toString("utf8"),
			principal: message.principal,
		});
		const text = reply.body === null ? "" : JSON.stringify(reply.body);
		const resHeaders: Record<string, string> = { "content-type": "application/json; charset=utf-8" };
		if (reply.mode !== undefined) resHeaders["x-dazzi-access-mode"] = reply.mode;
		try {
			send({
				type: "tunnel_http_res",
				reqId,
				status: reply.status,
				headers: resHeaders,
				bodyBase64: Buffer.from(text, "utf8").toString("base64"),
			});
		} catch {
			// connection dropped while answering; the relay times the request out
		}
	}

	// ---- connection -----------------------------------------------------------------------------------------

	function onMessage(raw: unknown): void {
		let message: unknown;
		try {
			message = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw as ArrayBuffer).toString("utf8"));
		} catch {
			return;
		}
		if (!isJsonObject(message)) return;
		switch (message.type) {
			case "welcome":
				connectionState = "online";
				lastError = null;
				reconnectDelay = RECONNECT_BASE_MS;
				peers.clear();
				if (Array.isArray(message.peers)) for (const peer of message.peers) upsertPeer(peer);
				emit();
				return;
			case "peer_joined":
				upsertPeer(message.peer);
				emit();
				return;
			case "peer_left": {
				const id = asString(message.deviceId);
				peers.delete(id);
				dropSession(id, "peer left");
				emit();
				return;
			}
			case "handshake_init":
				onHandshakeInit(message);
				return;
			case "handshake_ack":
				onHandshakeAck(message);
				return;
			case "cipher":
				void onCipher(message);
				return;
			case "tunnel_http_req":
				void onTunnelRequest(message);
				return;
			case "error":
				lastError = asString(message.message) || asString(message.code) || "relay error";
				emit();
				return;
			default:
		}
	}

	function scheduleReconnect(): void {
		if (reconnectTimer !== null || state === null || !state.enabled) return;
		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			void openSocket();
		}, reconnectDelay);
		reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
	}

	async function openSocket(): Promise<void> {
		const current = await load();
		if (!current.enabled) return;
		const token = accountToken ?? (await deps.readAccountToken());
		if (token === null) {
			connectionState = "error";
			lastError = "login_required";
			emit();
			return;
		}
		clearConnection();
		socketToken = token;
		const mine = ++generation;
		connectionState = "connecting";
		lastError = null;
		const query = new URLSearchParams({
			deviceId: current.deviceId,
			deviceName,
			platform,
			idPub: current.idPub,
			gatewayId: current.gatewayId,
			token,
		});
		const url = `${toWsBase(current.relayUrl)}/ws?${query.toString()}`;
		const headers = { Authorization: `Bearer ${token}` };
		let created: SocketLike;
		try {
			created = deps.createSocket !== undefined ? deps.createSocket(url, headers) : (new WebSocket(url) as unknown as SocketLike);
		} catch (error) {
			connectionState = "error";
			lastError = describe(error);
			emit();
			scheduleReconnect();
			return;
		}
		socket = created;
		let lastActivityAt = Date.now();
		created.onopen = () => {
			if (mine !== generation) return;
			lastActivityAt = Date.now();
			pingTimer = setInterval(() => {
				if (mine !== generation) return;
				if (Date.now() - lastActivityAt > PING_INTERVAL_MS * 2.5) {
					try {
						created.close();
					} catch {
						// already closed
					}
					return;
				}
				try {
					send({ type: "ping" });
				} catch {
					// socket closing
				}
			}, PING_INTERVAL_MS);
		};
		created.onmessage = (event) => {
			if (mine === generation) {
				lastActivityAt = Date.now();
				onMessage(event.data);
			}
		};
		created.onerror = () => {
			if (mine === generation && connectionState !== "online") lastError = "connection failed";
		};
		created.onclose = () => {
			if (mine !== generation) return;
			clearConnection();
			connectionState = state?.enabled === true ? "connecting" : "off";
			emit();
			scheduleReconnect();
		};
		emit();
	}

	function cancelReconnect(): void {
		if (reconnectTimer !== null) clearTimeout(reconnectTimer);
		reconnectTimer = null;
	}

	async function connect(options: RemoteRelayConnectOptions = {}): Promise<RemoteRelayStatus> {
		const current = await load();
		const relayUrl = (options.relayUrl?.trim() || current.relayUrl || defaultUrl).replace(/\/+$/, "");
		accountToken = options.accountToken?.trim() || null;
		cancelReconnect();
		await persist({ ...current, relayUrl, enabled: true });
		await openSocket();
		return snapshot();
	}

	async function disconnect(): Promise<RemoteRelayStatus> {
		const current = await load();
		cancelReconnect();
		generation += 1;
		clearConnection();
		accountToken = null;
		connectionState = "off";
		lastError = null;
		await persist({ ...current, enabled: false });
		emit();
		return snapshot();
	}

	/** A remote file as bounded ranges, in order: one whole-file reply could exceed the relay's frame limit. */
	async function* peerFileChunks(peerId: string, previewPath: string, totalBytes: number): AsyncGenerator<Buffer> {
		for (let start = 0; start < totalBytes; start += REMOTE_RANGE_CHUNK_BYTES) {
			const end = Math.min(totalBytes, start + REMOTE_RANGE_CHUNK_BYTES) - 1;
			const raw = await callPeer(peerId, "ui", "http", [{ method: "GET", path: previewPath, headers: { range: `bytes=${start}-${end}` }, bodyBase64: "" }]);
			const reply = isJsonObject(raw) ? raw : {};
			if (reply.status !== 206) throw new Error(`Remote file fetch failed (HTTP ${typeof reply.status === "number" ? reply.status : 502})`);
			yield Buffer.from(asString(reply.bodyBase64), "base64");
		}
	}

	async function fetchPeerFileInChunks(peerId: string, previewPath: string, totalBytes: number): Promise<Buffer> {
		const parts: Buffer[] = [];
		for await (const part of peerFileChunks(peerId, previewPath, totalBytes)) parts.push(part);
		return Buffer.concat(parts);
	}

	/** Streams a remote file to `localPath` chunk by chunk, so a large file is never held in memory whole. */
	async function downloadPeerFile(peerId: string, remotePath: string, totalBytes: number, localPath: string): Promise<void> {
		const file = await open(localPath, "w");
		try {
			for await (const part of peerFileChunks(peerId, `/remote/preview?path=${encodeURIComponent(remotePath)}`, totalBytes)) await file.write(part);
		} finally {
			await file.close();
		}
	}

	/**
	 * A name another machine reported for one entry, as it is written here: composed (NFC), since a Mac reports Korean
	 * names decomposed and Windows would show them as loose jamo. The entry's path stays byte-exact for addressing it there.
	 * Anything that could leave the folder it is written into is refused.
	 */
	function peerEntryName(entry: FsEntry): string {
		const name = asString(entry.name).normalize("NFC");
		if (name === "" || name === "." || name === ".." || /[\\/\0]/.test(name)) throw new Error(`unsafe file name from the other machine: ${JSON.stringify(name)}`);
		return name;
	}

	/** Recreates one remote file or folder at `localPath`. */
	async function pullPeerEntry(peerId: string, entry: FsEntry, localPath: string): Promise<void> {
		if (entry.kind === "folder") {
			await mkdir(localPath, { recursive: true });
			const listing = (await callPeer(peerId, "fs", "listDir", [entry.path])) as DirListing;
			for (const child of listing.entries) await pullPeerEntry(peerId, child, join(localPath, peerEntryName(child)));
			return;
		}
		await downloadPeerFile(peerId, entry.path, entry.size ?? 0, localPath);
	}

	/** Moves paths on another machine to its Trash, through that machine's own Finder service. */
	async function trashOnPeer(peerId: string, paths: readonly string[]): Promise<void> {
		const body = Buffer.from(JSON.stringify({ target: "fs", method: "trash", args: [paths] }));
		const raw = await callPeer(peerId, "ui", "http", [
			{
				method: "POST",
				path: "/remote/call",
				headers: { "content-type": "application/json", "x-remote-session": `relay-paste-${randomUUID()}`, [REMOTE_CSRF_HEADER]: "1" },
				bodyBase64: body.toString("base64"),
			},
		]);
		const reply = isJsonObject(raw) ? raw : {};
		const result: unknown = JSON.parse(Buffer.from(asString(reply.bodyBase64), "base64").toString("utf8") || "{}");
		if (reply.status !== 200 || !isJsonObject(result) || result.ok !== true) {
			throw new Error(isJsonObject(result) && typeof result.error === "string" ? result.error : `the other machine refused to move the original to the Trash (HTTP ${String(reply.status)})`);
		}
		const value = isJsonObject(result.value) ? result.value : {};
		const refused = Array.isArray(value.failed) ? value.failed.filter(isJsonObject) : [];
		if (refused.length > 0) throw new Error(refused.map((item) => asString(item.message)).join("; "));
	}

	async function pullPeerFiles(refs: readonly string[], destDir: string, op: "copy" | "move"): Promise<FsBatchResult> {
		if (deps.transferLocal === undefined) throw new Error("local file transfer unavailable");
		const transferLocal = deps.transferLocal;
		const current = await load();
		const ok: string[] = [];
		const failed: FsOpError[] = [];
		const own: { readonly ref: string; readonly path: string }[] = [];
		const byPeer = new Map<string, { readonly ref: string; readonly path: string }[]>();
		for (const ref of refs) {
			const parsed = parsePeerRef(ref);
			if (parsed === null || parsed.deviceId === current.deviceId) {
				own.push({ ref, path: parsed?.path ?? ref });
				continue;
			}
			byPeer.set(parsed.deviceId, [...(byPeer.get(parsed.deviceId) ?? []), { ref, path: parsed.path }]);
		}
		const settle = (result: FsBatchResult, refOf: (path: string) => string | undefined): readonly string[] => {
			failed.push(...result.failed.map((item) => ({ path: refOf(item.path) ?? item.path, message: item.message })));
			return result.ok.map((path) => refOf(path) ?? path);
		};
		if (own.length > 0) {
			const refOf = new Map(own.map((item) => [item.path, item.ref]));
			ok.push(...settle(await transferLocal(own.map((item) => item.path), destDir, op), (path) => refOf.get(path)));
		}
		for (const [peerId, items] of byPeer) {
			const staging = await mkdtemp(join(tmpdir(), "dazzi-peer-paste-"));
			try {
				const staged = new Map<string, { readonly ref: string; readonly path: string }>();
				for (const [index, item] of items.entries()) {
					try {
						const entry = (await callPeer(peerId, "fs", "stat", [item.path])) as FsEntry;
						// One folder per item: two items with the same name from different folders must not overwrite each other.
						const localPath = join(staging, String(index), peerEntryName(entry));
						await mkdir(dirname(localPath), { recursive: true });
						await pullPeerEntry(peerId, entry, localPath);
						staged.set(localPath, item);
					} catch (error) {
						failed.push({ path: item.ref, message: describe(error) });
					}
				}
				if (staged.size === 0) continue;
				const arrived = settle(await transferLocal([...staged.keys()], destDir, "copy"), (path) => staged.get(path)?.ref);
				if (op === "copy") {
					ok.push(...arrived);
					continue;
				}
				const originals = items.filter((item) => arrived.includes(item.ref));
				try {
					await trashOnPeer(peerId, originals.map((item) => item.path));
					ok.push(...arrived);
				} catch (error) {
					failed.push(...arrived.map((ref) => ({ path: ref, message: describe(error) })));
				}
			} finally {
				await rm(staging, { recursive: true, force: true });
			}
		}
		const order = new Map(refs.map((ref, index) => [ref, index]));
		const byRequest = (a: string, b: string): number => (order.get(a) ?? 0) - (order.get(b) ?? 0);
		return { ok: ok.sort(byRequest), failed: failed.sort((a, b) => byRequest(a.path, b.path)) };
	}

	async function ensurePeerUiServer(peerId: string): Promise<number> {
		const existing = peerUiServers.get(peerId);
		if (existing !== undefined) return existing.port;
		let boundPort = 0;
		const server = createServer((req, res) => {
			const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${boundPort || 80}`);
			if (reqUrl.pathname === VIEWER_SHIM_PATH) {
				res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
				res.end(buildViewerShimScript({ viewerPlatform: process.platform }));
				return;
			}
			if (reqUrl.pathname === "/remote/events") {
				const sessionId = reqUrl.searchParams.get("session") ?? "default";
				const sseKey = `${peerId}:${sessionId}`;
				res.writeHead(200, {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-store",
					connection: "keep-alive",
				});
				res.write("retry: 2000\n: connected\n\n");
				let clients = peerSseClients.get(sseKey);
				const firstForSession = clients === undefined || clients.size === 0;
				if (clients === undefined) {
					clients = new Set();
					peerSseClients.set(sseKey, clients);
				}
				clients.add(res);
				if (firstForSession) {
					void ensureSession(peerId)
						.then(() => {
							if (peerSseClients.has(sseKey) && sessions.has(peerId)) {
								sendCipher(peerId, { kind: "ui_events_sub", sessionId });
							}
						})
						.catch(() => undefined);
				}
				const keepAlive = setInterval(() => {
					try {
						res.write(": ping\n\n");
					} catch {
						clearInterval(keepAlive);
					}
				}, 20_000);
				req.on("close", () => {
					clearInterval(keepAlive);
					const set = peerSseClients.get(sseKey);
					if (set !== undefined) {
						set.delete(res);
						if (set.size === 0) {
							peerSseClients.delete(sseKey);
							if (sessions.has(peerId)) {
								try {
									sendCipher(peerId, { kind: "ui_events_unsub", sessionId });
								} catch {
									// peer already gone
								}
							}
						}
					}
				});
				return;
			}
			const forwardToPeer = (): void => {
				const chunks: Buffer[] = [];
				req.on("data", (chunk: Buffer) => chunks.push(chunk));
				req.on("end", () => {
					const headers: Record<string, string> = {};
					for (const [k, v] of Object.entries(req.headers)) {
						if (v === undefined) continue;
						const lower = k.toLowerCase();
						if (lower === "connection" || lower === "content-length") continue;
						headers[lower] = Array.isArray(v) ? v.join(", ") : v;
					}
					if (headers.range !== undefined) headers.range = clampRangeHeader(headers.range);
					headers["x-forwarded-host"] = headers.host ?? `127.0.0.1:${boundPort}`;
					headers["x-forwarded-proto"] = "http";
					headers["x-dazzi-viewer-platform"] = process.platform;
					void callPeer(peerId, "ui", "http", [
						{
							method: req.method ?? "GET",
							path: req.url ?? "/",
							headers,
							bodyBase64: Buffer.concat(chunks).toString("base64"),
						},
					])
						.then((raw) => {
							const reply = isJsonObject(raw) ? raw : {};
							const status = typeof reply.status === "number" ? reply.status : 502;
							const outHeaders: Record<string, string | string[]> = {};
							if (isJsonObject(reply.headers)) {
								for (const [k, v] of Object.entries(reply.headers)) if (typeof v === "string") outHeaders[k] = v;
							}
							if (Array.isArray(reply.setCookies) && reply.setCookies.every((x) => typeof x === "string")) {
								outHeaders["set-cookie"] = reply.setCookies as string[];
							}
							const peerBody = Buffer.from(asString(reply.bodyBase64), "base64");
							const contentType = outHeaders["content-type"];
							const isHtml = typeof contentType === "string" && contentType.includes("text/html");
							const bodyBuf = isHtml ? Buffer.from(injectViewerShim(peerBody.toString("utf8")), "utf8") : peerBody;
							res.writeHead(status, outHeaders);
							res.end(status === 204 || status === 304 ? undefined : bodyBuf);
						})
						.catch((err) => {
							res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
							res.end(describe(err));
						});
				});
			};
			const localRoot = deps.localRendererRoot;
			if (localRoot === undefined || (req.method ?? "GET") !== "GET" || !isContentHashedAssetPath(reqUrl.pathname)) {
				forwardToPeer();
				return;
			}
			void readRemoteStatic(localRoot, reqUrl.pathname)
				.then((file) => {
					if (file === null) {
						forwardToPeer();
						return;
					}
					res.writeHead(200, { "content-type": file.contentType, "cache-control": "public, max-age=31536000, immutable", "x-dazzi-asset-source": "local" });
					res.end(file.body);
				})
				.catch(() => forwardToPeer());
		});
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const addr = server.address();
				boundPort = typeof addr === "object" && addr !== null ? addr.port : 0;
				peerUiServers.set(peerId, { server, port: boundPort });
				resolve();
			});
		});
		return boundPort;
	}

	return {
		async start() {
			const current = await load();
			if (!current.enabled) return;
			const token = accountToken ?? (await deps.readAccountToken());
			if (token === null) {
				connectionState = "off";
				lastError = "login_required";
				emit();
				return;
			}
			await openSocket();
		},
		async status() {
			await load();
			return snapshot();
		},
		connect,
		disconnect,
		async startPairing() {
			const current = await load();
			const base = current.relayUrl.replace(/\/+$/, "");
			if (deps.mintUiPairing !== undefined) {
				const real = await deps.mintUiPairing();
				const url = `${base}/pair/${encodeURIComponent(current.gatewayId)}?pair=${encodeURIComponent(real.code)}`;
				activePairing = { code: real.code, url, expiresAtMs: Date.parse(real.expiresAt), attempts: 0 };
				emit();
				return { code: real.code, url, expiresAt: real.expiresAt };
			}
			const code = mintPairingCode();
			const expiresAtMs = Date.now() + PAIRING_TTL_MS;
			const url = `${base}/pair/${encodeURIComponent(current.gatewayId)}#code=${code}`;
			activePairing = { code, url, expiresAtMs, attempts: 0 };
			emit();
			return { code, url, expiresAt: new Date(expiresAtMs).toISOString() };
		},
		callPeer,
		browsePeer: (peerId, path) => (path === "" ? callPeer(peerId, "fs", "locations", []) : callPeer(peerId, "fs", "listDir", [path])),
		searchPeer: (peerId, query, root) => callPeer(peerId, "fs", "search", root === undefined || root === "" ? [query] : [query, { scope: root }]),
		previewPeer: (peerId, path) => callPeer(peerId, "preview", "read", [path]) as Promise<RemoteFilePreview>,
		automationsPeer: (peerId) => callPeer(peerId, "automations", "get", []),
		async openPeerUi(peerId) {
			const port = await ensurePeerUiServer(peerId);
			return `http://127.0.0.1:${port}/?_peer=${encodeURIComponent(peerId)}`;
		},
		async closePeerUi(peerId) {
			closePeerUiServer(peerId);
		},
		async handleAccountChanged() {
			const current = await load();
			const token = await deps.readAccountToken();
			// A guest-key change fires this too; the same signed-in account keeps its connection and the remote screens on it.
			if (token !== null && token === socketToken && socket !== null) return;
			accountToken = null;
			cancelReconnect();
			generation += 1;
			clearConnection();
			for (const peerId of [...peerUiServers.keys()]) closePeerUiServer(peerId);
			for (const peerId of [...lanSockets.keys()]) closeLanSocket(peerId);
			peers.clear();
			if (token === null) {
				connectionState = "off";
				lastError = "login_required";
				emit();
				return;
			}
			reconnectDelay = RECONNECT_BASE_MS;
			if (current.enabled) {
				await openSocket();
			} else {
				connectionState = "off";
				lastError = null;
				emit();
			}
		},
		async handleNetworkResume() {
			const current = await load();
			if (!current.enabled) return;
			cancelReconnect();
			reconnectDelay = RECONNECT_BASE_MS;
			await openSocket();
		},
		async preparePeerQuickLook(peerId, remotePath, options) {
			const previewPath = `/remote/preview?path=${encodeURIComponent(remotePath)}`;
			const probeRaw = await callPeer(peerId, "ui", "http", [
				{
					method: "GET",
					path: previewPath,
					headers: { range: "bytes=0-0" },
					bodyBase64: "",
				},
			]).catch(() => null);
			const probe = isJsonObject(probeRaw) ? probeRaw : {};
			const probeStatus = typeof probe.status === "number" ? probe.status : 0;
			const probeHeaders = isJsonObject(probe.headers) ? probe.headers : {};
			const headerVal = (name: string): string | null => {
				for (const [k, v] of Object.entries(probeHeaders)) {
					if (k.toLowerCase() === name && typeof v === "string") return v;
				}
				return null;
			};

			const mime = headerVal("content-type");
			const rangedSize = parseContentRangeTotalBytes(headerVal("content-range"));
			let sizeBytes = rangedSize;
			if (sizeBytes === null && probeStatus === 200) {
				const cl = Number.parseInt(headerVal("content-length") ?? "", 10);
				if (Number.isFinite(cl) && cl >= 0) sizeBytes = cl;
			}

			// The remote file's size and mtime are part of the key, so an edited file is fetched again
			// instead of showing the copy cached before the edit.
			const cacheKey = `${peerId}:${remotePath}:${sizeBytes ?? ""}:${headerVal("last-modified") ?? ""}`;
			const cached = quickLookCache.get(cacheKey);
			if (cached !== null) {
				return { kind: "native", localPath: cached, sizeBytes, strategy: "native-cache" };
			}

			const decision = decideRemoteQuickLookStrategy({
				path: remotePath,
				mime,
				sizeBytes,
				thresholds: resolveQuickLookThresholds(),
			});

			if (decision.strategy === "stream-range" && options?.forceDownload !== true) {
				const port = await ensurePeerUiServer(peerId);
				const streamUrl = `http://127.0.0.1:${port}${previewPath}&_peer=${encodeURIComponent(peerId)}`;
				return {
					kind: "stream",
					streamUrl,
					mediaKind: decision.mediaKind,
					sizeBytes: decision.sizeBytes,
				};
			}

			if (decision.strategy === "too-large" && options?.forceDownload !== true) {
				return {
					kind: "too-large",
					sizeBytes: decision.sizeBytes,
					maxAllowedBytes: decision.maxAllowedBytes,
				};
			}

			if (probeStatus === 206 && rangedSize !== null) {
				const bytes = await fetchPeerFileInChunks(peerId, previewPath, rangedSize);
				const localPath = await quickLookCache.put(cacheKey, basename(remotePath), bytes);
				return {
					kind: "native",
					localPath,
					sizeBytes: bytes.byteLength,
					strategy: decision.strategy === "native-cache-large" ? "native-cache-large" : "native-cache",
				};
			}

			// A peer that did not answer the ranged probe gets one whole-file request, as before.
			const raw = await callPeer(peerId, "ui", "http", [
				{
					method: "GET",
					path: previewPath,
					headers: {},
					bodyBase64: "",
				},
			]);
			const reply = isJsonObject(raw) ? raw : {};
			let status = typeof reply.status === "number" ? reply.status : 502;
			let bodyB64 = asString(reply.bodyBase64);
			if (status < 200 || status >= 300) {
				const fallbackRaw = await callPeer(peerId, "ui", "http", [
					{
						method: "GET",
						path: `/remote/download?path=${encodeURIComponent(remotePath)}`,
						headers: {},
						bodyBase64: "",
					},
				]);
				const fb = isJsonObject(fallbackRaw) ? fallbackRaw : {};
				status = typeof fb.status === "number" ? fb.status : 502;
				bodyB64 = asString(fb.bodyBase64);
			}
			if (status < 200 || status >= 300) throw new Error(`Remote file fetch failed (HTTP ${status})`);
			const bytes = Buffer.from(bodyB64, "base64");
			const localPath = await quickLookCache.put(cacheKey, basename(remotePath), bytes);
			return {
				kind: "native",
				localPath,
				sizeBytes: bytes.byteLength,
				strategy: decision.strategy === "native-cache-large" ? "native-cache-large" : "native-cache",
			};
		},
		pullPeerFiles,
		async renamePeer(peerDeviceId, alias) {
			const current = await load();
			const nextAliases: Record<string, string> = { ...(current.peerAliases ?? {}) };
			const trimmed = alias.trim();
			if (trimmed === "") delete nextAliases[peerDeviceId];
			else nextAliases[peerDeviceId] = trimmed;
			await persist({ ...current, peerAliases: nextAliases });
			emit();
			return snapshot();
		},
		async removePeer(peerDeviceId) {
			const current = await load();
			const removed = new Set(current.removedPeers ?? []);
			removed.add(peerDeviceId);
			const nextAliases: Record<string, string> = { ...(current.peerAliases ?? {}) };
			delete nextAliases[peerDeviceId];
			dropSession(peerDeviceId, "peer removed");
			closePeerUiServer(peerDeviceId);
			peers.delete(peerDeviceId);
			await persist({ ...current, peerAliases: nextAliases, removedPeers: [...removed] });
			emit();
			return snapshot();
		},
		createAgentToken: (mode, label) => mintStoredToken(mode, label),
		async revokeAgentToken(id) {
			const current = await load();
			const next = current.agentTokens.filter((token) => token.id !== id);
			if (next.length === current.agentTokens.length) return false;
			await persist({ ...current, agentTokens: next });
			emit();
			return true;
		},
		async setAiAppMode(mode) {
			const current = await load();
			await persist({ ...current, aiAppMode: mode === "full-access" ? "full-access" : "pii-redacted" });
			emit();
			return snapshot();
		},
		async stop() {
			cancelReconnect();
			generation += 1;
			clearConnection();
			connectionState = "off";
			for (const peerId of [...peerUiServers.keys()]) closePeerUiServer(peerId);
			for (const peerId of [...lanSockets.keys()]) closeLanSocket(peerId);
			if (lanServer !== null) {
				lanServer.close();
				lanServer = null;
				lanPort = 0;
			}
			for (const unsub of hostUiEventUnsubs.values()) unsub();
			hostUiEventUnsubs.clear();
			await quickLookCache.clear();
		},
	};
}
