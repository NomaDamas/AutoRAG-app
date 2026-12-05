// Manual QA — the first run in a small window.
//
// The window can now shrink to 640×420, and a first run can happen in a window that small (a small display, or a
// person who shrank the window while the index was being built). This lane drives the whole first run — folders,
// setup (and its game), ready, the tour, sign-in — and at every screen resizes the window through 640×420, 820×560
// and 1200×780, checking from the live DOM that the screen's own action is inside the window and clickable, and
// screenshotting each size. The tour itself runs at 820×560, where the right sidebar no longer fits beside the chat:
// its evidence step must open the sidebar (over the chat) instead of framing an empty column.
//
// Run it in the VM (it indexes the guest's Desktop/Documents, like the onboarding lane):
//   bun run qa script --vm scripts/manual-qa/run-qa-onboarding-window-sizes.mjs [--language en]
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFirstRunFixtures } from "./first-run-fixtures.mjs";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { rmRetry } from "./platform.mjs";

const languageArg = process.argv.indexOf("--language");
const LANGUAGE = languageArg === -1 ? "ko" : process.argv[languageArg + 1];
const EVIDENCE = join(process.env.QA_OUT ?? join(ROOT, ".omo/evidence/onboarding-window-sizes"), `onboarding-sizes-${LANGUAGE}`);
rmSync(EVIDENCE, { recursive: true, force: true });
mkdirSync(EVIDENCE, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
	results.push({ name, pass: Boolean(ok), detail });
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
};
const info = (message) => console.log(`INFO ${message}`);

if (process.platform === "darwin") {
	const inVm = spawnSync("sysctl", ["-n", "kern.hv_vmm_present"], { encoding: "utf8" }).stdout?.trim() === "1";
	if (!inVm) console.warn("[onboarding-sizes] WARNING: not in a VM; the first run will scan this machine's real Desktop/Documents/Downloads");
}
const removeFixtures = writeFirstRunFixtures();
const WORK = mkdtempSync(join(tmpdir(), "autorag-onboarding-sizes-"));
const AUTORAG_HOME = join(WORK, "autorag-home");
mkdirSync(AUTORAG_HOME, { recursive: true });
mkdirSync(join(WORK, "config"), { recursive: true });
const env = { AUTORAG_HOME, AUTORAG_CONFIG: join(WORK, "config", "config.json"), AUTORAG_SKIP_DUPEY_CHECK: "1" };

const SIZES = [
	[640, 420],
	[820, 560],
	[1200, 780],
];
const AI_HOST = "[data-ai-tab]:not(.hidden)";

const setSize = (app, [width, height]) =>
	app.evaluate(
		({ BrowserWindow }, [w, h]) => {
			const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().endsWith("/index.html"));
			window.setSize(w, h);
			return window.getBounds();
		},
		[width, height],
	);

/** Whether `selector`'s first element, scrolled into view if its screen scrolls, is entirely inside the window and the element under its centre is itself. */
const reachable = (page, selector) =>
	page.evaluate((query) => {
		const element = document.querySelector(query);
		if (element === null) return { found: false };
		// A person scrolls to a control that is below the fold of a scrolling sheet; nothing else on these screens scrolls.
		element.scrollIntoView({ block: "nearest", inline: "nearest" });
		const box = element.getBoundingClientRect();
		const inside = box.left >= -0.5 && box.top >= -0.5 && box.right <= window.innerWidth + 0.5 && box.bottom <= window.innerHeight + 0.5 && box.width > 0;
		const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
		return { found: true, inside, onTop: hit !== null && (hit === element || element.contains(hit)), box: { left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right), bottom: Math.round(box.bottom) }, viewport: [window.innerWidth, window.innerHeight] };
	}, selector);

/** At every size: screenshot the screen and check that `selector` (its action) is inside the window and on top. */
async function sweep(app, page, name, selector) {
	for (const size of SIZES) {
		await setSize(app, size);
		await page.waitForTimeout(700);
		const state = await reachable(page, selector);
		check(`${name} @ ${size.join("×")}: ${selector} is inside the window and clickable`, state.found && state.inside && state.onTop, JSON.stringify(state));
		await page.screenshot({ path: join(EVIDENCE, `${name}-${size[0]}x${size[1]}.png`) });
	}
}

