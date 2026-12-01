/**
 * Live manual QA — large PDFs (over the old 50 MB cap) are indexed and searchable in the real app, without lag.
 *
 * Two PDFs are built here (text plus incompressible image streams, so the size is real): a 60 MB one and a
 * large one (`QA_BIG_PDF_MB`, default 300 MB, 1500 pages). The app's own Settings refresh indexes them with the
 * real parse worker and the real MinSync, and the lane measures, while it runs:
 *
 *   - the Electron main process's event-loop lag (a round trip into main, sampled every 200 ms): the "lag" a
 *     person feels is a blocked main process;
 *   - the renderer's longest timer gap;
 *   - the total working set of every app process, so a low-RAM machine's peak is on record.
 *
 * Then it searches (`fs.contentSearch`, what the Finder search box calls) for text from the last pages of each PDF
 * and asserts the right file comes back.
 *
 *   bun run build
 *   bun run qa script --vm scripts/manual-qa/run-qa-live-large-pdf.mjs
 *   AUTORAG_QA_VM_CPU=2 AUTORAG_QA_VM_MEMORY_MB=4096 bun run qa script --vm scripts/manual-qa/run-qa-live-large-pdf.mjs
 *
 * Needs the on-device sparse model cache (the VM runner copies the host's). Exit 2 without it.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { homeEnv, rmRetry } from "./platform.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/ai-finder-app/qa-large-pdf");
mkdirSync(EVIDENCE, { recursive: true });
const LOG = join(EVIDENCE, "run.log");
writeFileSync(LOG, "");
const log = (line) => {
	console.log(line);
	appendFileSync(LOG, `${line}\n`);
};
const failures = [];
const check = (label, ok, detail) => {
	log(`${ok ? "PASS" : "FAIL"} ${label}${ok || detail === undefined ? "" : ` — ${detail}`}`);
	if (!ok) failures.push(label);
};

const MB = 1024 * 1024;
const BIG_MB = Number(process.env.QA_BIG_PDF_MB ?? 300);
const BIG_PAGES = Number(process.env.QA_BIG_PDF_PAGES ?? 1500);
const SMALL_MB = 60;
const SMALL_PAGES = 400;

const WORK = mkdtempSync(join(tmpdir(), "dazzi-qa-large-pdf-"));
const AUTORAG_HOME = join(WORK, "autorag-home");
const CONFIG = join(WORK, "config.json");
const DOCS = join(WORK, "docs");
const USER_DATA = join(WORK, "user-data");
for (const dir of [DOCS, join(WORK, "workspace"), join(WORK, "pi-agent"), join(WORK, "home")]) mkdirSync(dir, { recursive: true });

const MODELS = process.env.INL_CACHE_DIR ?? join(process.env.HOME ?? "", ".cache", "im-not-llm", "models");
if (!existsSync(MODELS)) {
	console.log(`SKIP: no on-device sparse model cache at ${MODELS}; real indexing cannot run`);
	rmSync(WORK, { recursive: true, force: true });
	process.exit(2);
}
mkdirSync(join(WORK, "home", ".cache", "im-not-llm"), { recursive: true });
if (process.platform !== "win32") symlinkSync(MODELS, join(WORK, "home", ".cache", "im-not-llm", "models"));

/** A PDF of `pages` text pages whose raw-RGB image streams bring it to about `targetMb`. Every line ends in `<tag><page*100+line>`, so a token names one file, one page and one line. */
async function buildPdf(path, targetMb, pages, tag) {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const side = 512;
	const perImage = side * side * 3;
	const images = Array.from({ length: Math.max(1, Math.ceil((targetMb * MB) / perImage)) }, () =>
		doc.context.register(
			doc.context.stream(randomBytes(perImage), { Type: "XObject", Subtype: "Image", Width: side, Height: side, ColorSpace: "DeviceRGB", BitsPerComponent: 8 }),
		),
	);
	for (let p = 1; p <= pages; p += 1) {
		const page = doc.addPage([612, 792]);
		for (let line = 0; line < 30; line += 1) {
			page.drawText(`Section ${p}.${line} quarterly revenue reconciliation lorem ipsum ${tag}${p * 100 + line}`, { x: 50, y: 740 - line * 20, size: 10, font });
		}
		page.node.newXObject(`Im${p}`, images[(p - 1) % images.length]);
	}
	writeFileSync(path, await doc.save({ useObjectStreams: false }));
}

