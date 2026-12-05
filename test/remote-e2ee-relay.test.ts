import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket as WsClient, WebSocketServer } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import type { RemoteCall } from "../src/shared/remote-contract";
import type { RemoteRelayStatus } from "../src/shared/remote-relay-contract";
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
} from "../src/main/remote/e2ee-crypto";
import { createE2eeRelayService, type E2eeRelayService } from "../src/main/remote/e2ee-relay";
import { redactJson, redactText } from "../src/main/remote/pii-redactor";

function establishedPair(): { readonly a: E2eeSession; readonly b: E2eeSession } {
	const idA = generateIdentity();
	const idB = generateIdentity();
	const ephA = generateEphemeral();
	const ephB = generateEphemeral();
	const sessionId = "s-1";
	const nonceA = randomNonce();
	const nonceB = randomNonce();
	const initSig = signMessage(idA.privateKey, initSigMessage(sessionId, "A", "B", ephA.publicKey, nonceA));
	expect(verifyMessage(idA.publicKey, initSigMessage(sessionId, "A", "B", ephA.publicKey, nonceA), initSig)).toBe(true);
	const ackSig = signMessage(idB.privateKey, ackSigMessage(sessionId, "B", "A", ephA.publicKey, ephB.publicKey, nonceA, nonceB));
	expect(verifyMessage(idB.publicKey, ackSigMessage(sessionId, "B", "A", ephA.publicKey, ephB.publicKey, nonceA, nonceB), ackSig)).toBe(true);
	const base = { initNonce: nonceA, ackNonce: nonceB, sessionId, initiatorId: "A", responderId: "B" };
	const keysA = deriveSessionKeys({ ...base, myEphPrivate: ephA.privateKey, peerEphPublic: ephB.publicKey });
	const keysB = deriveSessionKeys({ ...base, myEphPrivate: ephB.privateKey, peerEphPublic: ephA.publicKey });
	return { a: new E2eeSession(sessionId, "A", "B", keysA, true), b: new E2eeSession(sessionId, "B", "A", keysB, false) };
}

describe("dazzi-e2ee-v1 crypto", () => {
	it("encrypts in both directions after the signed handshake", () => {
		const { a, b } = establishedPair();
		expect(b.decrypt(a.encrypt("hello from A"))).toBe("hello from A");
		expect(a.decrypt(b.encrypt("hello from B"))).toBe("hello from B");
		expect(fingerprint(generateIdentity().publicKey)).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){4}$/);
	});

	it("rejects a signature made by another identity", () => {
		const message = initSigMessage("s", "A", "B", "eph", "nonce");
		expect(verifyMessage(generateIdentity().publicKey, message, signMessage(generateIdentity().privateKey, message))).toBe(false);
	});

	it("rejects tampered ciphertext and tampered sequence numbers", () => {
		const { a, b } = establishedPair();
		const frame = a.encrypt("secret");
		const flipped = Buffer.from(frame.ct, "base64url");
		flipped[0] = (flipped[0] ?? 0) ^ 1;
		expect(() => b.decrypt({ ...frame, ct: flipped.toString("base64url") })).toThrow();
		expect(() => b.decrypt({ ...frame, seq: frame.seq + 1 })).toThrow();
		expect(b.decrypt(frame)).toBe("secret");
	});

	it("rejects a replayed frame and an out-of-order frame", () => {
		const { a, b } = establishedPair();
		const first = a.encrypt("one");
		const second = a.encrypt("two");
		expect(b.decrypt(second)).toBe("two");
		expect(() => b.decrypt(first)).toThrow(/replayed/);
		expect(() => b.decrypt(second)).toThrow(/replayed/);
	});
});

