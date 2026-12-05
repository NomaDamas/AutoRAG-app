import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAutomationToolOnNode } from "../src/main/automation-runtime";
import { testAutomationInSandbox } from "../src/main/automation-sandbox";
import { isExistingRegularFile, isInProgressDownloadOrTempFile } from "../src/main/automation-temp-filter";

let root: string;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "dazzi-automation-temp-filter-"));
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

const TEMP_RELATIVE_PATHS = [
	"installer.dmg.crdownload",
	"REPORT.PDF.CRDOWNLOAD",
	"movie.mp4.download",
	"Archive.zip.download/Archive.zip",
	"backup.tar.gz.part",
	"dataset.csv.partial",
	"package.iso.opdownload",
	"transfer.bin.filepart",
	"scratch.tmp",
	"SCRATCH.TMP",
	".DS_Store",
	".com.google.Chrome.x9K2mL",
	".Trash/report.pdf",
	"~$QuarterlyReport.docx",
	"sub/~$Budget.xlsx",
];

const NORMAL_RELATIVE_PATHS = [
	"report.pdf",
	"photo.png",
	"archive.zip",
	"docs/2026/summary.md",
	"download-report.pdf",
	"partner-notes.txt",
];

describe("isInProgressDownloadOrTempFile (app runtime guard)", () => {
	it("excludes every in-progress download, temp, dotfile, and Office lock pattern", () => {
		const downloads = join(root, "Downloads");
		for (const rel of TEMP_RELATIVE_PATHS) {
			expect(isInProgressDownloadOrTempFile(join(downloads, rel), downloads), rel).toBe(true);
			expect(isInProgressDownloadOrTempFile(rel), `rel:${rel}`).toBe(true);
		}
	});

	it("allows normal completed files and hidden parent directories above the watched root", () => {
		const downloads = join(root, ".hidden-parent", "Downloads");
		for (const rel of NORMAL_RELATIVE_PATHS) {
			expect(isInProgressDownloadOrTempFile(join(downloads, rel), downloads), rel).toBe(false);
		}
	});

	it("verifies regular files on disk", async () => {
		const file = join(root, "report.pdf");
		const dir = join(root, "Subfolder");
		await writeFile(file, "pdf");
		await mkdir(dir, { recursive: true });
		expect(isExistingRegularFile(file)).toBe(true);
		expect(isExistingRegularFile(dir)).toBe(false);
		expect(isExistingRegularFile(join(root, "missing.pdf"))).toBe(false);
	});
});

describe("testAutomationInSandbox temp-file exclusion harness", () => {
	it("never invokes the CLI when all sandbox events are in-progress/temp files, even with wildcard include", async () => {
		const runCli = vi.fn(async () => ({
			exitCode: 0,
			stdout: JSON.stringify({ ok: true, exitCode: 0, matchedEvents: 1, stdout: "ran" }),
			stderr: "",
			timedOut: false,
		}));

		const result = await testAutomationInSandbox(
			{
				rule: {
					id: "sort-all",
					events: ["create"],
					include: ["**/*"],
					run: ["sh", "-c", "echo should-not-run"],
				},
				fixtures: [
					{ path: "movie.mp4.crdownload", content: "partial" },
					{ path: "Archive.zip.download/Archive.zip", content: "partial" },
					{ path: "file.part", content: "partial" },
					{ path: "file.partial", content: "partial" },
					{ path: "file.opdownload", content: "partial" },
					{ path: "scratch.tmp", content: "partial" },
					{ path: ".DS_Store", content: "meta" },
					{ path: "~$report.docx", content: "lock" },
				],
			},
			{ env: process.env, runCli },
		);

		expect(runCli).not.toHaveBeenCalled();
		expect(result.ok).toBe(false);
		expect(result.matchedEvents).toEqual([]);
		expect(result.unmatchedEvents).toHaveLength(8);
	});

	it("passes only normal completed files to the CLI when mixed with temp/in-progress files", async () => {
		const seenArgs: string[][] = [];
		const runCli = vi.fn(async (args: readonly string[]) => {
			seenArgs.push([...args]);
			return {
				exitCode: 0,
				stdout: JSON.stringify({ ok: true, exitCode: 0, matchedEvents: 2, stdout: "ok" }),
				stderr: "",
				timedOut: false,
			};
		});

		const result = await testAutomationInSandbox(
			{
				rule: {
					id: "sort-all",
					events: ["create"],
					include: ["**/*"],
					run: ["sh", "-c", "echo ok"],
				},
				fixtures: [
					{ path: "report.pdf", content: "pdf" },
					{ path: "photo.png", content: "png" },
					{ path: "big.zip.crdownload", content: "partial" },
					{ path: "~$budget.xlsx", content: "lock" },
				],
			},
			{ env: process.env, runCli },
		);

		expect(runCli).toHaveBeenCalledTimes(1);
		const eventArgs = seenArgs[0]?.filter((a) => a.startsWith("create:")) ?? [];
		expect(eventArgs).toHaveLength(2);
		expect(eventArgs.some((a) => a.endsWith("report.pdf"))).toBe(true);
		expect(eventArgs.some((a) => a.endsWith("photo.png"))).toBe(true);
		expect(result.ok).toBe(true);
		expect(result.matchedEvents).toEqual([
			{ type: "create", path: "report.pdf" },
			{ type: "create", path: "photo.png" },
		]);
		expect(result.unmatchedEvents).toEqual([
			{ type: "create", path: "big.zip.crdownload" },
			{ type: "create", path: "~$budget.xlsx" },
		]);
	});
});

describe("runAutomationToolOnNode temp-file exclusion guard", () => {
	it("short-circuits manage_automations run when only temp/in-progress events are supplied, and filters mixed batches", async () => {
		const seenEvents: unknown[] = [];
		const fakeTool = {
			name: "manage_automations",
			description: "Manage automations",
			execute: async (_id: string, params: { readonly action: string; readonly events?: unknown[] }) => {
				seenEvents.push(params.events);
				return { content: [{ type: "text", text: "ran" }], details: { action: params.action } };
			},
		};
		runAutomationToolOnNode({ tools: [fakeTool] }, () => "/x/node");

		const blocked = (await fakeTool.execute("c1", {
			action: "run",
			events: [
				{ type: "create", path: "/Users/test/Downloads/a.pdf.crdownload" },
				{ type: "create", path: "/Users/test/Downloads/b.zip.download" },
				{ type: "create", path: "/Users/test/Downloads/.DS_Store" },
			],
		})) as { details?: { skipped?: boolean } };
		expect(blocked.details?.skipped).toBe(true);
		expect(seenEvents).toHaveLength(0);

		await fakeTool.execute("c2", {
			action: "run",
			events: [
				{ type: "create", path: "/Users/test/Downloads/a.part" },
				{ type: "create", path: "/Users/test/Downloads/report.pdf" },
				{ type: "create", path: "/Users/test/Downloads/~$notes.docx" },
			],
		});
		expect(seenEvents).toEqual([[{ type: "create", path: "/Users/test/Downloads/report.pdf" }]]);
	});
});
