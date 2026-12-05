import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DATASOURCE_TEMPLATE_CATALOG } from "../src/main/agents/profiles/datasource-connections-customizer";
import { createChatSourcesService, type ChatRunResult } from "../src/main/chat-sources";
import { probeBackendIndex } from "../src/main/datasource-index-probe";
import { desktopAppInstalled } from "../src/main/desktop-apps";
import { withSemanticPolicyApplied } from "../src/main/semantic-policy";
import { CHAT_PICKER_TYPES } from "../src/shared/chat-channels";

const tempRoots: string[] = [];

afterEach(() => {
	for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createTeamsHome(): string {
	const home = mkdtempSync(join(tmpdir(), "dazzi-teams-"));
	tempRoots.push(home);
	const dbPath = join(home, ".teamscrawl", "teamscrawl.db");
	mkdirSync(dirname(dbPath), { recursive: true });
	const db = new DatabaseSync(dbPath);
	try {
		db.exec(`
			create table messages (
				event_id text not null unique,
				account_key text not null default '',
				chat_jid text not null,
				chat_name text not null default '',
				sender_name text not null default '',
				text text not null default '',
				content_type text not null default '',
				ts integer not null default 0,
				deleted_at integer
			);
			insert into messages values
				('t1|c1|m1', 't1:u1', 'c1', 'Project Alpha', 'Ann', 'Budget approved', 'RichText/Html', 100, null),
				('t1|c1|m2', 't1:u1', 'c1', 'Project Alpha', 'Bob', 'Shipped v1', 'Text', 200, null),
				('t1|c1|m-sys', 't1:u1', 'c1', 'Project Alpha', '', '{"eventtime":250}', 'ThreadActivity/MemberJoined', 250, null),
				('t1|c2|m3', 't1:u1', 'c2', '', 'Cid', 'Unnamed chat latest message', 'Text', 300, null),
				('t1|c2|m4', 't1:u1', 'c2', '', 'Cid', 'Soft deleted message', 'Text', 350, 1),
				('t1|c3|m5', 't1:u1', 'c3', 'System Only', '', '{"eventtime":400}', 'Event/Call', 400, null);
		`);
	} finally {
		db.close();
	}
	return home;
}

describe("Microsoft Teams datasource (main process)", () => {
	it("registers teams in chat picker and lists chats from ~/.teamscrawl/teamscrawl.db after teamscrawl sync", async () => {
		expect(CHAT_PICKER_TYPES.has("teams")).toBe(true);
		const run = vi.fn(async (_tool: string, _args: readonly string[]): Promise<ChatRunResult> => ({ ok: true, stdout: "{}" }));
		const svc = createChatSourcesService({
			platform: "darwin",
			env: {},
			home: createTeamsHome(),
			appInstalled: async () => true,
			run,
		});

		const result = await svc.list("teams");
		expect(run.mock.calls.map(([tool, args]) => [tool, args])).toEqual([["teamscrawl", ["--json", "sync"]]]);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.groups).toHaveLength(1);
		expect(result.groups[0]?.channels.map((chat) => [chat.id, chat.name, chat.messages, chat.preview])).toEqual([
			["c1", "Project Alpha", 2, null],
			["c2", null, 1, "Unnamed chat latest message"],
		]);
	});

	it("disables sidecar semantic indexing when semantic policy is off", () => {
		const updated = withSemanticPolicyApplied(
			{
				searchPaths: [],
				workspacePath: "",
				memoryPath: "",
				datasources: {
					teams: { type: "teams", enabled: true },
				},
			},
			false,
		);
		const teams = (updated.datasources as Record<string, Record<string, unknown>>).teams;
		expect(teams?.connector).toEqual({ sidecar: { semantic: false } });
	});

	it("registers teams in the datasource template catalog", () => {
		expect(DATASOURCE_TEMPLATE_CATALOG.find((item) => item.id === "teams")).toMatchObject({
			id: "teams",
			binary: "teamscrawl",
			polling: true,
		});
	});

	// The fake `teamscrawl` is a node shebang script, which Windows cannot start (execFile runs no script).
	it.skipIf(process.platform === "win32")("probes teams archive index counts and last_sync_at via teamscrawl status", async () => {
		const root = mkdtempSync(join(tmpdir(), "dazzi-teams-probe-"));
		tempRoots.push(root);
		const bin = join(root, "teamscrawl");
		writeFileSync(
			bin,
			`#!/usr/bin/env node
process.stdout.write(JSON.stringify({ message_count: 14, last_sync_at: "2026-12-04T10:00:00Z" }));
`,
		);
		chmodSync(bin, 0o755);

		const result = await probeBackendIndex(
			"teams",
			{
				id: "teams",
				instanceId: "default",
				connector: { databasePath: join(root, "teamscrawl.db") },
				workspacePath: root,
			},
			bin,
			process.env,
		);
		expect(result).toEqual({
			count: 14,
			at: "2026-12-04T10:00:00.000Z",
		});
	});

	it("detects Microsoft Teams desktop app on macOS and Windows MSIX", async () => {
		const root = mkdtempSync(join(tmpdir(), "dazzi-teams-app-"));
		tempRoots.push(root);
		mkdirSync(join(root, "Applications", "Microsoft Teams.app"), { recursive: true });
		expect(await desktopAppInstalled("Microsoft Teams", { platform: "darwin", env: {}, home: root })).toBe(true);

		const winRoot = mkdtempSync(join(tmpdir(), "dazzi-teams-win-"));
		tempRoots.push(winRoot);
		mkdirSync(join(winRoot, "Packages", "MSTeams_8wekyb3d8bbwe"), { recursive: true });
		expect(await desktopAppInstalled("Microsoft Teams", { platform: "win32", env: { LOCALAPPDATA: winRoot }, home: winRoot })).toBe(true);
	});
});
