import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { createDiscordConnectService, discordCacheNames, discordServerOptions, type DiscordRunResult } from "../src/main/discord-connect";
import { chatAllowlist as discordAllowlist, chatSelectionFromAllowlist as discordSelectionFromAllowlist } from "../src/shared/chat-channels";

/** `discrawl --json sql` prints `{ columns, rows }` with every cell as a string. */
function sqlOutput(rows: readonly (readonly string[])[]): string {
	return JSON.stringify({ columns: ["id", "guild_id", "kind", "name", "parent_id", "thread_parent_id", "guild_name", "messages", "latest"], rows });
}

const ARCHIVE = sqlOutput([
	["c-general", "g-1", "text", "general", "cat-1", "", "Discord Desktop Guild g-1", "40", "hi all"],
	["c-release", "g-1", "text", "release", "", "", "Discord Desktop Guild g-1", "120", "v1 is out"],
	["t-folded", "g-1", "thread_public", "release 1.0 thread", "", "c-release", "Discord Desktop Guild g-1", "7", "nice"],
	["t-orphan", "g-1", "thread_public", "a thread whose channel is unknown", "", "", "Discord Desktop Guild g-1", "3", "ok"],
	["c-777", "g-1", "text", "channel-777", "", "", "Discord Desktop Guild g-1", "2", "  lunch at noon?\nsure  "],
	["c-named", "g-2", "text", "lobby", "", "", "Real Server Name", "5", "yo"],
	["d-1", "@me", "dm", "Alice", "", "", "Discord Direct Messages", "9", "see you"],
]);

/** A Chromium cache entry as Discord's app leaves it: header bytes, the request URL, the gzip body, then trailing metadata. */
function cacheEntry(dir: string, file: string, url: string, body: unknown): void {
	const cache = join(dir, "Cache", "Cache_Data");
	mkdirSync(cache, { recursive: true });
	writeFileSync(join(cache, file), Buffer.concat([Buffer.from([0x30, 0x5c, 0x72, 0xa7, 0, 0, 0, 0]), Buffer.from(`1/0/${url}`), gzipSync(JSON.stringify(body)), Buffer.from("\u0000trailing http headers")]));
}

describe("discordServerOptions: what the picker lists from discrawl's archive", () => {
	const servers = discordServerOptions(JSON.parse(ARCHIVE)) ?? [];

	it("groups channels by server, busiest server first, direct messages last", () => {
		expect(servers.map((server) => server.id)).toEqual(["g-1", "g-2", "@me"]);
		expect(servers.at(-1)?.dm).toBe(true);
	});

	it("drops wiretap's placeholder server name, keeps a real one", () => {
		expect(servers[0]?.name).toBeNull();
		expect(servers[1]?.name).toBe("Real Server Name");
	});

	it("folds a thread under its channel, lists a thread with no known channel on its own, channels before threads", () => {
		const options = servers[0]?.channels ?? [];
		expect(options.map((option) => option.id)).toEqual(["c-release", "c-general", "c-777", "t-orphan"]);
		expect(options[0]).toMatchObject({ kind: "channel", threadIds: ["t-folded"], messages: 127 });
		expect(options[3]).toMatchObject({ kind: "thread", threadIds: [] });
	});

	it("a channel wiretap could only number has no name, and shows its latest message instead", () => {
		expect(servers[0]?.channels[2]).toMatchObject({ id: "c-777", name: null, preview: "lunch at noon? sure" });
		expect(servers[0]?.channels[0]).toMatchObject({ name: "release", preview: null });
	});

	it("names found in the Discord app's cache fill in what wiretap left as placeholders", () => {
		const named = discordServerOptions(JSON.parse(ARCHIVE), new Map([["g-1", "Sunflower Club"], ["c-777", "lunch"]])) ?? [];
		expect(named[0]?.name).toBe("Sunflower Club");
		expect(named[0]?.channels[2]).toMatchObject({ name: "lunch", preview: null });
	});

	it("returns null for output that is not discrawl's sql shape", () => {
		expect(discordServerOptions({ rows: "nope" })).toBeNull();
		expect(discordServerOptions(null)).toBeNull();
	});
});

describe("the channel allowlist written to datasources.<alias>.channels.ids", () => {
	const servers = discordServerOptions(JSON.parse(ARCHIVE)) ?? [];

	it("a chosen channel brings its threads, since the librarian matches each message's own channel id", () => {
		expect(discordAllowlist(servers, new Set(["c-release", "d-1"]))).toEqual(["c-release", "t-folded", "d-1"]);
	});

	it("an existing allowlist reopens with the same choices ticked", () => {
		expect([...discordSelectionFromAllowlist(servers, ["c-release", "t-folded", "d-1", "gone"])]).toEqual(["c-release", "d-1"]);
	});
});

