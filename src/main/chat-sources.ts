import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CHAT_PICKER_TYPES, UNGROUPED, type ChatAppProbe, type ChatGroup, type ChatListResult, type ChatOption } from "../shared/chat-channels";
import { desktopAppInstalled } from "./desktop-apps";
import { createDiscordConnectService, type DiscordRunResult } from "./discord-connect";
import { ensureMessengerConfig } from "./messenger-config";

/**
 * The chats a messenger connection can read, for Settings' picker. Each messenger's crawler keeps a local SQLite
 * archive that the librarian searches and filters by `channels.ids`; the picker lists the same chat ids from the same
 * archive. Like the librarian's refresh, it first runs the crawler's own import (local app data only, no token), then
 * reads the archive read-only. Discord goes through `discord-connect`, which also names what wiretap left unnamed.
 */

export type ChatRunResult = DiscordRunResult;

export interface ChatSourcesDeps {
	readonly platform: NodeJS.Platform;
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	readonly appInstalled?: (app: string) => Promise<boolean | null>;
	readonly run?: (tool: string, args: readonly string[], timeoutMs: number) => Promise<ChatRunResult>;
}

export interface ChatSourcesService {
	probe(type: string): Promise<ChatAppProbe>;
	list(type: string): Promise<ChatListResult>;
}

interface ArchiveSpec {
	readonly app: string;
	readonly tool: string;
	/** The import the librarian's refresh runs (`syncArgs` of the crawler's skill). */
	readonly importArgs: readonly string[];
	/** The archive the librarian reads by default, under the home folder. */
	readonly archive: readonly string[];
	/**
	 * One row per chat: `id` (the id `channels.ids` matches), `group_id`/`group_name`, `name`, `kind`, live `messages`,
	 * and the `latest` message text.
	 */
	readonly sql: string;
}

/** telecrawl and wacrawl share one message schema; `chat_jid` is the id the librarian's allowlist matches. */
function chatCrawlerSql(): string {
	return [
		"select m.chat_jid as id, '' as group_id, '' as group_name, max(coalesce(m.chat_name, '')) as name, 'chat' as kind, count(*) as messages,",
		"(select l.text from messages l where l.chat_jid = m.chat_jid and (l.deleted_at is null or l.deleted_at = 0) and trim(coalesce(l.text, '')) <> '' order by l.ts desc limit 1) as latest",
		"from messages m where m.deleted_at is null or m.deleted_at = 0 group by m.chat_jid",
	].join(" ");
}

function teamsChatCrawlerSql(): string {
	const live = "(m.deleted_at is null or m.deleted_at = 0) and coalesce(m.content_type, '') not like 'ThreadActivity/%' and coalesce(m.content_type, '') not like 'Event/%'";
	const latestLive = "(l.deleted_at is null or l.deleted_at = 0) and coalesce(l.content_type, '') not like 'ThreadActivity/%' and coalesce(l.content_type, '') not like 'Event/%'";
	return [
		"select m.chat_jid as id, '' as group_id, '' as group_name, max(coalesce(m.chat_name, '')) as name, 'chat' as kind, count(*) as messages,",
		`(select l.text from messages l where l.chat_jid = m.chat_jid and ${latestLive} and trim(coalesce(l.text, '')) <> '' order by l.ts desc limit 1) as latest`,
		`from messages m where ${live} group by m.chat_jid`,
	].join(" ");
}

const ARCHIVES: Readonly<Record<string, ArchiveSpec>> = {
	telegram: { app: "Telegram", tool: "telecrawl", importArgs: ["--json", "import"], archive: [".telecrawl", "telecrawl.db"], sql: chatCrawlerSql() },
	whatsapp: { app: "WhatsApp", tool: "wacrawl", importArgs: ["--json", "sync"], archive: [".wacrawl", "wacrawl.db"], sql: chatCrawlerSql() },
	teams: { app: "Microsoft Teams", tool: "teamscrawl", importArgs: ["--json", "sync"], archive: [".teamscrawl", "teamscrawl.db"], sql: teamsChatCrawlerSql() },
	kakao: {
		app: "KakaoTalk",
		tool: "lazykatok",
		importArgs: ["sync", "--json"],
		archive: ["Library", "Application Support", "katok", "archive.sqlite3"],
		sql: [
			"select m.chat_id as id, '' as group_id, '' as group_name, max(m.chat_name) as name, 'chat' as kind, count(*) as messages,",
			"(select l.text from messages l where l.chat_id = m.chat_id and trim(l.text) <> '' order by l.timestamp desc limit 1) as latest",
			"from messages m group by m.chat_id",
		].join(" "),
	},
	slack: {
		app: "Slack",
		tool: "slacrawl",
		importArgs: ["sync", "--source", "wiretap"],
		archive: [".slacrawl", "slacrawl.db"],
		sql: [
			"select m.channel_id as id, m.workspace_id as group_id, coalesce(w.name, '') as group_name, coalesce(c.name, '') as name,",
			"case when c.kind like '%im' then 'dm' else 'channel' end as kind, count(*) as messages,",
			"(select l.text from messages l where l.channel_id = m.channel_id and l.workspace_id = m.workspace_id and (l.deleted_ts is null or l.deleted_ts = '') and trim(coalesce(l.text, '')) <> '' order by cast(l.ts as real) desc limit 1) as latest",
			"from messages m left join channels c on c.id = m.channel_id and c.workspace_id = m.workspace_id left join workspaces w on w.id = m.workspace_id",
			"where m.deleted_ts is null or m.deleted_ts = '' group by m.workspace_id, m.channel_id",
		].join(" "),
	},
};

