/**
 * Manual QA — automations, inside the AI Agent tab (its 채팅 | 자동화 segment).
 *
 * Drives the built app against the real librarian CLI (`autorag automate ...`) with an isolated AUTORAG_HOME and
 * proves, with real mouse and keyboard input:
 *   1. Favorites reads AI Agent, then the OS folders (there is no Automations row any more);
 *   2. AI Agent in the sidebar + the 자동화 side of the segment turn the focused tab into the rules list, one row per
 *      rule (name over when it runs, an on/off switch), the segment's 채팅 side goes back to the chat, and the right
 *      column is the AI chat;
 *   3. a rule's own page (its card, run history with the failed run's problem, 전체 기록), ↑/↓ + Space (Quick Look),
 *      Enter (opens the rule's page) and the right-click menu on the list;
 *   4. the on/off switch writes `enabled` to the rules file; the page's card saves a change; a rule is renamed;
 *   5. a recommendation's 추가 creates a rule, and a rule is deleted from its page; delete from the list asks first
 *      (Esc cancels), removes only that rule, shows an Undo toast, and Undo restores it at the same place;
 *   6. "Add a rule in AI Agent…" and 새 자동화 hand making a rule to the chat and send nothing;
 *   7. a folder's inspector lists the rules that watch it, edits one from there, and shows it in the list;
 *   8. a change made behind the app's back (what the librarian agent does) shows up without a click, and an
 *      unreadable rules file shows its reason; an empty file shows the first-screen recommendations;
 *   9. the same list reads right in Korean, Japanese and Chinese.
 * No model key is needed. Run `bun run build` first; `bun run qa script …` runs this in a throwaway macOS VM.
 * Evidence lands in the ignored `.omo/` tree.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { cssAttr, rmRetry } from "./platform.mjs";

const EVIDENCE = process.env.QA_OUT ? join(process.env.QA_OUT, "automations") : join(ROOT, ".omo/evidence/ai-finder-app/qa-automations");
rmSync(EVIDENCE, { recursive: true, force: true });
mkdirSync(EVIDENCE, { recursive: true });

const failures = [];
const check = (label, ok, detail) => {
	console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail === undefined ? "" : ` :: ${detail}`}`);
	if (!ok) failures.push(label);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const WORK = realpathSync(mkdtempSync(join(tmpdir(), "autorag-qa-automations-")));
const QA_ROOT = join(WORK, "qa-root");
const HOME = join(WORK, "autorag-home");
const CONFIG = join(WORK, "config.json");
const RULES = join(HOME, "automations.json");
const DOWNLOADS = join(QA_ROOT, "Downloads");
const NOTES = join(QA_ROOT, "Notes");
const PROJECTS = join(QA_ROOT, "Projects");
for (const dir of [QA_ROOT, HOME, join(HOME, "bin"), join(HOME, "automations", "logs"), DOWNLOADS, NOTES, PROJECTS]) mkdirSync(dir, { recursive: true });
writeFileSync(join(DOWNLOADS, "report.pdf"), "%PDF-1.4\n");
writeFileSync(join(NOTES, "todo.md"), "# todo\n");
const minsync = join(HOME, "bin", "minsync");
writeFileSync(minsync, "#!/bin/sh\nexit 0\n");
chmodSync(minsync, 0o755);
writeFileSync(CONFIG, `${JSON.stringify({ searchPaths: [QA_ROOT], workspacePath: join(WORK, "workspace"), memoryPath: join(WORK, "memory.json"), minSync: { enabled: false }, jikji: false }, null, 2)}\n`);

const SUMMARY = "Summarize this document in three lines and save it next to the original";
const ruleA = {
	id: "downloads-pdf-summary",
	paths: [DOWNLOADS],
	events: ["create"],
	include: ["**/*.pdf"],
	run: ["autorag", "search", SUMMARY],
	appendFiles: true,
};
const ruleB = {
	id: "notes-index-refresh",
	paths: [NOTES, PROJECTS],
	events: ["create", "update", "delete"],
	include: ["**/*.md"],
	exclude: ["**/archive/**"],
	run: ["autorag", "refresh"],
	debounceMs: 5000,
};
const ruleC = {
	id: "hwp-to-pdf",
	paths: [DOWNLOADS],
	events: ["create"],
	include: ["**/*.hwp", "**/*.hwpx"],
	run: ["hwp5-qa-missing", "--to", "pdf"],
	appendFiles: true,
};
const writeRules = (rules) => writeFileSync(RULES, `${JSON.stringify({ automations: rules }, null, 2)}\n`);
const readRules = () => JSON.parse(readFileSync(RULES, "utf8")).automations;
const runLog = (id, record) =>
	writeFileSync(
		join(HOME, "automations", "logs", `${id}.jsonl`),
		`${JSON.stringify({ id, durationMs: 800, eventCount: 1, filesOverflow: false, signal: null, timedOut: false, stdout: "", stderr: "", ...record })}\n`,
	);
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
writeRules([ruleA, ruleB, ruleC]);
runLog(ruleA.id, { startedAt: ago(3), exitCode: 0 });
runLog(ruleB.id, { startedAt: ago(41), exitCode: 0, eventCount: 3 });
runLog(ruleC.id, { startedAt: ago(19 * 60), exitCode: null, error: "spawn hwp5-qa-missing ENOENT" });