// Real mode: PDFs staged in `.omo/hippo-fixtures` (with `needles.json`: a phrase from each file's text, or null for a scan
// with no text layer) replace the generated ones. Not committed; see the PR for how they were chosen.
const REAL_DIR = join(ROOT, ".omo", "hippo-fixtures");
const REAL = existsSync(join(REAL_DIR, "needles.json"));
const needles = REAL ? JSON.parse(readFileSync(join(REAL_DIR, "needles.json"), "utf8")) : {};
let smallPdf = "";
let bigPdf = "";
if (REAL) {
	writeFileSync(join(DOCS, "readme.txt"), "A small text file next to the real PDFs.\n");
	for (const name of readdirSync(REAL_DIR).filter((entry) => entry.endsWith(".pdf"))) copyFileSync(join(REAL_DIR, name), join(DOCS, name));
	const pdfs = readdirSync(DOCS).filter((entry) => entry.endsWith(".pdf"));
	const sizes = pdfs.map((name) => `${name}=${(statSync(join(DOCS, name)).size / MB).toFixed(0)}MB`);
	log(`real PDFs: ${sizes.join(", ")}`);
	check("at least one real PDF is over the old 50 MB cap", pdfs.some((name) => statSync(join(DOCS, name)).size > 50 * MB));
} else {
	smallPdf = join(DOCS, "annual-report-small.pdf");
	bigPdf = join(DOCS, "scanned-manual-big.pdf");
	writeFileSync(join(DOCS, "readme.txt"), "A small text file next to the large PDFs.\n");
	const built = Date.now();
	await buildPdf(smallPdf, SMALL_MB, SMALL_PAGES, "smallmark");
	await buildPdf(bigPdf, BIG_MB, BIG_PAGES, "bigmark");
	const smallBytes = statSync(smallPdf).size;
	const bigBytes = statSync(bigPdf).size;
	log(`fixtures built in ${Math.round((Date.now() - built) / 1000)} s: small=${(smallBytes / MB).toFixed(0)} MB/${SMALL_PAGES}p, big=${(bigBytes / MB).toFixed(0)} MB/${BIG_PAGES}p`);
	check("the fixtures are over the old 50 MB cap", smallBytes > 50 * MB && bigBytes > 50 * MB);
}

writeFileSync(
	CONFIG,
	`${JSON.stringify(
		{
			searchPaths: [DOCS],
			workspacePath: join(WORK, "workspace"),
			memoryPath: join(WORK, "memory.json"),
			minSync: { enabled: true, autoInstall: false, embedder: { id: "none" } },
			// QA_KEYWORD_ONLY=1: index keywords only, as a low-spec machine does. A big host would otherwise pick the dense tier.
			...(process.env.QA_KEYWORD_ONLY === "1" ? { appIndexing: { semanticSearch: false } } : {}),
			// QA_INDEXING_MODE=bm25-only: the tier the app picks on a machine under 16 GiB RAM or under 4 cores
			// (no model at all). A big QA host would otherwise auto-pick a model tier. Needs MinSync 0.7.7+.
			...(process.env.QA_INDEXING_MODE ? { appIndexing: { indexingMode: process.env.QA_INDEXING_MODE } } : {}),
			jikji: false,
			webSearch: { enabled: false },
			queryDecomposition: false,
		},
		null,
		2,
	)}\n`,
);

const APP_ENV = {
	AUTORAG_HOME,
	...homeEnv(join(WORK, "home")),
	AUTORAG_CONFIG: CONFIG,
	PI_CODING_AGENT_DIR: join(WORK, "pi-agent"),
	AUTORAG_SKIP_DUPEY_CHECK: "1",
	ELECTRON_RENDERER_URL: "",
	OPENROUTER_API_KEY: "",
	OPENAI_API_KEY: "",
	ANTHROPIC_API_KEY: "",
	INL_CACHE_DIR: MODELS,
};

let app;
let swept = false;
const sweep = (patient) => {
	if (swept) return;
	swept = true;
	app?.close().catch(() => undefined);
	try {
		if (patient === true) rmRetry(WORK);
		else rmSync(WORK, { recursive: true, force: true });
	} catch (error) {
		log(`cleanup: ${WORK} stayed behind (${error.code ?? error.message})`);
	}
};
process.on("exit", () => sweep(false));

