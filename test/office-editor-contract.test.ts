import { describe, expect, it } from "vitest";
import {
	OFFICE_EDITOR_CHANNELS,
	isOfficeChangedEvent,
	isOfficeHostBounds,
	isOfficeOpenRequest,
	officeEditorKind,
} from "../src/shared/office-editor-contract";

describe("officeEditorKind", () => {
	it("maps Word and ODT extensions to docs", () => {
		for (const ext of ["docx", ".docx", "DOCX", "docm", "dotx", "odt"]) {
			expect(officeEditorKind(ext)).toBe("docs");
		}
	});

	it("maps Excel and ODS extensions to sheets", () => {
		for (const ext of ["xlsx", ".xlsx", "xlsm", "ods"]) {
			expect(officeEditorKind(ext)).toBe("sheets");
		}
	});

	it("maps PowerPoint extensions to slides", () => {
		for (const ext of ["pptx", ".pptx", "pptm", "potx", "ppsx"]) {
			expect(officeEditorKind(ext)).toBe("slides");
		}
	});

	it("maps Hangul extensions to hwp", () => {
		for (const ext of ["hwp", ".hwp", "hwpx", ".HWPX"]) {
			expect(officeEditorKind(ext)).toBe("hwp");
		}
	});

	it("returns null for non-office extensions", () => {
		for (const ext of ["", "pdf", "md", "png", "txt", "mp4", "zip"]) {
			expect(officeEditorKind(ext)).toBeNull();
		}
	});
});

describe("office-editor-contract guards", () => {
	it("validates office host bounds", () => {
		expect(isOfficeHostBounds({ x: 0, y: 36, width: 900, height: 640 })).toBe(true);
		expect(isOfficeHostBounds({ x: -1, y: 0, width: 100, height: 100 })).toBe(false);
		expect(isOfficeHostBounds({ x: 0, y: 0, width: 0, height: 100 })).toBe(false);
		expect(isOfficeHostBounds(null)).toBe(false);
	});

	it("validates office open requests", () => {
		expect(isOfficeOpenRequest({ path: "/tmp/a.docx", bounds: { x: 0, y: 0, width: 800, height: 600 } })).toBe(true);
		expect(isOfficeOpenRequest({ path: "", bounds: { x: 0, y: 0, width: 800, height: 600 } })).toBe(false);
		expect(isOfficeOpenRequest({ path: "/tmp/a.docx" })).toBe(false);
	});

	it("validates office changed events", () => {
		expect(
			isOfficeChangedEvent({
				path: "/tmp/report.hwpx",
				kind: "hwp",
				size: 4096,
				modifiedAt: "2026-12-05T00:00:00.000Z",
				mtimeMs: 1796428800000,
				source: "ai",
			}),
		).toBe(true);
		expect(
			isOfficeChangedEvent({
				path: "/tmp/report.hwpx",
				kind: "unknown",
				size: 4096,
				modifiedAt: "2026-12-05T00:00:00.000Z",
				mtimeMs: 1796428800000,
				source: "ai",
			}),
		).toBe(false);
	});

	it("exposes distinct office IPC channel names under documentEditor:", () => {
		const values = Object.values(OFFICE_EDITOR_CHANNELS);
		expect(new Set(values).size).toBe(values.length);
		for (const channel of values) {
			expect(channel.startsWith("documentEditor:office")).toBe(true);
		}
	});
});
