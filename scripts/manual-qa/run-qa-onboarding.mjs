// Drives the zero-question first run end to end in the built app: the folder
// pre-scan, the keyword-only config write, the real first index (parsed mirror +
// MinSync's bundled SPLADE encoder, no dense model), the generated tour, and the
// sign-in sheet that ends the first run.
//
// There is now ONE window: the Finder window itself opens with the pending flag
// and hosts the first-run overlay (`.fr-root`), so this lane drives that window
// through `data-screen` = folders → setup → ready → tour → signin. No permission
// screen is shown: the folder screen offers the default folders switched on, the
// lane takes them as they are, and the run goes on by itself until the tour.
//
// The first run scans the OS's own default folders (Desktop, Documents,
// Downloads; cloud drives such as iCloud Drive are offered but switched off), and Electron resolves those from the OS — on macOS
// `HOME` in the launch env does not move `app.getPath("documents")` (verified) —
// so the fixtures go in this process's home. The QA runner boots a throwaway VM
// home, where that is disposable; a host run writes them into the real home, so
// existing files are never overwritten and every created file is removed at the
// end. AUTORAG_HOME / AUTORAG_CONFIG point inside a temp dir either way, so the
// user's own config and index are never touched.
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFirstRunFixtures } from "./first-run-fixtures.mjs";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { rmRetry } from "./platform.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/onboarding");
mkdirSync(EVIDENCE, { recursive: true });

const failures = [];
const check = (name, ok, detail = "") => {
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
	if (!ok) failures.push(name);
};
const info = (message) => console.log(`INFO ${message}`);
// The visible AI Agent tab (the lane runs in Korean, so its panel's label is not the English one `AI_PANEL` matches).
const AI_HOST = "[data-ai-tab]:not(.hidden)";

// ── fixtures ─────────────────────────────────────────────────────────────────
// Distinctive facts so the generated tour question (`demo`) and the duplicate
// family have real material; realistic Korean and English documents.
// The fixtures (Desktop and Documents of this home) are in `first-run-fixtures.mjs`.
// A host run writes the fixtures into the developer's real home and indexes whatever already lives
// there; the QA runner boots a throwaway VM home by default. Warn so a host run is never a surprise.
if (process.platform === "darwin") {
	const inVm = spawnSync("sysctl", ["-n", "kern.hv_vmm_present"], { encoding: "utf8" }).stdout?.trim() === "1";
	if (!inVm) console.warn("[onboarding] WARNING: not in a VM; the first run will scan and index this machine's real Desktop/Documents/Downloads");
}
const removeFixtures = writeFirstRunFixtures();

const WORK = mkdtempSync(join(tmpdir(), "autorag-onboarding-"));
const AUTORAG_HOME = join(WORK, "autorag-home");
const CONFIG = join(WORK, "config", "config.json");
mkdirSync(AUTORAG_HOME, { recursive: true });
mkdirSync(join(WORK, "config"), { recursive: true });
const env = {
	AUTORAG_HOME,
	AUTORAG_CONFIG: CONFIG,
	AUTORAG_SKIP_DUPEY_CHECK: "1",
};
const userDataDir = join(WORK, "user-data");

const errors = [];
/** Screenshot the window (the overlay and the Finder UI behind it) once its spring motion has settled. */
const shot = async (page, name) => {
	await page.waitForTimeout(900);
	await page.screenshot({ path: join(EVIDENCE, name) });
};
/** Read the overlay's current screen, or null once it is gone. */
const screen = (page) => page.evaluate(() => document.querySelector(".fr-root")?.getAttribute("data-screen") ?? null);
/** Wait for a coach bubble for `id`; false when it never arrives (an optional step was skipped). */
const stepArrives = (page, id, timeout = 12_000) =>
	page.waitForSelector(`.fr-coach[data-step="${id}"]`, { timeout }).then(() => true, () => false);
/**
 * The sunflower cursor is a zero-size marker (`.fr-cursor`, clicks pass through), so Playwright never calls it visible:
 * wait for it to be attached. It rides on every step (on the spotlight's corner when nothing is to be clicked); only a
 * click target (the send button, a citation chip) gets the blue ring, so the ring is what says "click here now".
 */