app = await launchFinder({ userDataDir: USER_DATA, env: APP_ENV, language: "en" });
const page = await finderWindow(app, 30_000);
page.setDefaultTimeout(60_000);
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 300)));
await page.waitForSelector(".sidebar__item", { timeout: 30_000 });

// What a person would see: the renderer's longest gap between 50 ms timer ticks while the refresh runs.
await page.evaluate(() => {
	window.__gap = { max: 0, last: performance.now() };
	setInterval(() => {
		const now = performance.now();
		window.__gap.max = Math.max(window.__gap.max, now - window.__gap.last - 50);
		window.__gap.last = now;
	}, 50);
});

const sample = { mainLagMax: 0, mainLagSum: 0, mainLagCount: 0, peakWorkingSetMb: 0, stop: false, over300: 0, over1000: 0, stalls: [] };
/** The busiest processes right now (macOS/Linux `ps`), so a stall can be tied to what was using the CPUs. */
const busiest = () => {
	if (process.platform === "win32") return "";
	try {
		return execFileSync("ps", ["-Ao", "pcpu,comm"], { encoding: "utf8" }).split("\n").slice(1).map((line) => line.trim().split(/\s+/u)).filter((cols) => Number(cols[0]) > 15).sort((a, b) => Number(b[0]) - Number(a[0])).slice(0, 4).map((cols) => `${cols[0]}% ${basename(cols.slice(1).join(" "))}`).join(" | ");
	} catch {
		return "";
	}
};
const cpuCount = (await import("node:os")).cpus().length;
const startedAt = Date.now();
const sampler = (async () => {
	while (!sample.stop) {
		const started = performance.now();
		const metrics = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map((entry) => entry.memory.workingSetSize));
		const lag = performance.now() - started;
		sample.mainLagMax = Math.max(sample.mainLagMax, lag);
		if (lag > 300) {
			sample.over300 += 1;
			if (lag > 1000) sample.over1000 += 1;
			sample.stalls.push(`${((Date.now() - startedAt) / 1000).toFixed(0)}s +${lag.toFixed(0)}ms  ${busiest()}`);
		}
		sample.mainLagSum += lag;
		sample.mainLagCount += 1;
		sample.peakWorkingSetMb = Math.max(sample.peakWorkingSetMb, metrics.reduce((sum, kb) => sum + kb, 0) / 1024);
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
})();
const idleLag = await (async () => {
	const lags = [];
	for (let i = 0; i < 10; i += 1) {
		const started = performance.now();
		await app.evaluate(() => 1);
		lags.push(performance.now() - started);
	}
	return Math.max(...lags);
})();

const refresh = await page.evaluate(() => window.autorag.settings.configRefresh());
const seconds = (Date.now() - startedAt) / 1000;
sample.stop = true;
await sampler;
const gap = await page.evaluate(() => window.__gap.max);
log(`refresh: ${JSON.stringify({ ok: refresh.ok, error: refresh.error, written: refresh.written, diagnostics: refresh.diagnostics?.map((d) => `${d.code}`).slice(0, 6) })}`);
log(`cpus=${cpuCount}; main-lag samples over 300 ms: ${sample.over300}, over 1 s: ${sample.over1000}, of ${sample.mainLagCount}`);
for (const stall of sample.stalls.slice(0, 25)) log(`  stall at ${stall}`);
log(`refresh took ${seconds.toFixed(1)} s; main-process lag max ${sample.mainLagMax.toFixed(0)} ms (idle max ${idleLag.toFixed(0)} ms, mean ${(sample.mainLagSum / Math.max(1, sample.mainLagCount)).toFixed(0)} ms over ${sample.mainLagCount} samples); renderer gap max ${gap.toFixed(0)} ms; peak app working set ${sample.peakWorkingSetMb.toFixed(0)} MB`);

