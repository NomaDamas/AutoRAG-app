import {
	createCipheriv,
	createDecipheriv,
	createHash,
	createPrivateKey,
	createPublicKey,
	diffieHellman,
	generateKeyPairSync,
	hkdfSync,
	type KeyObject,
	randomBytes,
	sign as edSign,
	verify as edVerify,
} from "node:crypto";

/**
 * `dazzi-e2ee-v1`: Ed25519 identities sign an X25519 ephemeral exchange; HKDF-SHA256 derives two AES-256-GCM
 * directional keys. Must match the relay worker and the AutoRAG `src/relay/` implementation byte for byte.
 */

export const E2EE_VERSION = "dazzi-e2ee-v1";

export interface KeyPairB64 {
	/** Base64url SPKI DER. */
	readonly publicKey: string;
	/** Base64url PKCS8 DER. */
	readonly privateKey: string;
}

export const b64u = (data: Uint8Array): string => Buffer.from(data).toString("base64url");
export const fromB64u = (text: string): Buffer => Buffer.from(text, "base64url");

function exportPair(publicKey: KeyObject, privateKey: KeyObject): KeyPairB64 {
	return {
		publicKey: b64u(publicKey.export({ type: "spki", format: "der" })),
		privateKey: b64u(privateKey.export({ type: "pkcs8", format: "der" })),
	};
}

export const generateIdentity = (): KeyPairB64 => {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return exportPair(publicKey, privateKey);
};
export const generateEphemeral = (): KeyPairB64 => {
	const { publicKey, privateKey } = generateKeyPairSync("x25519");
	return exportPair(publicKey, privateKey);
};
export const randomNonce = (): string => b64u(randomBytes(16));

const publicOf = (spki: string) => createPublicKey({ key: fromB64u(spki), format: "der", type: "spki" });
const privateOf = (pkcs8: string) => createPrivateKey({ key: fromB64u(pkcs8), format: "der", type: "pkcs8" });

export function signMessage(identityPrivate: string, message: string): string {
	return b64u(edSign(null, Buffer.from(message, "utf8"), privateOf(identityPrivate)));
}

export function verifyMessage(identityPublic: string, message: string, signature: string): boolean {
	try {
		return edVerify(null, Buffer.from(message, "utf8"), publicOf(identityPublic), fromB64u(signature));
	} catch {
		return false;
	}
}

export const initSigMessage = (sessionId: string, from: string, to: string, ephPub: string, nonce: string): string =>
	`${E2EE_VERSION}|init|${sessionId}|${from}|${to}|${ephPub}|${nonce}`;

export const ackSigMessage = (sessionId: string, from: string, to: string, initEphPub: string, ephPub: string, initNonce: string, nonce: string): string =>
	`${E2EE_VERSION}|ack|${sessionId}|${from}|${to}|${initEphPub}|${ephPub}|${initNonce}|${nonce}`;

/** Short, human-comparable fingerprint of an identity public key: first 20 hex of SHA-256 in groups of 4. */
export function fingerprint(identityPublic: string): string {
	const hex = createHash("sha256").update(fromB64u(identityPublic)).digest("hex").slice(0, 20);
	return hex.match(/.{4}/g)?.join(" ") ?? hex;
}

export interface SessionKeys {
	readonly i2rKey: Buffer;
	readonly r2iKey: Buffer;
}

export function deriveSessionKeys(args: {
	readonly myEphPrivate: string;
	readonly peerEphPublic: string;
	readonly initNonce: string;
	readonly ackNonce: string;
	readonly sessionId: string;
	readonly initiatorId: string;
	readonly responderId: string;
}): SessionKeys {
	const shared = diffieHellman({ privateKey: privateOf(args.myEphPrivate), publicKey: publicOf(args.peerEphPublic) });
	const salt = createHash("sha256")
		.update(Buffer.from(args.initNonce, "utf8"))
		.update(Buffer.from(args.ackNonce, "utf8"))
		.digest();
	const info = `${E2EE_VERSION}|${args.sessionId}|${args.initiatorId}|${args.responderId}`;
	const okm = Buffer.from(hkdfSync("sha256", shared, salt, Buffer.from(info, "utf8"), 64));
	return { i2rKey: okm.subarray(0, 32), r2iKey: okm.subarray(32, 64) };
}

export interface CipherFrame {
	readonly seq: number;
	readonly iv: string;
	readonly ct: string;
}

const aad = (sessionId: string, from: string, to: string, seq: number): Buffer =>
	Buffer.from(`${E2EE_VERSION}|cipher|${sessionId}|${from}|${to}|${seq}`, "utf8");

/** One established direction pair between this device and a peer. */
export class E2eeSession {
	private sendSeq = 0;
	private lastRecvSeq = 0;
	private readonly sendKey: Buffer;
	private readonly recvKey: Buffer;

	constructor(
		readonly sessionId: string,
		private readonly selfId: string,
		readonly peerId: string,
		keys: SessionKeys,
		initiator: boolean,
	) {
		this.sendKey = initiator ? keys.i2rKey : keys.r2iKey;
		this.recvKey = initiator ? keys.r2iKey : keys.i2rKey;
	}

	encrypt(plaintext: string | Uint8Array): CipherFrame {
		const seq = ++this.sendSeq;
		const iv = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", this.sendKey, iv);
		cipher.setAAD(aad(this.sessionId, this.selfId, this.peerId, seq));
		const data = typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : Buffer.from(plaintext);
		const ct = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
		return { seq, iv: b64u(iv), ct: b64u(ct) };
	}

	/** Throws on a bad tag, a tampered frame, or a sequence number that is not strictly greater than the last accepted. */
	decrypt(frame: CipherFrame): string {
		if (!Number.isSafeInteger(frame.seq) || frame.seq <= this.lastRecvSeq) throw new Error("e2ee: replayed or out-of-order frame");
		const raw = fromB64u(frame.ct);
		if (raw.length < 16) throw new Error("e2ee: ciphertext too short");
		const decipher = createDecipheriv("aes-256-gcm", this.recvKey, fromB64u(frame.iv));
		decipher.setAAD(aad(this.sessionId, this.peerId, this.selfId, frame.seq));
		decipher.setAuthTag(raw.subarray(raw.length - 16));
		const plain = Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]).toString("utf8");
		this.lastRecvSeq = frame.seq;
		return plain;
	}
}