const screen = (page) => page.evaluate(() => document.querySelector(".fr-root")?.getAttribute("data-screen") ?? null);
const errors = [];
let app;
try {
	app = await launchFinder({ userDataDir: join(WORK, "user-data"), env, onboarding: true, language: LANGUAGE });
	const page = await finderWindow(app, 30_000);
	page.on("pageerror", (error) => errors.push(error.message));
	await page.waitForSelector(".fr-root[data-screen]", { timeout: 30_000 });
	info(`the first run opened on the ${await screen(page)} screen`);

	// ai: the AI choice comes before the folders (#654); the default (cloud) goes straight on to them
	await page.waitForSelector('.fr-root[data-screen="ai"] [data-action="ai-continue"]', { timeout: 60_000 });
	await sweep(app, page, "00-ai", '[data-action="ai-continue"]');
	await page.locator('[data-action="ai-continue"]').click();

	// folders
	await page.waitForSelector('.fr-root[data-screen="folders"]', { timeout: 60_000 });
	await sweep(app, page, "01-folders", '[data-action="folders-start"]');
	await page.locator('[data-action="folders-start"]').click();

	// setup: the reading screen, then its game
	await page.waitForSelector('.fr-root[data-screen="setup"], .fr-root[data-screen="ready"]', { timeout: 60_000 });
	if ((await screen(page)) === "setup") {
		await sweep(app, page, "02-setup", ".fr-setup .fr-title");
		if ((await page.locator(".fr-logo-btn").count()) > 0) {
			await page.locator(".fr-logo-btn").click();
			await page.waitForSelector(".fr-board", { timeout: 10_000 }).catch(() => undefined);
			if ((await page.locator(".fr-board").count()) > 0) {
				await sweep(app, page, "03-setup-game", ".fr-board");
				for (const size of SIZES) {
					await setSize(app, size);
					await page.waitForTimeout(500);
					const close = await reachable(page, ".fr-game-close");
					check(`03-setup-game @ ${size.join("×")}: the game's close button is reachable`, close.found && close.inside && close.onTop, JSON.stringify(close));
					const fit = await page.evaluate(() => {
						const board = document.querySelector(".fr-board")?.getBoundingClientRect();
						const cells = [...document.querySelectorAll(".fr-board .fr-cell")].map((cell) => cell.getBoundingClientRect());
						const progress = document.querySelector(".fr-setup .fr-progress")?.getBoundingClientRect();
						const bar = document.querySelector(".fr-game-bar")?.getBoundingClientRect();
						if (board === undefined || cells.length === 0) return null;
						return {
							cell: Math.round(cells[0].width),
							leftGap: Math.round(Math.min(...cells.map((c) => c.left)) - board.left),
							rightGap: Math.round(board.right - Math.max(...cells.map((c) => c.right))),
							progressBottom: progress === undefined ? null : Math.round(progress.bottom),
							progressMatchesBoard: progress === undefined ? null : Math.abs(progress.width - board.width) <= 1,
							barMatchesBoard: bar === undefined ? null : Math.abs(bar.width - board.width) <= 1,
							viewport: [window.innerWidth, window.innerHeight],
						};
					});
					check(`03-setup-game @ ${size.join("×")}: the cells fill the board (no empty strip at its side)`, fit !== null && Math.abs(fit.rightGap - fit.leftGap) <= 2, JSON.stringify(fit));
					check(`03-setup-game @ ${size.join("×")}: the progress bar stays on screen under the board, as wide as it`, fit !== null && fit.progressBottom !== null && fit.progressBottom <= fit.viewport[1] && fit.progressMatchesBoard && fit.barMatchesBoard, JSON.stringify(fit));
				}
				await page.locator(".fr-game-close").click().catch(() => undefined);
			} else info("the setup screen offered no game board");
		}
	}

	// ready
	await page.waitForSelector('.fr-root[data-screen="ready"], [data-action="setup-retry"]', { timeout: 600_000 });
	if ((await page.locator('[data-action="setup-retry"]').count()) > 0) throw new Error("the first index failed");
	await sweep(app, page, "04-ready", '[data-action="first-run-start"]');

	// the tour, at 820×560: the right sidebar does not fit beside the chat there
	await setSize(app, [820, 560]);
	await page.waitForTimeout(600);
	await page.locator('[data-action="first-run-start"]').click({ timeout: 30_000 }).catch(async (error) => {
		const state = await page.evaluate(() => ({
			screen: document.querySelector(".fr-root")?.getAttribute("data-screen"),
			viewport: [innerWidth, innerHeight],
			buttons: [...document.querySelectorAll('[data-action="first-run-start"]')].map((b) => { const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); return { cls: b.className, box: [r.x, r.y, r.width, r.height], disabled: b.disabled, display: cs.display, visibility: cs.visibility, opacity: cs.opacity, anims: b.getAnimations({ subtree: true }).map((x) => [x.animationName ?? x.constructor.name, x.playState, x.effect?.getComputedTiming().iterations]) }; }),
			allAnims: document.getAnimations().filter((x) => x.playState === "running").map((x) => [x.animationName ?? x.constructor.name, x.effect?.target?.className?.toString?.().slice(0, 60)]).slice(0, 10),
		}));
		console.log(`DIAG start click: ${JSON.stringify(state)}`);
		await page.screenshot({ path: join(EVIDENCE, "diag-start-click.png") }).catch(() => undefined);
		throw error;
	});
	await page.waitForSelector('.fr-root[data-screen="tour"]', { timeout: 20_000 });
	await page.waitForTimeout(1200);
	await page.screenshot({ path: join(EVIDENCE, "05-tour-start-820x560.png") });
	const composer = await reachable(page, `${AI_HOST} form.composer .compose-box`);
	check("05-tour @ 820×560: the chat's input box is inside the window", composer.found && composer.inside, JSON.stringify(composer));

	for (const id of ["ask", "cite", "evidence", "anything"]) {
		const arrived = await page.waitForSelector(`.fr-coach[data-step="${id}"]`, { timeout: id === "cite" ? 120_000 : 20_000 }).then(() => true, () => false);
		if (!arrived) {
			info(`tour step ${id} did not arrive`);
			break;
		}
		await page.waitForTimeout(1000);
		const coach = await reachable(page, `.fr-coach[data-step="${id}"]`);
		check(`06-tour-${id} @ 820×560: the coach bubble is inside the window`, coach.found && coach.inside, JSON.stringify(coach));
		if (id === "evidence") {
			const inspector = await page.evaluate(() => {
				const panel = document.querySelector('[data-window-panel="inspector"]');
				const column = document.querySelector(".inspector-column");
				const box = column?.getBoundingClientRect();
				return { state: panel?.getAttribute("data-panel-state") ?? null, width: box?.width ?? 0, right: box?.right ?? 0, viewport: window.innerWidth };
			});
			check("06-tour-evidence @ 820×560: the step opens the folded inspector", (inspector.state === "overlay" || inspector.state === "docked") && inspector.width >= 280 && inspector.right <= inspector.viewport + 0.5, JSON.stringify(inspector));
		}
		await page.screenshot({ path: join(EVIDENCE, `06-tour-${id}-820x560.png`) });
		if (id === "anything") {
			const inspector = await page.evaluate(() => document.querySelector('[data-window-panel="inspector"]')?.getAttribute("data-panel-state") ?? null);
			check("06-tour-anything @ 820×560: the inspector opened for the evidence step folds again", inspector === "folded", String(inspector));
		}
		if (id === "ask" || id === "cite") {
			// The cite ring waits on the real demo answer, which reads the demo files first: minutes on a slow machine.
			await page.waitForSelector(`.fr-cursor[data-target-step="${id}"] .fr-cursor-ring`, { state: "attached", timeout: id === "cite" ? 180_000 : 60_000 });
			// The answer streams in while the cursor already rides on the chat; click once the control it points at
			// (the send button, a citation chip) is the one under it, as a person would.
			const want = id === "ask" ? /\bsend\b/u : /\bcite\b/u;
			let aim = null;
			for (let attempt = 0; attempt < 60; attempt += 1) {
				aim = await page.evaluate((step) => {
					const cursor = document.querySelector(`.fr-cursor[data-target-step="${step}"]`);
					if (!(cursor instanceof HTMLElement)) return null;
					const x = Number.parseFloat(cursor.style.left);
					const y = Number.parseFloat(cursor.style.top);
					return { x, y, under: document.elementFromPoint(x, y)?.closest("button.send, .cite")?.className ?? null };
				}, id);
				if (aim !== null && want.test(aim.under ?? "")) break;
				await page.waitForTimeout(500);
			}
			check(`06-tour-${id} @ 820×560: the cursor stands on ${id === "ask" ? "the send button" : "a citation chip"} inside the window`, aim !== null && want.test(aim.under ?? "") && aim.x <= 820 && aim.y <= 560, JSON.stringify(aim));
			if (aim !== null) await page.mouse.click(aim.x, aim.y);
		} else {
			await page.locator(`.fr-coach[data-step="${id}"] [data-action="tour-next"]`).click();
		}
	}

	// sign-in
	const signin = await page.waitForSelector('.fr-root[data-screen="signin"]', { timeout: 60_000 }).then(() => true, () => false);
	if (signin) {
		await sweep(app, page, "07-signin", '.fr-signin-sheet [data-action="signin-later"]');
		await page.locator('.fr-signin-sheet [data-action="signin-later"]').click();
		await page.waitForSelector(".fr-root", { state: "detached", timeout: 30_000 });
		await setSize(app, [640, 420]);
		await page.waitForTimeout(600);
		await page.screenshot({ path: join(EVIDENCE, "08-finder-after-first-run-640x420.png") });
	} else check("the sign-in sheet arrived", false);
	check("no renderer errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (error) {
	check("the run finished without an exception", false, error instanceof Error ? error.message : String(error));
} finally {
	await app?.close().catch(() => undefined);
	removeFixtures();
	if (existsSync(WORK)) rmRetry(WORK);
}

writeFileSync(join(EVIDENCE, "summary.json"), `${JSON.stringify({ platform: process.platform, language: LANGUAGE, results }, null, 2)}\n`);
const failed = results.filter((result) => !result.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed (${process.platform}, ${LANGUAGE}); evidence in ${EVIDENCE}`);
process.exit(failed.length === 0 ? 0 : 1);
