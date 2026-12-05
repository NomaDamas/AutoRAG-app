/**
 * Syncs and builds the pinned upstream `pblsketch/ieumoffice` runtime into
 * `.upstream/ieumoffice-runtime/`:
 *   - 4 embedded editor renderer + preload bundles: docs (Word/ODT), sheets (Excel/ODS),
 *     slides (PowerPoint), hwp (Hangul HWP/HWPX + rhwp studio)
 *   - Rust `xlsx-sidecar` binary for Excel calculation & save
 *   - Headless CLI bundle (`cli/genoffice.cjs`) for structured Office AI editing
 *   - Bundled main-process host bridge (`host.cjs`) that Dazzi's main process loads
 *     with `aiFeatures: false` so Dazzi's right-sidebar AI chat is the single AI surface
 *   - Upstream `LICENSE` and `NOTICE` files (Apache-2.0 compliance)
 *
 * Parallel to `scripts/sync-librarian.mjs`. Reads its pinned repo & ref from
 * `src/shared/tool-pins.json` (`ieumoffice`).
 *
 * Usage:
 *   node scripts/sync-ieumoffice.mjs [--force] [--cli-only]
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const upstream = join(root, ".upstream", "ieumoffice");
const runtimeDir = join(root, ".upstream", "ieumoffice-runtime");
const manifestPath = join(runtimeDir, "manifest.json");
const pins = JSON.parse(readFileSync(join(root, "src", "shared", "tool-pins.json"), "utf8"));

if (!pins.ieumoffice || typeof pins.ieumoffice.repo !== "string" || typeof pins.ieumoffice.ref !== "string") {
	throw new Error("src/shared/tool-pins.json is missing the `ieumoffice` pin.");
}

const remote = `https://github.com/${pins.ieumoffice.repo}.git`;
const targetRef = pins.ieumoffice.ref;
const force = process.argv.includes("--force");
const cliOnly = process.argv.includes("--cli-only");
const isWin = process.platform === "win32";
const sidecarName = isWin ? "xlsx-sidecar.exe" : "xlsx-sidecar";

function run(command, args, cwd = root, extraEnv = {}) {
	const result = spawnSync(command, args, {
		cwd,
		stdio: "inherit",
		env: { ...process.env, ...extraEnv },
	});
	if (result.error) throw result.error;
	if (result.status !== 0) process.exit(result.status ?? 1);
}

function headRevision() {
	const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: upstream, encoding: "utf8" });
	if (result.status !== 0) return "";
	return result.stdout.trim();
}

function currentManifest() {
	if (!existsSync(manifestPath)) return null;
	try {
		return JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch {
		return null;
	}
}

function runtimeIsComplete(manifest) {
	if (!manifest || manifest.revision !== targetRef) return false;
	if (!existsSync(join(runtimeDir, "cli", "genoffice.cjs"))) return false;
	if (cliOnly) return true;
	const required = [
		"host.cjs",
		"LICENSE",
		"NOTICE",
		join("apps", "docs", "preload", "index.js"),
		join("apps", "docs", "renderer", "index.html"),
		join("apps", "sheets", "preload", "index.js"),
		join("apps", "sheets", "renderer", "index.html"),
		join("apps", "slides", "preload", "index.js"),
		join("apps", "slides", "renderer", "index.html"),
		join("apps", "hwp", "preload", "index.js"),
		join("apps", "hwp", "renderer", "index.html"),
		join("bin", sidecarName),
	];
	return required.every((rel) => existsSync(join(runtimeDir, rel)));
}

const existing = currentManifest();
if (!force && runtimeIsComplete(existing)) {
	console.log(`[sync-ieumoffice] up to date (${targetRef.slice(0, 12)})`);
	process.exit(0);
}

// 1. Clone or update `.upstream/ieumoffice` to the pinned commit.
if (!existsSync(join(upstream, ".git"))) {
	mkdirSync(upstream, { recursive: true });
	run("git", ["init", "--quiet"], upstream);
	run("git", ["remote", "add", "origin", remote], upstream);
}

if (headRevision() !== targetRef) {
	run("git", ["fetch", "--depth", "1", "origin", targetRef], upstream);
	run("git", ["checkout", "--detach", "FETCH_HEAD"], upstream);
}

const revision = headRevision();

// 2. Install upstream workspace dependencies (skip Electron binary download; Dazzi owns Electron).
if (!existsSync(join(upstream, "node_modules"))) {
	run("npm", ["install", "--no-audit", "--no-fund"], upstream, {
		ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
	});
}

// 3. Build Rust xlsx-sidecar (needed by both sheets editor and CLI sheet commands).
const cargoTargetRoot = process.env.CARGO_TARGET_DIR
	? process.env.CARGO_TARGET_DIR
	: join(upstream, "apps", "sheets", "native", "xlsx-engine", "target");
const sidecarSrc = join(cargoTargetRoot, "release", sidecarName);
if (force || !existsSync(sidecarSrc)) {
	run("npm", ["run", "native:build", "-w", "@genoffice/sheets"], upstream);
}

// 4. Build headless CLI bundle (`packages/cli/dist/genoffice.cjs`).
const cliBundleSrc = join(upstream, "packages", "cli", "dist", "genoffice.cjs");
if (force || !existsSync(cliBundleSrc)) {
	run("npm", ["run", "build", "-w", "@genoffice/cli"], upstream);
}

// 5. Build the 4 editor renderer + preload bundles (docs, sheets, slides, hwp).
if (!cliOnly) {
	for (const appName of ["docs", "sheets", "slides", "hwp"]) {
		const builtRenderer = join(upstream, "apps", appName, "out", "renderer", "index.html");
		const builtPreload = join(upstream, "apps", appName, "out", "preload", "index.js");
		if (force || !existsSync(builtRenderer) || !existsSync(builtPreload)) {
			run("npm", ["run", "build", "-w", `@genoffice/${appName}`], upstream);
		}
	}
}

// 6. Bundle a single CommonJS host adapter for Dazzi's Electron main process.
//    Bundles `@genoffice/*` TS sources while keeping `electron` and `node:sqlite` external.
const hostEntryPath = join(upstream, ".dazzi-host-entry.ts");
const hostOutPath = join(runtimeDir, "host.cjs");

if (!cliOnly) {
	const hostEntrySource = `
import { existsSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { ipcMain, nativeTheme, type BrowserWindow, type WebContents, type WebContentsView } from "electron";
import { installRendererProtocol } from "@genoffice/electron-utils";
import { APP_CHOICE_CHANNELS, setAppChoiceSource } from "@genoffice/electron-utils/app-choice";
import { setUiLang, type Lang } from "@genoffice/i18n";
import {
  configureDocsRuntime,
  createDocsView,
  docsQueryDirty,
  registerDocsIpc,
  setDocsFileSavedHook,
  setDocsShellWindow,
  teardownDocsRenderer,
} from "./apps/docs/src/main/docs-main";
import {
  configureSheetsRuntime,
  createSheetsView,
  nudgeQueuedWorkbook,
  queueWorkbookForView,
  registerSheetsIpc,
  setSheetsShellWindow,
  sheetsPendingEditCount,
  stopSheetsSidecar,
} from "./apps/sheets/src/main/sheets-main";
import { configureSlidesRuntime } from "./apps/slides/src/main/session-state";
import {
  createSlidesView,
  registerSlidesIpc,
  releaseSlidesRecovery,
  slidesIsDirty,
} from "./apps/slides/src/main/slides-main";
import {
  configureHwpRuntime,
  createHwpView,
  hwpIsDirty,
  requestHwpSave,
  setHwpFileSavedHook,
} from "./apps/hwp/src/main/hwp-main";

export type OfficeEditorKind = "docs" | "sheets" | "slides" | "hwp";

export interface RegisterHostOptions {
  readonly runtimeDir: string;
  readonly sidecarPath: string;
  readonly language?: string;
  readonly getShellWindow: () => BrowserWindow | null;
  readonly onSaved?: (kind: OfficeEditorKind, webContentsId: number, filePath: string) => void;
}

let registered = false;

function mapLang(lang?: string): Lang {
  if (lang === "en" || lang === "ja" || lang === "zh" || lang === "ko") return lang;
  return "ko";
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};

export function registerIeumOfficeHost(options: RegisterHostOptions): void {
  if (registered) return;
  registered = true;

  const aiOffChoice = { aiFeatures: false, off: [], locked: false as const };
  setAppChoiceSource(() => aiOffChoice);
  ipcMain.removeHandler(APP_CHOICE_CHANNELS.get);
  ipcMain.handle(APP_CHOICE_CHANNELS.get, () => aiOffChoice);
  ipcMain.removeHandler(APP_CHOICE_CHANNELS.set);
  ipcMain.handle(APP_CHOICE_CHANNELS.set, () => aiOffChoice);

  ipcMain.removeHandler("app:get-theme");
  ipcMain.handle("app:get-theme", () => (nativeTheme.shouldUseDarkColors ? "dark" : "light"));
  ipcMain.removeHandler("app:get-auto-save-default");
  ipcMain.handle("app:get-auto-save-default", () => true);
  ipcMain.removeHandler("app:get-ai-panel-prefs");
  ipcMain.handle("app:get-ai-panel-prefs", () => ({ open: false, width: 320 }));

  setUiLang(mapLang(options.language));

  const appsRoot = join(options.runtimeDir, "apps");
  const docsOut = join(appsRoot, "docs");
  const sheetsOut = join(appsRoot, "sheets");
  const slidesOut = join(appsRoot, "slides");
  const hwpOut = join(appsRoot, "hwp");

  configureDocsRuntime({
    preloadPath: join(docsOut, "preload", "index.js"),
    rendererFile: join(docsOut, "renderer", "index.html"),
  });
  configureSheetsRuntime({
    preloadPath: join(sheetsOut, "preload", "index.js"),
    rendererFile: join(sheetsOut, "renderer", "index.html"),
    sidecarPath: options.sidecarPath,
  });
  configureSlidesRuntime({
    preloadPath: join(slidesOut, "preload", "index.js"),
    rendererFilePath: join(slidesOut, "renderer", "index.html"),
  });
  configureHwpRuntime({
    preloadPath: join(hwpOut, "preload", "index.js"),
    rendererFile: join(hwpOut, "renderer", "index.html"),
  });

  installRendererProtocol({
    docs: join(docsOut, "renderer"),
    sheets: join(sheetsOut, "renderer"),
    slides: join(slidesOut, "renderer"),
    hwp: join(hwpOut, "renderer"),
  });

  registerDocsIpc();
  registerSheetsIpc();
  registerSlidesIpc();

  if (options.onSaved) {
    setDocsFileSavedHook((wcId: number, filePath: string) => options.onSaved?.("docs", wcId, filePath));
    setHwpFileSavedHook((wc: WebContents, filePath: string) => options.onSaved?.("hwp", wc.id, filePath));
  }

  const win = options.getShellWindow();
  if (win) {
    setDocsShellWindow(win);
    setSheetsShellWindow(win);
  }
}

export function setHostShellWindow(win: BrowserWindow | null): void {
  setDocsShellWindow(win);
  setSheetsShellWindow(win);
}

export function setHostLanguage(lang: string): void {
  setUiLang(mapLang(lang));
}

export async function refreshClipboardFromOs(): Promise<void> {
  const fn = (globalThis as { __dazziRefreshElectronClipboard?: () => Promise<void> }).__dazziRefreshElectronClipboard;
  if (typeof fn === "function") await fn();
}

export function createOfficeView(kind: OfficeEditorKind, filePath: string): WebContentsView {
  if (!existsSync(filePath)) {
    throw new Error(\`Office document does not exist: \${filePath}\`);
  }
  switch (kind) {
    case "docs":
      return createDocsView(filePath);
    case "sheets": {
      const view = createSheetsView({ includeAiHandlers: false, openingWorkbook: true });
      queueWorkbookForView(view.webContents, filePath);
      nudgeQueuedWorkbook(view.webContents);
      return view;
    }
    case "slides":
      return createSlidesView(filePath);
    case "hwp":
      return createHwpView(filePath, { untitledCopy: false });
  }
}

export async function isOfficeViewDirty(kind: OfficeEditorKind, wc: WebContents): Promise<boolean> {
  if (wc.isDestroyed()) return false;
  switch (kind) {
    case "docs":
      return docsQueryDirty(wc);
    case "sheets":
      return sheetsPendingEditCount(wc.id) > 0;
    case "slides":
      return slidesIsDirty(wc.id);
    case "hwp":
      return hwpIsDirty(wc.id);
  }
}

export async function saveOfficeView(kind: OfficeEditorKind, wc: WebContents): Promise<boolean> {
  if (wc.isDestroyed()) return false;
  if (kind === "hwp") {
    if (!hwpIsDirty(wc.id)) return true;
    return requestHwpSave(wc, "save");
  }
  const isMac = process.platform === "darwin";
  const modifiers: Array<"meta" | "control"> = [isMac ? "meta" : "control"];
  wc.sendInputEvent({ type: "keyDown", keyCode: "S", modifiers });
  wc.sendInputEvent({ type: "keyUp", keyCode: "S", modifiers });
  return true;
}

export async function insertFilesIntoOfficeView(
  kind: OfficeEditorKind,
  wc: WebContents,
  filePaths: readonly string[],
): Promise<boolean> {
  if (wc.isDestroyed() || filePaths.length === 0) return false;
  const payloads: Array<{ name: string; mime: string; base64: string }> = [];
  for (const filePath of filePaths) {
    if (!existsSync(filePath)) continue;
    const mime = IMAGE_MIME_BY_EXT[extname(filePath).toLowerCase()];
    if (!mime) continue;
    const bytes = readFileSync(filePath);
    if (bytes.byteLength === 0 || bytes.byteLength > 25 * 1024 * 1024) continue;
    payloads.push({ name: basename(filePath), mime, base64: bytes.toString("base64") });
  }
  if (payloads.length === 0) return false;

  const serialized = JSON.stringify(payloads);
  const script = \`(function() {
    const items = \${serialized};
    function buildTransfer(win) {
      const dt = new win.DataTransfer();
      for (const item of items) {
        const bin = win.atob(item.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        const file = new win.File([bytes], item.name, { type: item.mime });
        dt.items.add(file);
      }
      return dt;
    }
    function dispatchDrop(win, target) {
      const dt = buildTransfer(win);
      const rect = target.getBoundingClientRect ? target.getBoundingClientRect() : { left: 200, top: 200, width: 400, height: 300 };
      const init = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
      target.dispatchEvent(new win.DragEvent("dragenter", init));
      target.dispatchEvent(new win.DragEvent("dragover", init));
      target.dispatchEvent(new win.DragEvent("drop", init));
    }
    const kind = \${JSON.stringify(kind)};
    if (kind === "hwp") {
      const frame = document.querySelector("iframe");
      if (frame && frame.contentWindow && frame.contentDocument) {
        const innerTarget = frame.contentDocument.querySelector("[contenteditable='true'], canvas, body") || frame.contentDocument.body;
        if (innerTarget) {
          dispatchDrop(frame.contentWindow, innerTarget);
          return true;
        }
      }
    }
    const target =
      document.querySelector(".ProseMirror") ||
      document.querySelector("canvas") ||
      document.querySelector("[role='main']") ||
      document.body;
    if (!target) return false;
    dispatchDrop(window, target);
    return true;
  })()\`;
  return Boolean(await wc.executeJavaScript(script, true).catch(() => false));
}

export function disposeOfficeView(kind: OfficeEditorKind, wc: WebContents): void {
  if (wc.isDestroyed()) return;
  if (kind === "docs") teardownDocsRenderer(wc);
  if (kind === "slides") releaseSlidesRecovery(wc.id);
}

export function stopOfficeRuntime(): void {
  stopSheetsSidecar();
}
`;
	writeFileSync(hostEntryPath, hostEntrySource, "utf8");
}

// 7. Stage runtime artifacts into `.upstream/ieumoffice-runtime/`.
mkdirSync(join(runtimeDir, "cli"), { recursive: true });
mkdirSync(join(runtimeDir, "bin"), { recursive: true });
mkdirSync(join(runtimeDir, "native"), { recursive: true });
mkdirSync(join(runtimeDir, "wasm"), { recursive: true });

// CLI bundle + runtime node_modules
cpSync(cliBundleSrc, join(runtimeDir, "cli", "genoffice.cjs"), { force: true });
const cliNodeModulesSrc = join(upstream, "packages", "cli", "dist", "node_modules");
if (existsSync(cliNodeModulesSrc)) {
	const cliNodeModulesDst = join(runtimeDir, "cli", "node_modules");
	rmSync(cliNodeModulesDst, { recursive: true, force: true });
	cpSync(cliNodeModulesSrc, cliNodeModulesDst, { recursive: true, force: true });
}

// WASM assets expected under `wasm/` by `@genoffice/cli`'s `packagedResourcesDir()`
const wasmAssets = [
	[join(upstream, "node_modules", "@embedpdf", "pdfium", "dist", "pdfium.wasm"), "pdfium.wasm"],
	[join(upstream, "node_modules", "@embedpdf", "pdfium", "pdfium.wasm"), "pdfium.wasm"],
	[join(upstream, "vendor", "rhwp-core", "rhwp_bg.wasm"), "rhwp_bg.wasm"],
	[join(upstream, "packages", "hwp5-wasm", "pkg", "hwp5_wasm_bg.wasm"), "hwp5_bg.wasm"],
	[join(upstream, "node_modules", "harfbuzzjs", "hb-subset.wasm"), "hb-subset.wasm"],
];
for (const [src, name] of wasmAssets) {
	if (existsSync(src)) cpSync(src, join(runtimeDir, "wasm", name), { force: true });
}

// Rust xlsx-sidecar (both `bin/` and `native/` for packagedResourcesDir)
const sidecarDst = join(runtimeDir, "bin", sidecarName);
const nativeSidecarDst = join(runtimeDir, "native", sidecarName);
cpSync(sidecarSrc, sidecarDst, { force: true });
cpSync(sidecarSrc, nativeSidecarDst, { force: true });
if (!isWin) {
	chmodSync(sidecarDst, 0o755);
	chmodSync(nativeSidecarDst, 0o755);
}

// Licenses & notices
for (const doc of ["LICENSE", "NOTICE", "LICENSE-UNICODE.txt"]) {
	const src = join(upstream, doc);
	if (existsSync(src)) cpSync(src, join(runtimeDir, doc), { force: true });
}

if (!cliOnly) {
	for (const appName of ["docs", "sheets", "slides", "hwp"]) {
		const dst = join(runtimeDir, "apps", appName);
		rmSync(dst, { recursive: true, force: true });
		mkdirSync(dst, { recursive: true });
		cpSync(join(upstream, "apps", appName, "out", "preload"), join(dst, "preload"), { recursive: true });
		cpSync(join(upstream, "apps", appName, "out", "renderer"), join(dst, "renderer"), { recursive: true });
	}

	// Bundle host.cjs via esbuild JS API with Vite `?raw` and `?asset` plugins.
	const { build: esbuild } = await import(pathToFileURL(join(root, "node_modules", "esbuild", "lib", "main.js")).href);
	const assetsOutDir = join(runtimeDir, "assets");
	mkdirSync(assetsOutDir, { recursive: true });
	const viteQueryPlugin = {
		name: "dazzi-ieumoffice-vite-queries",
		setup(b) {
			b.onResolve({ filter: /\?(?:raw|asset|modulePath)$/ }, async (args) => {
				const suffix = args.path.endsWith("?asset") ? "asset" : args.path.endsWith("?modulePath") ? "modulePath" : "raw";
				const cleanPath = args.path.replace(/\?(?:raw|asset|modulePath)$/, "");
				const resolved = await b.resolve(cleanPath, {
					resolveDir: args.resolveDir,
					kind: args.kind,
				});
				if (resolved.errors.length > 0) return { errors: resolved.errors };
				return {
					path: resolved.path,
					namespace: `vite-${suffix}`,
				};
			});
			b.onLoad({ filter: /.*/, namespace: "vite-raw" }, (args) => ({
				contents: readFileSync(args.path, "utf8"),
				loader: "text",
			}));
			b.onLoad({ filter: /.*/, namespace: "vite-asset" }, (args) => {
				const bytes = readFileSync(args.path);
				const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 10);
				const fileName = `${hash}-${basename(args.path)}`;
				cpSync(args.path, join(assetsOutDir, fileName), { force: true });
				return {
					contents: `module.exports = require("node:path").join(__dirname, "assets", ${JSON.stringify(fileName)});`,
					loader: "js",
				};
			});
			b.onLoad({ filter: /.*/, namespace: "vite-modulePath" }, async (args) => {
				const hash = createHash("sha256").update(args.path).digest("hex").slice(0, 8);
				const workerName = `${hash}-${basename(args.path).replace(/\.[^.]+$/, "")}.cjs`;
				await esbuild({
					entryPoints: [args.path],
					bundle: true,
					platform: "node",
					format: "cjs",
					target: "node22",
					absWorkingDir: upstream,
					external: ["electron", "node:sqlite", "original-fs"],
					define: { "import.meta.url": "__workerImportMetaUrl" },
					banner: { js: "const __workerImportMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
					outfile: join(assetsOutDir, workerName),
					logLevel: "error",
				});
				return {
					contents: `module.exports = require("node:path").join(__dirname, "assets", ${JSON.stringify(workerName)});`,
					loader: "js",
				};
			});
		},
	};
	const electronCompatPlugin = {
		name: "dazzi-electron45-clipboard-compat",
		setup(b) {
			b.onResolve({ filter: /^electron$/ }, (args) => {
				if (args.namespace === "electron-compat") return null;
				return { path: "electron", namespace: "electron-compat" };
			});
			b.onLoad({ filter: /.*/, namespace: "electron-compat" }, () => ({
				contents: `
const realElectron = require("electron");
const realClipboard = realElectron.clipboard;
const realNativeImage = realElectron.nativeImage;
const RealClipboardItem = realElectron.ClipboardItem;

const buffers = new Map();
let cachedText = "";
let cachedHtml = "";
let cachedPng = null;
let cachedFormats = [];

async function refreshFromOs() {
  if (!realClipboard) return;
  try {
    if (typeof realClipboard.read === "function") {
      const items = await realClipboard.read();
      const formats = [];
      let nextText = "";
      let nextHtml = "";
      let nextPng = null;
      for (const item of items) {
        for (const type of item.types || []) {
          if (!formats.includes(type)) formats.push(type);
          if (type === "text/plain" && !nextText) {
            const blob = await item.getType(type);
            nextText = await blob.text();
          } else if (type === "text/html" && !nextHtml) {
            const blob = await item.getType(type);
            nextHtml = await blob.text();
          } else if (type === "image/png" && !nextPng) {
            const blob = await item.getType(type);
            nextPng = Buffer.from(await blob.arrayBuffer());
          }
        }
      }
      cachedFormats = formats;
      cachedText = nextText;
      cachedHtml = nextHtml;
      cachedPng = nextPng;
    } else if (typeof realClipboard.readText === "function") {
      cachedText = await realClipboard.readText();
    }
  } catch {}
}

globalThis.__dazziRefreshElectronClipboard = refreshFromOs;

function writeOsItem(entries) {
  if (!realClipboard || typeof realClipboard.write !== "function" || typeof RealClipboardItem !== "function") return;
  try {
    const payload = {};
    for (const [mime, data] of Object.entries(entries)) {
      payload[mime] = new Blob([data], { type: mime });
    }
    void realClipboard.write([new RealClipboardItem(payload)]).catch(() => {});
  } catch {}
}

const compatClipboard = {
  clear() {
    buffers.clear();
    cachedText = "";
    cachedHtml = "";
    cachedPng = null;
    cachedFormats = [];
    realClipboard?.clear?.();
  },
  readText() {
    if (realClipboard && typeof realClipboard.readText === "function") {
      const r = realClipboard.readText();
      if (typeof r === "string") return r;
      void r.then((t) => { cachedText = t; }).catch(() => {});
    }
    return cachedText;
  },
  writeText(text) {
    cachedText = String(text ?? "");
    buffers.clear();
    cachedFormats = cachedText ? ["text/plain"] : [];
    void realClipboard?.writeText?.(cachedText)?.catch?.(() => {});
  },
  readHTML() {
    if (realClipboard && typeof realClipboard.readHTML === "function") {
      const r = realClipboard.readHTML();
      if (typeof r === "string") return r;
    }
    return cachedHtml;
  },
  writeHTML(html) {
    cachedHtml = String(html ?? "");
    if (!cachedFormats.includes("text/html")) cachedFormats.push("text/html");
    writeOsItem({ "text/html": cachedHtml });
  },
  readImage() {
    if (realClipboard && typeof realClipboard.readImage === "function") {
      return realClipboard.readImage();
    }
    if (cachedPng && cachedPng.length > 0 && realNativeImage) {
      return realNativeImage.createFromBuffer(cachedPng);
    }
    return realNativeImage ? realNativeImage.createEmpty() : { isEmpty: () => true, toPNG: () => Buffer.alloc(0) };
  },
  writeImage(img) {
    if (realClipboard && typeof realClipboard.writeImage === "function") {
      realClipboard.writeImage(img);
      return;
    }
    const png = img && typeof img.toPNG === "function" ? img.toPNG() : Buffer.alloc(0);
    cachedPng = png.length > 0 ? png : null;
    if (cachedPng) {
      if (!cachedFormats.includes("image/png")) cachedFormats.push("image/png");
      writeOsItem({ "image/png": cachedPng });
    }
  },
  readBuffer(format) {
    if (realClipboard && typeof realClipboard.readBuffer === "function") {
      return realClipboard.readBuffer(format);
    }
    return buffers.get(format) || Buffer.alloc(0);
  },
  writeBuffer(format, buffer) {
    if (realClipboard && typeof realClipboard.writeBuffer === "function") {
      realClipboard.writeBuffer(format, buffer);
      return;
    }
    const copy = Buffer.isBuffer(buffer) ? Buffer.from(buffer) : Buffer.from(buffer);
    buffers.set(format, copy);
    if (!cachedFormats.includes(format)) cachedFormats.push(format);
  },
  availableFormats() {
    if (realClipboard && typeof realClipboard.availableFormats === "function") {
      return realClipboard.availableFormats();
    }
    return [...new Set([...cachedFormats, ...buffers.keys()])];
  },
  write(data) {
    if (Array.isArray(data)) {
      return realClipboard?.write?.(data);
    }
    const entries = {};
    if (data && typeof data.text === "string") {
      cachedText = data.text;
      entries["text/plain"] = data.text;
    }
    if (data && typeof data.html === "string") {
      cachedHtml = data.html;
      entries["text/html"] = data.html;
    }
    if (data && data.image && typeof data.image.toPNG === "function") {
      const png = data.image.toPNG();
      if (png.length > 0) {
        cachedPng = png;
        entries["image/png"] = png;
      }
    }
    cachedFormats = Object.keys(entries);
    if (cachedFormats.length > 0) writeOsItem(entries);
  },
  has: (...args) => realClipboard?.has?.(...args),
  read: (...args) => realClipboard?.read?.(...args),
};

module.exports = new Proxy(realElectron, {
  get(target, prop, receiver) {
    if (prop === "clipboard") return compatClipboard;
    return Reflect.get(target, prop, receiver);
  },
});
`,
				loader: "js",
			}));
		},
	};
	await esbuild({
		entryPoints: [hostEntryPath],
		bundle: true,
		platform: "node",
		format: "cjs",
		target: "node22",
		absWorkingDir: upstream,
		external: ["electron", "node:sqlite", "original-fs"],
		define: { "import.meta.url": "__hostImportMetaUrl" },
		banner: { js: "const __hostImportMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
		plugins: [electronCompatPlugin, viteQueryPlugin],
		outfile: hostOutPath,
		logLevel: "warning",
	});
	rmSync(hostEntryPath, { force: true });
}

writeFileSync(
	manifestPath,
	`${JSON.stringify(
		{
			repo: pins.ieumoffice.repo,
			ref: targetRef,
			revision,
			version: pins.ieumoffice.version,
			cliOnly,
			builtAt: new Date().toISOString(),
		},
		null,
		2,
	)}\n`,
	"utf8",
);

console.log(`[sync-ieumoffice] staged ${pins.ieumoffice.repo}@${revision.slice(0, 12)} -> .upstream/ieumoffice-runtime`);