describe("multilingual PII redaction", () => {
	it("redacts universal PII", () => {
		expect(redactText("mail alice@example.com now")).toBe("mail [EMAIL] now");
		expect(redactText("card 4111 1111 1111 1111 ok")).toBe("card [CARD] ok");
		expect(redactText("card 4111 1111 1111 1112 ok")).toContain("4111 1111 1111 1112");
		expect(redactText("host 192.168.1.20")).toBe("host [IP]");
		expect(redactText("key sk-abcdefghijklmnopqrstuvwx")).toBe("key [SECRET]");
	});

	it("redacts Korean identifiers", () => {
		expect(redactText("주민등록번호 900101-1234567 입니다")).toBe("주민등록번호 [KR_RRN] 입니다");
		expect(redactText("전화 010-1234-5678")).toBe("전화 [KR_PHONE]");
		expect(redactText("사업자등록번호 123-45-67890")).toBe("사업자등록번호 [KR_BRN]");
	});

	it("redacts English (US) identifiers", () => {
		expect(redactText("SSN 123-45-6789")).toBe("SSN [US_SSN]");
		expect(redactText("call (415) 555-2671")).toBe("call [US_PHONE]");
	});

	it("redacts Japanese identifiers", () => {
		expect(redactText("電話 090-1234-5678")).toBe("電話 [JP_PHONE]");
		expect(redactText("〒150-0002 東京")).toBe("[JP_POSTAL] 東京");
	});

	it("redacts Chinese identifiers", () => {
		expect(redactText("身份证 11010519491231002X")).toBe("身份证 [CN_ID]");
		expect(redactText("手机 13812345678")).toBe("手机 [CN_PHONE]");
	});

	it("redacts every string in nested JSON and leaves keys and numbers", () => {
		expect(redactJson({ "a@b.co": [{ name: "kim@corp.kr", size: 12 }], ok: true })).toEqual({ "a@b.co": [{ name: "[EMAIL]", size: 12 }], ok: true });
	});
});

/** A local stand-in for the relay worker: one account, peers by deviceId, forwards handshake/cipher and tunnel frames. */
interface Hub {
	readonly url: string;
	/** Sends one agent HTTP request to the gateway and resolves with the machine's tunnel reply. */
	tunnel(
		gatewayId: string,
		request: { readonly path: string; readonly method?: string; readonly token?: string; readonly body?: string; readonly principal?: Record<string, string> },
	): Promise<{ status: number; body: unknown }>;
	close(): Promise<void>;
}

const ACCOUNT_TOKEN = "account-token-for-tests";