check("the refresh completed successfully", refresh.ok === true, JSON.stringify(refresh).slice(0, 400));
check(
	"neither large PDF was skipped for size",
	!(refresh.diagnostics ?? []).some((d) => d.code === "parser-skipped"),
	JSON.stringify((refresh.diagnostics ?? []).filter((d) => d.code === "parser-skipped")),
);
const sources = await page.evaluate(() => window.autorag.settings.sourcesList());
const expectedDocs = REAL ? readdirSync(DOCS).length : 3;
check("every PDF and the text file are in the index", sources.local.documentCount === expectedDocs, `local.documentCount=${sources.local.documentCount} expected=${expectedDocs}`);
check(
	"no PDF failed to parse or timed out",
	!(refresh.diagnostics ?? []).some((d) => d.code === "parser-failed" || d.code === "parser-crashed"),
	JSON.stringify((refresh.diagnostics ?? []).filter((d) => d.code === "parser-failed" || d.code === "parser-crashed")),
);
// A blocked main process is what makes an app feel stuck. 1 s is generous; a parse run on the main thread would exceed it by far.
check("the main process never stalled for a second while indexing", sample.mainLagMax < 1000, `max ${sample.mainLagMax.toFixed(0)} ms`);
check("the renderer never froze for a second while indexing", gap < 1000, `max ${gap.toFixed(0)} ms`);

const searchFor = async (needle, expectName) => {
	let hits = [];
	for (let attempt = 0; attempt < 20 && hits.length === 0; attempt += 1) {
		const found = await page.evaluate(([text]) => window.autorag.fs.contentSearch(text, 5), [needle]);
		hits = found.hits ?? [];
		if (hits.length === 0) await page.waitForTimeout(500);
	}
	const names = hits.map((hit) => basename(hit.entry?.path ?? hit.entry?.name ?? ""));
	const top = hits[0];
	log(`contentSearch("${needle}") -> ${JSON.stringify(names)} top="${(top?.snippet ?? "").slice(0, 90)}"`);
	check(`"${needle}" (from the last pages of ${expectName}) finds that file`, names.includes(expectName), JSON.stringify(names));
	check(`the top passage for "${needle}" really holds it`, (top?.snippet ?? "").includes(needle) && names[0] === expectName, `${names[0]}: ${top?.snippet?.slice(0, 120)}`);
};
if (REAL) {
	for (const [name, phrase] of Object.entries(needles)) {
		if (phrase === null) {
			log(`no text layer in ${name}: indexed, nothing to search (OCR is off)`);
			continue;
		}
		const found = await page.evaluate(([text]) => window.autorag.fs.contentSearch(text, 5), [phrase]);
		const names = (found.hits ?? []).map((hit) => basename(hit.entry?.path ?? hit.entry?.name ?? ""));
		log(`contentSearch("${phrase}") -> ${JSON.stringify(names)}`);
		check(`a phrase from ${name} finds ${name}`, names.includes(name), JSON.stringify(names));
	}
} else {
	await searchFor(`bigmark${BIG_PAGES * 100 + 29}`, basename(bigPdf));
	await searchFor(`smallmark${SMALL_PAGES * 100 + 29}`, basename(smallPdf));
}

// What a person does: type the text into the sidebar search, press Enter, open the content tab, and read the panel.
const uiName = REAL ? Object.entries(needles).find(([, phrase]) => phrase !== null)?.[0] ?? "" : basename(bigPdf);
const needle = REAL ? needles[uiName] : `bigmark${BIG_PAGES * 100 + 29}`;
const search = page.locator(".sidebar-search input, .side-search input").first();
await search.click();
await page.keyboard.type(needle);
await page.keyboard.press("Enter");
const contentTab = page.locator('.search-groups [role="tab"][data-group="content"]');
await contentTab.waitFor({ timeout: 15_000 });
await contentTab.click();
const shown = await page
	.waitForFunction((name) => document.querySelector(".search-results")?.textContent?.includes(name) === true, uiName, { timeout: 30_000 })
	.then(() => true, () => false);
await page.mouse.move(2, 2);
await page.waitForTimeout(400);
await page.screenshot({ path: join(EVIDENCE, "01-sidebar-search-content.png") });
const panelText = shown ? (await page.locator(".search-results").innerText()).replace(/\s+/gu, " ").slice(0, 200) : "";
log(`sidebar search panel: ${panelText}`);
check("the sidebar search's content panel lists the large PDF for text from its last pages", shown, panelText);
await page.screenshot({ path: join(EVIDENCE, "02-after-index.png") });
check("no renderer pageerror", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));

log(`RESULT ${failures.length === 0 ? "ALL PASS" : `${failures.length} FAILURES: ${failures.join(" | ")}`}`);
await app?.close().catch(() => undefined);
sweep(true);
process.exitCode = failures.length === 0 ? 0 : 1;
