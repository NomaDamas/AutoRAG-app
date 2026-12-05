import { randomBytes } from "node:crypto";
import { rm, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { officeEditorKind, type OfficeChangedEvent, type OfficeEditorKind } from "../../shared/office-editor-contract";
import type { OfficeCli } from "../office-cli";

function jsonResult(payload: unknown): AgentToolResult<undefined> {
	return {
		content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
		details: undefined,
	};
}

export interface OfficeAgentToolsInput {
	readonly targetPath: string;
	readonly scratchDir: string;
	readonly officeCli: OfficeCli;
	readonly cancelled: () => boolean;
	readonly onOfficeChanged?: (event: OfficeChangedEvent) => void;
}

const GUIDE_DOMAIN: Readonly<Record<OfficeEditorKind, "docs" | "sheets" | "slides" | "hwp">> = {
	docs: "docs",
	sheets: "sheets",
	slides: "slides",
	hwp: "hwp",
};

export function createOfficeAgentTools(input: OfficeAgentToolsInput): readonly ToolDefinition[] {
	const { targetPath, scratchDir, officeCli, cancelled, onOfficeChanged } = input;
	const kind = officeEditorKind(extname(targetPath));
	if (kind === null) return [];

	const assertActive = (): void => {
		if (cancelled()) throw new Error("The office document edit was cancelled.");
	};

	const withTempJson = async <T>(prefix: string, data: unknown, fn: (jsonPath: string) => Promise<T>): Promise<T> => {
		const tempPath = join(scratchDir, `${prefix}-${randomBytes(6).toString("hex")}.json`);
		await writeFile(tempPath, JSON.stringify(data), "utf8");
		try {
			return await fn(tempPath);
		} finally {
			await rm(tempPath, { force: true }).catch(() => undefined);
		}
	};

	const notifyChanged = async (): Promise<void> => {
		if (onOfficeChanged === undefined) return;
		const info = await stat(targetPath).catch(() => null);
		if (info === null) return;
		onOfficeChanged({
			path: targetPath,
			kind,
			size: info.size,
			modifiedAt: info.mtime.toISOString(),
			mtimeMs: info.mtimeMs,
			source: "ai",
		});
	};

	const applyWithLock = async (prefix: string, payload: unknown, buildArgs: (jsonPath: string) => readonly string[]): Promise<AgentToolResult<undefined>> => {
		assertActive();
		return officeCli.withLock(targetPath, async () => {
			assertActive();
			const res = await withTempJson(prefix, payload, (jsonPath) => officeCli.run(buildArgs(jsonPath)));
			await notifyChanged();
			return jsonResult(res);
		});
	};

	const inspectTool = defineTool({
		name: "office_inspect",
		label: "Inspect Office document",
		description: "Returns metadata, structure summary, and page/sheet/slide count of the target Office document.",
		parameters: Type.Object({}),
		async execute() {
			assertActive();
			const res = await officeCli.run(["info", targetPath]);
			return jsonResult(res);
		},
	});

	const guideTool = defineTool({
		name: "office_guide",
		label: "Office op guide",
		description: "Returns the exact op catalog and JSON schema for editing this Office format. Call before constructing unfamiliar ops.",
		parameters: Type.Object({
			topic: Type.Optional(Type.String({ description: "Optional op name or group (e.g. 'addElement', 'insert', 'setText')." })),
		}),
		async execute(_id, params) {
			assertActive();
			const args = ["guide", GUIDE_DOMAIN[kind]];
			if (params.topic && params.topic.trim().length > 0) args.push(params.topic.trim());
			const res = await officeCli.run(args);
			return jsonResult(res);
		},
	});

	const tools: ToolDefinition[] = [inspectTool as unknown as ToolDefinition, guideTool as unknown as ToolDefinition];

	if (kind === "docs") {
		tools.push(
			defineTool({
				name: "office_docs_read",
				label: "Read Word/ODT document",
				description: "Reads blocks, paragraphs, tables, comments, or headers/footers from the Word (.docx) or ODT document.",
				parameters: Type.Object({
					range: Type.Optional(Type.String({ description: "Optional block index range like '0-20'." })),
					full: Type.Optional(Type.Boolean({ description: "Include full untruncated text." })),
					comments: Type.Optional(Type.Boolean({ description: "Include comment threads." })),
					headerFooter: Type.Optional(Type.Boolean({ description: "Include header and footer text." })),
				}),
				async execute(_id, params) {
					assertActive();
					const args = ["docs", "read", targetPath];
					if (params.range) args.push("--range", params.range);
					if (params.full) args.push("--full");
					if (params.comments) args.push("--comments");
					if (params.headerFooter) args.push("--header-footer");
					return jsonResult(await officeCli.run(args));
				},
			}) as unknown as ToolDefinition,
			defineTool({
				name: "office_docs_apply",
				label: "Apply Word/ODT edits",
				description: "Applies structured IeumOffice docs ops in place, preserving untouched paragraphs and formatting.",
				parameters: Type.Object({
					ops: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, description: "Array of docs ops from office_guide." }),
				}),
				async execute(_id, params) {
					return applyWithLock("docs-ops", params.ops, (p) => ["docs", "apply", targetPath, "--ops", p, "--force"]);
				},
			}) as unknown as ToolDefinition,
			defineTool({
				name: "office_docs_check",
				label: "Check Word/ODT document",
				description: "Audits the document for broken bookmarks, stale TOC, missing images, or open comments.",
				parameters: Type.Object({}),
				async execute() {
					assertActive();
					return jsonResult(await officeCli.run(["docs", "check", targetPath]));
				},
			}) as unknown as ToolDefinition,
		);
	} else if (kind === "sheets") {
		tools.push(
			defineTool({
				name: "office_sheet_read",
				label: "Read Excel/ODS workbook",
				description: "Reads sheets, cell values, formulas, and optionally formatting from the workbook.",
				parameters: Type.Object({
					sheet: Type.Optional(Type.String({ description: "Optional sheet name." })),
					range: Type.Optional(Type.String({ description: "Optional A1 range like 'A1:H40'." })),
					formats: Type.Optional(Type.Boolean({ description: "Include styles, widths, and heights." })),
				}),
				async execute(_id, params) {
					assertActive();
					const args = ["sheet", "read", targetPath];
					if (params.sheet) args.push("--sheet", params.sheet);
					if (params.range) args.push("--range", params.range);
					if (params.formats) args.push("--formats");
					return jsonResult(await officeCli.run(args));
				},
			}) as unknown as ToolDefinition,
			defineTool({
				name: "office_sheet_apply",
				label: "Apply Excel/ODS edits",
				description: "Applies cell updates (`cells`) or workbook DSL operations (`ops`) in place and recalculates formulas.",
				parameters: Type.Object({
					cells: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, description: "Cell updates: [{cell:'B2', value|formula, style?, sheet?}]." })),
					ops: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, description: "Workbook DSL ops from office_guide." })),
				}),
				async execute(_id, params) {
					if (params.ops && params.ops.length > 0) {
						return applyWithLock("sheet-ops", params.ops, (p) => ["sheet", "apply", targetPath, "--ops", p, "--force"]);
					}
					if (params.cells && params.cells.length > 0) {
						return applyWithLock("sheet-cells", params.cells, (p) => ["sheet", "apply", targetPath, "--cells", p, "--force"]);
					}
					throw new Error("Provide either `cells` or `ops` to office_sheet_apply.");
				},
			}) as unknown as ToolDefinition,
			defineTool({
				name: "office_sheet_check",
				label: "Check Excel/ODS workbook",
				description: "Checks the workbook for formula errors, broken references, and column width overflow.",
				parameters: Type.Object({}),
				async execute() {
					assertActive();
					return jsonResult(await officeCli.run(["sheet", "check", targetPath]));
				},
			}) as unknown as ToolDefinition,
		);
	} else if (kind === "slides") {
		tools.push(
			defineTool({
				name: "office_slides_read",
				label: "Read PowerPoint deck",
				description: "Reads slides, durable element IDs, geometry, text, tables, and speaker notes.",
				parameters: Type.Object({
					slide: Type.Optional(Type.Integer({ minimum: 0, description: "Optional 0-based slide index." })),
					full: Type.Optional(Type.Boolean({ description: "Include full text, tables, and notes." })),
				}),
				async execute(_id, params) {
					assertActive();
					const args = ["slides", "read", targetPath];
					if (params.slide !== undefined) args.push("--slide", String(params.slide));
					if (params.full) args.push("--full");
					return jsonResult(await officeCli.run(args));
				},
			}) as unknown as ToolDefinition,
			defineTool({
				name: "office_slides_apply",
				label: "Apply PowerPoint edits",
				description: "Applies atomic slide operations (setText, addElement, setTransform, addSlide, etc.) in place.",
				parameters: Type.Object({
					ops: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, description: "Array of slide ops from office_guide." }),
				}),
				async execute(_id, params) {
					return applyWithLock("slides-ops", params.ops, (p) => ["slides", "apply", targetPath, "--ops", p, "--force"]);
				},
			}) as unknown as ToolDefinition,
			defineTool({
				name: "office_slides_audit",
				label: "Audit PowerPoint geometry",
				description: "Audits slides for text overflow, overlap, out-of-bounds elements, and distorted pictures.",
				parameters: Type.Object({
					slide: Type.Optional(Type.Integer({ minimum: 0, description: "Optional 0-based slide index." })),
				}),
				async execute(_id, params) {
					assertActive();
					const args = ["slides", "audit", targetPath];
					if (params.slide !== undefined) args.push("--slide", String(params.slide));
					return jsonResult(await officeCli.run(args));
				},
			}) as unknown as ToolDefinition,
		);
	} else if (kind === "hwp") {
		tools.push(
			defineTool({
				name: "office_hwp_read",
				label: "Read Hangul (HWP/HWPX) document",
				description: "Reads paragraphs and tables from a Hangul (.hwp or .hwpx) document.",
				parameters: Type.Object({
					offset: Type.Optional(Type.Integer({ minimum: 0, description: "Character offset for long documents." })),
					full: Type.Optional(Type.Boolean({ description: "Return full text without truncation." })),
				}),
				async execute(_id, params) {
					assertActive();
					const args = ["hwp", "read", targetPath];
					if (params.offset !== undefined) args.push("--offset", String(params.offset));
					if (params.full) args.push("--full");
					return jsonResult(await officeCli.run(args));
				},
			}) as unknown as ToolDefinition,
			defineTool({
				name: "office_hwp_apply",
				label: "Apply Hangul (HWP/HWPX) edits",
				description: "Applies structured Hangul ops (replace_text, insert_paragraphs, fill_cells, fill_field, etc.) in place for both .hwp and .hwpx.",
				parameters: Type.Object({
					ops: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, description: "Array of Hangul ops from office_guide." }),
				}),
				async execute(_id, params) {
					return applyWithLock("hwp-ops", params.ops, (p) => ["hwp", "apply", targetPath, "--ops", p, "--force"]);
				},
			}) as unknown as ToolDefinition,
		);
	}

	return tools;
}
