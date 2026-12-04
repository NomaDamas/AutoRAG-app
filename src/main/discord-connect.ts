import { execFile } from "node:child_process";
import type { DiscordChannelOption, DiscordChannelsResult, DiscordProbe, DiscordServerOption } from "../shared/discord-channels";
import { desktopAppInstalled } from "./desktop-apps";
import { ensureMessengerConfig } from "./messenger-config";

/**
 * Settings' one-click Discord connection. The Discord app on this computer is all it needs: `discrawl wiretap` imports
 * what the app has cached (no bot or user token, nothing is sent to Discord), then a read-only `discrawl sql` lists the
 * channels that hold messages, which the user picks from. The librarian's refresh runs the same import afterwards.
 */

export type DiscordRunResult = { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly missing: boolean; readonly detail: string };

export interface DiscordConnectDeps {
	readonly platform: NodeJS.Platform;
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	readonly appInstalled?: () => Promise<boolean | null>;
	readonly run?: (args: readonly string[], timeoutMs: number) => Promise<DiscordRunResult>;
}

export interface DiscordConnectService {
	probe(): Promise<DiscordProbe>;
	channels(): Promise<DiscordChannelsResult>;
}

const IMPORT_TIMEOUT_MS = 120_000;
const READ_TIMEOUT_MS = 30_000;

/** Every channel with at least one live message; categories, voice lobbies and slash-command stubs hold none. */
const CHANNELS_SQL = [
	"select c.id, c.guild_id, c.kind, c.name, c.parent_id, c.thread_parent_id, g.name as guild_name, count(m.id) as messages",
	"from channels c join messages m on m.channel_id = c.id and m.deleted_at is null",
	"left join guilds g on g.id = c.guild_id",
	"where c.deleted_at is null",
	"group by c.id",
].join(" ");

/** wiretap names a server it saw only in the cache `Discord Desktop Guild <id>`, and the DM group `Discord Direct Messages`. */
const PLACEHOLDER_SERVER_NAME = /^Discord (Desktop Guild \S+|Direct Messages)$/;
const DM_GUILD_ID = "@me";

interface ChannelRow {
	readonly id: string;
	readonly guildId: string;
	readonly kind: string;
	readonly name: string;
	readonly threadParentId: string | null;
	readonly guildName: string;
	readonly messages: number;
}

function readRows(output: unknown): ChannelRow[] | null {
	if (typeof output !== "object" || output === null) return null;
	const { columns, rows } = output as { readonly columns?: unknown; readonly rows?: unknown };
	if (!Array.isArray(columns) || !Array.isArray(rows)) return null;
	const at = (row: unknown, column: string): string => {
		const index = columns.indexOf(column);
		const value = Array.isArray(row) && index >= 0 ? row[index] : undefined;
		return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
	};
	return rows.map((row) => {
		const kind = at(row, "kind");
		// A thread's channel is `thread_parent_id`; on a thread `parent_id` may hold it too, on a channel it is the category.
		const threadParent = at(row, "thread_parent_id") || (kind.startsWith("thread") ? at(row, "parent_id") : "");
		return {
			id: at(row, "id"),
			guildId: at(row, "guild_id"),
			kind,
			name: at(row, "name"),
			threadParentId: threadParent === "" ? null : threadParent,
			guildName: at(row, "guild_name"),
			messages: Number(at(row, "messages")) || 0,
		};
	});
}

function optionKind(row: ChannelRow): DiscordChannelOption["kind"] {
	if (row.guildId === DM_GUILD_ID || row.kind === "dm" || row.kind === "group_dm") return "dm";
	return row.kind.startsWith("thread") ? "thread" : "channel";
}

const byMessages = (a: { readonly messages: number }, b: { readonly messages: number }): number => b.messages - a.messages;

/** `discrawl --json sql` output → servers (busiest first, DMs last) → channels (busiest first, threads after channels). */
export function discordServerOptions(output: unknown): DiscordServerOption[] | null {
	const rows = readRows(output);
	if (rows === null) return null;
	const ids = new Set(rows.map((row) => row.id));
	const folded = new Map<string, ChannelRow[]>();
	for (const row of rows) {
		if (row.threadParentId === null || !ids.has(row.threadParentId)) continue;
		folded.set(row.threadParentId, [...(folded.get(row.threadParentId) ?? []), row]);
	}
	const servers = new Map<string, { name: string | null; options: DiscordChannelOption[] }>();
	for (const row of rows) {
		if (row.threadParentId !== null && ids.has(row.threadParentId)) continue;
		const threads = folded.get(row.id) ?? [];
		const option: DiscordChannelOption = {
			id: row.id,
			name: row.name,
			kind: optionKind(row),
			messages: row.messages + threads.reduce((sum, thread) => sum + thread.messages, 0),
			threadIds: threads.map((thread) => thread.id),
		};
		const server = servers.get(row.guildId) ?? { name: PLACEHOLDER_SERVER_NAME.test(row.guildName) || row.guildName === "" ? null : row.guildName, options: [] };
		server.options.push(option);
		servers.set(row.guildId, server);
	}
	const total = (options: readonly DiscordChannelOption[]): number => options.reduce((sum, option) => sum + option.messages, 0);
	return [...servers.entries()]
		.map(([id, server]): DiscordServerOption => ({
			id,
			name: server.name,
			dm: id === DM_GUILD_ID,
			channels: [...server.options.filter((option) => option.kind !== "thread").sort(byMessages), ...server.options.filter((option) => option.kind === "thread").sort(byMessages)],
		}))
		.sort((a, b) => Number(a.dm) - Number(b.dm) || total(b.channels) - total(a.channels));
}

function runDiscrawl(env: NodeJS.ProcessEnv): (args: readonly string[], timeoutMs: number) => Promise<DiscordRunResult> {
	return (args, timeoutMs) =>
		new Promise((resolve) => {
			execFile("discrawl", [...args], { env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
				if (error === null) {
					resolve({ ok: true, stdout });
					return;
				}
				const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
				resolve({ ok: false, missing, detail: (stderr.trim() || error.message).slice(0, 500) });
			});
		});
}

export function createDiscordConnectService(deps: DiscordConnectDeps): DiscordConnectService {
	const appInstalled = deps.appInstalled ?? (() => desktopAppInstalled("Discord", { platform: deps.platform, env: deps.env, home: deps.home }));
	const run = deps.run ?? runDiscrawl(deps.env);
	return {
		probe: async () => ({ appInstalled: await appInstalled() }),
		channels: async () => {
			if ((await appInstalled()) === false) return { ok: false, reason: "app-missing", detail: "" };
			await ensureMessengerConfig("discrawl", deps);
			// A failed import (another refresh holds the sync lock) still leaves what the archive already has.
			const imported = await run(["--json", "wiretap"], IMPORT_TIMEOUT_MS);
			if (!imported.ok && imported.missing) return { ok: false, reason: "tool-missing", detail: imported.detail };
			const listed = await run(["--json", "sql", CHANNELS_SQL], READ_TIMEOUT_MS);
			if (!listed.ok) return { ok: false, reason: listed.missing ? "tool-missing" : "failed", detail: listed.detail };
			let parsed: unknown;
			try {
				parsed = JSON.parse(listed.stdout);
			} catch {
				return { ok: false, reason: "failed", detail: listed.stdout.slice(0, 500) };
			}
			const servers = discordServerOptions(parsed);
			return servers === null ? { ok: false, reason: "failed", detail: listed.stdout.slice(0, 500) } : { ok: true, servers };
		},
	};
}