const APP_NAMES: Readonly<Record<string, string>> = { discord: "Discord", ...Object.fromEntries(Object.entries(ARCHIVES).map(([type, spec]) => [type, spec.app])) };

const IMPORT_TIMEOUT_MS = 120_000;
const PREVIEW_CHARS = 80;

interface ChatRow {
	readonly id: string;
	readonly group_id: string;
	readonly group_name: string;
	readonly name: string;
	readonly kind: string;
	readonly messages: number;
	readonly latest: string | null;
}

function preview(text: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS - 1)}…` : flat;
}

/** A name that only repeats the id (Slack's archive does this for a channel it never saw named) is no name. */
function realName(name: string, id: string): string | null {
	const trimmed = name.trim();
	return trimmed === "" || trimmed === id ? null : trimmed;
}

const KIND_ORDER: Readonly<Record<ChatOption["kind"], number>> = { channel: 0, chat: 0, thread: 1, dm: 2 };

function byActivity(a: ChatOption, b: ChatOption): number {
	return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.messages - a.messages || Number(a.name === null) - Number(b.name === null) || a.id.localeCompare(b.id);
}

export function chatGroups(rows: readonly ChatRow[]): ChatGroup[] {
	const groups = new Map<string, { name: string | null; channels: ChatOption[] }>();
	for (const row of rows) {
		const name = realName(row.name, row.id);
		const kind: ChatOption["kind"] = row.kind === "dm" ? "dm" : row.kind === "channel" ? "channel" : "chat";
		const group = groups.get(row.group_id) ?? { name: realName(row.group_name, row.group_id), channels: [] };
		group.channels.push({ id: row.id, name, preview: name === null && row.latest !== null && row.latest.trim() !== "" ? preview(row.latest) : null, kind, messages: Number(row.messages), threadIds: [] });
		groups.set(row.group_id, group);
	}
	const total = (channels: readonly ChatOption[]): number => channels.reduce((sum, chat) => sum + chat.messages, 0);
	return [...groups.entries()]
		.map(([id, group]): ChatGroup => ({ id, name: group.name, dm: false, channels: group.channels.sort(byActivity) }))
		.sort((a, b) => (a.id === UNGROUPED ? -1 : b.id === UNGROUPED ? 1 : total(b.channels) - total(a.channels)));
}

function readArchive(path: string, sql: string): ChatRow[] {
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		return db.prepare(sql).all() as unknown as ChatRow[];
	} finally {
		db.close();
	}
}

function runCli(env: NodeJS.ProcessEnv): (tool: string, args: readonly string[], timeoutMs: number) => Promise<ChatRunResult> {
	return (tool, args, timeoutMs) =>
		new Promise((resolve) => {
			execFile(tool, [...args], { env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
				if (error === null) {
					resolve({ ok: true, stdout });
					return;
				}
				const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
				resolve({ ok: false, missing, detail: (stderr.trim() || error.message).slice(0, 500) });
			});
		});
}

export function createChatSourcesService(deps: ChatSourcesDeps): ChatSourcesService {
	const host = { platform: deps.platform, env: deps.env, home: deps.home };
	const appInstalled = deps.appInstalled ?? ((app: string) => desktopAppInstalled(app, host));
	const run = deps.run ?? runCli(deps.env);
	const discord = createDiscordConnectService({ ...host, appInstalled: () => appInstalled("Discord"), run: (args, timeoutMs) => run("discrawl", args, timeoutMs) });

	return {
		probe: async (type) => {
			const app = APP_NAMES[type];
			return { appInstalled: app === undefined ? null : await appInstalled(app) };
		},
		list: async (type) => {
			if (type === "discord") return discord.channels();
			const spec = ARCHIVES[type];
			if (spec === undefined || !CHAT_PICKER_TYPES.has(type)) return { ok: false, reason: "failed", detail: `${type} has no chat list` };
			if ((await appInstalled(spec.app)) === false) return { ok: false, reason: "app-missing", detail: "" };
			if (type === "slack") await ensureMessengerConfig("slacrawl", host);
			// A failed import (another refresh holds the crawler's lock) still leaves what the archive already has.
			const imported = await run(spec.tool, spec.importArgs, IMPORT_TIMEOUT_MS);
			const path = join(deps.home, ...spec.archive);
			const archived = await stat(path).then(() => true, () => false);
			if (!archived) return !imported.ok && imported.missing ? { ok: false, reason: "tool-missing", detail: imported.detail } : { ok: true, groups: [] };
			try {
				return { ok: true, groups: chatGroups(readArchive(path, spec.sql)) };
			} catch (cause) {
				return { ok: false, reason: "failed", detail: (cause instanceof Error ? cause.message : String(cause)).slice(0, 500) };
			}
		},
	};
}