const waitCursor = (page, id, timeout = 30_000) =>
	page.waitForSelector(`.fr-cursor[data-target-step="${id}"] .fr-cursor-ring`, { state: "attached", timeout }).catch(async (error) => {
		const state = await page.evaluate(() => ({ coach: [...document.querySelectorAll(".fr-coach")].map((c) => ({ step: c.getAttribute("data-step"), text: c.textContent?.slice(0, 300), next: c.querySelector('[data-action="tour-next"]') !== null })), cursors: [...document.querySelectorAll(".fr-cursor")].map((c) => c.getAttribute("data-target-step")), cites: document.querySelectorAll(".cite").length, aiTab: document.querySelector("[data-ai-tab]:not(.hidden)")?.innerText?.slice(-3000), answer: [...document.querySelectorAll(".msg, .answer, [data-role=assistant], .assistant")].map((m) => m.textContent?.slice(0, 300)).slice(-2) }));
		console.log(`DIAG cursor ${id}: ${JSON.stringify(state)}`);
		await page.screenshot({ path: join(EVIDENCE, `diag-cursor-${id}.png`) }).catch(() => undefined);
		throw error;
	});
/** What the cursor stands on, as a person would see it: the viewport point and the control under it. */
const cursorAim = (page, id) =>
	page.evaluate((step) => {
		const cursor = document.querySelector(`.fr-cursor[data-target-step="${step}"]`);
		if (!(cursor instanceof HTMLElement)) return null;
		const x = Number.parseFloat(cursor.style.left);
		const y = Number.parseFloat(cursor.style.top);
		const under = document.elementFromPoint(x, y);
		return { x, y, under: under?.closest("button.send, .cite")?.className ?? null };
	}, id);

/** Per-step assertions on the surface the coach points at. */
const checkStep = async (page, id) => {
	if (id === "ask" || id === "cite") {
		// The cite ring comes when the demo answer is done: a real answer from the chosen AI (Dazzi's cloud by default)
		// that reads the demo files first, so it takes what the network and the machine take (over 30 s on the Windows runner).
		const since = Date.now();
		await waitCursor(page, id, id === "cite" ? 180_000 : 30_000);
		if (id === "cite") info(`the demo answer was ready for its citation after ${Math.round((Date.now() - since) / 1000)} s`);
		check(`the ${id} step guides with an animated cursor and hides Next`, (await page.locator(`.fr-cursor[data-target-step="${id}"]`).count()) === 1 && (await page.locator(`.fr-coach[data-step="${id}"] [data-action="tour-next"]`).count()) === 0);
		const aim = await cursorAim(page, id);
		check(`the ${id} cursor stands on ${id === "ask" ? "the send button" : "a citation chip"}`, aim !== null && (id === "ask" ? /\bsend\b/u.test(aim.under ?? "") : /\bcite\b/u.test(aim.under ?? "")), JSON.stringify(aim));
	}
	if (id === "ask") check("the ask step typed the demo question into the composer", (await page.locator(`${AI_HOST} form.composer textarea`).inputValue()).trim().length > 0);
	if (id === "cite") check("the cite step points at a citation chip", (await page.locator(".cite").count()) > 0);
	if (id === "evidence") check("the evidence step frames the inspector column", (await page.locator(".inspector-column").count()) === 1);
};
/** Move past a coach step: click where the cursor stands, or click Next on readout steps. */
const advance = async (page, id) => {
	if (id === "ask" || id === "cite") {
		await waitCursor(page, id);
		const target = await cursorAim(page, id);
		if (target === null || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
			throw new Error(`cursor for ${id} has no target coordinates`);
		}
		await page.evaluate(() => {
			window.__diagClick = [];
			const describe = (node) => (node instanceof Element ? `${node.tagName.toLowerCase()}.${String(node.className).slice(0, 60)} [${node.textContent?.trim().slice(0, 30)}]` : String(node));
			for (const type of ["pointerdown", "pointerup", "click"]) document.addEventListener(type, (event) => window.__diagClick.push({ type, x: event.clientX, y: event.clientY, target: describe(event.target) }), { capture: true, once: true });
		});
		const before = await page.evaluate(([x, y]) => { const node = document.elementFromPoint(x, y); return node === null ? null : `${node.tagName.toLowerCase()}.${String(node.className).slice(0, 60)}`; }, [target.x, target.y]);
		await page.mouse.click(target.x, target.y);
		console.log(`DIAG click ${id}: aim=${JSON.stringify(target)} under=${before} viewport=${JSON.stringify(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]))} events=${JSON.stringify(await page.evaluate(() => window.__diagClick))}`);
		return;
	}
	return page.locator(`.fr-coach[data-step="${id}"] [data-action="tour-next"]`).click();
};

