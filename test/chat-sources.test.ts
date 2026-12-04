import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createChatSourcesService, type ChatRunResult } from "../src/main/chat-sources";
import { chatAllowlist, chatSelectionFromAllowlist } from "../src/shared/chat-channels";

/** A crawler archive at `<home>/<path>` with the tables the picker reads, as each crawler creates them. */
function archive(home: string, path: string, schema: string, rows: readonly string[]): void {
	const file = join(home, path);
	mkdirSync(dirname(file), { recursive: true });
	const db = new DatabaseSync(file);
	db.exec(schema);
	for (const row of rows) db.exec(row);
	db.close();
}

const CHAT_SCHEMA = "create table messages (event_id text, chat_jid text, chat_name text, sender_name text, text text, ts integer, deleted_at integer); create table chats (id integer, jid text, kind text, name text);";

function telegramHome(): string {
	const home = mkdtempSync(join(tmpdir(), "chat-sources-"));
	archive(home, ".telecrawl/telecrawl.db", CHAT_SCHEMA, [
		"insert into messages values ('e1','100','Family','mom','dinner at 7',10,null),('e2','100','Family','dad','ok',20,null),('e3','100','Family','me','see you',30,null)",
		"insert into messages values ('e4','200','Work','boss','ship it',15,null),('e5','200','Work','boss','deleted one',16,5)",
		"insert into messages values ('e6','300','','','  who is this?\nno idea ',40,0)",
	]);
	return home;
}

function service(home: string, run: (tool: string, args: readonly string[]) => Promise<ChatRunResult>, appInstalled: (app: string) => Promise<boolean | null> = async () => true) {
	return createChatSourcesService({ platform: "darwin", env: {}, home, appInstalled, run });
}

const ok = async (): Promise<ChatRunResult> => ({ ok: true, stdout: "{}" });
const calls = (run: ReturnType<typeof vi.fn>): unknown[] => run.mock.calls.map(([tool, args]) => [tool, args]);

