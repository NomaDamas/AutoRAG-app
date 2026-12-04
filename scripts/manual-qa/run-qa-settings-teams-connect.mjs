import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { rmRetry, writeMinsyncStub } from "./platform.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/settings-teams-connect");
mkdirSync(EVIDENCE, { recursive: true });
const LOG = join(EVIDENCE, "run.log");
writeFileSync(LOG, "");
const log = (line) => {
	console.log(line);
	appendFileSync(LOG, `${line}\n`);
};
const failures = [];
const check = (label, ok, detail = "") => {
	log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` :: ${detail}` : ""}`);
	if (!ok) failures.push(label);
};

const WORK = mkdtempSync(join(tmpdir(), "dazzi-qa-teams-connect-"));
const HOME_DIR = join(WORK, "home");
const AUTORAG_HOME = join(WORK, "autorag-home");
const AGENT_DIR = join(WORK, "pi-agent");
const CONFIG = join(WORK, "config.json");
const USER_DATA = join(WORK, "user-data");
const BIN_DIR = join(AUTORAG_HOME, "bin");
const CALLS_LOG = join(WORK, "teamscrawl-calls.jsonl");

for (const folder of ["Desktop", "Documents", "Downloads", ".Trash", "Applications/Microsoft Teams.app", ".teamscrawl"]) {
	mkdirSync(join(HOME_DIR, folder), { recursive: true });
}
mkdirSync(join(WORK, "workspace"), { recursive: true });
mkdirSync(AGENT_DIR, { recursive: true });
mkdirSync(BIN_DIR, { recursive: true });
writeMinsyncStub(BIN_DIR);

const TEAMS_DB = join(HOME_DIR, ".teamscrawl", "teamscrawl.db");
const db = new DatabaseSync(TEAMS_DB);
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
		('t1|c1|m1', 't1:u1', 'c1', 'Project Alpha', 'Ann', 'Q4 budget approved', 'RichText/Html', 1785397891, null),
		('t1|c1|m2', 't1:u1', 'c1', 'Project Alpha', 'Bob', 'Release notes ready', 'Text', 1785397900, null),
		('t1|c1|m-sys', 't1:u1', 'c1', 'Project Alpha', '', '{"eventtime":1785397910}', 'ThreadActivity/MemberJoined', 1785397910, null),
		('t1|c2|m3', 't1:u1', 'c2', 'Design Sync', 'Cid', 'Final icons uploaded', 'Text', 1785397920, null),
		('t1|c3|m4', 't1:u1', 'c3', 'System Only', '', '{"eventtime":1785397930}', 'Event/Call', 1785397930, null);
`);
db.close();

const teamscrawlBin = join(BIN_DIR, "teamscrawl");
writeFileSync(
	teamscrawlBin,
	`#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(CALLS_LOG)}, JSON.stringify(args) + "\\n");
if (args.includes("status")) {
  process.stdout.write(JSON.stringify({
    database_path: ${JSON.stringify(TEAMS_DB)},
    message_count: 3,
    conversation_count: 2,
    account_count: 1,
    last_sync_at: "2026-12-04T10:00:00Z"
  }));
} else {
  process.stdout.write(JSON.stringify({
    messages: 3,
    imported: 3,
    updated: 0,
    unchanged: 0,
    conversations: 2,
    accounts: 1,
    database_path: ${JSON.stringify(TEAMS_DB)}
  }));
}
`,
);
chmodSync(teamscrawlBin, 0o755);

writeFileSync(
	CONFIG,
	JSON.stringify(
		{
			searchPaths: [join(HOME_DIR, "Documents")],
			workspacePath: join(WORK, "workspace"),
			memoryPath: join(WORK, "memory.json"),
			datasources: {},
		},
		null,
		2,
	),
);

let app = null;
const cleanup = () => {
	try {
		rmRetry(WORK);
	} catch {}
};
process.on("exit", cleanup);

try {
	app = await launchFinder({
		userDataDir: USER_DATA,
		language: "en",
		env: {
			HOME: HOME_DIR,
			AUTORAG_HOME,
			AUTORAG_CONFIG: CONFIG,
			PI_CODING_AGENT_DIR: AGENT_DIR,
			AUTORAG_SKIP_DUPEY_CHECK: "1",
			ELECTRON_RENDERER_URL: "",
			PATH: `${BIN_DIR}${delimiter}${process.env.PATH ?? ""}`,
		},
	});
	const page = await finderWindow(app);
	await page.waitForSelector(".sidebar__item--settings", { timeout: 20_000 });
	await page.locator(".sidebar__item--settings").click();
	await page.waitForSelector(".settings-view", { timeout: 15_000 });
	await page.locator('[data-settings-nav="apps"]').click();
	await page.waitForSelector(".settings-apps", { timeout: 15_000 });

	const teamsCard = page.locator(".settings-app-card, .settings-list-row, button").filter({ hasText: /Microsoft Teams/ }).first();
	await teamsCard.waitFor({ state: "visible", timeout: 10_000 });
	await page.screenshot({ path: join(EVIDENCE, "01-apps-gallery.png") });
	check("Microsoft Teams card visible on Settings -> Connected apps", true);

	await teamsCard.click();
	await page.waitForSelector('.settings-connect[data-template="teams"]', { timeout: 15_000 });
	await page.getByText("Project Alpha").waitFor({ state: "visible", timeout: 15_000 });
	await page.screenshot({ path: join(EVIDENCE, "02-teams-chat-picker.png") });

	const bodyText = await page.locator('.settings-connect[data-template="teams"]').innerText();
	check("ChatPicker lists Project Alpha and Design Sync", bodyText.includes("Project Alpha") && bodyText.includes("Design Sync"));
	check("ChatPicker excludes Event/Call System Only chat", !bodyText.includes("System Only"));

	const calls = readFileSync(CALLS_LOG, "utf8").trim().split("\n").filter(Boolean);
	check("teamscrawl --json sync invoked by ChatPicker", calls.some((line) => line.includes('"sync"')), calls.join(" | "));

	await page.locator(".settings-chat-row").filter({ hasText: "Project Alpha" }).click();
	const connectBtn = page.locator(".settings-connect-primary");
	await connectBtn.waitFor({ state: "visible", timeout: 10_000 });
	await connectBtn.click();
	await page.waitForTimeout(1500);
	await page.screenshot({ path: join(EVIDENCE, "03-teams-connected.png") });

	const saved = JSON.parse(readFileSync(CONFIG, "utf8"));
	const teamsEntry = saved?.datasources?.teams;
	check(
		"config.json persisted datasources.teams with selected channel c1",
		(teamsEntry?.type === undefined || teamsEntry?.type === "teams") && Array.isArray(teamsEntry?.channels?.ids) && teamsEntry.channels.ids.includes("c1"),
		JSON.stringify(teamsEntry),
	);
} finally {
	if (app !== null) await app.close().catch(() => undefined);
}

if (failures.length > 0) {
	log(`FAILED (${failures.length}): ${failures.join(", ")}`);
	process.exit(1);
}
log("ALL CHECKS PASSED");