const ROW = (id) => `[role="row"][data-rule-id="${id}"]`;
const INSPECTOR = 'aside[aria-label="Inspector"]';
// The AI Agent panel is labelled in the interface language; the host `data-ai-tab` and `aria-hidden` are not.
const AI_PANEL = '[data-ai-tab] section.ai:not([aria-hidden="true"])';
// The composer is the one text input of the visible AI Agent panel, whatever language its label is in.
const COMPOSER = `${AI_PANEL} .compose-box textarea`;
const tabs = (page) =>
	page.$$eval(".tabs .tab", (elements) =>
		elements.map((element) => ({
			title: element.querySelector(".tab__title")?.textContent?.trim() ?? "",
			active: element.classList.contains("tab--active"),
			ai: element.getAttribute("data-ai-search") === "true",
		})),
	);
const rowIds = (page) => page.$$eval('[role="row"][data-rule-id]', (rows) => rows.map((row) => row.getAttribute("data-rule-id")));
const text = async (page, selector) => ((await page.locator(selector).first().innerText({ timeout: 5000 }).catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
const sidebarItem = (page, label) => page.locator(".sidebar__item", { hasText: label }).first();
const LOCALES = Object.fromEntries(["en", "ko", "ja", "zh"].map((code) => [code, JSON.parse(readFileSync(join(ROOT, "src/shared/i18n/locales", `${code}.json`), "utf8"))]));
const SEGMENT_AUTOMATIONS = '[data-agent-segment] [role="tab"][data-side="automations"]:visible';
const SEGMENT_CHAT = '[data-agent-segment] [role="tab"][data-side="chat"]:visible';
const DETAIL = (id) => `[data-automation-detail="${id}"]`;
/** The tab the rules list lives in: an AI Agent tab that is not a chat (no data-ai-search). */
const AUTOMATIONS_TAB = '.tabs .tab:not([data-ai-search="true"])';
const switchOf = (page, id) => page.locator(`${ROW(id)} [role="switch"]`);

async function launch(language, name) {
	const app = await launchFinder({
		userDataDir: join(WORK, `user-data-${name}`),
		language,
		env: {
			AUTORAG_HOME: HOME,
			AUTORAG_CONFIG: CONFIG,
			AUTORAG_QA_ROOT: QA_ROOT,
			AUTORAG_SKIP_DUPEY_CHECK: "1",
			ELECTRON_RENDERER_URL: "",
			PATH: `${join(HOME, "bin")}${delimiter}${process.env.PATH ?? ""}`,
		},
	});
	const page = await finderWindow(app, 30_000);
	page.setDefaultTimeout(12_000);
	page.on("pageerror", (error) => console.log(`[pageerror] ${String(error).slice(0, 300)}`));
	await page.waitForSelector(`[data-path="${cssAttr(DOWNLOADS)}"]`, { timeout: 30_000 });
	return { app, page };
}

/** The way a person gets there: AI Agent in the sidebar, then the segment's 자동화 side. */
async function openAutomations(page, agentLabel = "AI Agent") {
	await sidebarItem(page, agentLabel).click();
	await page.waitForSelector('[data-agent-segment]:visible', { timeout: 30_000 });
	if ((await page.locator("[data-automations-view]:visible").count()) === 0) await page.locator(SEGMENT_AUTOMATIONS).click();
	await page.waitForSelector("[data-automations-view]", { timeout: 30_000 });
	// The tab keeps the page it was left on (a rule's page opened from a folder): the list is one step back.
	if ((await page.locator('[data-action="automation-back"]').count()) > 0) await page.locator('[data-action="automation-back"]').click();
	await page.waitForSelector('[role="row"][data-rule-id]', { timeout: 30_000 });
}
const backToList = async (page) => {
	await page.locator('[data-action="automation-back"]').click();
	await page.waitForSelector('[role="row"][data-rule-id]');
};
const menuLabels = async (page) => (await page.locator('[role="menu"] [role="menuitem"]').allInnerTexts()).map((label) => label.replace(/\s+/g, " ").trim());
const pollRules = async (probe, timeoutMs = 10_000) => {
	for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(250)) if (probe()) return true;
	return probe();
};
const toastText = async (page) => text(page, "output.toast");

/** The whole English flow. */
async function english() {
	const en = LOCALES.en;
	let inspector;
	const { app, page } = await launch("en", "en");
	try {
		// 1. Favorites order: no Automations row any more.
		const favorites = await page.locator(".side-group").first().locator(".sidebar__item-label").allInnerTexts();
		check("Favorites reads AI Agent, then the OS folders (no Automations row)", favorites[0] === "AI Agent" && !favorites.includes("Automations") && favorites.length > 2 && favorites.includes("Downloads"), JSON.stringify(favorites));

		// 2. The list, reached through AI Agent -> 자동화.
		const before = await tabs(page);
		await sidebarItem(page, "AI Agent").click();
		await page.waitForSelector('[data-agent-segment]:visible');
		check("AI Agent opens on the Chat side of the segment", (await page.locator(`${SEGMENT_CHAT}[aria-selected="true"]`).count()) === 1 && (await page.locator(SEGMENT_AUTOMATIONS).getAttribute("aria-selected")) === "false");
		await page.locator(SEGMENT_AUTOMATIONS).click();
		await page.waitForSelector('[role="row"][data-rule-id]', { timeout: 30_000 });
		const now = await tabs(page);
		check("the segment turns the focused tab into the AI Agent tab's Automations side", now.length === before.length && now.find((tab) => tab.active)?.title === "AI Agent", JSON.stringify(now));
		check("the segment shows Automations selected", (await page.locator('[data-agent-segment]:visible').getAttribute("data-agent-segment")) === "automations" && (await page.locator(SEGMENT_AUTOMATIONS).getAttribute("aria-selected")) === "true");
		check("the sidebar marks AI Agent active", (await sidebarItem(page, "AI Agent").getAttribute("aria-current")) === "true");
		check("the toolbar names the tab AI Agent", (await text(page, ".toolbar-title")) === "AI Agent", await text(page, ".toolbar-title"));
		check("the list is headed My Automations, with a New automation button", (await text(page, "[data-rules-body]")).includes(en.automations.mine) && (await page.locator('[data-action="automation-composer-open"]').innerText()).includes(en.automations.create.headButton));
		check("one row per rule, in file order", JSON.stringify(await rowIds(page)) === JSON.stringify([ruleA.id, ruleB.id, ruleC.id]), JSON.stringify(await rowIds(page)));
		const rowA = await text(page, ROW(ruleA.id));
		check("a row reads the name over when it runs", rowA.includes(ruleA.id) && rowA.includes("PDF files are created in Downloads"), rowA);
		const rowB = await text(page, ROW(ruleB.id));
		check("several folders collapse to the first and a count", rowB.includes("Notes and 1 more") && rowB.includes("Markdown files change"), rowB);
		check("every rule has an on switch", (await page.$$eval('[role="row"][data-rule-id] [role="switch"]', (nodes) => nodes.map((node) => node.getAttribute("aria-checked")))).join() === "true,true,true");
		check("no banner or line about the background service (the window turns it on by itself)", (await page.locator("[data-daemon]").count()) === 0);
		// #668: the assistant opens with the chat welcome (title and description), as the Settings assistant does.
		const inspectorText = await text(page, INSPECTOR);
		check("the right column is the AI chat for making or changing a rule", [en.automations.assistant.title, en.automations.assistant.desc].every((line) => inspectorText.includes(line)), inspectorText);
		await page.screenshot({ path: join(EVIDENCE, "01-list-en.png") });

		// 3. A rule's own page: its card, its run history, the problem a failed run left.
		await page.locator(ROW(ruleC.id)).click();
		await page.waitForSelector(DETAIL(ruleC.id));
		let detail = await text(page, DETAIL(ruleC.id));
		check("a rule's page names it, says it is running, and has Settings and Run history", detail.includes(ruleC.id) && detail.includes(en.automations.detail.runOn) && detail.includes(en.automations.detail.settings) && detail.includes(en.automations.detail.history), detail);
		check("the page's card says when and what", detail.includes("HWP files arrive in Downloads") && detail.includes(en.automations.detail.task), detail);
		// The page says why in words (#668 errorReason); the raw error stays out of it.
		check("a failed run names its problem", detail.includes("Program ‘hwp5-qa-missing’ was not found") && detail.includes(en.errors.reason.missingTool) && !detail.includes("ENOENT"), detail);
		check("the run line carries the failed (orange) dot", (await page.locator(`${DETAIL(ruleC.id)} [data-run] [data-run-tone]`).first().getAttribute("data-run-tone")) === "error");
		check("the page's path leads back to Automations", (await text(page, 'nav[aria-label="breadcrumb"]')).includes(en.places.automations) && (await page.locator("[data-crumb-current]").innerText()) === ruleC.id);
		await page.screenshot({ path: join(EVIDENCE, "02-failed-rule-en.png") });
		await backToList(page);
		check("the breadcrumb returns to the list", JSON.stringify(await rowIds(page)) === JSON.stringify([ruleA.id, ruleB.id, ruleC.id]));
		await page.locator(ROW(ruleA.id)).click();
		await page.waitForSelector(DETAIL(ruleA.id));
		check("a clean run line carries the green dot and says Done", (await page.locator(`${DETAIL(ruleA.id)} [data-run] [data-run-tone]`).first().getAttribute("data-run-tone")) === "ok" && (await text(page, DETAIL(ruleA.id))).includes(en.automations.inspector.runDone));
		await backToList(page);

		// 3b. 전체 기록.
		await page.locator('[data-action="automation-all-runs"]').click();
		await page.waitForSelector("[data-automation-all-runs]");
		const allRuns = await text(page, "[data-automation-all-runs]");
		check("All runs lists every rule's run with the rule's name and how it ended", allRuns.includes(en.automations.all.title) && allRuns.includes(`${ruleA.id} · ${en.automations.inspector.runDone}`) && allRuns.includes(ruleB.id) && allRuns.includes(ruleC.id), allRuns);
		await page.screenshot({ path: join(EVIDENCE, "03-all-runs-en.png") });
		// The line opens the run's files (#598); its rule's name inside it opens the rule.
		await page.locator("[data-automation-all-runs] [data-run]", { hasText: ruleB.id }).locator('[data-action="run-open-automation"]').click();
		await page.waitForSelector(DETAIL(ruleB.id));
		check("a run line opens its rule, whose path keeps All runs", (await page.locator('[data-action="automation-crumb-all"]').count()) === 1);
		await page.locator('[data-action="automation-crumb-all"]').click();
		await page.waitForSelector("[data-automation-all-runs]");
		await page.locator('[data-action="automation-back"]').click();
		await page.waitForSelector('[role="row"][data-rule-id]');

		// 3c. The segment's Chat side goes back to the chat and 자동화 returns to the list.
		await page.locator(SEGMENT_CHAT).click();
		await page.waitForSelector(`${AI_PANEL} .compose-box textarea`);
		check("the Chat side shows the AI chat", (await page.locator("[data-automations-view]").count()) === 0);
		await page.locator(SEGMENT_AUTOMATIONS).click();
		await page.waitForSelector('[role="row"][data-rule-id]');
		check("the Automations side brings the list back", (await rowIds(page)).length === 3);

		// 4. Keys: selection, Quick Look.
		await page.locator(ROW(ruleC.id)).click({ button: "right" });
		await page.waitForSelector('[role="menu"]');
		await page.keyboard.press("Escape");
		await page.keyboard.press("ArrowUp");
		check("↑ selects the previous rule", (await page.locator(`${ROW(ruleB.id)}[aria-selected="true"]`).count()) === 1);
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowUp");
		check("↑ stops at the first rule", (await page.locator(`${ROW(ruleA.id)}[aria-selected="true"]`).count()) === 1);
		await page.keyboard.press(" ");
		await page.waitForSelector('[role="dialog"]');
		let ql = await text(page, '[role="dialog"]');
		check("Space opens Quick Look on the selected rule with its three facts", ql.includes(ruleA.id) && ql.includes("When") && ql.includes("Does") && ql.includes(SUMMARY), ql);
		await page.screenshot({ path: join(EVIDENCE, "04-quick-look-en.png") });
		await page.keyboard.press("ArrowDown");
		await page.waitForFunction((id) => document.querySelector('[role="dialog"]')?.textContent?.includes(id) === true, ruleB.id);
		check("Quick Look follows the arrow keys", true);
		await page.keyboard.press("Escape");
		check("Esc closes Quick Look", (await page.locator('[role="dialog"]').count()) === 0);
		await page.keyboard.press(" ");
		await page.waitForSelector('[role="dialog"]');
		await page.keyboard.press(" ");
		check("Space again closes Quick Look", (await page.locator('[role="dialog"]').count()) === 0);

		// 5. Context menu.
		await page.locator(ROW(ruleA.id)).click({ button: "right" });
		await page.waitForSelector('[role="menu"]');
		const items = await menuLabels(page);
		check("the rule menu offers Quick Look, edit, open folder, add, delete", items.length === 5 && /^Quick Look/.test(items[0]) && /^Edit/.test(items[1]) && items[2] === "Open watched folder" && items[3] === en.automations.menu.add && items[4] === "Delete", JSON.stringify(items));
		await sleep(350);
		await page.screenshot({ path: join(EVIDENCE, "05-menu-en.png") });
		await page.keyboard.press("Escape");
		check("Esc closes the menu", (await page.locator('[role="menu"]').count()) === 0);

		// 6. Edit opens the rule's own page; add and 새 자동화 start a rule in the chat and send nothing.
		await page.locator(ROW(ruleA.id)).click({ button: "right" });
		await page.waitForSelector('[role="menu"]');
		await page.keyboard.press("Escape");
		const tabsBeforeEdit = (await tabs(page)).length;
		await page.keyboard.press("Enter");
		await page.waitForSelector(DETAIL(ruleA.id));
		check("Enter opens the selected rule's own page in the same tab", (await tabs(page)).length === tabsBeforeEdit && (await text(page, DETAIL(ruleA.id))).includes(ruleA.id));
		await backToList(page);
		await page.locator(ROW(ruleA.id)).click({ button: "right" });
		await page.locator('[role="menu"] [role="menuitem"]', { hasText: /^Edit/ }).click();
		await page.waitForSelector(DETAIL(ruleA.id));
		check("the menu's Edit opens the rule's page too", true);
		await backToList(page);
		await page.locator('[data-action="automation-composer-open"]').click();
		await page.waitForSelector("[data-automation-starter]");
		const starter = await text(page, "[data-automation-starter]");
		check("New automation starts a rule in the chat column: the ask, the reply and an empty card", starter.includes(en.automations.starter.ask) && starter.includes(en.automations.starter.reply) && (await page.locator('[data-automation-starter] [data-automation-request]').count()) === 1, starter);
		await sleep(600);
		await page.screenshot({ path: join(EVIDENCE, "06-new-automation-en.png") });
		await page.locator('[data-automation-starter] [data-action="automation-request-cancel"]').click();
		check("Cancel closes the card and nothing is sent", (await page.locator("[data-automation-starter]").count()) === 0 && (await page.locator('button[aria-label="Stop"]').count()) === 0 && readRules().length === 3);
		const tabsBeforeAdd = (await tabs(page)).length;
		await page.locator("[data-rules-body]").click({ button: "right", position: { x: 40, y: 500 } });
		await page.waitForSelector('[role="menu"]');
		check("the empty space offers only adding a rule", (await page.locator('[role="menu"] [role="menuitem"]').count()) === 1);
		await page.locator('[role="menu"] [role="menuitem"]').click();
		await page.waitForSelector(COMPOSER);
		check("add opens a NEW AI Agent chat tab whose composer holds the creation draft", (await tabs(page)).length === tabsBeforeAdd + 1 && (await tabs(page)).find((tab) => tab.active)?.ai === true && (await page.locator(COMPOSER).inputValue()) === en.automations.prompt.add, JSON.stringify(await page.locator(COMPOSER).inputValue()));
		await sleep(800);
		check("nothing was sent: no user bubble, no running search", (await page.locator(`${AI_PANEL} .user-msg`).count()) === 0 && (await page.locator('button[aria-label="Stop"]').count()) === 0);
		await page.screenshot({ path: join(EVIDENCE, "07-add-draft-en.png") });
		await page.locator(AUTOMATIONS_TAB).first().click();
		await page.waitForSelector(ROW(ruleA.id));

		// 7. On / off from the row.
		await switchOf(page, ruleA.id).click();
		await page.waitForFunction((id) => document.querySelector(`[role="row"][data-rule-id="${id}"]`)?.getAttribute("data-enabled") === "false", ruleA.id);
		check("the switch pauses the rule: the row dims and the rules file says enabled:false", (await switchOf(page, ruleA.id).getAttribute("aria-checked")) === "false" && readRules()[0].enabled === false && readRules()[1].enabled !== false);
		await page.screenshot({ path: join(EVIDENCE, "08-paused-en.png") });
		await switchOf(page, ruleA.id).click();
		await page.waitForFunction((id) => document.querySelector(`[role="row"][data-rule-id="${id}"]`)?.getAttribute("data-enabled") === "true", ruleA.id);
		check("the switch turns it back on", (await switchOf(page, ruleA.id).getAttribute("aria-checked")) === "true" && (await pollRules(() => readRules()[0].enabled !== false)));

		// 8. The page's card saves a change; the title is renamed.
		await page.locator(ROW(ruleA.id)).click();
		await page.waitForSelector(DETAIL(ruleA.id));
		const save = page.locator(`${DETAIL(ruleA.id)} [data-action="automation-update"]`);
		check("Save waits for a change", await save.isDisabled());
		const task = page.locator(`${DETAIL(ruleA.id)} [data-testid="automation-new-task"]`);
		check("the card shows the rule's instruction", (await task.inputValue()).includes(SUMMARY), await task.inputValue());
		await task.fill("Summarize this document in one line");
		check("typing enables Save", await save.isEnabled());
		await save.click();
		await page.waitForFunction(() => document.querySelector("output.toast")?.textContent?.includes("Changes saved") === true);
		check("Save writes the change to the rules file and says so", JSON.stringify(readRules()[0]).includes("Summarize this document in one line") && !JSON.stringify(readRules()[0]).includes(SUMMARY), JSON.stringify(readRules()[0]));
		check("the page stays open after saving", (await page.locator(DETAIL(ruleA.id)).count()) === 1);
		await page.locator(`${DETAIL(ruleA.id)} [data-action="automation-rename"]`).click();
		await page.locator('[data-testid="automation-title-input"]').fill("PDF digest");
		await page.keyboard.press("Enter");
		await page.waitForFunction(() => document.querySelector("[data-crumb-current]")?.textContent === "PDF digest");
		await backToList(page);
		check("a renamed rule shows its new name in the list", (await text(page, ROW(ruleA.id))).includes("PDF digest") && !(await text(page, ROW(ruleA.id))).includes(ruleA.id), await text(page, ROW(ruleA.id)));
		await page.locator(ROW(ruleA.id)).click();
		await page.waitForSelector(DETAIL(ruleA.id));
		await page.locator(`${DETAIL(ruleA.id)} [data-action="automation-rename"]`).click();
		await page.locator('[data-testid="automation-title-input"]').fill("");
		await page.keyboard.press("Enter");
		await page.waitForFunction((id) => document.querySelector("[data-crumb-current]")?.textContent === id, ruleA.id);
		await backToList(page);
		check("an empty name goes back to the rule's own name", (await text(page, ROW(ruleA.id))).includes(ruleA.id));
		writeRules([ruleA, ruleB, ruleC]);
		await sleep(1200);

		// 9. Delete from the list and undo.
		const original = readRules();
		await page.locator(ROW(ruleB.id)).click({ button: "right" });
		await page.waitForSelector('[role="menu"]');
		await page.keyboard.press("Escape");
		await page.keyboard.press("Delete");
		await page.waitForSelector('[role="alertdialog"]');
		const confirm = await text(page, '[role="alertdialog"]');
		// Words from the dictionary: rules became automations on screen.
		check("delete asks first and says the folder and files stay", confirm.includes(en.automations.confirm.title.replace("{{title}}", ruleB.id)) && confirm.includes(en.automations.confirm.message), confirm);
		await sleep(350);
		await page.screenshot({ path: join(EVIDENCE, "09-confirm-en.png") });
		await page.keyboard.press("Escape");
		check("Esc cancels and the rule stays", (await page.locator('[role="alertdialog"]').count()) === 0 && (await rowIds(page)).includes(ruleB.id) && readRules().length === 3);
		await page.keyboard.press("Delete");
		await page.waitForSelector('[role="alertdialog"]');
		await page.locator('[role="alertdialog"] button', { hasText: /^Delete$/ }).click();
		await page.waitForFunction((id) => document.querySelector(`[role="row"][data-rule-id="${id}"]`) === null, ruleB.id);
		check("confirming removes the row", JSON.stringify(await rowIds(page)) === JSON.stringify([ruleA.id, ruleC.id]));
		check("the rules file lost only that rule, the others byte-for-byte", JSON.stringify(readRules()) === JSON.stringify([original[0], original[2]]));
		// The row leaves as soon as the rules file changes; the next rule is selected once the removal has returned
		// (useAutomationsShell.confirmDelete), a moment later where the CLI is slower (Windows).
		await page.waitForSelector(`${ROW(ruleC.id)}[aria-selected="true"]`, { timeout: 10_000 }).catch(() => undefined);
		check("the next rule is selected", (await page.locator(`${ROW(ruleC.id)}[aria-selected="true"]`).count()) === 1);
		const deletedToast = en.automations.toast.deleted.replace("{{title}}", ruleB.id);
		await page.waitForFunction((words) => document.querySelector("output.toast")?.textContent?.includes(words) === true && document.querySelector("output.toast button") !== null, deletedToast, { timeout: 15_000 });
		const toast = await toastText(page);
		check("a toast offers Undo", toast.includes(deletedToast) && toast.includes(en.automations.toast.undo), toast);
		await sleep(250);
		await page.screenshot({ path: join(EVIDENCE, "10-deleted-toast-en.png") });
		await page.locator("output.toast button", { hasText: "Undo" }).click();
		await page.waitForSelector(ROW(ruleB.id));
		check("Undo puts the rule back in its place", JSON.stringify(await rowIds(page)) === JSON.stringify([ruleA.id, ruleB.id, ruleC.id]), JSON.stringify(await rowIds(page)));
		check("the rules file is as it was", JSON.stringify(readRules()) === JSON.stringify(original));
		check("the restored rule is selected", (await page.locator(`${ROW(ruleB.id)}[aria-selected="true"]`).count()) === 1);

		// 10. Create from a recommendation, delete from the rule's own page.
		const recs = await page.locator("[data-quiet-recommendations] [data-template]").count();
		check("the quiet recommendations are offered under the rules", recs > 0, String(recs));
		// The recommendations mix right-click actions (summary, translate: they add to the right-click menu, #591) with folder
		// rules (RECOMMENDATIONS in AutomationsView.tsx); this step adds a folder rule.
		await page.locator('[data-quiet-recommendations] [data-template]:not([data-template="summary"]):not([data-template="translate"]) [data-action="automation-template-add"]:not([disabled])').first().click();
		await page.waitForFunction(() => document.querySelectorAll('[role="row"][data-rule-id]').length === 4, null, { timeout: 30_000 });
		const created = (await rowIds(page)).find((id) => ![ruleA.id, ruleB.id, ruleC.id].includes(id));
		check("Add writes a new rule to the rules file and lists it", created !== undefined && readRules().length === 4 && readRules().some((rule) => rule.id === created), JSON.stringify(await rowIds(page)));
		check("the toast says the automation was created", (await toastText(page)).includes(en.automations.toast.created) || (await toastText(page)).includes(en.automations.toast.creating), await toastText(page));
		await page.locator(ROW(created)).click();
		await page.waitForSelector(DETAIL(created));
		await page.screenshot({ path: join(EVIDENCE, "11-created-en.png") });
		await page.locator(`${DETAIL(created)} [data-action="automation-delete"]`).click();
		await page.waitForSelector('[role="alertdialog"]');
		await page.keyboard.press("Escape");
		check("Delete automation on a rule's page asks first, and Esc keeps it", (await page.locator(DETAIL(created)).count()) === 1 && readRules().length === 4);
		await page.locator(`${DETAIL(created)} [data-action="automation-delete"]`).click();
		await page.waitForSelector('[role="alertdialog"]');
		await page.locator('[role="alertdialog"] button', { hasText: /^Delete$/ }).click();
		await page.waitForFunction(() => document.querySelectorAll('[role="row"][data-rule-id]').length === 3, null, { timeout: 30_000 });
		check("confirming leaves for the list and removes only that rule", JSON.stringify(await rowIds(page)) === JSON.stringify([ruleA.id, ruleB.id, ruleC.id]) && JSON.stringify(readRules()) === JSON.stringify(original));

		// 11. The folder inspector: the QA root in the sidebar turns the focused tab into the folder the lane watches.
		await sidebarItem(page, "QA").click();
		await page.waitForSelector(`[data-path="${cssAttr(DOWNLOADS)}"]`);
		await page.locator(`[data-path="${cssAttr(DOWNLOADS)}"]`).click();
		await page.waitForSelector(`${INSPECTOR} .automation-section`);
		inspector = await text(page, INSPECTOR);
		check("a watched folder's inspector lists the two rules that watch it", inspector.includes(en.automations.inspector.folderSection) && inspector.includes(ruleA.id) && inspector.includes(ruleC.id) && !inspector.includes(ruleB.id), inspector);
		check("each rule row says when it last ran", inspector.includes("Ran 3 minutes ago") || /Ran .* ago · succeeded/.test(inspector), inspector);
		await page.locator(`[data-path="${cssAttr(NOTES)}"]`).click();
		inspector = await text(page, INSPECTOR);
		check("a folder watched in a group lists that rule, and others stay clean", inspector.includes(ruleB.id) && !inspector.includes(ruleA.id));
		await page.locator(`[data-path="${cssAttr(DOWNLOADS)}"]`).click();
		await page.screenshot({ path: join(EVIDENCE, "12-folder-inspector-en.png") });
		await page.locator(`${INSPECTOR} .rule-row`, { hasText: ruleC.id }).click({ button: "right" });
		await page.waitForSelector('[role="menu"]');
		const folderMenu = await menuLabels(page);
		check("a folder's rule row menu adds Show in Automations", folderMenu.some((label) => label === en.automations.menu.reveal), JSON.stringify(folderMenu));
		await page.locator('[role="menu"] [role="menuitem"]', { hasText: en.automations.menu.reveal }).click();
		await page.waitForSelector(`${ROW(ruleC.id)}[aria-selected="true"]`);
		check("Show in Automations selects that rule in the list", true);
		await sidebarItem(page, "QA").click();
		await page.waitForSelector(`[data-path="${cssAttr(DOWNLOADS)}"]`);
		await page.locator(`[data-path="${cssAttr(DOWNLOADS)}"]`).click();
		await page.waitForSelector(`${INSPECTOR} .automation-section`);
		await page.locator(`${INSPECTOR} .rule-row`, { hasText: ruleA.id }).locator(`button[aria-label="${en.automations.inspector.more}"]`).click();
		await page.locator('[role="menu"] [role="menuitem"]', { hasText: /^Edit$/ }).click();
		await page.waitForSelector(DETAIL(ruleA.id));
		check("a folder rule row's Edit opens that rule's own page", true);
		await page.screenshot({ path: join(EVIDENCE, "13-edit-from-folder-en.png") });

		// 11b. Inside the watched folder with nothing selected, the panel is about the folder, not empty.
		await sidebarItem(page, "QA").click();
		await page.waitForSelector(`[data-path="${cssAttr(DOWNLOADS)}"]`);
		await page.locator(`[data-path="${cssAttr(DOWNLOADS)}"]`).dblclick();
		await page.waitForSelector(`[data-path="${cssAttr(join(DOWNLOADS, "report.pdf"))}"]`);
		check("entering a folder leaves nothing selected", (await page.locator('[role="row"][aria-selected="true"], [data-path][aria-selected="true"]').count()) === 0);
		await page.waitForSelector(`${INSPECTOR} .automation-section`);
		inspector = await text(page, INSPECTOR);
		check("with nothing selected a watched folder shows its rules", inspector.includes(ruleA.id) && inspector.includes(ruleC.id) && !inspector.includes(ruleB.id), inspector);
		check("the folder in view has no Trash chip and no made-up size or date", (await page.locator(`${INSPECTOR} button`, { hasText: /^Trash$/ }).count()) === 0 && !/1970|Jan 1,/.test(inspector) && /Folder/.test(inspector), inspector);
		await sleep(350);
		await page.screenshot({ path: join(EVIDENCE, "14-folder-no-selection-en.png") });
		await sidebarItem(page, "Documents").click();
		await page.waitForSelector(`[data-path]`, { timeout: 15_000 }).catch(() => undefined);
		await sleep(500);
		check("a folder nothing watches keeps the empty panel", (await page.locator(`${INSPECTOR} .automation-section`).count()) === 0, await text(page, INSPECTOR));

		// 12. A change behind the app's back, then a file the librarian refuses.
		await openAutomations(page);
		const ruleD = { id: "agent-made", paths: [PROJECTS], events: ["create"], include: ["**/*.docx"], run: ["autorag", "refresh"] };
		writeRules([ruleA, ruleB, ruleC, ruleD]);
		await page.waitForSelector(ROW(ruleD.id), { timeout: 20_000 });
		check("a rule added outside the app appears without a click", (await text(page, ROW(ruleD.id))).includes("Word files are created in Projects"), await text(page, ROW(ruleD.id)));
		check("the list follows", (await rowIds(page)).length === 4, JSON.stringify(await rowIds(page)));

		// 12b. A rule that runs an AI agent (librarian af6e5de): the real CLI parses it, the app shows its instruction and access.
		const ruleE = { id: "agent-triage", paths: [NOTES], events: ["create"], include: ["**/*.pdf"], agent: { profile: "file-organizer", task: "Move each new PDF into a folder named for its year" } };
		writeRules([ruleA, ruleB, ruleC, ruleD, ruleE]);
		await page.waitForSelector(ROW(ruleE.id), { timeout: 20_000 });
		await page.locator(ROW(ruleE.id)).click();
		await page.waitForSelector(DETAIL(ruleE.id));
		const agentCard = page.locator(`${DETAIL(ruleE.id)} [data-testid="automation-new"]`);
		check("an AI rule's page shows what was asked and that it may change files", (await agentCard.locator('[data-testid="automation-new-task"]').inputValue()).includes("Move each new PDF into a folder named for its year") && (await agentCard.innerText()).includes(en.automations.create.mode.write), await agentCard.innerText());
		await sleep(350);
		await page.screenshot({ path: join(EVIDENCE, "15-agent-rule-en.png") });
		await backToList(page);
		await page.locator(ROW(ruleE.id)).click({ button: "right" });
		await page.waitForSelector('[role="menu"]');
		await page.keyboard.press("Escape");
		await page.keyboard.press(" ");
		await page.waitForSelector('[role="dialog"]');
		const agentQl = await text(page, '[role="dialog"]');
		check("Quick Look shows the whole instruction", agentQl.includes("Move each new PDF into a folder named for its year"), agentQl);
		await page.keyboard.press("Escape");
		writeRules([ruleA, ruleB, ruleC, ruleD]);
		await page.waitForSelector(`${ROW(ruleA.id)}`, { timeout: 20_000 });
		await page.waitForFunction((id) => document.querySelector(`[role="row"][data-rule-id="${id}"]`) === null, ruleE.id, { timeout: 20_000 });
		writeFileSync(RULES, `${JSON.stringify({ automations: [{ ...ruleA, note: "not a librarian field" }] }, null, 2)}\n`);
		await page.waitForSelector(`text=${en.automations.errors.config}`, { timeout: 20_000 });
		const broken = await text(page, "[data-rules-body]");
		check("an unreadable rules file shows why, not an empty list", broken.includes("Unknown field") && !broken.includes(en.automations.recs.hero), broken);
		await page.screenshot({ path: join(EVIDENCE, "16-config-error-en.png") });
		writeRules([ruleA, ruleB, ruleC]);
		await page.waitForSelector(ROW(ruleB.id), { timeout: 20_000 });
		check("fixing the file brings the list back", JSON.stringify(await rowIds(page)) === JSON.stringify([ruleA.id, ruleB.id, ruleC.id]));
		writeFileSync(RULES, `${JSON.stringify({ automations: [] }, null, 2)}\n`);
		await page.waitForSelector("[data-automation-hero]", { timeout: 20_000 });
		const empty = await text(page, "[data-rules-body]");
		check("an empty rules file shows the first screen: what automations are for, recommendations, and Make one in chat", empty.includes(en.automations.recs.hero) && (await page.locator("[data-automation-recommendations] [data-template]").count()) > 0 && (await page.locator('[data-action="automation-talk"]').count()) === 1 && (await page.locator('[role="row"][data-rule-id]').count()) === 0, empty);
		await page.screenshot({ path: join(EVIDENCE, "17-empty-en.png") });
		await page.locator('[data-action="automation-talk"]').click();
		await page.waitForSelector("[data-automation-starter]");
		check("Make one in chat starts a rule in the chat column", (await text(page, "[data-automation-starter]")).includes(en.automations.starter.reply));
		await page.locator('[data-automation-starter] [data-action="automation-request-cancel"]').click();
		writeRules([ruleA, ruleB, ruleC]);
		await page.waitForSelector(ROW(ruleA.id), { timeout: 20_000 });

		// Dark appearance keeps the same structure.
		await app.evaluate(({ nativeTheme }) => {
			nativeTheme.themeSource = "dark";
		});
		await sleep(600);
		await page.locator(ROW(ruleC.id)).click();
		await page.waitForSelector(DETAIL(ruleC.id));
		await page.screenshot({ path: join(EVIDENCE, "18-dark-en.png") });
		await app.evaluate(({ nativeTheme }) => {
			nativeTheme.themeSource = "light";
		});
	} finally {
		await app.close().catch(() => undefined);
	}
}

/** Korean carries the real checks; Japanese and Chinese prove the layout and that no key shows through. Words come from the dictionaries. */
async function otherLanguage(language, name) {
	const locale = LOCALES[language];
	const expectations = [locale.automations.mine, locale.automations.create.headButton, locale.automations.all.open, locale.aiSearch.segment.automations];
	const { app, page } = await launch(language, name);
	try {
		await openAutomations(page, locale.places.aiSearch);
		const body = await text(page, "body");
		check(`${language}: no untranslated key shows`, !/automations\.[a-z]+\./.test(body), body.slice(0, 200));
		check(`${language}: the tab and rows read in ${language}`, expectations.every((word) => body.includes(word)), expectations.filter((word) => !body.includes(word)).join(", "));
		check(`${language}: Favorites lead with ${locale.places.aiSearch} and have no Automations row`, (await page.locator(".side-group").first().locator(".sidebar__item-label").first().innerText()) === locale.places.aiSearch);
		await page.locator(ROW(ruleC.id)).click();
		await page.waitForSelector(DETAIL(ruleC.id));
		const detail = await text(page, DETAIL(ruleC.id));
		check(`${language}: a rule's page reads in ${language}`, [locale.automations.detail.settings, locale.automations.detail.history, locale.automations.detail.delete].every((word) => detail.includes(word)), detail);
		await page.screenshot({ path: join(EVIDENCE, `19-detail-${language}.png`) });
		await backToList(page);
		await page.screenshot({ path: join(EVIDENCE, `20-list-${language}.png`) });
		await page.locator("[data-rules-body]").click({ button: "right", position: { x: 40, y: 500 } });
		await page.waitForSelector('[role="menu"]');
		await page.locator('[role="menu"] [role="menuitem"]').click();
		await page.waitForSelector(COMPOSER);
		const draft = await page.locator(COMPOSER).inputValue();
		check(`${language}: the creation draft is written in ${language}, ends where the person types, and is not sent`, draft === locale.automations.prompt.add && draft.endsWith(": ") && (await page.locator(`${AI_PANEL} .user-msg`).count()) === 0, JSON.stringify(draft));
		await page.screenshot({ path: join(EVIDENCE, `21-draft-${language}.png`) });
	} finally {
		await app.close().catch(() => undefined);
	}
}

try {
	await english();
	writeRules([ruleA, ruleB, ruleC]);
	runLog(ruleA.id, { startedAt: ago(3), exitCode: 0 });
	await otherLanguage("ko", "ko");
	await otherLanguage("ja", "ja");
	await otherLanguage("zh", "zh");
} catch (error) {
	check("run completed", false, String(error).slice(0, 600));
} finally {
	// The window turns the background service on at launch. A VM is thrown away afterwards, but on a real machine (the
	// Windows runner) the login task would outlive the lane and start a daemon on this run's deleted home.
	try {
		execFileSync("node", [join(ROOT, "node_modules", "@autorag", "librarian", "dist", "cli", "index.js"), "automate", "uninstall", "--json"], {
			env: { ...process.env, AUTORAG_HOME: HOME, AUTORAG_CONFIG: CONFIG },
			stdio: "ignore",
			timeout: 60_000,
			windowsHide: true,
		});
	} catch (error) {
		console.log(`cleanup: automate uninstall failed (${String(error).slice(0, 200)})`);
	}
	rmRetry(WORK);
}

if (failures.length > 0) {
	console.log(`\n${failures.length} check(s) failed`);
	process.exit(1);
}
console.log("\nall checks passed");
