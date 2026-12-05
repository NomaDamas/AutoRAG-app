import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOfficeAgentTools } from "../src/main/agents/office-edit-tools";
import { documentEditProfile } from "../src/main/agents/profiles/document-edit";
import { createOfficeCli, resolveOfficeRuntimeDir, type OfficeCli } from "../src/main/office-cli";
import type { OfficeChangedEvent } from "../src/shared/office-editor-contract";

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir !== undefined) await rm(dir, { recursive: true, force: true });
	}
});

async function execTool(tool: { readonly execute: (...args: never[]) => Promise<unknown> }, id: string, params: Record<string, unknown>): Promise<{ readonly content: ReadonlyArray<{ readonly text?: string }> }> {
	return (tool.execute as unknown as (id: string, params: Record<string, unknown>) => Promise<{ readonly content: ReadonlyArray<{ readonly text?: string }> }>)(id, params);
}

function fakeCli(): OfficeCli {
	return {
		isAvailable: () => true,
		runtimeDir: () => "/tmp/fake-office-runtime",
		withLock: async (_path, fn) => fn(),
		run: vi.fn(async (args: readonly string[]) => ({
			status: "ok" as const,
			command: args.slice(0, 2).join(" "),
			summary: "ok",
			detail: { args },
		})),
	};
}

describe("createOfficeAgentTools", () => {
	it("exposes format-specific tools for docs, sheets, slides, and hwp", async () => {
		const dir = await mkdtemp(join(tmpdir(), "dazzi-office-tools-"));
		tempDirs.push(dir);
		const cli = fakeCli();

		const namesFor = (fileName: string) =>
			createOfficeAgentTools({
				targetPath: join(dir, fileName),
				scratchDir: dir,
				officeCli: cli,
				cancelled: () => false,
			}).map((tool) => tool.name);

		expect(namesFor("report.docx")).toEqual([
			"office_inspect",
			"office_guide",
			"office_docs_read",
			"office_docs_apply",
			"office_docs_check",
		]);
		expect(namesFor("budget.xlsx")).toEqual([
			"office_inspect",
			"office_guide",
			"office_sheet_read",
			"office_sheet_apply",
			"office_sheet_check",
		]);
		expect(namesFor("deck.pptx")).toEqual([
			"office_inspect",
			"office_guide",
			"office_slides_read",
			"office_slides_apply",
			"office_slides_audit",
		]);
		expect(namesFor("notice.hwp")).toEqual([
			"office_inspect",
			"office_guide",
			"office_hwp_read",
			"office_hwp_apply",
		]);
		expect(namesFor("notice.hwpx")).toEqual([
			"office_inspect",
			"office_guide",
			"office_hwp_read",
			"office_hwp_apply",
		]);
	});

	it("wires structured office tools into documentEditProfile for package files", async () => {
		const dir = await mkdtemp(join(tmpdir(), "dazzi-office-profile-"));
		tempDirs.push(dir);
		const cli = fakeCli();
		const targetPath = join(dir, "proposal.hwpx");
		await writeFile(targetPath, "dummy", "utf8");

		const profile = documentEditProfile({
			language: "ko",
			path: targetPath,
			mode: "package",
			scratchDir: dir,
			agentDir: dir,
			env: {},
			officeCli: cli,
		});

		const toolNames = (profile.customTools ?? []).map((tool) => tool.name);
		expect(toolNames).toContain("office_inspect");
		expect(toolNames).toContain("office_hwp_read");
		expect(toolNames).toContain("office_hwp_apply");
	});

	it("emits onOfficeChanged after applying edits and rejects when cancelled", async () => {
		const dir = await mkdtemp(join(tmpdir(), "dazzi-office-apply-"));
		tempDirs.push(dir);
		const targetPath = join(dir, "notice.hwpx");
		await writeFile(targetPath, "initial", "utf8");
		const cli = fakeCli();
		const events: OfficeChangedEvent[] = [];

		let cancelled = false;
		const tools = createOfficeAgentTools({
			targetPath,
			scratchDir: dir,
			officeCli: cli,
			cancelled: () => cancelled,
			onOfficeChanged: (event) => events.push(event),
		});

		const applyTool = tools.find((tool) => tool.name === "office_hwp_apply");
		expect(applyTool).toBeDefined();
		await execTool(applyTool!, "call-1", {
			ops: [{ op: "insert_paragraphs", where: "end", paragraphs: ["테스트"] }],
		});
		expect(events).toHaveLength(1);
		expect(events[0]?.kind).toBe("hwp");
		expect(events[0]?.source).toBe("ai");

		cancelled = true;
		await expect(
			execTool(applyTool!, "call-2", {
				ops: [{ op: "insert_paragraphs", where: "end", paragraphs: ["취소"] }],
			}),
		).rejects.toThrow(/cancelled/i);
	});

	const runtimeDir = resolveOfficeRuntimeDir();
	const hasCli = runtimeDir !== null && existsSync(join(runtimeDir, "cli", "genoffice.cjs"));

	it.runIf(hasCli)("executes real office_hwp_apply and office_hwp_read against a live hwpx file", async () => {
		const dir = await mkdtemp(join(tmpdir(), "dazzi-office-tools-live-"));
		tempDirs.push(dir);
		const cli = createOfficeCli();
		const hwpxPath = join(dir, "live.hwpx");
		const initOps = join(dir, "init.json");
		await writeFile(initOps, JSON.stringify([{ op: "insert_paragraphs", where: "end", paragraphs: ["초기 문단"] }]), "utf8");
		await cli.run(["create", "--type", "hwpx", "--ops", initOps, "--out", hwpxPath]);

		const events: OfficeChangedEvent[] = [];
		const tools = createOfficeAgentTools({
			targetPath: hwpxPath,
			scratchDir: dir,
			officeCli: cli,
			cancelled: () => false,
			onOfficeChanged: (event) => events.push(event),
		});

		const applyTool = tools.find((tool) => tool.name === "office_hwp_apply")!;
		const readTool = tools.find((tool) => tool.name === "office_hwp_read")!;

		await execTool(applyTool, "call-apply", {
			ops: [{ op: "replace_text", find: "초기 문단", replace: "수정된 한글 문단" }],
		});
		expect(events).toHaveLength(1);

		const readResult = await execTool(readTool, "call-read", {});
		const text = readResult.content.map((c) => c.text ?? "").join("\n");
		expect(text).toContain("수정된 한글 문단");
	}, 60_000);
});
