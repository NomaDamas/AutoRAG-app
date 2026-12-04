/**
 * Manual QA: the Inspector's file-action row follows the file's own type.
 *
 * The row is one line of icon buttons (index, Trash, copy path, then what the type suggests; the ones that do not
 * fit fold into a "More" menu), so the lane reads actions by id through ./inspector-actions.mjs. "Open" and
 * "AI Summary" are no longer in the row (a double click opens; the chat composer summarizes).
 *
 * Proves, against the real app (production build, isolated HOME and userData):
 *  1. a text file offers Open With / Compress / Share (type-specific part of the row) after the always-present
 *     Trash and copy-path buttons — and no Quick Look, Open or AI Summary button
 *  2. a single file offers Compress (one menu, ZIP / 7z) but a folder does not; a multi-selection offers
 *     Compress (+ Share) and its ZIP / 7z items write one real zip / 7z of every row
 *  3. a zip offers Extract, which restores the folder
 *  4. a PNG offers Change Format -> JPEG (real sips) and Reduce Resolution -> Max presets
 *  4b. an iPhone-style IMG_0001.HEIC (macOS only: sips writes the fixture)
 *     offers JPEG first plus PNG/AVIF/GIF/TIFF/BMP, never HEIC itself, and
 *     Convert to JPEG / GIF write real JPEG / GIF bytes
 *  5. a MOV offers Convert Video -> MP4, which writes an MP4 (real ffmpeg)
 *  6. Share opens the sheet without erroring (macOS only; button hidden elsewhere)
 *
 * Fixture: a fixed QA root passed through AUTORAG_QA_ROOT, plus tiny real files
 * (a base64 PNG, a folder, a zip built with the app's own fflate, and — when
 * ffmpeg exists — a one-second test clip).
 * Evidence: .omo/evidence/ai-finder-app/file-actions/.
 * Run from the repo root after `bun run build`:
 *   bun scripts/manual-qa/run-qa-finder-file-actions.mjs
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, zipSync } from "fflate";
import { finderWindow, launchFinder } from "./launch-finder.mjs";
import { isMac, rmRetry } from "./platform.mjs";
import { actionIds, clickAction, typeActionIds, variantLabels, waitForActionRow } from "./inspector-actions.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const EVIDENCE = join(REPO, ".omo", "evidence", "ai-finder-app", "file-actions");
rmSync(EVIDENCE, { recursive: true, force: true });
mkdirSync(EVIDENCE, { recursive: true });

const HOME = join(tmpdir(), "ulw-actions-home");
const QA_ROOT = join(HOME, "ActionsQA");
const USER_DATA = join(tmpdir(), "ulw-actions-data");
rmSync(HOME, { recursive: true, force: true });
rmSync(USER_DATA, { recursive: true, force: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A real (tiny) PNG, so sips has something to decode. */
const PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

