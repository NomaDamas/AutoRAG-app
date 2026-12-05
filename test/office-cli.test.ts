import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOfficeCli, parseOfficeCliJson, resolveOfficeRuntimeDir } from "../src/main/office-cli";

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir !== undefined) await rm(dir, { recursive: true, force: true });
	}
});

describe("parseOfficeCliJson", () => {
	it("parses clean JSON stdout", () => {
		const parsed = parseOfficeCliJson('{"status":"ok","command":"info","summary":"1 slide"}');
		expect(parsed.status).toBe("ok");
		expect(parsed.summary).toBe("1 slide");
	});

	it("extracts trailing JSON object when stdout has leading log lines", () => {
		const parsed = parseOfficeCliJson('warning: font fallback\n{"status":"ok","command":"hwp read","detail":{"text":"안녕"}}');
		expect(parsed.status).toBe("ok");
		expect(parsed.detail).toEqual({ text: "안녕" });
	});

	it("throws a typed error on non-JSON output", () => {
		expect(() => parseOfficeCliJson("not json at all")).toThrow(/JSON/);
	});
});

describe("office-cli runtime integration", () => {
	const runtimeDir = resolveOfficeRuntimeDir();
	const hasCli = runtimeDir !== null && existsSync(join(runtimeDir, "cli", "genoffice.cjs"));

	it("reports availability consistently with runtime directory", () => {
		const cli = createOfficeCli();
		expect(cli.isAvailable()).toBe(hasCli);
	});

	it.runIf(hasCli)("creates, reads, and applies edits to docx, xlsx, pptx, and hwpx files", async () => {
		const dir = await mkdtemp(join(tmpdir(), "dazzi-office-cli-test-"));
		tempDirs.push(dir);
		const cli = createOfficeCli();

		const mdSrc = join(dir, "draft.md");
		const docxPath = join(dir, "report.docx");
		const { writeFile } = await import("node:fs/promises");
		await writeFile(mdSrc, "# Quarterly Report\n\nBudget is 100.\n", "utf8");
		const docxCreated = await cli.run(["create", "--type", "docx", "--from", mdSrc, "--out", docxPath]);
		expect(docxCreated.status).toBe("ok");
		const docxRead = await cli.run(["docs", "read", docxPath]);
		expect(docxRead.status).toBe("ok");
		expect(JSON.stringify(docxRead.detail)).toContain("Budget is 100.");

		const tableJson = join(dir, "table.json");
		const xlsxPath = join(dir, "budget.xlsx");
		await writeFile(tableJson, JSON.stringify([["Item", "Amount"], ["Server", 500], ["Total", "=SUM(B2:B2)"]]), "utf8");
		const xlsxCreated = await cli.run(["create", "--type", "xlsx", "--from", tableJson, "--out", xlsxPath]);
		expect(xlsxCreated.status).toBe("ok");
		const cellsPath = join(dir, "cells.json");
		await writeFile(cellsPath, JSON.stringify([{ cell: "B2", value: 750 }]), "utf8");
		const xlsxApplied = await cli.run(["sheet", "apply", xlsxPath, "--cells", cellsPath]);
		expect(xlsxApplied.status).toBe("ok");
		const xlsxRead = await cli.run(["sheet", "read", xlsxPath]);
		expect(xlsxRead.status).toBe("ok");
		expect(JSON.stringify(xlsxRead.detail)).toContain("750");

		const pptxPath = join(dir, "deck.pptx");
		const pptxOpsPath = join(dir, "pptx-ops.json");
		await writeFile(
			pptxOpsPath,
			JSON.stringify([
				{
					op: "addElement",
					target: { slide: 0 },
					kind: "textbox",
					offset: { x: 914400, y: 914400, cx: 4572000, cy: 914400 },
					paragraphs: [{ runs: [{ text: "Dazzi Deck" }] }],
				},
			]),
			"utf8",
		);
		const pptxCreated = await cli.run(["create", "--type", "pptx", "--ops", pptxOpsPath, "--out", pptxPath]);
		expect(pptxCreated.status).toBe("ok");
		const pptxRead = await cli.run(["slides", "read", pptxPath, "--full"]);
		expect(pptxRead.status).toBe("ok");
		expect(JSON.stringify(pptxRead.detail)).toContain("Dazzi Deck");

		const hwpxPath = join(dir, "notice.hwpx");
		const hwpOpsPath = join(dir, "hwp-ops.json");
		await writeFile(
			hwpOpsPath,
			JSON.stringify([{ op: "insert_paragraphs", where: "end", paragraphs: ["안녕하세요 다찌 한글 문서입니다."] }]),
			"utf8",
		);
		const hwpxCreated = await cli.run(["create", "--type", "hwpx", "--ops", hwpOpsPath, "--out", hwpxPath]);
		expect(hwpxCreated.status).toBe("ok");
		const hwpxRead = await cli.run(["hwp", "read", hwpxPath]);
		expect(hwpxRead.status).toBe("ok");
		expect(JSON.stringify(hwpxRead.detail)).toContain("안녕하세요 다찌 한글 문서입니다.");
	}, 120_000);
});
