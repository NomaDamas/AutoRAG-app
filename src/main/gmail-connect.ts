import type { connectGmail, gmailLoginStatus, resolveGoogleClient } from "@autorag/librarian";
import { readRawConfigObject, writeConfigObject } from "@autorag/librarian/core";
import { existsSync } from "node:fs";
import type { GmailConnectResult, GmailStatus } from "../shared/gmail-contract";

/** The librarian's Gmail login, as the service uses it: injected, so a test needs no Google and no keychain. */
export interface GmailLibrarian {
	readonly connectGmail: typeof connectGmail;
	readonly gmailLoginStatus: typeof gmailLoginStatus;
	readonly resolveGoogleClient: typeof resolveGoogleClient;
}

export interface GmailConnectDeps {
	readonly configPath: () => string;
	/** Where the Google client comes from: AUTORAG_GOOGLE_CLIENT_ID / AUTORAG_GOOGLE_CLIENT_SECRET. */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** Opens an address in the person's browser. */
	readonly openExternal: (url: string) => Promise<void>;
	readonly librarian: GmailLibrarian;
	/** The librarian's `fetch`; absent means the global one (which the QA harness points at its stand-in for Google). */
	readonly fetch?: typeof fetch;
}

export interface GmailConnectService {
	status(): Promise<GmailStatus>;
	connect(): Promise<GmailConnectResult>;
	cancel(): Promise<void>;
	disconnect(): Promise<GmailStatus>;
}

interface GmailChannelRow {
	readonly key: string;
	readonly account: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function gmailChannel(config: Record<string, unknown>): GmailChannelRow | null {
	const messaging = config.messaging;
	const channels = isRecord(messaging) ? messaging.channels : undefined;
	if (!isRecord(channels)) return null;
	for (const [key, value] of Object.entries(channels)) {
		if (isRecord(value) && value.kind === "gmail" && typeof value.account === "string") return { key, account: value.account.toLowerCase() };
	}
	return null;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function createGmailConnectService(deps: GmailConnectDeps): GmailConnectService {
	const { librarian } = deps;
	let waiting: AbortController | null = null;

	const readConfig = (): Record<string, unknown> => {
		const path = deps.configPath();
		return existsSync(path) ? readRawConfigObject(path) : {};
	};
	const clientOrNull = () => {
		try {
			return librarian.resolveGoogleClient({ env: deps.env });
		} catch {
			return null;
		}
	};

	async function status(): Promise<GmailStatus> {
		const channel = gmailChannel(readConfig());
		const canConnect = clientOrNull() !== null;
		if (channel === null) return { connected: false, email: null, canConnect };
		const login = await librarian.gmailLoginStatus(channel.account);
		return { connected: login.loggedIn, email: channel.account, canConnect };
	}

	return {
		status,
		async connect() {
			if (waiting !== null) return { ok: false, code: "busy", message: "A Google login is already waiting for an answer." };
			const client = clientOrNull();
			if (client === null) return { ok: false, code: "no-client", message: "This build has no Google client to log in with." };
			const controller = new AbortController();
			waiting = controller;
			try {
				await librarian.connectGmail(
					{
						autoragConfig: deps.configPath(),
						client,
						openBrowser: false,
						onAuthUrl: (url) => void deps.openExternal(url).catch(() => undefined),
						signal: controller.signal,
					},
					deps.fetch === undefined ? {} : { fetch: deps.fetch },
				);
				return { ok: true, status: await status() };
			} catch (error) {
				return { ok: false, code: controller.signal.aborted ? "cancelled" : "failed", message: messageOf(error) };
			} finally {
				waiting = null;
			}
		},
		async cancel() {
			waiting?.abort();
		},
		async disconnect() {
			const config = readConfig();
			const channel = gmailChannel(config);
			if (channel !== null) {
				const stored = await librarian.gmailLoginStatus(channel.account);
				if (stored.loggedIn) {
					await librarian.connectGmail(
						{ autoragConfig: deps.configPath(), client: { clientId: "", clientSecret: "" }, logout: channel.account },
						deps.fetch === undefined ? {} : { fetch: deps.fetch },
					);
				}
				const messaging = isRecord(config.messaging) ? { ...config.messaging } : {};
				const channels = isRecord(messaging.channels) ? { ...messaging.channels } : {};
				delete channels[channel.key];
				messaging.channels = channels;
				writeConfigObject(deps.configPath(), { ...config, messaging });
			}
			return status();
		},
	};
}

const STAND_IN_HOSTS = new Set(["oauth2.googleapis.com", "gmail.googleapis.com"]);

function standInUrl(base: string, url: string): string | null {
	const parsed = new URL(url);
	if (STAND_IN_HOSTS.has(parsed.host)) return `${base}${parsed.pathname}${parsed.search}`;
	if (parsed.host === "accounts.google.com") return `${base}/auth${parsed.search}`;
	return null;
}

/** QA only: every call to one of Google's hosts goes to the stand-in at `base`; anything else is untouched. */
export function standInFetch(base: string, inner: typeof fetch = fetch): typeof fetch {
	return ((input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		return inner(standInUrl(base, url) ?? input, init);
	}) as typeof fetch;
}

/** QA only: "opening" the login page asks the stand-in for it, and the stand-in answers the loopback redirect itself. */
export function standInOpen(base: string, inner: typeof fetch = fetch): (url: string) => Promise<void> {
	return async (url) => {
		const target = standInUrl(base, url);
		if (target !== null) await inner(target);
	};
}