function hasFfmpeg() {
	try {
		execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

function fixture() {
	mkdirSync(join(QA_ROOT, "docs"), { recursive: true });
	writeFileSync(join(QA_ROOT, "notes.txt"), "hello action\n");
	writeFileSync(join(QA_ROOT, "multi-a.txt"), "multi a\n");
	writeFileSync(join(QA_ROOT, "multi-b.txt"), "multi b\n");
	writeFileSync(join(QA_ROOT, "photo.png"), PNG_1X1);
	writeFileSync(join(QA_ROOT, "docs", "readme.md"), "# docs\n");
	// An iPhone-style photo: sips encodes the HEIC (Windows ffmpeg rarely has a heif muxer).
	if (isMac) {
		execFileSync("sips", ["-z", "64", "64", join(QA_ROOT, "photo.png"), "--out", join(QA_ROOT, "seed.png")], { stdio: "ignore" });
		execFileSync("sips", ["-s", "format", "heic", join(QA_ROOT, "seed.png"), "--out", join(QA_ROOT, "IMG_0001.HEIC")], { stdio: "ignore" });
		rmSync(join(QA_ROOT, "seed.png"));
	}
	writeFileSync(
		join(QA_ROOT, "bundle.zip"),
		zipSync({
			"bundle/": new Uint8Array(0),
			"bundle/inside.txt": new Uint8Array(Buffer.from("inside")),
		}),
	);
	if (hasFfmpeg()) {
		execFileSync(
			"ffmpeg",
			["-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x64:rate=5", "-pix_fmt", "yuv420p", join(QA_ROOT, "clip.mov")],
			{ stdio: "ignore" },
		);
	}
}

function check(label, value, expected) {
	const ok = value === expected;
	console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${JSON.stringify(value)} (expected ${JSON.stringify(expected)})`);
	if (!ok) process.exitCode = 1;
}

async function waitFor(predicate, { timeoutMs = 20000, label, stepMs = 100 } = {}) {
	const deadline = Date.now() + timeoutMs;
	let last;
	while (Date.now() < deadline) {
		last = await predicate();
		if (last) return last;
		await sleep(stepMs);
	}
	throw new Error(`timed out waiting for ${label} (last: ${JSON.stringify(last)})`);
}

/** The type-specific action ids the Inspector offers (visible and folded into More), in order. */
const typeActions = typeActionIds;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Focus one QA file: the QA root has no sidebar entry, so search reaches it —
 * every location is searched and each hit is an absolute path the Inspector
 * actions operate on.
 */
async function selectFile(page, name) {
	const input = page.locator(".sidebar-search input");
	await input.click();
	await input.fill(name);
	await input.press("Enter");
	const row = page
		.locator('[role="row"]')
		.filter({ has: page.locator(".row__label", { hasText: new RegExp(`^${escapeRegExp(name)}$`) }) })
		.first();
	await row.waitFor({ timeout: 15_000 });
	await row.click();
	// The row of the previous selection is still on screen until the inspector shows this file.
	await page.locator(".inspector .preview-title", { hasText: name }).first().waitFor({ timeout: 15_000 });
	await waitForActionRow(page);
}

/** Search "multi-" and select both result rows (click, then shift-click), so the Inspector shows the multi-selection. */
async function selectBoth(page) {
	const input = page.locator(".sidebar-search input");
	await input.click();
	await input.fill("multi-");
	await input.press("Enter");
	const rowOf = (name) =>
		page
			.locator('[role="row"]')
			.filter({ has: page.locator(".row__label", { hasText: new RegExp(`^${escapeRegExp(name)}$`) }) })
			.first();
	await rowOf("multi-a.txt").waitFor({ timeout: 15_000 });
	await rowOf("multi-a.txt").click();
	await rowOf("multi-b.txt").click({ modifiers: ["Shift"] });
	// Only the multi-selection card stacks papers.
	await page.locator(".inspector .preview-stack").waitFor({ timeout: 15_000 });
	await waitForActionRow(page);
}

fixture();
const ffmpeg = hasFfmpeg();
/** The share sheet is macOS-only; the Windows button is hidden by capability. */
const canShare = isMac;
/** PNG conversion/resize needs sips (macOS) or the ffmpeg image backend (Windows). */
const expectsImage = isMac || ffmpeg;
console.log(`INFO ffmpeg ${ffmpeg ? "present" : "missing"}`);

const app = await launchFinder({
	userDataDir: USER_DATA,
	env: { HOME, USERPROFILE: HOME, AUTORAG_QA_ROOT: QA_ROOT },
});
try {
	const page = await finderWindow(app);
	page.setViewportSize({ width: 1500, height: 900 });
	await page.waitForSelector(".toolbar-title", { timeout: 60_000 });
	await page.waitForSelector(".sidebar-search input", { timeout: 30_000 });

	// 1. Text file: the base set. Share only appears where the OS has a share sheet.
	//    Open and AI Summary left the row on purpose; Trash and copy path are always in it.
	await selectFile(page, "notes.txt");
	// The type's actions arrive with main's capability probe (ffmpeg, image and size engines), which can answer after the
	// row first draws on a cold start; Open with is always offered, so its arrival is the probe's. A probe that never
	// answers fails here, by name.
	let textActions = await typeActions(page);
	for (const deadline = Date.now() + 20_000; !textActions.includes("openWith") && Date.now() < deadline; textActions = await typeActions(page)) await sleep(500);
	check("the capability probe answered (Open with is offered)", textActions.includes("openWith"), true);
	// 편집하기 (#668) leads the row for a file the document editor opens.
	const expectedTextActions = canShare ? ["edit", "openWith", "compress", "share"] : ["edit", "openWith", "compress"];
	check("text actions", JSON.stringify(textActions), JSON.stringify(expectedTextActions));
	const textRow = await actionIds(page);
	check("row has Trash and copy path", textRow.includes("trash") && textRow.includes("copyPath"), true);
	check("no Quick Look / Open / AI Summary button", textRow.some((id) => ["quickLook", "open", "askAi"].includes(id)), false);
	await page.screenshot({ path: join(EVIDENCE, "1-text-actions.png") });
	await selectFile(page, "docs");
	check("single folder has no Compress", (await typeActions(page)).includes("compress"), false);

	// 2. A multi-selection offers Compress (and Share) as one menu button; each item writes one real archive.
	await selectBoth(page);
	check("multi-selection offers Compress", JSON.stringify(await typeActions(page)), JSON.stringify(canShare ? ["compress", "share"] : ["compress"]));
	await clickAction(page, "compress");
	const compressItems = await variantLabels(page);
	check("compress menu offers zip and 7z", JSON.stringify(compressItems), JSON.stringify(["Compress as ZIP", "Compress as 7z"]));
	await sleep(1200);
	check("compress menu is still open after settling", await page.locator('[role="menu"][aria-label="More actions"]').count(), 1);
	await page.screenshot({ path: join(EVIDENCE, "2a-compress-menu.png") });
	await page.getByRole("menuitem", { name: "Compress as ZIP", exact: true }).click();
	const zipPath = join(QA_ROOT, "Archive.zip");
	await waitFor(() => existsSync(zipPath), { label: "Archive.zip to appear" });
	await sleep(300);
	check("compress as zip wrote one zip holding both files", JSON.stringify(Object.keys(unzipSync(new Uint8Array(readFileSync(zipPath)))).sort()), JSON.stringify(["multi-a.txt", "multi-b.txt"]));
	check("compress as zip wrote no 7z", existsSync(join(QA_ROOT, "Archive.7z")), false);
	await page.waitForSelector(".toast", { timeout: 5000 }).catch(() => {});
	await page.screenshot({ path: join(EVIDENCE, "2b-compressed-zip.png") });

	await selectBoth(page);
	await clickAction(page, "compress");
	await page.getByRole("menuitem", { name: "Compress as 7z", exact: true }).click();
	const sevenPath = join(QA_ROOT, "Archive.7z");
	await waitFor(() => existsSync(sevenPath), { label: "Archive.7z to appear" });
	await sleep(300);
	check("compress as 7z wrote 7z bytes", readFileSync(sevenPath).subarray(0, 6).toString("hex"), "377abcaf271c");
	await page.waitForSelector(".toast", { timeout: 5000 }).catch(() => {});
	await page.screenshot({ path: join(EVIDENCE, "2c-compressed-7z.png") });

	// 3. A zip extracts in place.
	await selectFile(page, "bundle.zip");
	check("zip offers extraction", (await typeActions(page)).includes("extract"), true);
	await clickAction(page, "extract");
	await waitFor(() => existsSync(join(QA_ROOT, "bundle", "inside.txt")), { label: "the extracted folder" });
	check("extract restored the folder", existsSync(join(QA_ROOT, "bundle", "inside.txt")), true);

	// 4. PNG -> image menu -> JPEG (sips on macOS, ffmpeg on Windows).
	if (expectsImage) {
		await selectFile(page, "photo.png");
		const pngActions = await typeActions(page);
		check("png offers the format and resolution menus", pngActions.includes("imageConvert") && pngActions.includes("imageResize"), true);
		await clickAction(page, "imageResize");
		const resizeItems = await variantLabels(page);
		check("resolution menu offers Max presets", resizeItems.length > 0 && resizeItems.every((label) => label.startsWith("Max ")), true);
		await page.keyboard.press("Escape");
		await clickAction(page, "imageConvert");
		const imageItems = await variantLabels(page);
		check("format menu has a JPEG target", imageItems.includes("Convert to JPEG"), true);
		// The menu rises in over `--dur-menu`; shoot it settled, not mid-animation.
		await sleep(400);
		await page.screenshot({ path: join(EVIDENCE, "3-image-menu.png") });
		await page.getByRole("menuitem", { name: "Convert to JPEG", exact: true }).click();
		await waitFor(() => existsSync(join(QA_ROOT, "photo.jpg")), { label: "photo.jpg" });
		check("convert wrote a JPEG", existsSync(join(QA_ROOT, "photo.jpg")), true);
	} else {
		check("png hides the image menu without an image engine", (await typeActions(page)).includes("imageConvert"), false);
		console.log("SKIP image convert checks: no sips or ffmpeg image engine");
	}

	// 4b. HEIC -> JPEG / GIF through sips, checked by the bytes actually written.
	if (isMac) {
		const imageMenuItems = async () => {
			await selectFile(page, "IMG_0001.HEIC");
			await clickAction(page, "imageConvert");
			return variantLabels(page);
		};
		const heicItems = await imageMenuItems();
		console.log(`heic menu: ${heicItems.join(" | ")}`);
		check("heic menu leads with JPEG", heicItems[0], "Convert to JPEG");
		for (const label of ["Convert to PNG", "Convert to AVIF", "Convert to GIF", "Convert to TIFF", "Convert to BMP"]) {
			check(`heic menu offers ${label}`, heicItems.includes(label), true);
		}
		check("heic menu omits its own format", heicItems.includes("Convert to HEIC"), false);
		await sleep(400);
		await page.screenshot({ path: join(EVIDENCE, "3b-heic-menu.png") });
		await page.getByRole("menuitem", { name: "Convert to JPEG", exact: true }).click();
		const heicJpeg = join(QA_ROOT, "IMG_0001.jpg");
		await waitFor(() => existsSync(heicJpeg), { label: "IMG_0001.jpg" });
		await sleep(300);
		check("heic -> jpg wrote JPEG bytes", readFileSync(heicJpeg).subarray(0, 3).toString("hex"), "ffd8ff");
		await page.waitForSelector(".toast", { timeout: 5000 }).catch(() => {});
		await page.screenshot({ path: join(EVIDENCE, "3c-heic-converted.png") });

		await imageMenuItems();
		await page.getByRole("menuitem", { name: "Convert to GIF", exact: true }).click();
		const heicGif = join(QA_ROOT, "IMG_0001.gif");
		await waitFor(() => existsSync(heicGif), { label: "IMG_0001.gif" });
		await sleep(300);
		check("heic -> gif wrote GIF bytes", readFileSync(heicGif).subarray(0, 3).toString("latin1"), "GIF");
	} else {
		console.log("SKIP heic checks: the HEIC fixture needs macOS sips");
	}

	// 5. MOV -> MP4 through ffmpeg.
	if (ffmpeg) {
		await selectFile(page, "clip.mov");
		check("mov offers container conversion", (await typeActions(page)).includes("videoConvert"), true);
		await clickAction(page, "videoConvert");
		const videoItems = await variantLabels(page);
		check("video menu drops the current container", videoItems.includes("Convert to MP4") && !videoItems.includes("Convert to MOV"), true);
		await page.getByRole("menuitem", { name: "Convert to MP4", exact: true }).click();
		await waitFor(() => existsSync(join(QA_ROOT, "clip.mp4")), { label: "clip.mp4", timeoutMs: 60_000 });
		check("remux wrote an MP4", existsSync(join(QA_ROOT, "clip.mp4")), true);
		await page.screenshot({ path: join(EVIDENCE, "4-video-actions.png") });
	} else {
		console.log("SKIP video checks: ffmpeg is not installed");
	}

	// 6. 공유 opens the sheet on macOS; elsewhere the capability hides the button.
	await selectFile(page, "notes.txt");
	if (canShare) {
		await clickAction(page, "share");
		await sleep(800);
		const toast = await page.locator(".toast").allInnerTexts();
		check("share did not error", toast.some((text) => text.includes("does not support") || text.includes("Error")), false);
		await page.screenshot({ path: join(EVIDENCE, "5-share.png") });
	} else {
		check("share button is absent without a share sheet", (await typeActions(page)).includes("share"), false);
	}

	// 7. 다른 앱으로 열기 opens an in-app menu of the applications the OS
	// registers for the file's type, with 기타… last. Only 기타… reaches the
	// native chooser — a native modal, so the assertion is that the renderer
	// survives it; the sheet goes away with the process when the run ends.
	await selectFile(page, "photo.png");
	await clickAction(page, "openWith");
	const menu = page.getByRole("menu", { name: "More actions" });
	await menu.waitFor({ state: "visible", timeout: 10_000 });
	const labels = await menu.getByRole("menuitem").allInnerTexts();
	console.log(`open-with menu: ${labels.join(" | ")}`);
	check("open-with menu ends with Other…", labels.at(-1)?.trim(), "Other…");
	if (process.platform === "darwin") {
		check("open-with menu suggests the OS's applications before Other…", labels.length > 1, true);
	}
	check("open-with Other… is visible without scrolling", await menu.getByRole("menuitem", { name: "Other…" }).isVisible() && (await menu.getByRole("menuitem", { name: "Other…" }).evaluate((node) => { const box = node.getBoundingClientRect(); return box.bottom <= window.innerHeight && box.top >= 0; })), true);
	await sleep(600);
	await page.screenshot({ path: join(EVIDENCE, "6-open-with-menu.png") });
	await menu.getByRole("menuitem", { name: "Other…" }).click();
	await sleep(1500);
	const responsive = await page.evaluate(() => document.querySelectorAll(".inspector-file-actions").length === 1);
	check("open-with chooser leaves the window responsive", responsive, true);
	await page.screenshot({ path: join(EVIDENCE, "6-open-with.png") });

	await page.screenshot({ path: join(EVIDENCE, "7-final.png") });
} finally {
	// The macOS ShareMenu's native tracking session (and the open-with sheet)
	// outlives the checks and blocks even `app.exit(0)` — only killing the
	// Electron process ends it. All assertions and screenshots are done here.
	try {
		process.kill(app.process().pid, "SIGKILL");
	} catch {
		// Already gone.
	}
	await app.close().catch(() => undefined);
}

// Cleanup: only this run's own artifacts.
rmRetry(HOME);
rmRetry(USER_DATA);
console.log(`EVIDENCE ${EVIDENCE}`);
console.log(process.exitCode === 1 ? "RESULT FAIL" : "RESULT PASS");
