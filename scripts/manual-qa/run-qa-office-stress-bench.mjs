import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { rmRetry } from "./platform.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/office-stress-bench");
mkdirSync(EVIDENCE, { recursive: true });

const CLI_BUNDLE = join(ROOT, ".upstream", "ieumoffice-runtime", "cli", "genoffice.cjs");
const SIDECAR = join(
	ROOT,
	".upstream",
	"ieumoffice-runtime",
	"bin",
	process.platform === "win32" ? "xlsx-sidecar.exe" : "xlsx-sidecar",
);

function runCli(args) {
	const out = execFileSync("node", [CLI_BUNDLE, ...args, "--json"], {
		cwd: join(ROOT, ".upstream", "ieumoffice-runtime"),
		env: { ...process.env, ...(existsSync(SIDECAR) ? { GENOFFICE_SIDECAR_PATH: SIDECAR } : {}) },
		encoding: "utf8",
		maxBuffer: 32 * 1024 * 1024,
	});
	return JSON.parse(out.trim().split(/\r?\n/).findLast((l) => l.trim().startsWith("{")) ?? "{}");
}

function sampleMemoryMb() {
	if (process.platform === "win32") return { totalRssMb: 0, processCount: 0 };
	try {
		const out = execFileSync("ps", ["-axo", "rss=,comm="], { encoding: "utf8" });
		let kb = 0;
		let count = 0;
		for (const line of out.split("\n")) {
			if (!/Electron|xlsx-sidecar/i.test(line)) continue;
			const parts = line.trim().split(/\s+/);
			const rss = Number(parts[0]);
			if (Number.isFinite(rss)) {
				kb += rss;
				count += 1;
			}
		}
		return { totalRssMb: Math.round(kb / 1024), processCount: count };
	} catch {
		return { totalRssMb: 0, processCount: 0 };
	}
}

function percentile(values, p) {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
	return Math.round(sorted[idx] * 10) / 10;
}

const WORK = mkdtempSync(join(tmpdir(), "dazzi-qa-office-stress-"));
const HOME_DIR = join(WORK, "home");
const DOCS_DIR = join(HOME_DIR, "Documents");
const USER_DATA = join(WORK, "user-data");
mkdirSync(DOCS_DIR, { recursive: true });
mkdirSync(USER_DATA, { recursive: true });