describe("chat lists read from the crawler archives the librarian searches", () => {
	it("Telegram: imports first, then lists live chats busiest first with their message counts, ungrouped", async () => {
		const run = vi.fn(ok);
		const result = await service(telegramHome(), run).list("telegram");
		expect(calls(run)).toEqual([["telecrawl", ["--json", "import"]]]);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.groups).toHaveLength(1);
		expect(result.groups[0]).toMatchObject({ id: "", name: null, dm: false });
		expect(result.groups[0]?.channels.map((chat) => [chat.id, chat.name, chat.messages, chat.kind])).toEqual([
			["100", "Family", 3, "chat"],
			["200", "Work", 1, "chat"],
			["300", null, 1, "chat"],
		]);
	});

	it("a chat with no name shows its latest message instead", async () => {
		const result = await service(telegramHome(), vi.fn(ok)).list("telegram");
		expect(result.ok && result.groups[0]?.channels[2]).toMatchObject({ name: null, preview: "who is this? no idea" });
		expect(result.ok && result.groups[0]?.channels[0]?.preview).toBeNull();
	});

	it("WhatsApp reads wacrawl's archive after `wacrawl sync`", async () => {
		const home = mkdtempSync(join(tmpdir(), "chat-sources-"));
		archive(home, ".wacrawl/wacrawl.db", CHAT_SCHEMA, ["insert into messages values ('w1','1@g.us','Trip','ann','hi',1,null)"]);
		const run = vi.fn(ok);
		const result = await service(home, run).list("whatsapp");
		expect(calls(run)).toEqual([["wacrawl", ["--json", "sync"]]]);
		expect(result.ok && result.groups[0]?.channels.map((chat) => chat.id)).toEqual(["1@g.us"]);
	});

	it("KakaoTalk reads lazykatok's archive by chat id, the id its search filters on", async () => {
		const home = mkdtempSync(join(tmpdir(), "chat-sources-"));
		archive(home, "Library/Application Support/katok/archive.sqlite3", "create table messages (chat_id text, chat_name text, chat_type text, message_id text, text text, timestamp text);", [
			"insert into messages values ('k1','브리타','group','m1','안녕','2026-12-01T00:00:00Z'),('k1','브리타','group','m2','반가워','2026-12-01T00:01:00Z'),('k2','엄마','direct','m3','밥 먹었니','2026-12-02T00:00:00Z')",
		]);
		const run = vi.fn(ok);
		const result = await service(home, run).list("kakao");
		expect(calls(run)).toEqual([["lazykatok", ["sync", "--json"]]]);
		expect(result.ok && result.groups[0]?.channels.map((chat) => [chat.id, chat.name, chat.messages])).toEqual([
			["k1", "브리타", 2],
			["k2", "엄마", 1],
		]);
	});

	it("Slack groups channels by workspace, drops names that are only ids, and marks direct messages", async () => {
		const home = mkdtempSync(join(tmpdir(), "chat-sources-"));
		archive(
			home,
			".slacrawl/slacrawl.db",
			"create table messages (workspace_id text, channel_id text, ts text, text text, deleted_ts text); create table channels (id text, workspace_id text, name text, kind text); create table workspaces (id text, name text);",
			[
				"insert into workspaces values ('T1','T1'),('T2','Acme')",
				"insert into channels values ('C1','T1','autorag','desktop_channel'),('C2','T1','C2','desktop_channel'),('D1','T1','jeffrey','desktop_im'),('C3','T2','general','desktop_channel')",
				"insert into messages values ('T1','C1','1.0','a',null),('T1','C1','2.0','b',''),('T1','C2','3.0','unnamed channel text',null),('T1','D1','4.0','dm',null),('T2','C3','5.0','x',null),('T2','C3','6.0','gone','7.0')",
			],
		);
		const run = vi.fn(ok);
		const result = await service(home, run).list("slack");
		expect(calls(run)).toEqual([["slacrawl", ["sync", "--source", "wiretap"]]]);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.groups.map((group) => [group.id, group.name])).toEqual([
			["T1", null],
			["T2", "Acme"],
		]);
		expect(result.groups[0]?.channels.map((chat) => [chat.id, chat.name, chat.kind, chat.messages])).toEqual([
			["C1", "autorag", "channel", 2],
			["C2", null, "channel", 1],
			["D1", "jeffrey", "dm", 1],
		]);
	});

	it("a failed import still lists what the archive already holds", async () => {
		const result = await service(telegramHome(), async () => ({ ok: false, missing: false, detail: "locked" })).list("telegram");
		expect(result.ok && result.groups[0]?.channels).toHaveLength(3);
	});

	it("no archive yet and no crawler is its own reason", async () => {
		const home = mkdtempSync(join(tmpdir(), "chat-sources-"));
		await expect(service(home, async () => ({ ok: false, missing: true, detail: "spawn telecrawl ENOENT" })).list("telegram")).resolves.toMatchObject({ ok: false, reason: "tool-missing" });
	});

	it("an import that leaves no archive lists nothing rather than failing", async () => {
		const home = mkdtempSync(join(tmpdir(), "chat-sources-"));
		await expect(service(home, vi.fn(ok)).list("whatsapp")).resolves.toEqual({ ok: true, groups: [] });
	});

	it("does nothing when the app is not on this computer", async () => {
		const run = vi.fn(ok);
		await expect(service(telegramHome(), run, async () => false).list("telegram")).resolves.toMatchObject({ ok: false, reason: "app-missing" });
		expect(run).not.toHaveBeenCalled();
	});

	it("probe asks for each app by its own name", async () => {
		const appInstalled = vi.fn(async (app: string) => app !== "WhatsApp");
		const chats = service(telegramHome(), vi.fn(ok), appInstalled);
		await expect(chats.probe("kakao")).resolves.toEqual({ appInstalled: true });
		await expect(chats.probe("whatsapp")).resolves.toEqual({ appInstalled: false });
		expect(appInstalled.mock.calls.map(([app]) => app)).toEqual(["KakaoTalk", "WhatsApp"]);
	});

	it("Discord still goes through discrawl's wiretap import", async () => {
		const run = vi.fn(async (_tool: string, args: readonly string[]): Promise<ChatRunResult> => ({
			ok: true,
			stdout: args.includes("sql") ? JSON.stringify({ columns: ["id", "guild_id", "kind", "name", "guild_name", "messages", "latest"], rows: [["c1", "g1", "text", "general", "Guild", "3", "hi"]] }) : "{}",
		}));
		const result = await service(mkdtempSync(join(tmpdir(), "chat-sources-")), run).list("discord");
		expect(run.mock.calls.map(([tool, args]) => [tool, args.slice(0, 2)])).toEqual([
			["discrawl", ["--json", "wiretap"]],
			["discrawl", ["--json", "sql"]],
		]);
		expect(result.ok && result.groups[0]?.channels[0]?.name).toBe("general");
	});

	it("refuses a type without a picker", async () => {
		await expect(service(telegramHome(), vi.fn(ok)).list("notion")).resolves.toMatchObject({ ok: false, reason: "failed" });
	});
});

describe("the allowlist for an ungrouped chat list", () => {
	it("is the ticked chat ids, and reopens ticked", async () => {
		const result = await service(telegramHome(), vi.fn(ok)).list("telegram");
		const groups = result.ok ? result.groups : [];
		expect(chatAllowlist(groups, new Set(["300", "100"]))).toEqual(["100", "300"]);
		expect([...chatSelectionFromAllowlist(groups, ["200", "gone"])]).toEqual(["200"]);
	});
});
