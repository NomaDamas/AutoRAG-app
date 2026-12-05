import { describe, expect, it, vi } from "vitest";
import { createOfficeEditorSubagent, officeTargets } from "../src/main/office-editor-subagent";

describe("officeTargets", () => {
	it("extracts absolute office paths from files array", () => {
		expect(
			officeTargets("update report", [
				"/tmp/report.docx",
				"/tmp/budget.xlsx",
				"/tmp/deck.pptx",
				"/tmp/notice.hwp",
				"/tmp/form.hwpx",
				"/tmp/ignored.pdf",
				"relative/path.docx",
			]),
		).toEqual([
			"/tmp/report.docx",
			"/tmp/budget.xlsx",
			"/tmp/deck.pptx",
			"/tmp/notice.hwp",
			"/tmp/form.hwpx",
		]);
	});

	it("extracts quoted and bare absolute office paths from task text when files is empty", () => {
		expect(officeTargets('Edit "/tmp/my report.hwpx" and /tmp/q4.xlsx please', [])).toEqual([
			"/tmp/my report.hwpx",
			"/tmp/q4.xlsx",
		]);
	});
});

describe("createOfficeEditorSubagent", () => {
	it("returns an error when no office file path is provided", async () => {
		const subagent = createOfficeEditorSubagent({
			service: { start: vi.fn(), cancel: vi.fn() },
			saveOriginalCopy: vi.fn(),
		});
		const result = await subagent.run({ task: "fix typos", files: [] }, {});
		expect(result.isError).toBe(true);
		expect(result.output).toMatch(/No Office document/i);
	});

	it("saves an untouched original copy before delegating to DocumentEditService", async () => {
		const saveOriginalCopy = vi.fn(async (p: string) => `${p}.orig`);
		const start = vi.fn(async (_runId, request, io) => {
			io.send({
				type: "done",
				runId: "r1",
				path: request.path,
				changed: true,
				reply: "Updated cell B2 to 750.",
			});
			return { changed: true };
		});

		const subagent = createOfficeEditorSubagent({
			service: { start, cancel: vi.fn() },
			saveOriginalCopy,
			makeRunId: () => "subagent-office-test",
		});

		const result = await subagent.run({ task: "Update B2 to 750", files: ["/tmp/budget.xlsx"] }, {});
		expect(result.isError).toBeFalsy();
		expect(saveOriginalCopy).toHaveBeenCalledWith("/tmp/budget.xlsx");
		expect(start).toHaveBeenCalledTimes(1);
		expect(result.output).toContain("/tmp/budget.xlsx.orig");
		expect(result.output).toContain("Updated cell B2 to 750.");
	});
});
