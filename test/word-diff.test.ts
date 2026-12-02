import { describe, expect, it } from "vitest";
import { docDiffRows, hunkPlace, looksLikeHeading, wordDiff } from "../src/renderer/src/state/word-diff";
import type { FsVersionDiffHunk, FsVersionDiffLine } from "../src/shared/fs-contract";

const context = (text: string): FsVersionDiffLine => ({ kind: "context", text, previousLine: 1, currentLine: 1 });
const removed = (text: string): FsVersionDiffLine => ({ kind: "removed", text, previousLine: 1, currentLine: null });
const added = (text: string): FsVersionDiffLine => ({ kind: "added", text, previousLine: null, currentLine: 1 });
const hunk = (lines: FsVersionDiffLine[]): FsVersionDiffHunk => ({ previousStart: 1, previousCount: 1, currentStart: 1, currentCount: 1, lines });

describe("wordDiff", () => {
	it("marks only the words that changed, with the spaces left plain", () => {
		expect(wordDiff("매출 목표는 42억 원으로 한다.", "매출 목표는 48억 원으로 한다. (전년 대비 +23%)")).toEqual([
			{ kind: "same", text: "매출 목표는 " },
			{ kind: "removed", text: "42억" },
			{ kind: "same", text: " " },
			{ kind: "added", text: "48억" },
			{ kind: "same", text: " 원으로 한다. " },
			{ kind: "added", text: "(전년 대비 +23%)" },
		]);
	});

	it("returns the line as one unchanged run when nothing changed", () => {
		expect(wordDiff("그대로 둔 문장", "그대로 둔 문장")).toEqual([{ kind: "same", text: "그대로 둔 문장" }]);
	});
});

describe("docDiffRows", () => {
	it("pairs a removed line with the added line that replaces it, and keeps the extra added line whole", () => {
		const rows = docDiffRows([context("개요"), removed("예산 1억"), added("예산 1.2억"), added("최종 승인 완료")]);
		expect(rows.map((row) => row.kind)).toEqual(["context", "changed", "added"]);
	});
});

describe("hunkPlace", () => {
	it("labels a change with the heading above it", () => {
		const place = hunkPlace(hunk([context("3. 매출 목표"), removed("42억"), added("48억")]));
		expect(place.title).toBe("3. 매출 목표");
		expect(place.rows).toHaveLength(1);
	});

	it("leaves a sentence above the change as text, with no label", () => {
		const place = hunkPlace(hunk([context("신규 고객은 소개로 들어왔다."), removed("4명"), added("5명")]));
		expect(place.title).toBeNull();
		expect(place.rows).toHaveLength(2);
	});

	it("reads Markdown headings and short titles as headings, sentences as not", () => {
		expect(looksLikeHeading("## 인력 계획")).toBe(true);
		expect(looksLikeHeading("5. 인력 계획")).toBe(true);
		expect(looksLikeHeading("채용 비용은 예산안에 반영한다.")).toBe(false);
		expect(looksLikeHeading("전년보다 늘었다")).toBe(false);
	});
});
