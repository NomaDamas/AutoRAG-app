import { describe, expect, it, vi } from "vitest";
import { createDiscordConnectService, discordServerOptions, type DiscordRunResult } from "../src/main/discord-connect";
import { discordAllowlist, discordSelectionFromAllowlist } from "../src/shared/discord-channels";

/** `discrawl --json sql` prints `{ columns, rows }` with every cell as a string. */
function sqlOutput(rows: readonly (readonly string[])[]): string {
	return JSON.stringify({ columns: ["id", "guild_id", "kind", "name", "parent_id", "thread_parent_id", "guild_name", "messages"], rows });
}

const ARCHIVE = sqlOutput([
	["c-general", "g-1", "text", "general", "cat-1", "", "Discord Desktop Guild g-1", "40"],
	["c-release", "g-1", "text", "release", "", "", "Discord Desktop Guild g-1", "120"],
	["t-folded", "g-1", "thread_public", "release 1.0 thread", "", "c-release", "Discord Desktop Guild g-1", "7"],
	["t-orphan", "g-1", "thread_public", "a thread whose channel is unknown", "", "", "Discord Desktop Guild g-1", "3"],
	["c-named", "g-2", "text", "lobby", "", "", "Real Server Name", "5"],
	["d-1", "@me", "dm", "Alice", "", "", "Discord Direct Messages", "9"],
]);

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
		expect(options.map((option) => option.id)).toEqual(["c-release", "c-general", "t-orphan"]);
		expect(options[0]).toMatchObject({ kind: "channel", threadIds: ["t-folded"], messages: 127 });
		expect(options[2]).toMatchObject({ kind: "thread", threadIds: [] });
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

describe("createDiscordConnectService", () => {
	function service(appInstalled: boolean | null, run: (args: readonly string[]) => Promise<DiscordRunResult>) {
		return createDiscordConnectService({ platform: "darwin", env: {}, home: "/Users/me", appInstalled: async () => appInstalled, run });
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
		expect(result.ok && result.servers.map((server) => server.id)).toEqual(["g-1", "g-2", "@me"]);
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
