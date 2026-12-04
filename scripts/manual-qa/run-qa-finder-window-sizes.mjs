/**
 * Manual QA — the window at every size, from the default down to the minimum.
 *
 * The window used to refuse anything under 1360×820. It now opens at 1200×780 (or the work area, if smaller), goes
 * down to 640×420, and keeps the Finder's layout as it shrinks: the right sidebar folds first, then the left one,
 * and the toolbar turns compact (the view control becomes one pop-up, Sort and Group lose their chevrons). A folded
 * sidebar is not lost: its show button opens it over the content, and Escape, a click outside, or a navigation in
 * it closes it again. Widening the window docks every sidebar the person left open.
 *
 * Drives the production build (out/) against a fixture folder in a throwaway HOME, in each of the four surfaces
 * (Finder list, icon and column views, AI Chat, Settings) at every size, and checks from the live DOM:
 *   - the window's default and minimum size (a setSize below the minimum is clamped to it);
 *   - nothing overflows the window sideways, and every toolbar button lies inside the toolbar;
 *   - which sidebars are docked, folded or hidden at each width, and the content column never gets narrower than
 *     the content minimum while a sidebar is docked;
 *   - the folded sidebars open as overlays and close on Escape, a click outside and a navigation;
 *   - the compact view pop-up switches the view;
 *   - widening the window docks both sidebars again.
 * Every size is screenshotted for review. `--language ko` runs the same pass in Korean.
 *
 * Run through the VM runner (never on a developer's desktop):
 *   bun run qa script --vm scripts/manual-qa/run-qa-finder-window-sizes.mjs [--language ko]
 * Evidence goes to $QA_OUT, else .omo/evidence/ai-finder-app/qa-window-sizes/.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { chord, isWindows, sleep } from "./platform.mjs";

const languageArg = process.argv.indexOf("--language");
const LANGUAGE = languageArg === -1 ? "en" : process.argv[languageArg + 1];
const QUICK = process.argv.includes("--quick");

const EVIDENCE = join(process.env.QA_OUT ?? join(ROOT, ".omo/evidence/ai-finder-app/qa-window-sizes"), `window-sizes-${LANGUAGE}`);
rmSync(EVIDENCE, { recursive: true, force: true });
mkdirSync(EVIDENCE, { recursive: true });

/** Widths × heights the window is driven through, widest first. 640×420 is the minimum. */
const SIZES = QUICK
	? [
			[1440, 900],
			[960, 640],
			[720, 480],
			[640, 420],
		]
	: [
			[1440, 900],
			[1280, 800],
			[1200, 780],
			[1100, 720],
			[1024, 680],
			[960, 640],
			[900, 600],
			[860, 560],
			[800, 540],
			[760, 500],
			[720, 480],
			[680, 460],
			[640, 420],
		];
const CONTENT_MIN = 440;

/* ------------------------------------------------------------------ fixture */

const dir = mkdtempSync(join(tmpdir(), "autorag-qa-window-sizes-"));
const home = join(dir, "home");
const fixture = join(home, "Documents", "Quarterly Reports");
mkdirSync(join(home, ".autorag-home"), { recursive: true });
mkdirSync(join(fixture, "Archive 2025"), { recursive: true });
mkdirSync(join(fixture, "Board meeting materials"), { recursive: true });
const names = [
	"2026 Q3 revenue summary.xlsx",
	"Customer interview notes — Seoul office.md",
	"Product roadmap (draft v7, do not share).pdf",
	"team-photo.png",
	"budget.csv",
	"README.txt",
	"계약서_최종_수정본.hwpx",
	"회의록 2026-11-27.docx",
	"Very long file name that keeps going so the name column has something to truncate in narrow windows.txt",
];
for (const [index, name] of names.entries()) writeFileSync(join(fixture, name), `fixture ${index}\n`.repeat(index + 1));
for (let index = 0; index < 24; index += 1) writeFileSync(join(fixture, "Archive 2025", `archived-${String(index).padStart(2, "0")}.txt`), "old\n");

/* ------------------------------------------------------------------ checks */

