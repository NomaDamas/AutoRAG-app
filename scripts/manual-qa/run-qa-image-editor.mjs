import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/qa-image-editor");
mkdirSync(EVIDENCE, { recursive: true });

function crc32(buf) {
	let crc = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		crc ^= buf[i];
		for (let bit = 0; bit < 8; bit++) {
			crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length, 0);
	const typeBuf = Buffer.from(type, "ascii");
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
	return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSamplePng(width, height) {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const raw = Buffer.alloc((width * 4 + 1) * height);
	for (let y = 0; y < height; y++) {
		const rowOff = y * (width * 4 + 1);
		raw[rowOff] = 0;
		for (let x = 0; x < width; x++) {
			const off = rowOff + 1 + x * 4;
			const inCard = x > 40 && x < width - 40 && y > 40 && y < height - 40;
			raw[off] = inCard ? Math.round((x / width) * 200 + 40) : 34;
			raw[off + 1] = inCard ? Math.round((y / height) * 180 + 50) : 48;
			raw[off + 2] = inCard ? 210 : 78;
			raw[off + 3] = 255;
		}
	}
	const idat = deflateSync(raw);
	return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

function readPngDimensions(filePath) {
	const buf = readFileSync(filePath);
	if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50) return null;
	return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

const failures = [];
const check = (name, ok, detail = "") => {
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
	if (!ok) failures.push(name);
};

const WORK = mkdtempSync(join(tmpdir(), "dazzi-qa-image-editor-"));
const HOME_DIR = join(WORK, "home");
const DOCS_DIR = join(HOME_DIR, "Documents");
const USER_DATA = join(WORK, "user-data");
const CONFIG = join(WORK, "config.json");

for (const folder of ["Desktop", "Documents", "Downloads", "Music", "Movies", "Pictures", ".Trash"]) {
	mkdirSync(join(HOME_DIR, folder), { recursive: true });
}

const PHOTO_PATH = join(DOCS_DIR, "photo.png");
writeFileSync(PHOTO_PATH, createSamplePng(400, 300));
const initialDims = readPngDimensions(PHOTO_PATH);
check("fixture-created", initialDims?.width === 400 && initialDims?.height === 300, JSON.stringify(initialDims));

writeFileSync(
	CONFIG,
	`${JSON.stringify({ searchPaths: [DOCS_DIR], workspacePath: join(WORK, "workspace"), memoryPath: join(WORK, "memory.json"), jikji: false }, null, 2)}\n`,
);

const app = await launchFinder({
	userDataDir: USER_DATA,
	language: "ko",
	env: {
		HOME: HOME_DIR,
		AUTORAG_CONFIG: CONFIG,
		AUTORAG_QA_ROOT: DOCS_DIR,
		AUTORAG_SKIP_DUPEY_CHECK: "1",
		ELECTRON_RENDERER_URL: "",
	},
});

try {
	const win = await finderWindow(app, 30_000);
	win.setDefaultTimeout(30_000);
	await win.setViewportSize({ width: 1280, height: 820 });

	const rowFor = (name) =>
		win
			.locator('[role="row"]')
			.filter({ has: win.locator(".row__label", { hasText: new RegExp(`^${name.replace(/\./g, "\\.")}$`) }) })
			.first();

	await win.locator(".sidebar .sidebar__item", { hasText: "문서" }).click();
	const row = rowFor("photo.png");
	await row.waitFor({ state: "visible", timeout: 20_000 });

	await row.click({ modifiers: ["Alt"] });

	const editor = win.locator('[data-editor-surface="image"]');
	await editor.waitFor({ state: "visible", timeout: 15_000 });
	check("alt-click-opens-image-editor", true, "data-editor-surface=image visible");

	const stage = win.locator('[data-image-stage="true"]');
	await stage.waitFor({ state: "visible", timeout: 15_000 });
	const stageBox = await stage.boundingBox();
	check("konva-stage-rendered", stageBox !== null && stageBox.width > 100 && stageBox.height > 100, JSON.stringify(stageBox));

	const footerDims = win.locator("[data-image-dimensions]");
	await footerDims.waitFor({ state: "visible", timeout: 10_000 });
	check("initial-dimensions-400x300", (await footerDims.getAttribute("data-image-dimensions")) === "400x300", await footerDims.textContent());

	await win.screenshot({ path: join(EVIDENCE, "01-opened-light.png") });

	await win.locator('[data-image-action="rotate-right"]').click();
	await win.locator('[data-image-dimensions="300x400"]').waitFor({ state: "visible", timeout: 5_000 });
	check("rotate-right-swaps-dims", true, await footerDims.textContent());
	await win.locator('[data-save-state="unsaved"]').first().waitFor({ state: "visible", timeout: 5_000 });
	check("dirty-badge-unsaved", true);

	const box = await stage.boundingBox();
	await win.locator('[data-image-action="color"]').click();
	await win.locator('[data-rgb-color-picker="true"]').waitFor({ state: "visible", timeout: 5_000 });
	await win.screenshot({ path: join(EVIDENCE, "02a-rgb-picker.png") });
	await win.locator('[data-image-action="color"]').click();

	await win.locator('[data-image-tool="arrow"]').click();
	await win.mouse.move(box.x + 40, box.y + 40);
	await win.mouse.down();
	await win.mouse.move(box.x + 160, box.y + 110, { steps: 6 });
	await win.mouse.up();

	await win.locator('[data-image-tool="rect"]').click();
	await win.mouse.move(box.x + 60, box.y + 140);
	await win.mouse.down();
	await win.mouse.move(box.x + 210, box.y + 230, { steps: 6 });
	await win.mouse.up();

	await win.locator('[data-image-tool="mosaic"]').click();
	await win.mouse.move(box.x + 150, box.y + 260);
	await win.mouse.down();
	await win.mouse.move(box.x + 260, box.y + 330, { steps: 6 });
	await win.mouse.up();

	await win.locator('[data-image-tool="text"]').click();
	await win.locator('[data-image-text-bar="true"]').waitFor({ state: "visible", timeout: 5_000 });
	check("text-style-bar-visible", true);
	await win.mouse.click(box.x + 50, box.y + 260);
	const textInput = win.locator('[data-image-text-input="true"]');
	await textInput.waitFor({ state: "visible", timeout: 5_000 });
	await textInput.fill("Dazzi QA");
	await textInput.press("Enter");
	check("annotations-placed", true, "arrow + rect + live mosaic + styled text placed");

	await win.screenshot({ path: join(EVIDENCE, "02-annotated.png") });

	const aiSidebar = win.locator("[data-document-editor-sidebar]");
	await aiSidebar.waitFor({ state: "visible", timeout: 5_000 });
	const suggestionCount = await aiSidebar.locator('[data-action="document-editor-suggestion"]').count();
	check("image-ai-sidebar-ready", suggestionCount === 4, `suggestions=${suggestionCount}`);

	await win.locator('[data-image-action="adjust"]').click();
	const adjustPopover = win.locator('[data-image-popover="adjust"]');
	await adjustPopover.waitFor({ state: "visible", timeout: 5_000 });
	await win.screenshot({ path: join(EVIDENCE, "03-adjust-popover.png") });
	await win.locator('[data-image-action="adjust"]').click();

	await win.locator('[data-image-tool="crop"]').click();
	await win.locator('[data-image-crop-bar="true"]').waitFor({ state: "visible", timeout: 5_000 });
	const cropBox = await stage.boundingBox();
	await win.mouse.move(cropBox.x + 20, cropBox.y + 20);
	await win.mouse.down();
	await win.mouse.move(cropBox.x + 220, cropBox.y + 260, { steps: 6 });
	await win.mouse.up();
	const cropPill = win.locator('[data-crop-dimensions-pill="true"]');
	await cropPill.waitFor({ state: "visible", timeout: 5_000 });
	check("crop-bottom-center-pill-visible", true, await cropPill.textContent());
	await win.screenshot({ path: join(EVIDENCE, "04-crop-mode.png") });
	await win.locator('[data-image-action="crop-apply"]').click();
	await win.waitForFunction(
		() => {
			const el = document.querySelector("[data-image-dimensions]");
			const val = el?.getAttribute("data-image-dimensions");
			return val !== null && val !== "300x400" && val !== "400x300";
		},
		undefined,
		{ timeout: 5_000 },
	);
	const croppedAttr = await footerDims.getAttribute("data-image-dimensions");
	check("crop-applied", croppedAttr !== "300x400" && croppedAttr !== "400x300", `dims=${croppedAttr}`);

	await win.locator('[data-image-action="undo"]').click();
	await win.locator('[data-image-dimensions="300x400"]').waitFor({ state: "visible", timeout: 5_000 });
	check("undo-restores-pre-crop", true);
	await win.locator('[data-image-action="redo"]').click();
	await win.locator(`[data-image-dimensions="${croppedAttr}"]`).waitFor({ state: "visible", timeout: 5_000 });
	check("redo-reapplies-crop", true);

	await win.locator('[data-image-action="save"]').click();
	await win.locator('[data-save-state="saved"]').first().waitFor({ state: "visible", timeout: 10_000 });
	const origDimsAfterSave = readPngDimensions(PHOTO_PATH);
	check(
		"original-png-preserved-untouched",
		origDimsAfterSave !== null && origDimsAfterSave.width === 400 && origDimsAfterSave.height === 300,
		JSON.stringify(origDimsAfterSave),
	);
	const COPY_PATH = join(DOCS_DIR, "photo-edited.png");
	const copyDims = existsSync(COPY_PATH) ? readPngDimensions(COPY_PATH) : null;
	check(
		"saved-edited-copy-on-disk",
		copyDims !== null && `${copyDims.width}x${copyDims.height}` === croppedAttr,
		JSON.stringify(copyDims),
	);
	await win.screenshot({ path: join(EVIDENCE, "05-saved-light.png") });

	await win.evaluate(() => {
		document.documentElement.dataset.appearance = "dark";
	});
	await win.screenshot({ path: join(EVIDENCE, "06-dark-mode.png") });

	await win.evaluate(() => {
		document.documentElement.dataset.appearance = "light";
	});
	await win.locator(".tabs .tab").first().click();
	const headRow = rowFor("photo-edited.png");
	await headRow.waitFor({ state: "visible", timeout: 15_000 });
	const headVtag = headRow.locator(".vtag").first();
	await headVtag.waitFor({ state: "visible", timeout: 15_000 });
	check("finder-version-family-head-grouped-immediately", true, await headVtag.textContent());

	const stackToggle = headRow.locator('button[aria-expanded]').first();
	if ((await stackToggle.count()) > 0) {
		await stackToggle.click();
		await rowFor("photo.png").waitFor({ state: "visible", timeout: 10_000 });
		const memberVtag = rowFor("photo.png").locator(".vtag").first();
		await memberVtag.waitFor({ state: "visible", timeout: 10_000 });
		check("finder-version-family-member-visible-on-expand", true, await memberVtag.textContent());
	}
	await win.screenshot({ path: join(EVIDENCE, "07-version-family-grouped.png") });

	console.log(`QA_SUMMARY passed=${failures.length === 0} failures=${JSON.stringify(failures)}`);
} finally {
	await app.close().catch(() => {});
}

if (failures.length > 0) process.exit(1);