async function startHub(): Promise<Hub> {
	const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
	await new Promise<void>((resolve) => server.once("listening", resolve));
	const port = (server.address() as { port: number }).port;
	const devices = new Map<string, { socket: WsClient; info: Record<string, string> }>();
	const waiting = new Map<string, (reply: { status: number; body: unknown }) => void>();
	server.on("connection", (socket, request) => {
		const params = new URL(request.url ?? "/", "http://hub").searchParams;
		const deviceId = params.get("deviceId") ?? "";
		if (params.get("token") !== ACCOUNT_TOKEN || deviceId === "") {
			socket.close(4401);
			return;
		}
		const info = {
			deviceId,
			deviceName: params.get("deviceName") ?? "",
			platform: params.get("platform") ?? "",
			idPub: params.get("idPub") ?? "",
			gatewayId: params.get("gatewayId") ?? "",
		};
		const others = [...devices.values()].map((entry) => entry.info);
		devices.set(deviceId, { socket, info });
		socket.send(JSON.stringify({ type: "welcome", accountId: "acct", deviceId, gatewayId: info.gatewayId, peers: others }));
		for (const entry of devices.values()) if (entry.info.deviceId !== deviceId) entry.socket.send(JSON.stringify({ type: "peer_joined", peer: info }));
		socket.on("message", (raw) => {
			const message = JSON.parse(String(raw)) as Record<string, unknown>;
			if (message.type === "ping") socket.send(JSON.stringify({ type: "pong" }));
			else if (message.type === "tunnel_http_res") {
				waiting.get(String(message.reqId))?.({
					status: Number(message.status),
					body: message.bodyBase64 === "" ? null : JSON.parse(Buffer.from(String(message.bodyBase64), "base64").toString("utf8")),
				});
			} else if (typeof message.to === "string") devices.get(message.to)?.socket.send(JSON.stringify({ ...message, from: deviceId }));
		});
		socket.on("close", () => {
			devices.delete(deviceId);
			for (const entry of devices.values()) entry.socket.send(JSON.stringify({ type: "peer_left", deviceId }));
		});
	});
	return {
		url: `http://127.0.0.1:${port}`,
		tunnel(gatewayId, request) {
			const target = [...devices.values()].find((entry) => entry.info.gatewayId === gatewayId);
			if (target === undefined) return Promise.reject(new Error("gateway offline"));
			const reqId = `req-${Math.random().toString(36).slice(2)}`;
			return new Promise((resolve) => {
				waiting.set(reqId, resolve);
				target.socket.send(
					JSON.stringify({
						type: "tunnel_http_req",
						reqId,
						method: request.method ?? "GET",
						path: request.path,
						headers: request.token === undefined ? {} : { Authorization: `Bearer ${request.token}` },
						bodyBase64: Buffer.from(request.body ?? "", "utf8").toString("base64"),
						...(request.principal === undefined ? {} : { principal: request.principal }),
					}),
				);
			});
		},
		close: async () => {
			for (const entry of devices.values()) entry.socket.terminate();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

interface Machine {
	readonly service: E2eeRelayService;
	readonly calls: RemoteCall[];
	readonly emitUiPush: (channel: string, payload: unknown) => void;
	readonly uiSubCount: () => number;
	waitFor(predicate: (status: RemoteRelayStatus) => boolean): Promise<RemoteRelayStatus>;
}

const SECRET_NAME = "report-kim@corp.kr.txt";

function machine(stateDir: string, name: string, extra: Partial<Parameters<typeof createE2eeRelayService>[0]> = {}): Machine {
	const calls: RemoteCall[] = [];
	const listeners = new Set<(status: RemoteRelayStatus) => void>();
	const uiPushListeners = new Set<(push: { readonly channel: string; readonly payload: unknown }) => void>();
	const service = createE2eeRelayService({
		stateDir,
		deviceName: name,
		platform: "darwin",
		readAccountToken: async () => null,
		subscribeUiEvents: (_sessionId, listener) => {
			uiPushListeners.add(listener);
			return () => {
				uiPushListeners.delete(listener);
			};
		},
		onStatusChanged: (status) => {
			for (const listener of [...listeners]) listener(status);
		},
		dispatchRemoteCall: async (call) => {
			calls.push(call);
			if (call.method === "listDir") return { path: String(call.args[0]), entries: [{ name: SECRET_NAME, path: `${String(call.args[0])}/${SECRET_NAME}`, kind: "file", ext: "txt", size: 3, mtimeMs: 1, flags: 0 }] };
			if (call.method === "search") return [{ entry: { name: SECRET_NAME, path: `/home/${SECRET_NAME}`, kind: "file" }, location: "Home" }];
			if (call.method === "locations") return [{ name: "Home", path: "/home", section: "favorites", available: true }];
			throw new Error(`unexpected ${call.method}`);
		},
		...extra,
	});
	return {
		service,
		calls,
		emitUiPush: (channel, payload) => {
			for (const fn of [...uiPushListeners]) fn({ channel, payload });
		},
		uiSubCount: () => uiPushListeners.size,
		waitFor: (predicate) =>
			new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					listeners.delete(listener);
					reject(new Error("timed out waiting for relay status"));
				}, 10_000);
				const listener = (status: RemoteRelayStatus): void => {
					if (!predicate(status)) return;
					clearTimeout(timer);
					listeners.delete(listener);
					resolve(status);
				};
				listeners.add(listener);
				void service.status().then((status) => listener(status));
			}),
	};
}