const results = [];
const check = (label, pass, detail = "") => {
	results.push({ label, pass: Boolean(pass), detail });
	console.log(`${pass ? "PASS" : "FAIL"}  ${label}${detail === "" ? "" : `  ${detail}`}`);
};

const setSize = (app, width, height) =>
	app.evaluate(
		({ BrowserWindow }, [w, h]) => {
			const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().endsWith("/index.html"));
			window.setSize(w, h);
			return { bounds: window.getBounds(), content: window.getContentBounds() };
		},
		[width, height],
	);

const windowFacts = (app) =>
	app.evaluate(({ BrowserWindow, screen }) => {
		const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().endsWith("/index.html"));
		return {
			bounds: window.getBounds(),
			content: window.getContentBounds(),
			minimum: window.getMinimumSize(),
			workArea: screen.getPrimaryDisplay().workAreaSize,
		};
	});

/** Live layout facts the checks read. */
const probe = (page) =>
	page.evaluate(() => {
		const rect = (element) => {
			if (element === null) return null;
			const box = element.getBoundingClientRect();
			return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
		};
		const panel = (name) => {
			const element = document.querySelector(`[data-window-panel="${name}"]`);
			return { state: element?.getAttribute("data-panel-state") ?? null, rect: rect(element) };
		};
		const toolbar = document.querySelector(".toolbar");
		const toolbarVisible = toolbar !== null && toolbar.getClientRects().length > 0 && getComputedStyle(toolbar.parentElement).visibility !== "hidden";
		const toolbarRect = rect(toolbar);
		const clipped = toolbarVisible
			? [...toolbar.querySelectorAll("button")]
					.filter((button) => button.getClientRects().length > 0)
					.map((button) => ({ label: button.getAttribute("aria-label") ?? button.className, box: rect(button) }))
					.filter(({ box }) => box.left < toolbarRect.left - 0.5 || box.right > toolbarRect.right + 0.5 || box.right > window.innerWidth + 0.5)
					.map(({ label }) => label)
			: [];
		// Settings keeps the Finder mounted but hidden, so measure the surface on screen.
		const content = document.querySelector(".settings-view") !== null ? document.querySelector(".settings-main") : document.querySelector(".workspace");
		const pathBar = document.querySelector("nav.pathbar");
		return {
			inner: { width: window.innerWidth, height: window.innerHeight },
			pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
			sidebar: panel("sidebar"),
			inspector: panel("inspector"),
			toolbar: toolbarVisible ? { rect: toolbarRect, compact: toolbar.hasAttribute("data-compact"), clipped, scrollOverflow: toolbar.scrollWidth - toolbar.clientWidth } : null,
			content: rect(content),
			pathBar: rect(pathBar),
			sidebarWidthSetting: localStorage.getItem("autorag.shell.sidebarWidth") ?? null,
			settings: document.querySelector(".settings-view") !== null,
		};
	});

const label = (surface, [width, height]) => `${surface} @ ${width}×${height}`;

/** The checks every surface gets at every size. */
const verifyLayout = (surface, size, facts, state) => {
	const where = label(surface, size);
	check(`${where}: nothing overflows the window sideways`, state.pageOverflowX <= 0, `scrollWidth-innerWidth=${state.pageOverflowX}`);
	if (state.toolbar !== null) {
		check(`${where}: every toolbar button lies inside the toolbar`, state.toolbar.clipped.length === 0, state.toolbar.clipped.join(", "));
		check(`${where}: the toolbar does not scroll sideways`, state.toolbar.scrollOverflow <= 0, String(state.toolbar.scrollOverflow));
	}
	const docked = [state.sidebar, state.inspector].filter((panel) => panel.state === "docked").length;
	if (docked > 0 && state.content !== null) {
		check(`${where}: the content keeps its minimum width beside a docked sidebar`, state.content.width >= CONTENT_MIN - 1, `content=${Math.round(state.content.width)}`);
	}
	if (state.pathBar !== null) {
		check(`${where}: the path bar is inside the window`, state.pathBar.right <= state.inner.width + 0.5 && state.pathBar.bottom <= state.inner.height + 0.5, JSON.stringify(state.pathBar));
	}
	return where;
};

