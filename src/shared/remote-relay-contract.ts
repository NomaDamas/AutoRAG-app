/**
 * Dazzi E2EE Relay (`dazzi-relay-v1`): same-account machines find each other through the hosted relay, then talk
 * over an end-to-end encrypted channel (`dazzi-e2ee-v1`) the relay only forwards. The same relay also carries
 * outbound HTTP tunnel requests from agents (MCP / REST) to this machine, authenticated by a scoped local token.
 */

import type { FsBatchResult } from "./fs-contract";

export const REMOTE_RELAY_CHANNELS = {
	status: "remoteRelay:status",
	connect: "remoteRelay:connect",
	disconnect: "remoteRelay:disconnect",
	startPairing: "remoteRelay:startPairing",
	browsePeer: "remoteRelay:browsePeer",
	searchPeer: "remoteRelay:searchPeer",
	previewPeer: "remoteRelay:previewPeer",
	automationsPeer: "remoteRelay:automationsPeer",
	openPeerUi: "remoteRelay:openPeerUi",
	closePeerUi: "remoteRelay:closePeerUi",
	preparePeerQuickLook: "remoteRelay:preparePeerQuickLook",
	pullPeerFiles: "remoteRelay:pullPeerFiles",
	renamePeer: "remoteRelay:renamePeer",
	removePeer: "remoteRelay:removePeer",
	createAgentToken: "remoteRelay:createAgentToken",
	revokeAgentToken: "remoteRelay:revokeAgentToken",
	setAiAppMode: "remoteRelay:setAiAppMode",
	changed: "remoteRelay:changed",
} as const;

export const DEFAULT_RELAY_URL = "https://relay.dazziapp.com";

/** A machine on the same Dazzi account that is online on the relay. */
export interface RelayPeerInfo {
	readonly deviceId: string;
	readonly deviceName: string;
	/** Optional user-defined nickname for this machine. */
	readonly alias?: string;
	readonly platform: string;
	/** Base64url Ed25519 SPKI identity public key. */
	readonly idPub: string;
	readonly gatewayId?: string;
	/** Short human-checkable fingerprint of `idPub`. */
	readonly fingerprint: string;
	/** True once an E2EE session is established with this peer. */
	readonly secure: boolean;
	/** Active data transport for this peer: direct E2EE LAN socket or E2EE cloud relay. */
	readonly transport?: "lan" | "relay";
}

/** `pii-redacted` strips personal data on this machine before a reply leaves it; `full-access` does not. */
export type RelayAgentAccessMode = "pii-redacted" | "full-access";

export interface RelayAgentTokenInfo {
	readonly id: string;
	readonly label: string;
	readonly mode: RelayAgentAccessMode;
	readonly createdAt: string;
	/** First characters of the token, for recognition. The full value is shown only at creation. */
	readonly prefix: string;
}

export interface RelayAgentTokenCreated extends RelayAgentTokenInfo {
	/** The full bearer token. Never retrievable again. */
	readonly token: string;
}

export interface RelayPairingTicket {
	readonly code: string;
	readonly url: string;
	readonly expiresAt: string;
}

export interface RemoteRelayStatus {
	readonly enabled: boolean;
	readonly state: "off" | "connecting" | "online" | "error";
	readonly relayUrl: string;
	readonly error: string | null;
	readonly deviceId: string;
	readonly deviceName: string;
	readonly fingerprint: string;
	readonly gatewayId: string;
	readonly peers: readonly RelayPeerInfo[];
	readonly agentTokens: readonly RelayAgentTokenInfo[];
	readonly pairing: RelayPairingTicket | null;
	/** `<relayUrl>/agent/<gatewayId>/mcp` */
	readonly mcpEndpoint: string;
	/**
	 * `<relayUrl>/mcp`: the one address every AI app (Claude, ChatGPT, Grok) connects to with "Continue with Dazzi",
	 * then picks this computer.
	 */
	readonly aiAppEndpoint: string;
	/** What AI apps connected through `aiAppEndpoint` receive. `pii-redacted` unless the person turned masking off. */
	readonly aiAppMode: RelayAgentAccessMode;
	/** `<relayUrl>/agent/<gatewayId>/api/search` */
	readonly searchEndpoint: string;
}

export interface RemoteRelayConnectOptions {
	readonly relayUrl?: string;
	/** Local dev / QA override; normally the signed-in Dazzi account token is used. */
	readonly accountToken?: string;
}

export interface RemoteFilePreview {
	readonly path: string;
	readonly name: string;
	readonly kind: "text" | "image" | "binary";
	readonly mimeType: string;
	readonly size: number;
	readonly text?: string;
	readonly dataUrl?: string;
	readonly truncated?: boolean;
}

export type RemoteQuickLookPrepared =
	| {
			readonly kind: "native";
			readonly localPath: string;
			readonly sizeBytes: number | null;
			readonly strategy: "native-cache" | "native-cache-large";
	  }
	| {
			readonly kind: "stream";
			readonly streamUrl: string;
			readonly mediaKind: "video" | "audio";
			readonly sizeBytes: number | null;
	  }
	| {
			readonly kind: "too-large";
			readonly sizeBytes: number;
			readonly maxAllowedBytes: number;
	  };

export interface RemoteRelayBridge {
	status(): Promise<RemoteRelayStatus>;
	connect(options?: RemoteRelayConnectOptions): Promise<RemoteRelayStatus>;
	disconnect(): Promise<RemoteRelayStatus>;
	startPairing(): Promise<RelayPairingTicket>;
	/** Lists a folder on a peer (`fs.listDir`); an empty path asks for its `fs.locations`. */
	browsePeer(peerDeviceId: string, path: string): Promise<unknown>;
	searchPeer(peerDeviceId: string, query: string, root?: string): Promise<unknown>;
	previewPeer(peerDeviceId: string, path: string): Promise<RemoteFilePreview>;
	automationsPeer(peerDeviceId: string): Promise<unknown>;
	/** Returns a loopback URL proxying the peer's full native Dazzi UI over E2EE. */
	openPeerUi(peerDeviceId: string): Promise<string>;
	/** Tears down the loopback UI proxy and live SSE stream for a peer (LRU eviction / disconnect). */
	closePeerUi(peerDeviceId: string): Promise<void>;
	preparePeerQuickLook(peerDeviceId: string, remotePath: string, options?: { readonly forceDownload?: boolean }): Promise<RemoteQuickLookPrepared>;
	/** Pastes into `destDir` on this machine; `dazzi-peer://` items are pulled from their machine, a move trashes them there. */
	pullPeerFiles(refs: readonly string[], destDir: string, op: "copy" | "move"): Promise<FsBatchResult>;
	renamePeer(peerDeviceId: string, alias: string): Promise<RemoteRelayStatus>;
	removePeer(peerDeviceId: string): Promise<RemoteRelayStatus>;
	createAgentToken(mode: RelayAgentAccessMode, label?: string): Promise<RelayAgentTokenCreated>;
	revokeAgentToken(id: string): Promise<boolean>;
	/** Masks (`pii-redacted`) or stops masking (`full-access`) what AI apps receive from this computer. */
	setAiAppMode(mode: RelayAgentAccessMode): Promise<RemoteRelayStatus>;
	onChange(listener: (status: RemoteRelayStatus) => void): () => void;
}