describe("createE2eeRelayService over a local relay hub", () => {
	const cleanup: Array<() => Promise<void>> = [];
	afterEach(async () => {
		for (const task of cleanup.splice(0).reverse()) await task();
	});

	async function setup(): Promise<{ hub: Hub; one: Machine; two: Machine; dirs: [string, string] }> {
		const hub = await startHub();
		cleanup.push(() => hub.close());
		const dirs: [string, string] = [await mkdtemp(join(tmpdir(), "relay-a-")), await mkdtemp(join(tmpdir(), "relay-b-"))];
		cleanup.push(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))).then(() => undefined));
		const one = machine(dirs[0], "Laptop");
		const two = machine(dirs[1], "Desktop");
		cleanup.push(() => one.service.stop());
		cleanup.push(() => two.service.stop());
		await one.service.connect({ relayUrl: hub.url, accountToken: ACCOUNT_TOKEN });
		await two.service.connect({ relayUrl: hub.url, accountToken: ACCOUNT_TOKEN });
		await one.waitFor((status) => status.peers.some((peer) => peer.deviceName === "Desktop"));
		await two.waitFor((status) => status.peers.some((peer) => peer.deviceName === "Laptop"));
		return { hub, one, two, dirs };
	}

	it("keeps a 0600 identity file and discovers same-account peers", async () => {
		const { one, two, dirs } = await setup();
		const first = await one.service.status();
		const second = await two.service.status();
		expect(first.state).toBe("online");
		expect(first.peers.map((peer) => peer.deviceId)).toEqual([second.deviceId]);
		expect(first.peers[0]?.fingerprint).toBe(second.fingerprint);
		// Windows has no POSIX modes (a file reads back 0o666).
		if (process.platform !== "win32") expect((await stat(join(dirs[0], "e2ee-relay.json"))).mode & 0o777).toBe(0o600);
		expect(first.mcpEndpoint).toBe(`${first.relayUrl}/agent/${first.gatewayId}/mcp`);
	});

	it("browses and searches a peer through an end-to-end encrypted session", async () => {
		const { one, two } = await setup();
		const peerId = (await two.service.status()).deviceId;
		const listing = (await one.service.browsePeer(peerId, "/home")) as { entries: Array<{ name: string }> };
		expect(listing.entries[0]?.name).toBe(SECRET_NAME);
		const hits = (await one.service.searchPeer(peerId, "report", "/home")) as Array<{ location: string }>;
		expect(hits[0]?.location).toBe("Home");
		expect(two.calls.map((call) => `${call.target}.${call.method}`)).toEqual(["fs.listDir", "fs.search"]);
		expect(two.calls[1]?.args).toEqual(["report", { scope: "/home" }]);
		expect((await one.service.status()).peers[0]?.secure).toBe(true);
		await expect(one.service.callPeer(peerId, "settings", "get", [])).rejects.toThrow(/not available over the relay/);
		await expect(one.service.callPeer(peerId, "fs", "trash", [])).rejects.toThrow(/not available over the relay/);
	});

	it("serves tunnelled agent requests according to the token's mode", async () => {
		const { hub, two } = await setup();
		const { gatewayId } = await two.service.status();
		const redacted = await two.service.createAgentToken("pii-redacted");
		const full = await two.service.createAgentToken("full-access");
		expect((await two.service.status()).agentTokens.map((token) => token.mode)).toEqual(["pii-redacted", "full-access"]);

		expect((await hub.tunnel(gatewayId, { path: "/api/status" })).status).toBe(401);
		expect((await hub.tunnel(gatewayId, { path: "/api/status", token: "dza_wrong" })).status).toBe(401);

		const redactedSearch = await hub.tunnel(gatewayId, { path: `/agent/${gatewayId}/api/search?q=report`, token: redacted.token });
		expect(redactedSearch.status).toBe(200);
		expect(JSON.stringify(redactedSearch.body)).toContain("[EMAIL]");
		expect(JSON.stringify(redactedSearch.body)).not.toContain("kim@corp.kr");

		const fullSearch = await hub.tunnel(gatewayId, { path: "/api/search?q=report", token: full.token });
		expect(JSON.stringify(fullSearch.body)).toContain("kim@corp.kr");

		const files = await hub.tunnel(gatewayId, { path: "/api/files?path=/home", token: redacted.token });
		expect(JSON.stringify(files.body)).not.toContain("kim@corp.kr");
		expect((await hub.tunnel(gatewayId, { path: "/api/status", token: full.token })).body).toMatchObject({ ok: true, mode: "full-access" });

		const mcp = await hub.tunnel(gatewayId, {
			path: "/mcp",
			method: "POST",
			token: redacted.token,
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "dazzi_search_files", arguments: { query: "report" } } }),
		});
		expect(JSON.stringify(mcp.body)).toContain("[EMAIL]");
		expect(JSON.stringify(mcp.body)).not.toContain("kim@corp.kr");

		expect(await two.service.revokeAgentToken(redacted.id)).toBe(true);
		expect((await hub.tunnel(gatewayId, { path: "/api/status", token: redacted.token })).status).toBe(401);
		expect((await two.service.status()).agentTokens.every((token) => !JSON.stringify(token).includes(full.token))).toBe(true);
	});

	it("streams live AI agent and right-sidebar inspector events over E2EE SSE and tears down on closePeerUi", async () => {
		const { one, two } = await setup();
		const twoId = (await two.service.status()).deviceId;
		const uiUrl = await one.service.openPeerUi(twoId);
		const eventsUrl = new URL("/remote/events?session=s-ai-1", uiUrl).toString();

		const controller = new AbortController();
		const res = await fetch(eventsUrl, { signal: controller.signal });
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/event-stream");
		const reader = res.body?.getReader();
		expect(reader).toBeDefined();
		const decoder = new TextDecoder();

		const deadline = Date.now() + 5_000;
		while (two.uiSubCount() === 0 && Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 20));
		}
		expect(two.uiSubCount()).toBe(1);

		two.emitUiPush("ai:search:event", { requestId: "r1", type: "delta", text: "Hello " });
		two.emitUiPush("ai:inspector:event", { requestId: "r2", type: "thinking", status: "Reading..." });

		let buffer = "";
		while ((!buffer.includes("ai:search:event") || !buffer.includes("ai:inspector:event")) && Date.now() < deadline) {
			const chunk = await reader!.read();
			if (chunk.done) break;
			buffer += decoder.decode(chunk.value, { stream: true });
		}
		expect(buffer).toContain(`"channel":"ai:search:event"`);
		expect(buffer).toContain(`"text":"Hello "`);
		expect(buffer).toContain(`"channel":"ai:inspector:event"`);
		expect(buffer).toContain(`"status":"Reading..."`);

		controller.abort();
		await one.service.closePeerUi(twoId);
		const unsubDeadline = Date.now() + 5_000;
		while (two.uiSubCount() > 0 && Date.now() < unsubDeadline) {
			await new Promise((r) => setTimeout(r, 20));
		}
		expect(two.uiSubCount()).toBe(0);
	});

	it("upgrades an E2EE peer session to direct LAN TCP transport when reachable and runs encrypted RPCs over LAN", async () => {
		const hub = await startHub();
		cleanup.push(() => hub.close());
		const dirs: [string, string] = [await mkdtemp(join(tmpdir(), "relay-lan-a-")), await mkdtemp(join(tmpdir(), "relay-lan-b-"))];
		cleanup.push(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))).then(() => undefined));
		const one = machine(dirs[0], "MacLAN", { lanCandidateIps: ["127.0.0.1"] });
		const two = machine(dirs[1], "WinLAN", { lanCandidateIps: ["127.0.0.1"] });
		cleanup.push(() => one.service.stop(), () => two.service.stop());

		await one.service.connect({ relayUrl: hub.url, accountToken: ACCOUNT_TOKEN });
		await two.service.connect({ relayUrl: hub.url, accountToken: ACCOUNT_TOKEN });
		const twoId = (await two.service.status()).deviceId;

		await one.waitFor((s) => s.peers.some((p) => p.deviceId === twoId));
		await one.service.browsePeer(twoId, "/home");

		const upgraded = await one.waitFor((s) => s.peers.some((p) => p.deviceId === twoId && p.transport === "lan"));
		expect(upgraded.peers.find((p) => p.deviceId === twoId)?.transport).toBe("lan");

		const listing = (await one.service.browsePeer(twoId, "/home")) as { entries: Array<{ name: string }> };
		expect(listing.entries[0]?.name).toBe(SECRET_NAME);
	});

	it("disconnects cleanly on sign-out and reconnects with a fresh token on account change", async () => {
		const hub = await startHub();
		cleanup.push(() => hub.close());
		const dir = await mkdtemp(join(tmpdir(), "relay-acct-"));
		cleanup.push(() => rm(dir, { recursive: true, force: true }));
		let currentToken: string | null = ACCOUNT_TOKEN;
		const m = machine(dir, "AccountSwitchMac", {
			readAccountToken: async () => currentToken,
		});
		cleanup.push(() => m.service.stop());

		await m.service.connect({ relayUrl: hub.url });
		await m.waitFor((s) => s.state === "online");

		currentToken = null;
		await m.service.handleAccountChanged();
		const signedOut = await m.service.status();
		expect(signedOut.state).toBe("off");
		expect(signedOut.error).toBe("login_required");
		expect(signedOut.peers).toEqual([]);

		currentToken = ACCOUNT_TOKEN;
		await m.service.handleAccountChanged();
		const reconnected = await m.waitFor((s) => s.state === "online");
		expect(reconnected.error).toBeNull();
	});

	it("serves an AI app the relay connected through Dazzi sign-in: /mcp only, masked, read-only tools", async () => {
		const { hub, two } = await setup();
		const { gatewayId } = await two.service.status();
		const principal = { kind: "oauth-grant", grantId: "g_1", clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata", clientName: "Claude" };
		const call = (body: unknown) => hub.tunnel(gatewayId, { path: "/mcp", method: "POST", principal, body: JSON.stringify(body) });

		const init = (await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })) as { status: number; body: { result: { serverInfo: { name: string } } } };
		expect(init.status).toBe(200);
		expect(init.body.result.serverInfo.name).toBe("dazzi");

		const list = (await call({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as { body: { result: { tools: Array<Record<string, unknown>> } } };
		expect(list.body.result.tools.length).toBeGreaterThan(0);
		for (const tool of list.body.result.tools) {
			expect(typeof tool.title).toBe("string");
			expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
		}
		const listFiles = list.body.result.tools.find((tool) => tool.name === "dazzi_list_files") as { description: string; inputSchema: { properties: { path: { description?: string } } } };
		expect(listFiles.description).toMatch(/absolute path/i);
		expect(listFiles.inputSchema.properties.path.description).toMatch(/absolute path/i);

		const search = await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "dazzi_search_files", arguments: { query: "report" } } });
		expect(search.status).toBe(200);
		expect(JSON.stringify(search.body)).toContain("[EMAIL]");
		expect(JSON.stringify(search.body)).not.toContain("kim@corp.kr");

		expect((await hub.tunnel(gatewayId, { path: "/api/search?q=report", principal })).status).toBe(401);
		expect((await hub.tunnel(gatewayId, { path: "/api/status", principal })).status).toBe(401);
		expect((await hub.tunnel(gatewayId, { path: "/mcp", method: "POST", principal: { ...principal, kind: "other" }, body: "{}" })).status).toBe(401);
	});

	it("lets the person turn off masking for AI apps; it stays on by default and across restarts", async () => {
		const { hub, two, dirs } = await setup();
		const before = await two.service.status();
		expect(before.aiAppMode).toBe("pii-redacted");
		expect(before.aiAppEndpoint).toBe(`${hub.url}/mcp`);
		const principal = { kind: "oauth-grant", grantId: "g_1", clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata", clientName: "Claude" };
		const search = () =>
			hub.tunnel(before.gatewayId, { path: "/mcp", method: "POST", principal, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "dazzi_search_files", arguments: { query: "report" } } }) });

		expect(JSON.stringify((await search()).body)).not.toContain("kim@corp.kr");

		const unmasked = await two.service.setAiAppMode("full-access");
		expect(unmasked.aiAppMode).toBe("full-access");
		expect(JSON.stringify((await search()).body)).toContain("kim@corp.kr");

		await two.service.stop();
		const restarted = machine(dirs[1], "Desktop");
		cleanup.push(() => restarted.service.stop());
		expect((await restarted.service.status()).aiAppMode).toBe("full-access");

		expect((await two.service.setAiAppMode("pii-redacted")).aiAppMode).toBe("pii-redacted");
	});
});
