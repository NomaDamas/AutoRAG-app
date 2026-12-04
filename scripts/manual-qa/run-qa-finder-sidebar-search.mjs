import { fileURLToPath } from "node:url";
/**
 * Manual QA — the sidebar instant search (mockup "Search redesign").
 *
 * Verifies the relocation and the new behavior against the built app:
 *   1. the field sits at the top of the sidebar, above the nav groups;
 *   2. the toolbar no longer holds a search field;
 *   3. focusing adds neither chips nor helper copy below the field;
 *   4. Enter commits a filename search over the whole machine (group tabs with a count, rows, no scope row);
 *   5. (the scope bar's folder pill is gone: a search always covers the whole computer);
 *   6. the whole search shows its group tabs (file names, document content) and the content tab its own panel;
 *   7. ⌘F focuses the sidebar field;
 *   8. the toolbar's right cluster holds Share only, and the inspector hides from its own head.
 *
 * Run `bun run build` first. Evidence lands in the ignored `.omo/` tree.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder } from "./launch-finder.mjs";
import { chord, isMac } from "./platform.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const EVIDENCE = join(ROOT, ".omo/evidence/ai-finder-app/qa-sidebar-search");
mkdirSync(EVIDENCE, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
const check = (label, ok, detail) => {
	console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` :: ${detail}` : ""}`);
	if (!ok) failures.push(label);
};

const ALL_LABEL = process.platform === "win32" ? "This Computer" : "This Mac";

const RUN_ID = `ulw-search-qa-${Date.now().toString(36)}`;
const home = mkdtempSync(join(tmpdir(), "ulw-search-home-"));
const userDataDir = mkdtempSync(join(tmpdir(), "ulw-search-data-"));
const docs = join(home, "Documents");
const folder = join(docs, RUN_ID);

mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, "notes.md"), "# notes\napproval notes fixture\n");
writeFileSync(join(folder, "budget.csv"), "item,total\nads,1\n");
writeFileSync(join(folder, "other.txt"), "unrelated\n");

let app;
try {
	app = await launchFinder({ userDataDir, env: { HOME: home, USERPROFILE: home } });
	const page = await finderWindow(app);
	page.setDefaultTimeout(10000);
	page.on("pageerror", (error) => console.log(`[pageerror] ${String(error).slice(0, 200)}`));
	await page.waitForSelector(".sidebar-search input, .side-search input", { timeout: 30000 });
	await page.waitForSelector(".sidebar__item", { timeout: 30000 });

	const search = page.locator(".side-search input");
	const groupTab = (key) => page.locator(`.search-groups [role="tab"][data-group="${key}"]`);

	// 1. Position: the field is above the first nav group.
	const fieldBox = await search.boundingBox();
	const firstItemBox = await page.locator(".sidebar__item").first().boundingBox();
	check(
		"the search field sits at the top of the sidebar, above the nav groups",
		fieldBox !== null && firstItemBox !== null && fieldBox.y < firstItemBox.y,
		JSON.stringify({ field: fieldBox?.y, nav: firstItemBox?.y }),
	);

	// 2. The toolbar no longer carries a search field.
	check(
		"the toolbar has no search field",
		(await page.locator(".toolbar .sidebar-search input, .toolbar .search-wrap").count()) === 0,
		`count=${await page.locator(".toolbar .sidebar-search input, .toolbar .search-wrap").count()}`,
	);
	await page.screenshot({ path: join(EVIDENCE, "01-sidebar-resting.png") });

	// 3. Focusing keeps the field compact: no scope chips or helper copy below it.
	await search.click();
	check("focusing shows neither scope chips nor helper copy", (await page.locator(".scope-chip, .search-scopes, .search-hint").count()) === 0, `count=${await page.locator(".scope-chip, .search-scopes, .search-hint").count()}`);
	await page.screenshot({ path: join(EVIDENCE, "02-search-focused.png") });
	await page.locator(".sidebar-search").screenshot({ path: join(EVIDENCE, "02-search-element.png") });

	// 4. Enter commits one whole search: the group tabs appear (file names first, with a live count) and the Finder
	// list below holds the matching rows. There is no scope row any more (the result screen, Figma 428:1845, has none).
	await search.fill("notes");
	await search.press("Enter");
	await groupTab("files").waitFor({ timeout: 10000 });
	// A filename search walks the disk: the count climbs as results land, so wait for the rows instead of a fixed
	// delay (a cold walk takes about a second).
	await page.waitForFunction(() => document.querySelectorAll('[role="row"] .row__label').length > 0, null, { timeout: 15000 }).catch(() => undefined);
	const filesTabLabel = (await groupTab("files").innerText()).trim();
	const rowNames = await page.locator('[role="row"] .row__label').allInnerTexts();
	check("a filename search shows the File Names tab with a count", /File Names \(\d+\)/.test(filesTabLabel), filesTabLabel);
	check("the search filtered to the matching file", rowNames.includes("notes.md") && rowNames.length >= 1, JSON.stringify(rowNames));
	check("a search has no scope row (it covers the whole computer)", (await page.locator(".scope").count()) === 0, `count=${await page.locator(".scope").count()}`);
	await page.mouse.move(2, 2);
	await sleep(600);
	await page.screenshot({ path: join(EVIDENCE, "03-filename-search.png") });

	// 5. (The scope bar's folder pill is gone with the scope row: a search always covers the whole computer.)

	// 6. The whole search: group tabs and the content panel.
	await search.fill("approval notes");
	await search.press("Enter");
	await groupTab("files").waitFor({ timeout: 10000 });
	const tabs = await page.locator('.search-groups [role="tab"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-group")));
	check("the whole search shows the file-name and content group tabs first", tabs[0] === "files" && tabs[1] === "content", JSON.stringify(tabs));
	check("the file-name tab is selected by default", (await groupTab("files").getAttribute("aria-selected")) === "true");
	await groupTab("content").click();
	await page.waitForFunction(() => document.querySelector(".search-results, .search-note:not(:has(.animate-spin))") !== null, null, { timeout: 30000 });
	check("the content tab swaps the Finder list for its own panel", (await page.locator('[role="row"] .row__label').count()) === 0 && (await page.locator(".scope").count()) === 0);
	await page.mouse.move(2, 2);
	await sleep(300);
	await page.screenshot({ path: join(EVIDENCE, "05-content-group.png") });
	// ← on the focused group tab walks back to the file names, like any tab list.
	await groupTab("content").focus();
	await page.keyboard.press("ArrowLeft");
	await page.waitForFunction(() => document.querySelector('.search-groups [data-group="files"]')?.getAttribute("aria-selected") === "true", null, { timeout: 5000 }).catch(() => undefined);
	check("← moves the selection back to the file-name tab", (await groupTab("files").getAttribute("aria-selected")) === "true");
	await page.waitForFunction(() => document.querySelector(".search-results, .search-note") === null, null, { timeout: 5000 }).catch(() => undefined);
	check("going back to the file names drops the content panel and restores the Finder list", (await page.locator(".search-results, .search-note").count()) === 0);

	// 7. ⌘F focuses the sidebar field from anywhere.
	await page.mouse.click(700, 300);
	await page.keyboard.press(chord("f"));
	await sleep(300);
	const focused = await page.evaluate(() => document.activeElement?.matches(".side-search input") ?? false);
	check("⌘F focuses the sidebar search field", focused, String(focused));

	// 8. Toolbar right cluster; the inspector's hide button lives in its own head.
	await page.locator('.inspector-head [aria-label="Hide inspector"]').waitFor({ timeout: 5000 });
	check("the inspector head exposes its hide button", (await page.locator('.inspector-head [aria-label="Hide inspector"]').count()) === 1);
	const cluster = await page.locator(".toolbar .tgroup button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
	check("the toolbar's right cluster has no AI Chat or inspector button", JSON.stringify(cluster) === JSON.stringify(isMac ? ["Share"] : []), JSON.stringify(cluster));
	// The Share item opens the OS share sheet, so it is shown on macOS only.
	const share = page.locator('.toolbar [aria-label="Share"]');
	check("the toolbar exposes Share on macOS only", (await share.count()) === (isMac ? 1 : 0), `count=${await share.count()}`);
	await page.locator(".tabs .tab").first().click();
	await search.fill("");
	await search.press("Enter");
	await page.locator(".search-groups").waitFor({ state: "detached", timeout: 10000 }).catch(() => undefined);
	await page.locator('[role="row"]').first().click();
	await sleep(200);
	if (isMac) {
		check("Share enables once a row is selected", (await share.isEnabled()), `disabled=${await share.isDisabled()}`);
	}
	await page.screenshot({ path: join(EVIDENCE, "06-toolbar-cluster.png") });
} catch (error) {
	console.error(`capture failed: ${String(error).slice(0, 400)}`);
	failures.push("harness error");
} finally {
	await app?.close();
	rmSync(home, { recursive: true, force: true });
	rmSync(userDataDir, { recursive: true, force: true });
}

console.log(failures.length === 0 ? "\nRESULT: ALL PASS" : `\nRESULT: ${failures.length} FAILURES: ${failures.join(" | ")}`);
console.log(`evidence: ${EVIDENCE}`);
process.exitCode = failures.length === 0 ? 0 : 1;
