/**
 * Manual QA — Settings takes over the window, in the real built app (live e2e).
 *
 * Real Playwright input against the built Electron app, with a loopback OpenAI-compatible model so the
 * Settings assistant in the right sidebar can answer a real chat turn:
 *   1. Before: the Finder shows its tab strip and toolbar (view / sort / group) and its own left sidebar.
 *   2. Opening Settings (sidebar gear, ⌘,): the left column becomes Settings' own sidebar (a head with the
 *      hide-sidebar toggle, the search, the pages, and Back as its footer); the tab strip and the toolbar are
 *      gone; the page content starts right under the window's top edge; the Finder sidebar is not on screen.
 *   3. The right sidebar stays: on the one page with an assistant (우클릭 메뉴) it hosts it, and a chat turn
 *      streams a reply there.
 *   4. The right sidebar's hide button works, and Settings' own button brings it back.
 *   5. Back returns to the Finder, on the folder and tab that were focused before; the Settings tab is gone
 *      and the Finder chrome is back.
 *   6. A hidden Finder sidebar stays hidden after Settings; Settings' own sidebar follows it and its head offers a show button.
 *   7. Korean copy; the sidebar width follows the Finder sidebar's width.
 *
 * Run `bun run build` first, then (VM, no focus steal):
 *   bun run qa script --vm --skip-build scripts/manual-qa/run-qa-settings-takeover.mjs
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { chord, rmRetry, writeMinsyncStub } from "./platform.mjs";
import { pickSelect, selectField } from "./settings-select.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/settings-takeover");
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

const WORK = mkdtempSync(join(tmpdir(), "dazzi-qa-takeover-"));
const HOME_DIR = join(WORK, "home");
const AUTORAG_HOME = join(WORK, "autorag-home");
const AGENT_DIR = join(WORK, "pi-agent");
const CONFIG = join(WORK, "config.json");
const USER_DATA = join(WORK, "user-data");
for (const folder of ["Desktop", "Documents", "Downloads", "Music", "Movies", "Pictures", ".Trash"]) mkdirSync(join(HOME_DIR, folder), { recursive: true });
mkdirSync(join(WORK, "workspace"), { recursive: true });
mkdirSync(AGENT_DIR, { recursive: true });
writeMinsyncStub(join(AUTORAG_HOME, "bin"));

const REPLY = "사이드바는 설정에서 바꿀 수 있어요.";
const frame = (delta, finish) => `data: ${JSON.stringify({ id: "chatcmpl-qa", object: "chat.completion.chunk", created: 0, model: "qa-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const server = createServer((req, res) => {
	req.resume();
	req.on("end", () => {
		if (new URL(req.url ?? "/", "http://127.0.0.1").pathname !== "/v1/chat/completions") {
			res.writeHead(404).end();
			return;
		}
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
		res.write(frame({ role: "assistant", content: REPLY }, null));
		res.write(frame({}, "stop"));
		res.write(`data: ${JSON.stringify({ id: "chatcmpl-qa", object: "chat.completion.chunk", created: 0, model: "qa-model", choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
		res.end("data: [DONE]\n\n");
	});
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const MODEL_URL = `http://127.0.0.1:${server.address().port}`;
writeFileSync(
	CONFIG,
	`${JSON.stringify(
		{
			searchPaths: [join(HOME_DIR, "Documents")],
			workspacePath: join(WORK, "workspace"),
			memoryPath: join(WORK, "memory.json"),
			minSync: { enabled: true, autoInstall: false, embedder: { id: "native:Qwen/Qwen3-Embedding-0.6B", dimension: 1024 } },
			jikji: false,
			webSearch: { enabled: false },
			queryDecomposition: false,
			model: { provider: "qa", id: "qa-model", name: "QA", baseUrl: `${MODEL_URL}/v1`, api: "openai-completions", apiKeyEnv: "QA_API_KEY", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096 },
		},
		null,
		2,
	)}\n`,
);

let app;
let swept = false;
const sweep = () => {
	if (swept) return;
	swept = true;
	app?.close().catch(() => undefined);
	server.close();
	try {
		rmRetry(WORK);
	} catch {
		rmSync(WORK, { recursive: true, force: true });
	}
};
process.on("exit", sweep);

const env = {
	HOME: HOME_DIR,
	AUTORAG_HOME,
	AUTORAG_CONFIG: CONFIG,
	PI_CODING_AGENT_DIR: AGENT_DIR,
	AUTORAG_SKIP_DUPEY_CHECK: "1",
	ELECTRON_RENDERER_URL: "",
	QA_API_KEY: "qa-key",
	PATH: `${join(AUTORAG_HOME, "bin")}${delimiter}${process.env.PATH ?? ""}`,
};

try {
	app = await launchFinder({ userDataDir: USER_DATA, env, language: "en" });
	const page = await finderWindow(app, 30_000);
	page.setDefaultTimeout(20_000);
	page.on("pageerror", (error) => log(`[pageerror] ${String(error).slice(0, 200)}`));
	const shot = async (name) => {
		await page.waitForTimeout(350);
		await page.screenshot({ path: join(EVIDENCE, `${name}.png`) });
		log(`screenshot: ${name}.png`);
	};
	/**
	 * An element counts as on screen when something of it is hit-testable at its centre: display:none, a zero-width
	 * column that clips it, or another surface over it all read as not shown.
	 */
	const ON_SCREEN = `(el) => {
		const r = el.getBoundingClientRect();
		if (r.width <= 0 || r.height <= 0) return false;
		const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
		const y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
		const hit = document.elementFromPoint(x, y);
		return hit !== null && el.contains(hit);
	}`;
	const shown = (selector) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].some(${ON_SCREEN})`);
	const box = (selector) =>
		page.evaluate(`(() => {
			const visible = ${ON_SCREEN};
			const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(visible);
			if (el === undefined) return null;
			const { x, y, width, height, right, bottom } = el.getBoundingClientRect();
			return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height), right: Math.round(right), bottom: Math.round(bottom) };
		})()`);

	await page.locator(".sidebar .sidebar__item-label", { hasText: "Documents" }).waitFor({ timeout: 30_000 });
	await page.locator(".sidebar .sidebar__item-label", { hasText: "Documents" }).click();
	await page.waitForTimeout(400);
	const tabsBefore = await page.locator(".tabs [role=tab], .tabs > div > div").count();
	const titleBefore = await page.locator(".toolbar-title").innerText();
	const sidebarBefore = await box("aside.sidebar");

	// 1. The Finder chrome before Settings.
	check("Finder shows its tab strip", await shown(".tabs"));
	check("Finder shows its toolbar with the view / sort / group controls", (await shown(".toolbar")) && (await shown('[aria-label="View"]')) && (await shown('button[aria-label="Sort"]')));
	check("Finder shows its own left sidebar", await shown("aside.sidebar"));
	await shot("01-finder-before");
	const TYPE = `(sel) => { const el = document.querySelector(sel); if (!el) return null; const c = getComputedStyle(el); return { fontSize: c.fontSize, lineHeight: c.lineHeight, fontWeight: c.fontWeight, height: Math.round(el.getBoundingClientRect().height), letterSpacing: c.letterSpacing, paddingLeft: c.paddingLeft, radius: c.borderTopLeftRadius }; }`;
	const finderRow = await page.evaluate(`(${TYPE})(".sidebar .sidebar__item")`);
	const finderLabel = await page.evaluate(`(${TYPE})(".sidebar .side-label")`);
	const finderGap = await page.evaluate(() => { const rows = [...document.querySelectorAll(".sidebar .side-group")[0].querySelectorAll(".sidebar__item")].map((el) => el.getBoundingClientRect()); return Math.round(rows[1].top - rows[0].bottom); });
	const emptyInspector = await page.evaluate(() => { const half = document.querySelector(".inspector-column .inspector-half"); return half === null ? null : { logo: [...half.querySelectorAll("img")].filter((img) => img.getClientRects().length > 0).length, text: (half.textContent ?? "").trim() }; });
	check("right sidebar with nothing to show is the Dazzi logo alone: no caption", emptyInspector !== null && emptyInspector.logo === 1 && emptyInspector.text === "", JSON.stringify(emptyInspector));

	// 2. Open Settings with the sidebar gear.
	await page.locator(".sidebar__item--settings").click();
	await page.waitForSelector(".settings-view");
	await page.waitForTimeout(400);
	check("the tab strip is gone", !(await shown(".tabs")));
	check("the toolbar (and with it view / sort / group) is gone", !(await shown(".toolbar")) && !(await shown('[aria-label="View"]')) && !(await shown('button[aria-label="Sort"]')));
	check("the Finder sidebar is not on screen", !(await shown("aside.sidebar")));
	const nav = await box("aside.settings-sidebar");
	check("Settings' own sidebar fills the left column, flush at the window's left edge", nav !== null && nav.x === 0 && nav.y === 0 && sidebarBefore !== null && nav.width === sidebarBefore.width && nav.bottom === (await page.evaluate(() => innerHeight)), JSON.stringify({ nav, sidebarBefore }));
	const search = await box("aside.settings-sidebar label.side-search");
	const head = await box("aside.settings-sidebar .settings-sidebar-head");
	const finderSearchClass = await page.evaluate(() => document.querySelector("aside.settings-sidebar label.side-search")?.className.replace(/\bsettings-search\b/, "").trim());
	const back = await box("aside.settings-sidebar .settings-sidebar-back");
	const foot = await box("aside.settings-sidebar .settings-sidebar-foot");
	// The head carries no title and no back button: only the hide-sidebar toggle, at its right end (Figma 403:8201).
	const headButtons = await page.locator(".settings-sidebar-head button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
	check("no title or back button at the sidebar's top-left: the head holds only the hide-sidebar toggle at its right", (await page.locator(".settings-sidebar-title").count()) === 0 && JSON.stringify(headButtons) === JSON.stringify(["Hide sidebar"]) && (await page.locator(".settings-sidebar-head :text('Settings')").count()) === 0 && head !== null && (await box(".settings-sidebar-head button")).x > head.x + head.width / 2, JSON.stringify({ headButtons, head }));
	check("Back is the sidebar's footer: pinned to the bottom edge under a rule, 'Back to app' with a chevron", back !== null && foot !== null && foot.bottom === nav?.bottom && foot.height === 49 && back.x >= foot.x && back.bottom <= foot.bottom && (await page.locator("aside.settings-sidebar .settings-sidebar-foot .settings-sidebar-back").innerText()).trim() === "Back to app", JSON.stringify({ back, foot, nav }));
	check("the search is one row directly under the head, where the Finder sidebar's search is", search !== null && head !== null && search.y >= head.bottom && search.y - head.bottom < 12 && search.height === 30, JSON.stringify({ head, search }));
	check("the search carries the Finder sidebar's design classes", /rounded-8/.test(finderSearchClass ?? "") && /bg-hover/.test(finderSearchClass ?? "") && /h-30/.test(finderSearchClass ?? ""), finderSearchClass);
	const content = await box("main.settings-content");
	check("the settings content starts right at the window's top, beside the sidebar", content !== null && content.y === 0 && content.x >= (nav?.right ?? 0), JSON.stringify(content));
	const heading = await box(".settings-content .linear-title");
	check("the first page heading is near the top (no tab-strip + toolbar rows above it)", heading !== null && heading.y < 90, JSON.stringify(heading));
	const inspector = await box(".inspector-column");
	check("the right sidebar is kept, flush with the window's right edge", inspector !== null && inspector.right === (await page.evaluate(() => innerWidth)), JSON.stringify(inspector));
	check("only one Settings tab exists and it is the focused one", (await page.locator(".tabs", { hasText: "Settings" }).count()) <= 1);
	await shot("02-settings-general");
	const settingsRow = await page.evaluate(`(${TYPE})("aside.settings-sidebar .settings-nav-item:not(.settings-sidebar-back)")`);
	const settingsLabel = await page.evaluate(`(${TYPE})("aside.settings-sidebar .settings-sidebar-group-title")`);
	const settingsGap = await page.evaluate(() => { const rows = [...document.querySelectorAll("aside.settings-sidebar .settings-nav-group")[1].querySelectorAll(".settings-nav-item")].map((el) => el.getBoundingClientRect()); return Math.round(rows[1].top - rows[0].bottom); });
	check("settings rows use the Finder sidebar's font size, line height, weight, height, padding, radius and row gap", JSON.stringify({ ...settingsRow }) === JSON.stringify({ ...finderRow }) && settingsGap === finderGap, JSON.stringify({ finderRow, settingsRow, finderGap, settingsGap }));
	// Figma 403:8201 gave Settings' group titles their own spec: the Finder label's 11px size, but medium weight, a 14px line and no tracking.
	check("settings group labels use the Finder sidebar's label size, in Figma 403:8201's medium weight, 14px line, no tracking", settingsLabel.fontSize === finderLabel.fontSize && settingsLabel.fontWeight === "500" && settingsLabel.letterSpacing === "normal" && settingsLabel.lineHeight === "14px" && settingsLabel.paddingLeft === finderLabel.paddingLeft, JSON.stringify({ finderLabel, settingsLabel }));
	const headBg = await page.evaluate(() => { const col = document.querySelector(".inspector-column"); return col === null ? null : getComputedStyle(col).backgroundColor; });
	const generalPanel = page.locator('[data-testid="app-customizer-panel"][data-surface="general"]:not([hidden])');
	await generalPanel.waitFor();
	check("General docks the Settings AI assistant in the right sidebar", await generalPanel.isVisible());

	// The window's focus-search shortcut (⌘F) goes to Settings' own search box: the Finder's is hidden.
	await page.locator(".settings-content").click({ position: { x: 5, y: 300 } });
	await page.keyboard.press(chord("f"));
	await page.waitForTimeout(150);
	check("⌘F focuses Settings' search box while Settings is open", await page.evaluate(() => document.activeElement === document.querySelector(".settings-search input")));

	// 3. The one page with an assistant, Context Menu: it fills the right sidebar and chats.
	await page.locator(".settings-nav-item", { hasText: "Context Menu" }).click();
	const panel = page.locator('[data-testid="app-customizer-panel"][data-surface="contextMenu"]');
	await panel.waitFor();
	const panelBox = await panel.boundingBox();
	check("on the Context Menu page the assistant is in the right sidebar, outside the page", panelBox !== null && Math.round(panelBox.x) >= (await box("main.settings-content")).right && (await panel.evaluate((el) => el.closest(".settings-view") === null)), JSON.stringify(panelBox));
	await panel.locator('textarea[data-testid="app-customizer-input"]').click();
	await page.keyboard.type("how do I change the context menu?");
	await page.keyboard.press("Enter");
	await panel.locator(".customizer-turn__reply", { hasText: REPLY }).waitFor({ timeout: 20_000 });
	check("a chat turn answers in the right sidebar", true);
	await shot("03-assistant-chat");

	const colours = await page.evaluate(() => { const col = document.querySelector(".inspector-column"); const panel = document.querySelector('[data-testid="app-customizer-panel"]:not([hidden])'); const head = document.querySelector(".inspector-head"); const bg = (el) => { for (let n = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (c !== "rgba(0, 0, 0, 0)") return c; } return null; }; return { head: bg(head), panel: bg(panel), col: bg(col) }; });
	// The right column is drawn like the file inspector (f960d936): its top band is the window colour of the toolbar row,
	// the chat under it the column's one grey (--bg-subtle).
	const tokens = await page.evaluate(() => {
		const resolve = (name) => {
			const probe = document.body.appendChild(Object.assign(document.createElement("div"), { style: `position:fixed;visibility:hidden;background:var(${name})` }));
			const colour = getComputedStyle(probe).backgroundColor;
			probe.remove();
			return colour;
		};
		return { window: resolve("--bg-window"), subtle: resolve("--bg-subtle") };
	});
	check("the right sidebar is drawn like the file inspector: a window-coloured top band over the grey chat", colours.head === tokens.window && colours.panel === tokens.subtle, JSON.stringify({ colours, tokens }));
	// 4. Hide / show the right sidebar.
	const hideBox = await box('.inspector-head button[aria-label="Hide inspector"]');
	await page.locator('.inspector-head button[aria-label="Hide inspector"]').click();
	await page.waitForTimeout(400);
	check("hiding the right sidebar leaves Settings' own show button", (await shown('.settings-main-head button[aria-label="Show inspector"]')) && !(await shown(".inspector-column")));
	const showBox = await box('.settings-main-head button[aria-label="Show inspector"]');
	const windowWidth = await page.evaluate(() => innerWidth);
	// Windows and Linux draw minimize / maximize / close over the top-right corner; the page leaves them this gutter.
	// The variable is a calc() over env(titlebar-area-*): resolve it through an element's width, not its text.
	const gutter = await page.evaluate(() => {
		const probe = document.body.appendChild(Object.assign(document.createElement("div"), { style: "position:fixed;visibility:hidden;width:var(--window-controls-gutter)" }));
		const width = probe.getBoundingClientRect().width;
		probe.remove();
		return width;
	});
	check(
		"the show button keeps the Finder toolbar's margins: centred in a toolbar-high row, 12px from the right edge (beside the window controls), level with the hide button",
		showBox !== null && hideBox !== null && showBox.y + showBox.height / 2 === 26 && windowWidth - showBox.right === 12 + gutter && showBox.y === hideBox.y && showBox.height === hideBox.height,
		JSON.stringify({ showBox, hideBox, windowWidth, gutter }),
	);
	await shot("04-right-sidebar-hidden");
	await page.locator('.settings-main-head button[aria-label="Show inspector"]').click();
	await page.waitForTimeout(400);
	check("the show button brings the right sidebar (and the assistant) back, then disappears", (await shown(".inspector-column")) && !(await shown('.settings-main-head button[aria-label="Show inspector"]')) && (await panel.isVisible()));

	// 5. Back.
	await page.locator(".settings-sidebar-back").click();
	await page.waitForSelector("aside.sidebar", { state: "visible" });
	await page.waitForTimeout(400);
	check("Back restores the tab strip, toolbar and Finder sidebar", (await shown(".tabs")) && (await shown(".toolbar")) && (await shown("aside.sidebar")) && !(await shown(".settings-view")));
	check("Back returns to the folder that was focused before", (await page.locator(".toolbar-title").innerText()) === titleBefore, `${titleBefore} -> ${await page.locator(".toolbar-title").innerText()}`);
	check("the Settings tab did not stay behind", (await page.locator(".tabs [role=tab], .tabs > div > div").count()) === tabsBefore, `${tabsBefore} -> ${await page.locator(".tabs [role=tab], .tabs > div > div").count()}`);
	await shot("05-back-in-finder");

	// ⌘, reopens Settings.
	await page.keyboard.press(chord(","));
	await page.waitForSelector(".settings-view");
	check("the Settings shortcut opens Settings again", !(await shown(".toolbar")) && (await shown("aside.settings-sidebar")));
	await page.locator(".settings-sidebar-back").click();
	await page.waitForSelector("aside.sidebar", { state: "visible" });

	// The Finder chrome stays mounted under Settings: an AI Agent tab's composer draft survives a round trip.
	await page.locator('.sidebar__item:has-text("AI Agent")').first().click();
	const composer = page.locator('section[aria-label="AI Agent"]:not([aria-hidden="true"]) textarea[aria-label="Ask AI"]');
	await composer.fill("draft kept while Settings is open");
	await page.locator(".sidebar__item--settings").click();
	await page.waitForSelector(".settings-view");
	await page.waitForTimeout(300);
	await page.locator(".settings-sidebar-back").click();
	await page.waitForSelector("aside.sidebar", { state: "visible" });
	check("Back returns to the AI Agent tab with its composer draft intact", (await composer.inputValue()) === "draft kept while Settings is open");
	await shot("05b-ai-draft-after-settings");

	// 6. A hidden Finder sidebar stays hidden; Settings still has its own.
	await page.locator('aside.sidebar button[aria-label="Hide sidebar"]').click();
	await page.waitForTimeout(400);
	check("the Finder sidebar is hidden", !(await shown("aside.sidebar")));
	await page.keyboard.press(chord(","));
	await page.waitForSelector(".settings-view");
	await page.waitForTimeout(400);
	const navHidden = await box("aside.settings-sidebar");
	// The sidebar's hidden state is one switch: Settings' own sidebar follows it, and Settings' head carries the show button
	// (beside the traffic lights) that brings Settings' sidebar back, as the Finder's toolbar button does for the Finder's.
	check("Settings' own sidebar follows the hidden state, and its head offers the show-sidebar button", navHidden === null && (await shown('.settings-main-head button[aria-label="Show sidebar"]')), JSON.stringify(navHidden));
	await shot("06-settings-finder-sidebar-hidden");
	await page.locator('.settings-main-head button[aria-label="Show sidebar"]').click();
	await page.waitForSelector("aside.settings-sidebar", { state: "visible" });
	// The sidebar slides in (--dur-sidebar, 250ms): measure it once it is all there.
	await page.waitForTimeout(400);
	const navShown = await box("aside.settings-sidebar");
	check("Settings' show-sidebar button brings its sidebar back at the sidebar width", navShown !== null && navShown.x === 0 && navShown.width === sidebarBefore.width, JSON.stringify(navShown));
	// The shared switch is on again: Back lands in a Finder whose sidebar is shown (Settings' sidebar, with Back in its footer, is the
	// only way out, so the lane shows it before leaving).
	await page.locator(".settings-sidebar-back").click();
	await page.waitForSelector(".toolbar", { state: "visible" });
	await page.waitForTimeout(400);
	check("Back leaves the Finder sidebar as Settings left it: shown, with no show button in the toolbar", (await shown("aside.sidebar")) && !(await shown('.toolbar button[aria-label="Show sidebar"]')));

	// 7. Korean.
	await page.locator(".sidebar__item--settings").click();
	await page.waitForSelector(".settings-view");
	await page.locator(".settings-nav-item", { hasText: "General" }).click();
	await pickSelect(page.locator(selectField("Display Language")), "ko");
	await page.waitForFunction(() => document.querySelector(".settings-sidebar-back")?.textContent?.trim() === "앱으로 돌아가기", null, { timeout: 10_000 });
	check("the back row follows the interface language", (await page.locator(".settings-sidebar-back").innerText()).trim() === "앱으로 돌아가기");
	await shot("07-settings-ko");
	await page.locator(".settings-sidebar-back").click();
	await page.waitForSelector(".toolbar", { state: "visible" });
	await shot("08-back-ko");
} catch (error) {
	console.error(`capture failed: ${String(error).slice(0, 800)}`);
	failures.push("harness error");
} finally {
	sweep();
}

log(failures.length === 0 ? "\nRESULT: ALL PASS" : `\nRESULT: ${failures.length} FAILURES: ${failures.join(" | ")}`);
log(`evidence: ${EVIDENCE}`);
process.exitCode = failures.length === 0 ? 0 : 1;