describe("discordCacheNames: server and channel names from the Discord app's HTTP cache", () => {
	it("reads gzip API responses at any depth and keeps only the ids asked for", async () => {
		const dir = mkdtempSync(join(tmpdir(), "discord-cache-"));
		cacheEntry(dir, "aa_0", "https://discord.com/api/v9/oauth2/authorize?client_id=1", { guilds: [{ id: "g-1", name: "Sunflower Club" }, { id: "g-9", name: "Not asked" }] });
		cacheEntry(dir, "bb_0", "https://discord.com/api/v9/channels/c-777", { id: "c-777", name: "lunch", guild_id: "g-1" });
		cacheEntry(dir, "cc_0", "https://cdn.discordapp.com/icons/g-1/x.webp", { id: "g-1", name: "an image url is not an API answer" });
		writeFileSync(join(dir, "Cache", "Cache_Data", "dd_0"), "1/0/https://discord.com/api/v9/broken\u001f\u008b\u0008garbage");
		const names = await discordCacheNames(dir, new Set(["g-1", "c-777"]));
		expect([...names].sort()).toEqual([["c-777", "lunch"], ["g-1", "Sunflower Club"]]);
	});

	it("a missing Discord folder gives no names", async () => {
		await expect(discordCacheNames(join(tmpdir(), "no-such-discord-dir"), new Set(["g-1"]))).resolves.toEqual(new Map());
	});
});

describe("createDiscordConnectService", () => {
	function service(appInstalled: boolean | null, run: (args: readonly string[]) => Promise<DiscordRunResult>) {
		return createDiscordConnectService({ platform: "darwin", env: {}, home: "/Users/me", discordDir: join(tmpdir(), "no-such-discord-dir"), appInstalled: async () => appInstalled, run });
	}

	it("probe reports whether the Discord app is on this computer", async () => {
		await expect(service(true, vi.fn()).probe()).resolves.toEqual({ appInstalled: true });
		await expect(service(false, vi.fn()).probe()).resolves.toEqual({ appInstalled: false });
	});

	it("imports the Discord Desktop cache first (no token), then reads the channels read-only", async () => {
		const run = vi.fn(async (args: readonly string[]): Promise<DiscordRunResult> => ({ ok: true, stdout: args.includes("sql") ? ARCHIVE : "{}" }));
		const result = await service(true, run).channels();
		expect(run.mock.calls.map(([args]) => args.slice(0, 2))).toEqual([["--json", "wiretap"], ["--json", "sql"]]);
		expect(run.mock.calls.flat().flat().some((arg) => /--unsafe|token/i.test(String(arg)))).toBe(false);
		expect(result.ok && result.groups.map((server) => server.id)).toEqual(["g-1", "g-2", "@me"]);
	});

	it("names the placeholder servers and channels from the Discord app's cache", async () => {
		const dir = mkdtempSync(join(tmpdir(), "discord-app-"));
		cacheEntry(dir, "aa_0", "https://discord.com/api/v9/guilds/g-1/profile", { id: "g-1", name: "Sunflower Club" });
		const run = vi.fn(async (args: readonly string[]): Promise<DiscordRunResult> => ({ ok: true, stdout: args.includes("sql") ? ARCHIVE : "{}" }));
		const result = await createDiscordConnectService({ platform: "darwin", env: {}, home: "/Users/me", discordDir: dir, appInstalled: async () => true, run }).channels();
		expect(result.ok && result.groups[0]?.name).toBe("Sunflower Club");
	});

	it("does not run discrawl when the Discord app is missing", async () => {
		const run = vi.fn();
		await expect(service(false, run).channels()).resolves.toMatchObject({ ok: false, reason: "app-missing" });
		expect(run).not.toHaveBeenCalled();
	});

	it("a missing discrawl is its own reason", async () => {
		const run = vi.fn(async (): Promise<DiscordRunResult> => ({ ok: false, missing: true, detail: "spawn discrawl ENOENT" }));
		await expect(service(true, run).channels()).resolves.toMatchObject({ ok: false, reason: "tool-missing" });
	});

	it("a failed import still lists what the archive already holds", async () => {
		const run = vi.fn(async (args: readonly string[]): Promise<DiscordRunResult> =>
			args.includes("sql") ? { ok: true, stdout: ARCHIVE } : { ok: false, missing: false, detail: "sync lock held" },
		);
		const result = await service(true, run).channels();
		expect(result.ok).toBe(true);
	});

	it("reports the reader's error when the archive cannot be read", async () => {
		const run = vi.fn(async (args: readonly string[]): Promise<DiscordRunResult> =>
			args.includes("sql") ? { ok: false, missing: false, detail: "database is locked" } : { ok: true, stdout: "{}" },
		);
		await expect(service(true, run).channels()).resolves.toEqual({ ok: false, reason: "failed", detail: "database is locked" });
	});
});
