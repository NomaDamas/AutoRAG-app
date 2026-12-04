import { execFile } from "node:child_process";
import { open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { constants as zlibConstants, inflateRawSync } from "node:zlib";
import type { DiscordChannelOption, DiscordChannelsResult, DiscordProbe, DiscordServerOption } from "../shared/discord-channels";
import { desktopAppInstalled } from "./desktop-apps";
import { ensureMessengerConfig } from "./messenger-config";

/**
 * Settings' one-click Discord connection. The Discord app on this computer is all it needs: `discrawl wiretap` imports
 * what the app has cached (no bot or user token, nothing is sent to Discord), then a read-only `discrawl sql` lists the
 * channels that hold messages, which the user picks from. The librarian's refresh runs the same import afterwards.
 *
 * wiretap keeps only what it parsed out of message traffic, so a server it saw is `Discord Desktop Guild <id>` and a
 * channel whose object never passed by is `channel-<digits>`. The Discord app's own HTTP cache still holds many real
 * names (guild profiles, invites, the OAuth server list), so the picker reads those too; a channel named nowhere on
 * disk is shown by its latest message instead.
 */

export type DiscordRunResult = { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly missing: boolean; readonly detail: string };

export interface DiscordConnectDeps {
	readonly platform: NodeJS.Platform;
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	/** The Discord app's data folder; defaults to where Discord keeps it on this platform. */
	readonly discordDir?: string;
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
	"select c.id, c.guild_id, c.kind, c.name, c.parent_id, c.thread_parent_id, g.name as guild_name, count(m.id) as messages,",
	"(select l.content from messages l where l.channel_id = c.id and l.deleted_at is null and trim(l.content) <> '' order by l.created_at desc limit 1) as latest",
	"from channels c join messages m on m.channel_id = c.id and m.deleted_at is null",
	"left join guilds g on g.id = c.guild_id",
	"where c.deleted_at is null",
	"group by c.id",
].join(" ");

/** wiretap names a server it saw only in the cache `Discord Desktop Guild <id>`, and the DM group `Discord Direct Messages`. */
const PLACEHOLDER_SERVER_NAME = /^Discord (Desktop Guild \S+|Direct Messages)$/;
const PLACEHOLDER_CHANNEL_NAME = /^channel-\d+$/;
const DM_GUILD_ID = "@me";
const PREVIEW_CHARS = 80;
/** Cache entries larger than this are media, never an API answer worth reading. */
const CACHE_ENTRY_MAX_BYTES = 4 * 1024 * 1024;
const GZIP_MAGIC = Buffer.from([0x1f, 0x8b, 0x08]);
const GZIP_HEADER_BYTES = 10;

interface ChannelRow {
	readonly id: string;
	readonly guildId: string;
	readonly kind: string;
	readonly name: string;
	readonly threadParentId: string | null;
	readonly guildName: string;
	readonly messages: number;
	readonly latest: string;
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
			latest: at(row, "latest"),
		};
	});
}

function optionKind(row: ChannelRow): DiscordChannelOption["kind"] {
	if (row.guildId === DM_GUILD_ID || row.kind === "dm" || row.kind === "group_dm") return "dm";
	return row.kind.startsWith("thread") ? "thread" : "channel";
}

const byMessages = (a: { readonly messages: number }, b: { readonly messages: number }): number => b.messages - a.messages;

