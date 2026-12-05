import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { isMac, rmRetry } from "./platform.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/live-office-editor");
mkdirSync(EVIDENCE, { recursive: true });

const CLI_BUNDLE = join(ROOT, ".upstream", "ieumoffice-runtime", "cli", "genoffice.cjs");
const SIDECAR = join(ROOT, ".upstream", "ieumoffice-runtime", "bin", process.platform === "win32" ? "xlsx-sidecar.exe" : "xlsx-sidecar");

const failures = [];
const check = (name, ok, detail = "") => {
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
	if (!ok) failures.push(name);
};

function runCli(args) {
	const out = execFileSync("node", [CLI_BUNDLE, ...args, "--json"], {
		cwd: join(ROOT, ".upstream", "ieumoffice-runtime"),
		env: { ...process.env, ...(existsSync(SIDECAR) ? { GENOFFICE_SIDECAR_PATH: SIDECAR } : {}) },
		encoding: "utf8",
	});
	return JSON.parse(out.trim().split(/\r?\n/).findLast((l) => l.trim().startsWith("{")) ?? "{}");
}

function captureCompositedScreen(outPath) {
	if (isMac) {
		execFileSync("screencapture", ["-x", outPath], { stdio: "ignore" });
		return true;
	}
	return false;
}

const WORK = mkdtempSync(join(tmpdir(), "dazzi-qa-live-office-"));
const HOME_DIR = join(WORK, "home");
const DOCS_DIR = join(HOME_DIR, "Documents");
const USER_DATA = join(WORK, "user-data");
mkdirSync(DOCS_DIR, { recursive: true });
mkdirSync(USER_DATA, { recursive: true });

let app;
try {
	check("ieumoffice runtime staged in guest", existsSync(CLI_BUNDLE), CLI_BUNDLE);

	const mdSrc = join(WORK, "draft.md");
	const docxPath = join(DOCS_DIR, "quarterly.docx");
	writeFileSync(mdSrc, "# Dazzi Quarterly Report\n\nInitial budget is 100.\n", "utf8");
	runCli(["create", "--type", "docx", "--from", mdSrc, "--out", docxPath]);

	const tableJson = join(WORK, "table.json");
	const xlsxPath = join(DOCS_DIR, "budget.xlsx");
	writeFileSync(tableJson, JSON.stringify([["Item", "Amount"], ["Server", 500], ["Total", "=SUM(B2:B2)"]]), "utf8");
	runCli(["create", "--type", "xlsx", "--from", tableJson, "--out", xlsxPath]);

	const pptxOps = join(WORK, "pptx-ops.json");
	const pptxPath = join(DOCS_DIR, "roadmap.pptx");
	writeFileSync(
		pptxOps,
		JSON.stringify([
			{
				op: "addElement",
				target: { slide: 0 },
				kind: "textbox",
				offset: { x: 914400, y: 914400, cx: 4572000, cy: 914400 },
				paragraphs: [{ runs: [{ text: "Dazzi Office Roadmap" }] }],
			},
		]),
		"utf8",
	);
	runCli(["create", "--type", "pptx", "--ops", pptxOps, "--out", pptxPath]);

	const hwpOps = join(WORK, "hwp-ops.json");
	const hwpxPath = join(DOCS_DIR, "notice.hwpx");
	writeFileSync(
		hwpOps,
		JSON.stringify([{ op: "insert_paragraphs", where: "end", paragraphs: ["다찌 한글 공지사항 초안입니다."] }]),
		"utf8",
	);
	runCli(["create", "--type", "hwpx", "--ops", hwpOps, "--out", hwpxPath]);

	check(
		"created 4 real office fixtures (.docx, .xlsx, .pptx, .hwpx)",
		[docxPath, xlsxPath, pptxPath, hwpxPath].every((p) => existsSync(p)),
	);

	app = await launchFinder({
		userDataDir: USER_DATA,
		env: { HOME: HOME_DIR, USERPROFILE: HOME_DIR, AUTORAG_SKIP_ONBOARDING: "1" },
	});
	const win = await finderWindow(app);
	await win.setViewportSize({ width: 1240, height: 800 });

	const available = await win.evaluate(() => window.autorag.documentEditor.officeAvailable?.() ?? false);
	check("window.autorag.documentEditor.officeAvailable() is true", available === true);

	await win.locator(".sidebar .sidebar__item", { hasText: /Documents|문서/ }).first().click().catch(() => {});

	const fixtures = [
		{ name: "docx", fileName: "quarterly.docx", path: docxPath },
		{ name: "xlsx", fileName: "budget.xlsx", path: xlsxPath },
		{ name: "pptx", fileName: "roadmap.pptx", path: pptxPath },
		{ name: "hwpx", fileName: "notice.hwpx", path: hwpxPath },
	];

	const rowFor = (name) =>
		win
			.locator('[role="row"]')
			.filter({ has: win.locator(".row__label", { hasText: new RegExp(`^${name.replace(/\./g, "\\.")}$`) }) })
			.first();

	for (const item of fixtures) {
		const row = rowFor(item.fileName);
		const rowVisible = await row.waitFor({ state: "visible", timeout: 15000 }).then(() => true, () => false);
		if (rowVisible) {
			await row.click({ modifiers: ["Alt"] });
			const host = win.locator(`[data-office-editor-host="${item.path}"][data-office-editor-mode="embedded"]`);
			const mounted = await host.waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
			check(`Option+click ${item.fileName} mounts OfficeDocumentEditor tab`, mounted);
			await new Promise((r) => setTimeout(r, 3500));
			const shotPath = join(EVIDENCE, `office-${item.name}.png`);
			if (!captureCompositedScreen(shotPath)) {
				await win.screenshot({ path: shotPath });
			}
			check(`captured composited screenshot for ${item.name}`, existsSync(shotPath), shotPath);

			if (item.name === "docx") {
				const sidebar = win.locator(`[data-document-editor-sidebar="${item.path}"]`);
				const sidebarVisible = await sidebar.isVisible({ timeout: 3000 }).catch(() => false);
				check("right-sidebar DocumentEditorAiSidebar renders for Office tab", sidebarVisible);
			}

			await win.locator(".tabs .tab").first().click();
			await new Promise((r) => setTimeout(r, 600));
		} else {
			check(`Option+click ${item.fileName} row visible`, false, "row not found");
		}
	}

	const hwpEditOps = join(WORK, "hwp-edit-ops.json");
	writeFileSync(
		hwpEditOps,
		JSON.stringify([{ op: "replace_text", find: "다찌 한글 공지사항 초안입니다.", replace: "다찌 한글 공지사항 확정본입니다." }]),
		"utf8",
	);
	const hwpEditRes = runCli(["hwp", "apply", hwpxPath, "--ops", hwpEditOps, "--force"]);
	const hwpReadBack = runCli(["hwp", "read", hwpxPath]);
	check(
		"headless office engine edits hwpx in place and reads back",
		hwpEditRes.status === "ok" && JSON.stringify(hwpReadBack.detail).includes("확정본입니다."),
	);
} finally {
	if (app) await app.close().catch(() => {});
	rmRetry(WORK);
}

if (failures.length > 0) {
	console.error(`FAILED (${failures.length}): ${failures.join(", ")}`);
	process.exit(1);
}
console.log("ALL OFFICE EDITOR LIVE E2E CHECKS PASSED");