/**
 * The page's own pixels, plus (`-window.png`) the window as the screen shows it. `page.screenshot` leaves out what the
 * OS draws over the page — the macOS traffic lights, the Windows minimize / maximize / close buttons — so the room the
 * toolbar keeps for them looks like an empty gap there; the window capture shows them in it.
 */
const shot = async (page, name) => {
	await page.screenshot({ path: join(EVIDENCE, `${name}.png`) });
	const { bounds, scale } = await app.evaluate(({ BrowserWindow, screen }) => {
		const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().endsWith("/index.html"));
		return { bounds: window.getBounds(), scale: screen.getDisplayMatching(window.getBounds()).scaleFactor };
	});
	await sleep(250);
	const file = join(EVIDENCE, `${name}-window.png`);
	try {
		if (process.platform === "darwin") execFileSync("screencapture", ["-x", "-R", `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`, file]);
		else if (isWindows) {
			const [x, y, w, h] = [bounds.x, bounds.y, bounds.width, bounds.height].map((value) => Math.round(value * scale));
			execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap ${w},${h}; $g = [System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen(${x},${y},0,0,$b.Size); $b.Save('${file}')`]);
		}
	} catch (error) {
		console.log(`INFO no window capture for ${name}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
	}
};

/** macOS: the sidebar's show button starts after the traffic lights, not under them (they are about 52pt wide). */
const checkLightsClear = async (page, where) => {
	if (process.platform !== "darwin") return;
	const lights = await app.evaluate(({ BrowserWindow }) => {
		const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().endsWith("/index.html"));
		return typeof window.getWindowButtonPosition === "function" ? window.getWindowButtonPosition() : null;
	});
	const button = await page.evaluate(() => {
		const element = [...document.querySelectorAll('[data-action="show-sidebar"]')].find((candidate) => candidate.getClientRects().length > 0 && candidate.closest("[inert]") === null);
		const box = element?.getBoundingClientRect();
		return box === undefined ? null : { left: Math.round(box.left), top: Math.round(box.top), bottom: Math.round(box.bottom) };
	});
	check(`${where}: the show-sidebar button sits after the traffic lights, on their centre line`, lights !== null && button !== null && button.left >= lights.x + 52 + 6 && Math.abs((button.top + button.bottom) / 2 - (lights.y + 7)) <= 3, JSON.stringify({ lights, button }));
};

const pressEscape = async (page) => {
	await page.keyboard.press("Escape");
	await sleep(350);
};

/* ------------------------------------------------------------------ launch */

const env = {
	HOME: home,
	AUTORAG_HOME: join(home, ".autorag-home"),
	AUTORAG_CONFIG: join(home, ".autorag-home", "config.json"),
	AUTORAG_QA_ROOT: fixture,
	AUTORAG_SKIP_DUPEY_CHECK: "1",
};

async function open() {
	const app = await launchFinder({ userDataDir: join(dir, `profile-${LANGUAGE}`), env, language: LANGUAGE });
	const page = await finderWindow(app, 30_000);
	await page.locator(".toolbar-title").waitFor({ timeout: 30_000 });
	return { app, page };
}

async function goTo(page, path) {
	await page.keyboard.press(chord("L"));
	await page.locator(".path-edit").waitFor({ timeout: 5000 });
	await page.keyboard.type(path);
	await page.keyboard.press("Enter");
	await page.locator(".toolbar-title", { hasText: "Quarterly Reports" }).waitFor({ timeout: 10_000 });
	await sleep(500);
}

const table = [];