function preview(text: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS - 1)}…` : flat;
}

/**
 * `discrawl --json sql` output → servers (busiest first, DMs last) → channels (busiest first, threads after channels).
 * `names` (from {@link discordCacheNames}) replaces wiretap's placeholder names.
 */
export function discordServerOptions(output: unknown, names: ReadonlyMap<string, string> = new Map()): DiscordServerOption[] | null {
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
		const name = PLACEHOLDER_CHANNEL_NAME.test(row.name) ? (names.get(row.id) ?? null) : row.name;
		const option: DiscordChannelOption = {
			id: row.id,
			name,
			preview: name === null && row.latest.trim() !== "" ? preview(row.latest) : null,
			kind: optionKind(row),
			messages: row.messages + threads.reduce((sum, thread) => sum + thread.messages, 0),
			threadIds: threads.map((thread) => thread.id),
		};
		const placeholder = PLACEHOLDER_SERVER_NAME.test(row.guildName) || row.guildName === "";
		const server = servers.get(row.guildId) ?? { name: placeholder ? (row.guildId === DM_GUILD_ID ? null : (names.get(row.guildId) ?? null)) : row.guildName, options: [] };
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

/** Where the Discord app keeps its data: the folder wiretap reads too. */
export function defaultDiscordDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
	if (platform === "darwin") return join(home, "Library", "Application Support", "discord");
	if (platform === "win32") return join(env.APPDATA ?? join(home, "AppData", "Roaming"), "discord");
	return join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "discord");
}

function collectNames(value: unknown, into: Map<string, string>, wanted: ReadonlySet<string> | undefined): void {
	if (Array.isArray(value)) {
		for (const item of value) collectNames(item, into, wanted);
		return;
	}
	if (typeof value !== "object" || value === null) return;
	const { id, name } = value as { readonly id?: unknown; readonly name?: unknown };
	if (typeof id === "string" && typeof name === "string" && name !== "" && (wanted === undefined || wanted.has(id))) into.set(id, name);
	for (const child of Object.values(value)) collectNames(child, into, wanted);
}

/** The request URL a Chromium cache entry is keyed by sits in its first bytes. */
async function isApiEntry(path: string): Promise<boolean> {
	const handle = await open(path, "r");
	try {
		const head = Buffer.alloc(512);
		const { bytesRead } = await handle.read(head, 0, head.length, 0);
		const { size } = await handle.stat();
		return size <= CACHE_ENTRY_MAX_BYTES && head.subarray(0, bytesRead).includes("https://discord.com/api/");
	} finally {
		await handle.close();
	}
}

/**
 * `{ id, name }` pairs from the Discord app's HTTP cache (`<discordDir>/Cache/Cache_Data`): each entry is the request URL,
 * then the gzip body as Discord served it. Only discord.com API answers are read, read-only; an entry that is not one,
 * or does not parse, is skipped. `wanted` limits the result to those ids.
 */
export async function discordCacheNames(discordDir: string, wanted?: ReadonlySet<string>): Promise<Map<string, string>> {
	const names = new Map<string, string>();
	const cache = join(discordDir, "Cache", "Cache_Data");
	let entries: string[];
	try {
		entries = await readdir(cache);
	} catch {
		return names;
	}
	for (const entry of entries) {
		if (!entry.endsWith("_0")) continue;
		const path = join(cache, entry);
		try {
			if (!(await isApiEntry(path))) continue;
			const bytes = await readFile(path);
			const start = bytes.indexOf(GZIP_MAGIC);
			// Only a plain gzip header (no FEXTRA/FNAME/FCOMMENT flags), which is what Discord's API sends.
			if (start < 0 || bytes[start + 3] !== 0) continue;
			const body = inflateRawSync(bytes.subarray(start + GZIP_HEADER_BYTES), { finishFlush: zlibConstants.Z_SYNC_FLUSH });
			collectNames(JSON.parse(body.toString("utf8")), names, wanted);
		} catch {
			// Not an API answer we can read: Chromium also keeps partial and non-JSON entries here.
		}
	}
	return names;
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
	const discordDir = deps.discordDir ?? defaultDiscordDir(deps.platform, deps.env, deps.home);
	return {
		probe: async () => ({ appInstalled: await appInstalled() }),
		channels: async () => {
			if ((await appInstalled()) === false) return { ok: false, reason: "app-missing", detail: "" };
			await ensureMessengerConfig("discrawl", deps);
			// A failed import (another refresh holds the sync lock) still leaves what the archive already has.
			const [imported, names] = await Promise.all([run(["--json", "wiretap"], IMPORT_TIMEOUT_MS), discordCacheNames(discordDir)]);
			if (!imported.ok && imported.missing) return { ok: false, reason: "tool-missing", detail: imported.detail };
			const listed = await run(["--json", "sql", CHANNELS_SQL], READ_TIMEOUT_MS);
			if (!listed.ok) return { ok: false, reason: listed.missing ? "tool-missing" : "failed", detail: listed.detail };
			let parsed: unknown;
			try {
				parsed = JSON.parse(listed.stdout);
			} catch {
				return { ok: false, reason: "failed", detail: listed.stdout.slice(0, 500) };
			}
			const servers = discordServerOptions(parsed, names);
			return servers === null ? { ok: false, reason: "failed", detail: listed.stdout.slice(0, 500) } : { ok: true, servers };
		},
	};
}