let app;
try {
	const hostSpec = {
		platform: process.platform,
		cpus: cpus().length,
		totalMemMb: Math.round(totalmem() / (1024 * 1024)),
	};
	console.log("BENCH_HOST", JSON.stringify(hostSpec));

	const mdLines = ["# Heavy Dazzi Stress Report"];
	for (let i = 1; i <= 200; i += 1) {
		mdLines.push(`\n## Section ${i}\n\nParagraph ${i} with Korean text 다찌 저사양 스트레스 테스트 본문 데이터 ${i} and numbers ${i * 12345}.`);
	}
	const mdSrc = join(WORK, "heavy.md");
	const docxPath = join(DOCS_DIR, "heavy.docx");
	writeFileSync(mdSrc, mdLines.join("\n"), "utf8");
	runCli(["create", "--type", "docx", "--from", mdSrc, "--out", docxPath]);

	const rows = [["ID", "Name", "Q1", "Q2", "Q3", "Q4", "Total", "Avg", "Status", "Note"]];
	for (let r = 2; r <= 1200; r += 1) {
		rows.push([
			r - 1,
			`Item-${r - 1}`,
			r * 10,
			r * 12,
			r * 8,
			r * 15,
			`=SUM(C${r}:F${r})`,
			`=AVERAGE(C${r}:F${r})`,
			r % 2 === 0 ? "Active" : "Review",
			`저사양 엑셀 스트레스 행 ${r}`,
		]);
	}
	const tableJson = join(WORK, "heavy-table.json");
	const xlsxPath = join(DOCS_DIR, "heavy.xlsx");
	writeFileSync(tableJson, JSON.stringify(rows), "utf8");
	runCli(["create", "--type", "xlsx", "--from", tableJson, "--out", xlsxPath]);

	const pptxOps = [];
	for (let s = 0; s < 12; s += 1) {
		if (s > 0) pptxOps.push({ op: "addBlankSlide", target: { slide: s - 1 } });
		pptxOps.push({
			op: "addElement",
			target: { slide: s },
			kind: "textbox",
			offset: { x: 457200, y: 457200, cx: 7000000, cy: 914400 },
			paragraphs: [{ runs: [{ text: `Slide ${s + 1} — Dazzi Low-Spec Stress Test` }] }],
		});
		pptxOps.push({
			op: "addElement",
			target: { slide: s },
			kind: "textbox",
			offset: { x: 457200, y: 1600000, cx: 7000000, cy: 2500000 },
			paragraphs: [{ runs: [{ text: `슬라이드 ${s + 1} 본문 내용 및 지표 요약 데이터`.repeat(4) }] }],
		});
	}
	const pptxOpsPath = join(WORK, "heavy-pptx-ops.json");
	const pptxPath = join(DOCS_DIR, "heavy.pptx");
	writeFileSync(pptxOpsPath, JSON.stringify(pptxOps), "utf8");
	runCli(["create", "--type", "pptx", "--ops", pptxOpsPath, "--out", pptxPath]);

	const hwpParagraphs = [];
	for (let p = 1; p <= 150; p += 1) {
		hwpParagraphs.push(`제${p}조 저사양 환경 한글 문서 스트레스 테스트 문단 내용입니다. 번호 ${p * 77}.`);
	}
	const hwpOpsPath = join(WORK, "heavy-hwp-ops.json");
	const hwpxPath = join(DOCS_DIR, "heavy.hwpx");
	writeFileSync(
		hwpOpsPath,
		JSON.stringify([
			{ op: "insert_paragraphs", where: "end", paragraphs: hwpParagraphs.slice(0, 75) },
			{ op: "insert_paragraphs", where: "end", paragraphs: hwpParagraphs.slice(75) },
		]),
		"utf8",
	);
	runCli(["create", "--type", "hwpx", "--ops", hwpOpsPath, "--out", hwpxPath]);

	app = await launchFinder({
		userDataDir: USER_DATA,
		env: { HOME: HOME_DIR, USERPROFILE: HOME_DIR, AUTORAG_SKIP_ONBOARDING: "1" },
	});
	const win = await finderWindow(app);
	await win.setViewportSize({ width: 1200, height: 780 });
	await win.locator(".sidebar .sidebar__item", { hasText: /Documents|문서/ }).first().click().catch(() => {});

	const baselineMem = sampleMemoryMb();

	const fixtures = [
		{ name: "docx", fileName: "heavy.docx", path: docxPath },
		{ name: "xlsx", fileName: "heavy.xlsx", path: xlsxPath },
		{ name: "pptx", fileName: "heavy.pptx", path: pptxPath },
		{ name: "hwpx", fileName: "heavy.hwpx", path: hwpxPath },
	];

	const openMetrics = {};
	for (const item of fixtures) {
		const res = await win.evaluate(async (filePath) => {
			const t0 = performance.now();
			const payload = await window.autorag.documentEditor.open(filePath);
			const tOpenIpc = performance.now() - t0;
			const payloadKind = payload.kind;
			const hasPreviewDoc = payload.kind === "package" && payload.document !== null;
			return { tOpenIpc: Math.round(tOpenIpc * 10) / 10, payloadKind, hasPreviewDoc };
		}, item.path);

		const row = win
			.locator('[role="row"]')
			.filter({ has: win.locator(".row__label", { hasText: new RegExp(`^${item.fileName.replace(/\./g, "\\.")}$`) }) })
			.first();
		await row.waitFor({ state: "visible", timeout: 15000 });
		const tTabStart = performance.now();
		await row.click({ modifiers: ["Alt"] });
		const host = win.locator(`[data-office-editor-host="${item.path}"][data-office-editor-mode="embedded"]`);
		await host.waitFor({ state: "visible", timeout: 15000 });
		const tTabMount = Math.round((performance.now() - tTabStart) * 10) / 10;
		await new Promise((r) => setTimeout(r, 1500));
		const mem = sampleMemoryMb();
		openMetrics[item.name] = { ...res, tTabMount, rssAfterMb: mem.totalRssMb, procsAfter: mem.processCount };
		await win.locator(".tabs .tab").first().click();
		await new Promise((r) => setTimeout(r, 300));
	}

	const afterAllTabsMem = sampleMemoryMb();

	const tabCount = await win.locator(".tabs .tab").count();
	const switchLatencies = [];
	for (let i = 0; i < 20; i += 1) {
		const idx = 1 + (i % Math.max(1, tabCount - 1));
		const t0 = performance.now();
		await win.locator(".tabs .tab").nth(idx).click();
		await win.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
		switchLatencies.push(performance.now() - t0);
	}

	const resizeStats = await win.evaluate(async () => {
		let boundsCalls = 0;
		const orig = window.autorag.documentEditor.officeSetBounds;
		if (orig) {
			window.autorag.documentEditor.officeSetBounds = (id, b) => {
				boundsCalls += 1;
				return orig(id, b);
			};
		}
		const lagSamples = [];
		let lastTick = performance.now();
		const timer = setInterval(() => {
			const now = performance.now();
			lagSamples.push(Math.max(0, now - lastTick - 16));
			lastTick = now;
		}, 16);

		const t0 = performance.now();
		for (let i = 0; i < 60; i += 1) {
			window.dispatchEvent(new Event("resize"));
			if (i % 6 === 0) await new Promise((r) => setTimeout(r, 8));
		}
		await new Promise((r) => setTimeout(r, 100));
		const totalMs = Math.round((performance.now() - t0) * 10) / 10;
		clearInterval(timer);
		if (orig) window.autorag.documentEditor.officeSetBounds = orig;
		const maxLag = lagSamples.length > 0 ? Math.round(Math.max(...lagSamples) * 10) / 10 : 0;
		return { boundsCalls, totalMs, maxEventLoopLagMs: maxLag };
	});

	const report = {
		hostSpec,
		baselineMem,
		openMetrics,
		afterAllTabsMem,
		tabSwitch: {
			count: switchLatencies.length,
			p50Ms: percentile(switchLatencies, 50),
			p95Ms: percentile(switchLatencies, 95),
			maxMs: percentile(switchLatencies, 100),
		},
		resizeStress: resizeStats,
	};

	const outPath = join(EVIDENCE, "stress-bench.json");
	writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
	console.log("BENCH_REPORT", JSON.stringify(report));
} finally {
	if (app) await app.close().catch(() => {});
	rmRetry(WORK);
}