// The tour's own order (tourSteps in src/renderer/src/first-run/tour.ts); "anything" is a readout step with Next.
const DEMO_STEPS = ["ask", "cite", "evidence", "anything"];
let app;
try {
	app = await launchFinder({ userDataDir, env, onboarding: true, language: "ko" });
	for (const stream of [app.process().stdout, app.process().stderr]) stream?.on("data", (chunk) => { for (const line of String(chunk).split(/\r?\n/)) if (/tool|agent|error|warn|bash|sandbox|read|minsync|jikji|timeout|librarian|account|guest|dazzi|provider|auth|search|answer|fail/i.test(line)) console.log(`APP ${line.slice(0, 400)}`); });
	const page = await finderWindow(app, 30_000);
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});

	await page.waitForSelector(".fr-root[data-screen]", { timeout: 30_000 });
	info(`the first run opened on the ${await screen(page)} screen`);

	check("no permission screen blocks the first run", (await screen(page)) !== "permission" && (await page.locator('[data-action="open-fda"]').count()) === 0);

	// ai: where answers are made, Dazzi's cloud chosen by default; Continue goes straight to the folders.
	await page.waitForSelector('.fr-root[data-screen="ai"] [data-action="ai-continue"]', { timeout: 60_000 });
	const cloudChosen = await page.locator('.fr-ai-tile[data-choice="cloud"][aria-checked="true"]').count();
	check("the AI choice screen opens with the cloud chosen", cloudChosen === 1, String(cloudChosen));
	await shot(page, "00-ai.png");
	await page.locator('[data-action="ai-continue"]').click();

	// folders: the folders the run will read, switched on, before anything is read.
	await page.waitForSelector('.fr-root[data-screen="folders"]', { timeout: 60_000 });
	await page.waitForSelector(".fr-folders .fr-folder-chip", { timeout: 30_000 });
	const chipsOn = await page.locator('.fr-folders .fr-folder-chip[aria-pressed="true"]').count();
	check("the folder screen offers at least one folder switched on", chipsOn > 0, String(chipsOn));
	// A cloud drive (iCloud Drive, Google Drive, Dropbox, OneDrive) is never switched on before the person does it.
	const cloudOn = await page.locator('.fr-folders .fr-folder-chip[aria-pressed="true"]').evaluateAll((chips) =>
		chips.map((chip) => chip.textContent?.trim() ?? "").filter((label) => /iCloud|Google Drive|Dropbox|OneDrive/i.test(label)),
	);
	check("no cloud drive is switched on by default", cloudOn.length === 0, cloudOn.join(", "));
	await shot(page, "01-folders.png");
	await page.locator('[data-action="folders-start"]').click();

	// setup: one progress bar while main pre-scans, plans exclusions, writes the
	// keyword-only config, runs the first index and prepares the tour.
	await page.waitForSelector('.fr-root[data-screen="setup"]', { timeout: 60_000 });
	await page.waitForSelector('.fr-setup [role="progressbar"]', { timeout: 60_000 });
	check("the setup screen shows a title", (await page.locator(".fr-setup h1.fr-title").count()) === 1);
	await shot(page, "02-setup-start.png");
	const progress = () => page.evaluate(() => Number(document.querySelector('.fr-setup [role="progressbar"]')?.getAttribute("aria-valuenow") ?? 0));
	await page.waitForFunction(() => Number(document.querySelector('.fr-setup [role="progressbar"]')?.getAttribute("aria-valuenow") ?? 0) > 0, null, { timeout: 180_000 });
	check("the setup progress bar advances past 0", (await progress()) > 0, String(await progress()));
	await shot(page, "03-setup-progress.png");
	check("the setup screen never failed", (await page.locator('[data-action="setup-retry"]').count()) === 0, await page.locator(".fr-setup").innerText().catch(() => ""));

	// ready: the run finished on its own, whatever the balance of the default folders.
	// A run that stops (the setup screen then offers its retry) will never reach ready: say why at once instead of waiting it out.
	await page.waitForSelector('.fr-root[data-screen="ready"], [data-action="setup-retry"]', { timeout: 600_000 });
	if ((await page.locator('[data-action="setup-retry"]').count()) > 0) {
		const stopped = await page.evaluate(() => window.autorag.onboarding.status());
		check("the first index finished without stopping", false, `stage=${stopped.stage} progress=${stopped.progress} error=${stopped.error}`);
	}
	await page.waitForSelector('.fr-root[data-screen="ready"]', { timeout: 30_000 });
	check("the ready screen is shown", (await page.locator(".fr-ready").count()) === 1);
	const status = await page.evaluate(() => window.autorag.onboarding.status());
	info(`ready in ${status.finishedAt ?? "?"} (started ${status.startedAt ?? "?"}); demo=${status.demo === null ? "none" : "yes"}`);
	check("the run reached the ready stage", status.stage === "ready", JSON.stringify(status.stage));
	check("the progress bar reached 100", status.progress === 100, String(status.progress));
	check("the ready stage carries no error", status.error === null, String(status.error));
	check("the ready screen offers the start button", (await page.locator('.fr-ready [data-action="first-run-start"]').count()) === 1);
	await shot(page, "04-ready.png");

	// the tour: Enter (or the button) plays the Ready → Finder reveal (about five
	// seconds); at its dim the tour opens on its first coach mark with no welcome
	// cinema, then every coach mark the data supports. A run without a duplicate
	// family has no duplicates/versions.
	await page.keyboard.press("Enter");
	// The reveal runs before the tour mounts; click only if Enter did not start it.
	const viaEnter = await page.waitForSelector('.fr-root[data-screen="tour"]', { timeout: 15_000 }).then(() => true, () => false);
	if (!viaEnter) await page.locator('[data-action="first-run-start"]').click();
	check("Enter on the ready screen starts the tour", viaEnter);
	await page.waitForSelector('.fr-root[data-screen="tour"]', { timeout: 15_000 });
	check("the reveal hands over to the tour without the welcome cinema", (await page.locator(".fr-cinema").count()) === 0);
	await page.screenshot({ path: join(EVIDENCE, "05-tour-start.png") });
	// The tour opens on the AI Agent tab alone (one pane, its chat on screen): nothing asks for a pane drag.
	const layout = await page.evaluate((host) => ({ panes: document.querySelectorAll(".workspace-pane").length, composer: document.querySelectorAll(`${host} form.composer`).length, tabs: [...document.querySelectorAll(".workspace-pane [role=tab]")].map((tab) => tab.textContent?.trim() ?? "") }), AI_HOST);
	check("the window shows the AI Agent alone in one pane", layout.panes === 1 && layout.composer === 1, JSON.stringify(layout));
	const walked = [];
	for (const id of DEMO_STEPS) {
		if (!(await stepArrives(page, id))) {
			info(`tour step ${id} was skipped (no demo question)`);
			break;
		}
		walked.push(id);
		await checkStep(page, id);
		await shot(page, `06-tour-${id}.png`);
		await advance(page, id);
	}
	info(`tour walked: ${walked.join(" → ")}`);
	check("the tour never asks for a pane drag", !walked.some((id) => id === "splitBottom" || id === "mergePane"));

	// signin: the end of the first run. Signing in is real; the lane takes
	// "나중에 할게요" so it never needs an account. No plan is offered here.
	await page.waitForSelector('.fr-root[data-screen="signin"]', { timeout: 30_000 });
	check("the sign-in sheet is shown", (await page.locator(".fr-signin-sheet").count()) === 1);
	check("no plan picker is shown", (await page.locator(".fr-signin-sheet [data-plan]").count()) === 0);
	check("Google, GitHub, and email sign-in are offered", (await page.locator(".fr-signin-sheet [data-signin]").count()) === 3, String(await page.locator(".fr-signin-sheet [data-signin]").count()));
	await shot(page, "07-signin.png");
	await page.locator('.fr-signin-sheet [data-action="signin-later"]').click();

	// the overlay leaves (the Finder is already usable behind it) and the first
	// run is marked done.
	await page.waitForSelector(".fr-root", { state: "detached", timeout: 30_000 });
	check("the first-run overlay is gone after the tour", (await page.locator(".fr-root").count()) === 0);
	check("the Finder is usable behind the finished first run", await page.locator(".sidebar__item").first().isVisible());

	// the keyword-only first run: parsed mirror + SPLADE, no dense embedder.
	if (existsSync(CONFIG)) {
		const raw = JSON.parse(readFileSync(CONFIG, "utf8"));
		check("keyword-only: semantic search is off in the shared config", raw.appIndexing?.semanticSearch === false, JSON.stringify(raw.appIndexing));
		check("keyword-only: no dense embedder was written", raw.minSync?.embedder === undefined, JSON.stringify(raw.minSync));
		check("the default folders were written as search paths", Array.isArray(raw.searchPaths) && raw.searchPaths.length > 0, JSON.stringify(raw.searchPaths));
		check("the first index lives under AUTORAG_HOME", String(raw.workspacePath ?? "").startsWith(AUTORAG_HOME), String(raw.workspacePath));
		check("keyword-only: the parsed mirror exists", existsSync(join(AUTORAG_HOME, "workspace", ".autorag", "parsed", "stage")) && existsSync(join(AUTORAG_HOME, "workspace", ".autorag", "parsed", "files")));
	} else {
		check("the first run wrote the shared config", false, `${CONFIG} is missing`);
	}

	// a relaunch on the same profile must go straight to the Finder.
	await page.screenshot({ path: join(EVIDENCE, "08-finder-after-first-run.png") });
	await app.close();
	app = undefined;
	app = await launchFinder({ userDataDir, env, onboarding: true, language: "ko" });
	const relaunched = await finderWindow(app, 30_000);
	await relaunched.waitForSelector(".sidebar__item", { timeout: 30_000 }).catch(() => undefined);
	await relaunched.waitForTimeout(1500);
	check("a relaunch on the same profile shows no first-run overlay", (await relaunched.locator(".fr-root").count()) === 0);
	await relaunched.screenshot({ path: join(EVIDENCE, "09-relaunch-no-overlay.png") });

	check("no renderer errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (error) {
	failures.push(String(error));
	console.error(error);
} finally {
	// The first index leaves background helpers pointing into WORK (fsearch-cli
	// watch); kill them by their command line before deleting it.
	const killHelpers = () => {
		if (process.platform !== "win32") spawnSync("pkill", ["-9", "-f", WORK]);
	};
	killHelpers();
	if (app !== undefined) {
		const pid = app.process().pid;
		const closed = await Promise.race([app.close().then(() => true, () => true), new Promise((resolve) => setTimeout(() => resolve(false), 30_000))]);
		if (!closed && pid !== undefined) {
			info("the app did not close within 30s; killing its process tree");
			if (process.platform === "win32") spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)]);
			else spawnSync("pkill", ["-9", "-P", String(pid)]);
		}
	}
	killHelpers();
	// Remove only the fixture files this lane created; never the folders or a developer's own files.
	removeFixtures();
	rmRetry(WORK);
}
console.log(failures.length === 0 ? "onboarding QA passed" : `onboarding QA FAILED: ${failures.join("; ")}`);
process.exit(failures.length === 0 ? 0 : 1);