let { app, page } = await open();
try {
	/* --------------------------------------------------------- default + minimum */
	const initial = await windowFacts(app);
	console.log(`work area ${initial.workArea.width}×${initial.workArea.height}, opened at ${initial.bounds.width}×${initial.bounds.height}, minimum ${initial.minimum.join("×")}`);
	const wantWidth = Math.min(1200, initial.workArea.width);
	const wantHeight = Math.min(780, initial.workArea.height);
	check("the window opens at 1200×780 (or the work area)", initial.bounds.width === wantWidth && initial.bounds.height === wantHeight, `${initial.bounds.width}×${initial.bounds.height}`);
	check("the window's minimum is 640×420", initial.minimum[0] === Math.min(640, initial.workArea.width) && initial.minimum[1] === Math.min(420, initial.workArea.height), initial.minimum.join("×"));
	await goTo(page, fixture);
	await shot(page, "00-default");
	const clamped = await setSize(app, 400, 300);
	check("a size under the minimum is clamped to it", clamped.bounds.width === initial.minimum[0] && clamped.bounds.height === initial.minimum[1], `${clamped.bounds.width}×${clamped.bounds.height}`);
	await sleep(400);
	await shot(page, "01-clamped-400x300");

	/* --------------------------------------------------------- Finder list view */
	for (const size of SIZES) {
		const applied = await setSize(app, size[0], size[1]);
		await sleep(450);
		const state = await probe(page);
		const where = verifyLayout("list", size, applied, state);
		const fitsSidebar = state.inner.width - 180 >= CONTENT_MIN;
		const fitsBoth = state.inner.width - 180 - 300 >= CONTENT_MIN;
		check(`${where}: the left sidebar is ${fitsSidebar ? "docked" : "folded"}`, state.sidebar.state === (fitsSidebar ? "docked" : "folded"), String(state.sidebar.state));
		check(`${where}: the right sidebar is ${fitsBoth ? "docked" : "folded"}`, state.inspector.state === (fitsBoth ? "docked" : "folded"), String(state.inspector.state));
		table.push({
			surface: "list",
			requested: `${size[0]}×${size[1]}`,
			actual: `${applied.bounds.width}×${applied.bounds.height}`,
			sidebar: state.sidebar.state,
			inspector: state.inspector.state,
			content: state.content === null ? null : Math.round(state.content.width),
			compact: state.toolbar?.compact ?? null,
		});
		await shot(page, `list-${size[0]}x${size[1]}`);
	}

	/* ---------------------------------------------- folded sidebars open as overlays */
	await setSize(app, 720, 480);
	await sleep(450);
	await page.locator('[data-action="show-inspector"]').click();
	await sleep(450);
	let state = await probe(page);
	check("720×480: the inspector's show button opens it over the content", state.inspector.state === "overlay", String(state.inspector.state));
	check("720×480: the overlay inspector lies inside the window", state.inspector.rect !== null && state.inspector.rect.right <= state.inner.width + 0.5 && state.inspector.rect.left >= 0, JSON.stringify(state.inspector.rect));
	await shot(page, "overlay-inspector-720x480");
	await pressEscape(page);
	state = await probe(page);
	check("720×480: Escape folds the overlay inspector again", state.inspector.state === "folded", String(state.inspector.state));

	// A 180px sidebar still fits a 640px window (640 - 180 = 460 ≥ 440). Widen it in a wide window, where the drag is
	// allowed, then narrow the window: the wider sidebar no longer fits and folds.
	await setSize(app, 1100, 720);
	await sleep(450);
	const grip = page.locator('[data-grip="sidebar"]');
	const box = await grip.boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + 200);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2 + 100, box.y + 200, { steps: 10 });
	await page.mouse.up();
	await sleep(300);
	const widened = await probe(page);
	check("1100×720: dragging the sidebar grip widens the sidebar", widened.sidebar.rect !== null && widened.sidebar.rect.width >= 270, JSON.stringify(widened.sidebar.rect));
	await setSize(app, 640, 420);
	await sleep(450);
	state = await probe(page);
	check("640×420 with a 280px sidebar: the left sidebar folds", state.sidebar.state === "folded", String(state.sidebar.state));
	await shot(page, "folded-sidebar-640x420");
	await checkLightsClear(page, "640×420 with the sidebar folded");
	await page.locator('[data-action="show-sidebar"]').click();
	await sleep(450);
	state = await probe(page);
	check("640×420: the sidebar's show button opens it over the content", state.sidebar.state === "overlay", String(state.sidebar.state));
	check("640×420: the content stays in place, full width, under the overlay sidebar", state.content !== null && state.content.left <= 0.5 && state.content.width >= CONTENT_MIN - 1, JSON.stringify(state.content));
	await shot(page, "overlay-sidebar-640x420");
	await page.mouse.click(state.inner.width - 60, state.inner.height / 2);
	await sleep(450);
	state = await probe(page);
	check("640×420: a click outside folds the overlay sidebar", state.sidebar.state === "folded", String(state.sidebar.state));
	await page.locator('[data-action="show-sidebar"]').click();
	await sleep(450);
	await page.locator('[data-window-panel="sidebar"] .sidebar__item[title$="Documents"]').first().click();
	await sleep(500);
	state = await probe(page);
	check("640×420: navigating from the overlay sidebar closes it", state.sidebar.state === "folded", String(state.sidebar.state));
	await goTo(page, fixture);

	/* ------------------------------------- a drag never folds the sidebar it widens */
	await setSize(app, 760, 500);
	await sleep(450);
	state = await probe(page);
	if (state.sidebar.state === "docked") {
		const sideGrip = await page.locator('[data-grip="sidebar"]').boundingBox();
		await page.mouse.move(sideGrip.x + sideGrip.width / 2, sideGrip.y + 200);
		await page.mouse.down();
		await page.mouse.move(sideGrip.x + sideGrip.width / 2 + 300, sideGrip.y + 200, { steps: 12 });
		await page.mouse.up();
		await sleep(400);
		state = await probe(page);
		check("760×500: dragging the sidebar wider stops where the content keeps its minimum", state.sidebar.state === "docked" && state.content !== null && state.content.width >= CONTENT_MIN - 1, `sidebar=${state.sidebar.state} content=${Math.round(state.content?.width ?? 0)}`);
		await shot(page, "drag-clamped-760x500");
	} else {
		check("760×500: the sidebar is docked before the clamp drag", false, JSON.stringify({ sidebar: state.sidebar, inner: state.inner, setting: state.sidebarWidthSetting }));
	}
	await setSize(app, 640, 420);
	await sleep(450);

	/* -------------------------------------------------- compact view pop-up */
	state = await probe(page);
	check("640×420: the toolbar is compact", state.toolbar?.compact === true, JSON.stringify(state.toolbar));
	await page.locator('[data-action="view-menu"]').click();
	await sleep(250);
	await shot(page, "compact-view-menu-640x420");
	const items = await page.locator('[role="menu"] [role="menuitemradio"]').count();
	check("640×420: the view pop-up lists three views", items === 3, String(items));
	await page.locator('[role="menu"] [role="menuitemradio"]').first().click();
	await sleep(500);
	const iconGrid = await page.locator(".icon-tile").count();
	check("640×420: choosing Icons in the pop-up shows the icon view", iconGrid > 0, `tiles=${iconGrid}`);

	/* --------------------------------------------- icon + column views */
	for (const view of ["icons", "columns"]) {
		if (view === "columns") {
			await page.locator('[data-action="view-menu"]').click();
			await sleep(200);
			await page.locator('[role="menu"] [role="menuitemradio"]').nth(2).click();
			await sleep(500);
		}
		for (const size of [[1100, 720], [800, 540], [640, 420]]) {
			const applied = await setSize(app, size[0], size[1]);
			await sleep(450);
			verifyLayout(view, size, applied, await probe(page));
			await shot(page, `${view}-${size[0]}x${size[1]}`);
		}
	}
	// back to the list for the rest of the run (the window is still compact here)
	await page.locator('[data-action="view-menu"]').click();
	await sleep(200);
	await page.locator('[role="menu"] [role="menuitemradio"]').nth(1).click();
	await sleep(400);

	/* -------------------------------------------------- widening docks again */
	await setSize(app, 1440, 900);
	await sleep(600);
	state = await probe(page);
	check("1440×900 after the narrow sizes: both sidebars docked again", state.sidebar.state === "docked" && state.inspector.state === "docked", `${state.sidebar.state}/${state.inspector.state}`);
	check("1440×900: the toolbar is full again", state.toolbar?.compact === false, JSON.stringify(state.toolbar?.compact));
	await shot(page, "re-widened-1440x900");

	/* ------------------------------------------------------------- AI Chat */
	await page.keyboard.press(chord("K"));
	await sleep(1200);
	for (const size of QUICK ? SIZES : [[1280, 800], [1024, 680], [860, 560], [720, 480], [640, 420]]) {
		const applied = await setSize(app, size[0], size[1]);
		await sleep(450);
		const aiState = await probe(page);
		verifyLayout("ai-chat", size, applied, aiState);
		const composer = await page.evaluate(() => {
			const element = document.querySelector(".composer-field");
			if (element === null) return null;
			const box = element.getBoundingClientRect();
			return { left: box.left, right: box.right, bottom: box.bottom, width: box.width };
		});
		check(`${label("ai-chat", size)}: the composer is on screen`, composer !== null && composer.right <= aiState.inner.width + 0.5 && composer.bottom <= aiState.inner.height + 0.5 && composer.width > 120, JSON.stringify(composer));
		await shot(page, `ai-chat-${size[0]}x${size[1]}`);
	}

	/* ------------------------------------------------------------- Settings */
	await setSize(app, 1280, 800);
	await page.keyboard.press(chord(","));
	await page.locator(".settings-view").waitFor({ timeout: 10_000 });
	await sleep(800);
	for (const size of QUICK ? SIZES : [[1280, 800], [1024, 680], [860, 560], [720, 480], [640, 420]]) {
		const applied = await setSize(app, size[0], size[1]);
		await sleep(450);
		const settingsState = await probe(page);
		verifyLayout("settings", size, applied, settingsState);
		const rows = await page.evaluate(() =>
			[...document.querySelectorAll(".settings-content .linear-row")]
				.filter((row) => row.getClientRects().length > 0)
				.map((row) => {
					const box = row.getBoundingClientRect();
					return { right: box.right, overflow: row.scrollWidth - row.clientWidth };
				}),
		);
		check(`${label("settings", size)}: no settings row overflows`, rows.every((row) => row.right <= settingsState.inner.width + 0.5 && row.overflow <= 0), JSON.stringify(rows.filter((row) => row.overflow > 0).slice(0, 3)));
		await shot(page, `settings-${size[0]}x${size[1]}`);
	}

	/* ---------------------------------------------- Settings' own sidebar folds and opens over the pages too */
	{
		// The drags above left the sidebar wider than 640×420 has room for (640 - width < 440), so it folds there.
		await setSize(app, 1280, 800);
		await sleep(450);
		const sidebarNow = await page.evaluate(() => document.querySelector(".settings-view aside.settings-sidebar")?.getBoundingClientRect().width ?? 0);
		await setSize(app, 640, 420);
		await sleep(450);
		let settingsSide = await page.evaluate(() => ({ aside: document.querySelector(".settings-view aside.settings-sidebar") !== null, button: document.querySelector('.settings-main [data-action="show-sidebar"]') !== null }));
		if (sidebarNow + 440 > 640 && !settingsSide.aside) {
			check("settings @ 640×420: the folded Settings sidebar leaves a show button", settingsSide.button, JSON.stringify(settingsSide));
			await checkLightsClear(page, "settings @ 640×420 with its sidebar folded");
			await shot(page, "settings-folded-sidebar-640x420");
			await page.locator('.settings-main [data-action="show-sidebar"]').click();
			await sleep(450);
			const overlay = await page.evaluate(() => {
				const aside = document.querySelector(".settings-view aside.settings-sidebar");
				const main = document.querySelector(".settings-main")?.getBoundingClientRect();
				const box = aside?.getBoundingClientRect();
				return { state: aside?.getAttribute("data-panel-state") ?? null, left: box?.left ?? null, width: box?.width ?? 0, mainLeft: main?.left ?? null, mainWidth: main?.width ?? 0 };
			});
			check("settings @ 640×420: the show button opens the Settings sidebar over the pages", overlay.state === "overlay" && overlay.left === 0 && overlay.mainLeft === 0 && overlay.mainWidth >= 640 - 1, JSON.stringify(overlay));
			await shot(page, "settings-overlay-sidebar-640x420");
			await page.keyboard.press("Escape");
			await sleep(450);
			settingsSide = await page.evaluate(() => ({ aside: document.querySelector(".settings-view aside.settings-sidebar") !== null }));
			check("settings @ 640×420: Escape folds the Settings sidebar again", !settingsSide.aside, JSON.stringify(settingsSide));
		} else {
			console.log(`INFO the Settings sidebar (${sidebarNow}px) still fits at 640×420; overlay case skipped`);
		}
	}

	/* -------------------------- more Settings pages: nothing scrolls sideways, nothing hides under the corner buttons */
	const settingsPageFacts = () =>
		page.evaluate(() => {
			const content = document.querySelector(".settings-content");
			const box = (element) => {
				if (element === null || element.getClientRects().length === 0) return null;
				const r = element.getBoundingClientRect();
				return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
			};
			const overlaps = (a, b) => a !== null && b !== null && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
			const heading = box(document.querySelector(".settings-content h1, .settings-content .linear-title"));
			const corner = [box(document.querySelector('.settings-main [data-action="show-sidebar"]')), box(document.querySelector('.settings-main [data-action="show-inspector"]'))];
			const wide = [...(content?.querySelectorAll("*") ?? [])]
				.filter((element) => element.getClientRects().length > 0 && element.closest("[data-scroll-x], pre, code, table") === null)
				.map((element) => ({ element, r: element.getBoundingClientRect() }))
				.filter(({ r }) => r.width > 0 && r.right > window.innerWidth + 0.5)
				.slice(0, 3)
				.map(({ element, r }) => `${element.tagName.toLowerCase()}.${String(element.className).split(" ")[0]}→${Math.round(r.right)}`);
			return { scrollX: content === null ? null : content.scrollWidth - content.clientWidth, wide, headingUnderButton: corner.some((button) => overlaps(heading, button)), heading };
		});
	for (const pageId of ["general", "ai", "indexing", "shortcuts", "mcp", "apps"]) {
		await setSize(app, 1280, 800);
		await sleep(400);
		const nav = page.locator(`[data-settings-nav="${pageId}"]`);
		if ((await nav.count()) === 0) {
			console.log(`INFO settings page ${pageId} is not in this build's menu`);
			continue;
		}
		await nav.first().click();
		await sleep(900);
		for (const size of QUICK ? [[640, 420]] : [[860, 560], [720, 480], [640, 420]]) {
			await setSize(app, size[0], size[1]);
			await sleep(500);
			const facts = await settingsPageFacts();
			check(`settings/${pageId} @ ${size.join("×")}: the page does not scroll sideways`, facts.scrollX !== null && facts.scrollX <= 0 && facts.wide.length === 0, JSON.stringify({ scrollX: facts.scrollX, wide: facts.wide }));
			check(`settings/${pageId} @ ${size.join("×")}: the page title is clear of the corner buttons`, !facts.headingUnderButton, JSON.stringify(facts.heading));
			await shot(page, `settings-${pageId}-${size[0]}x${size[1]}`);
		}
	}
} catch (error) {
	check("the run finished without an exception", false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
	await shot(page, "zz-exception").catch(() => undefined);
} finally {
	await app.close().catch(() => undefined);
}

const failed = results.filter((result) => !result.pass);
writeFileSync(join(EVIDENCE, "summary.json"), `${JSON.stringify({ platform: process.platform, language: LANGUAGE, results, table }, null, 2)}\n`);
console.log(`\n${results.length - failed.length}/${results.length} checks passed (${process.platform}, ${LANGUAGE}); evidence in ${EVIDENCE}`);
if (!isWindows) rmSync(dir, { recursive: true, force: true });
process.exit(failed.length === 0 ? 0 : 1);
