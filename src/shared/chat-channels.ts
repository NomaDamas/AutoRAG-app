/**
 * What Settings → 연결된 앱 shows for a messenger: the chats (Discord and Slack channels, Telegram, WhatsApp and
 * KakaoTalk rooms) its crawler archived on this computer, and the allowlist a choice becomes. The librarian reads only
 * `datasources.<alias>.channels.ids` and matches it in SQL against each message's own chat id, so a Discord thread is
 * a channel of its own there: choosing a channel also writes the threads known to belong to it.
 */

/** Messengers whose connection picks the chats it reads. */
export const CHAT_PICKER_TYPES: ReadonlySet<string> = new Set(["discord", "slack", "teams", "telegram", "whatsapp", "kakao"]);

/** The group id of a messenger with no servers or workspaces: its chats are one flat list. */
export const UNGROUPED = "";

export interface ChatOption {
	readonly id: string;
	/** Null when the app never named the chat anywhere on this computer. */
	readonly name: string | null;
	/** The latest message, shown to recognise a chat without a name; null when it has one. */
	readonly preview: string | null;
	/** `channel` is shown as `#name`; a `chat` (a Telegram, WhatsApp or KakaoTalk room) by its name. */
	readonly kind: "channel" | "thread" | "dm" | "chat";
	/** Archived messages in the chat and its folded threads. */
	readonly messages: number;
	readonly threadIds: readonly string[];
}

/** A Discord server or a Slack workspace; a flat messenger has one group with id {@link UNGROUPED}. */
export interface ChatGroup {
	readonly id: string;
	/** Null when the archive only knows the id. */
	readonly name: string | null;
	readonly dm: boolean;
	readonly channels: readonly ChatOption[];
}

export interface ChatAppProbe {
	/** Null where the platform has no known install location (Linux). */
	readonly appInstalled: boolean | null;
}

export type ChatListResult =
	| { readonly ok: true; readonly groups: readonly ChatGroup[] }
	| { readonly ok: false; readonly reason: "app-missing" | "tool-missing" | "failed"; readonly detail: string };

/** The allowlist for the chosen options, in list order: each chosen chat, then its threads. */
export function chatAllowlist(groups: readonly ChatGroup[], selected: ReadonlySet<string>): string[] {
	const ids: string[] = [];
	for (const group of groups) {
		for (const chat of group.channels) {
			if (selected.has(chat.id)) ids.push(chat.id, ...chat.threadIds);
		}
	}
	return ids;
}

/** The options an existing allowlist ticks; ids the archive no longer lists are dropped. */
export function chatSelectionFromAllowlist(groups: readonly ChatGroup[], ids: readonly string[]): Set<string> {
	const wanted = new Set(ids);
	const selected = new Set<string>();
	for (const group of groups) {
		for (const chat of group.channels) {
			if (wanted.has(chat.id)) selected.add(chat.id);
		}
	}
	return selected;
}
