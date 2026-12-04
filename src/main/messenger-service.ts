import { DEFAULT_ACCOUNT_BASE_URL } from "../shared/account-contract";
import { isJsonObject } from "../shared/settings-contract";
import { isGuestDazziToken } from "./dazzi-plan-credential";

export type MessengerPlatform = "discord" | "telegram";
export type TelegramConnectMode = "dm" | "group" | "channel";

export interface MessengerTarget {
	readonly id: string;
	readonly platform: MessengerPlatform;
	readonly label: string;
	readonly chatType: string;
	readonly connectedAt: string;
}

export interface MessengerTargetsResponse {
	readonly providers: { readonly discord: boolean; readonly telegram: boolean };
	readonly targets: readonly MessengerTarget[];
}

export interface DiscordConnectResult {
	readonly platform: "discord";
	readonly authorizeUrl: string;
	readonly expiresAt: string;
	readonly openedInBrowser: boolean;
}

export interface TelegramConnectResult {
	readonly platform: "telegram";
	readonly mode: TelegramConnectMode;
	readonly deepLinkUrl: string;
	readonly pairCommand: string;
	readonly expiresAt: string;
	readonly openedInBrowser: boolean;
}

export interface MessengerSendResult {
	readonly ok: true;
	readonly targetId: string;
	readonly platform: MessengerPlatform;
	readonly label: string;
	readonly messageId: string | null;
}

export interface MessengerServiceDeps {
	readonly env: NodeJS.ProcessEnv;
	readonly readKey: () => Promise<string | null>;
	readonly openExternal: (url: string) => Promise<void>;
	readonly fetch?: typeof fetch;
}

export interface MessengerService {
	listTargets(signal?: AbortSignal): Promise<MessengerTargetsResponse>;
	startDiscordConnect(options?: { readonly openBrowser?: boolean; readonly signal?: AbortSignal | undefined }): Promise<DiscordConnectResult>;
	startTelegramConnect(options?: {
		readonly mode?: TelegramConnectMode;
		readonly openBrowser?: boolean;
		readonly signal?: AbortSignal | undefined;
	}): Promise<TelegramConnectResult>;
	sendMessage(input: { readonly targetId: string; readonly content: string }, signal?: AbortSignal): Promise<MessengerSendResult>;
	disconnectTarget(targetId: string, signal?: AbortSignal): Promise<{ readonly ok: true; readonly id: string }>;
}

const REQUEST_TIMEOUT_MS = 20_000;

function isAllowedDiscordAuthorizeUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "https:" && url.hostname === "discord.com" && url.pathname.startsWith("/oauth2/authorize");
	} catch {
		return false;
	}
}

function isAllowedTelegramDeepLink(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "https:" && url.hostname === "t.me" && url.pathname.length > 1;
	} catch {
		return false;
	}
}

function extractApiErrorMessage(body: unknown, status: number): string {
	if (isJsonObject(body) && isJsonObject(body.error) && typeof body.error.message === "string" && body.error.message.trim().length > 0) {
		return body.error.message.trim();
	}
	return `Dazzi messenger relay returned HTTP ${status}.`;
}

export function createMessengerService(deps: MessengerServiceDeps): MessengerService {
	const doFetch = deps.fetch ?? fetch;

	function baseUrl(): string {
		const configured = deps.env.AUTORAG_BASE_URL?.trim();
		return (configured !== undefined && configured.length > 0 ? configured : DEFAULT_ACCOUNT_BASE_URL).replace(/\/+$/u, "");
	}

	async function requireAccountKey(): Promise<string> {
		const key = await deps.readKey();
		if (key === null || key.trim().length === 0) {
			throw new Error("Sign in to your Dazzi account first to use Discord and Telegram messaging.");
		}
		if (isGuestDazziToken(key)) {
			throw new Error("Discord and Telegram messaging requires a signed-in Dazzi account (guest access cannot connect external channels).");
		}
		return key;
	}

	async function requestJson<T>(
		method: "GET" | "POST" | "DELETE",
		path: string,
		body?: unknown,
		signal?: AbortSignal,
	): Promise<T> {
		const key = await requireAccountKey();
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
		const onAbort = () => controller.abort();
		signal?.addEventListener("abort", onAbort, { once: true });
		try {
			const response = await doFetch(`${baseUrl()}${path}`, {
				method,
				headers: {
					Authorization: `Bearer ${key}`,
					...(body === undefined ? {} : { "Content-Type": "application/json" }),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				signal: controller.signal,
			});
			const payload: unknown = await response.json().catch(() => null);
			if (!response.ok) {
				throw new Error(extractApiErrorMessage(payload, response.status));
			}
			return payload as T;
		} finally {
			clearTimeout(timeout);
			signal?.removeEventListener("abort", onAbort);
		}
	}

	return {
		listTargets: (signal) => requestJson<MessengerTargetsResponse>("GET", "/v1/messenger/targets", undefined, signal),

		async startDiscordConnect(options = {}) {
			const res = await requestJson<{ platform: "discord"; authorizeUrl: string; expiresAt: string }>(
				"POST",
				"/v1/messenger/connect/discord",
				undefined,
				options.signal,
			);
			if (!isAllowedDiscordAuthorizeUrl(res.authorizeUrl)) {
				throw new Error("Relay returned an unexpected Discord authorization URL.");
			}
			let openedInBrowser = false;
			if (options.openBrowser !== false) {
				await deps.openExternal(res.authorizeUrl);
				openedInBrowser = true;
			}
			return { ...res, openedInBrowser };
		},

		async startTelegramConnect(options = {}) {
			const mode: TelegramConnectMode = options.mode ?? "group";
			const res = await requestJson<{
				platform: "telegram";
				mode: TelegramConnectMode;
				deepLinkUrl: string;
				pairCommand: string;
				expiresAt: string;
			}>("POST", "/v1/messenger/connect/telegram", { mode }, options.signal);
			if (!isAllowedTelegramDeepLink(res.deepLinkUrl)) {
				throw new Error("Relay returned an unexpected Telegram deep link.");
			}
			let openedInBrowser = false;
			if (options.openBrowser !== false) {
				await deps.openExternal(res.deepLinkUrl);
				openedInBrowser = true;
			}
			return { ...res, openedInBrowser };
		},

		async sendMessage(input, signal) {
			const targetId = input.targetId.trim();
			const content = input.content.trim();
			if (targetId.length === 0) throw new Error("targetId is required.");
			if (content.length === 0) throw new Error("Message content cannot be empty.");
			return requestJson<MessengerSendResult>("POST", "/v1/messenger/send", { targetId, content }, signal);
		},

		async disconnectTarget(targetId, signal) {
			const cleanId = targetId.trim();
			if (cleanId.length === 0) throw new Error("targetId is required.");
			return requestJson<{ ok: true; id: string }>(
				"DELETE",
				`/v1/messenger/targets/${encodeURIComponent(cleanId)}`,
				undefined,
				signal,
			);
		},
	};
}
