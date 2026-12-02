import type { FsVersionDiffHunk, FsVersionDiffLine } from "../../../shared/fs-contract";

/** A run of words in a changed sentence: kept as it was, taken out, or put in. */
export interface WordSegment {
	readonly kind: "same" | "removed" | "added";
	readonly text: string;
}

/**
 * One row of the document view of a hunk. A replaced line is one `changed` row whose segments mark only the words
 * that differ ("매출 목표는 42억 → 48억 원"), so a two-word edit no longer reads as a deleted and a new sentence.
 */
export type DocDiffRow =
	| { readonly kind: "context"; readonly text: string }
	| { readonly kind: "added"; readonly text: string }
	| { readonly kind: "removed"; readonly text: string }
	| { readonly kind: "changed"; readonly segments: readonly WordSegment[] };

/** Words, each with the spaces after it, so a diff never splits inside a word and spaces never match on their own. */
function tokens(text: string): string[] {
	return text.match(/\s*\S+\s*|\s+/g) ?? [];
}

function push(out: WordSegment[], kind: WordSegment["kind"], text: string): void {
	const last = out[out.length - 1];
	if (last !== undefined && last.kind === kind) out[out.length - 1] = { kind, text: last.text + text };
	else out.push({ kind, text });
}

/** Word-level diff of two lines (longest common subsequence over words). */
export function wordDiff(previous: string, current: string): readonly WordSegment[] {
	const a = tokens(previous);
	const b = tokens(current);
	const same = (i: number, j: number): boolean => a[i]!.trim() === b[j]!.trim();
	const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
	for (let i = a.length - 1; i >= 0; i -= 1) {
		for (let j = b.length - 1; j >= 0; j -= 1) {
			lcs[i]![j] = same(i, j) ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
		}
	}
	const out: WordSegment[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (same(i, j)) {
			push(out, "same", b[j]!);
			i += 1;
			j += 1;
		} else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
			push(out, "removed", a[i]!);
			i += 1;
		} else {
			push(out, "added", b[j]!);
			j += 1;
		}
	}
	while (i < a.length) push(out, "removed", a[i++]!);
	while (j < b.length) push(out, "added", b[j++]!);
	// The space after a changed word is not part of the change, and a removed run and the added run that replaces it
	// keep a space between them so they read as two words.
	const tidy: WordSegment[] = [];
	for (const seg of out) {
		const word = seg.kind === "same" ? seg.text : seg.text.trimEnd();
		const space = seg.text.slice(word.length);
		const last = tidy[tidy.length - 1];
		if (seg.kind === "added" && last?.kind === "removed") push(tidy, "same", " ");
		if (word.length > 0) push(tidy, seg.kind, word);
		if (space.length > 0) push(tidy, "same", space);
	}
	return tidy;
}

/**
 * The hunk as document rows: removed and added runs pair up line by line into `changed` rows (word-level), and what
 * is left over stays a whole removed or added line.
 */
export function docDiffRows(lines: readonly FsVersionDiffLine[]): readonly DocDiffRow[] {
	const rows: DocDiffRow[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i]!;
		if (line.kind === "context") {
			rows.push({ kind: "context", text: line.text });
			i += 1;
			continue;
		}
		const removed: string[] = [];
		const added: string[] = [];
		while (i < lines.length && lines[i]!.kind !== "context") {
			if (lines[i]!.kind === "removed") removed.push(lines[i]!.text);
			else added.push(lines[i]!.text);
			i += 1;
		}
		const pairs = Math.min(removed.length, added.length);
		for (let k = 0; k < pairs; k += 1) rows.push({ kind: "changed", segments: wordDiff(removed[k]!, added[k]!) });
		for (const text of removed.slice(pairs)) rows.push({ kind: "removed", text });
		for (const text of added.slice(pairs)) rows.push({ kind: "added", text });
	}
	return rows;
}

/**
 * Whether a line reads as a heading rather than a sentence: short, and not ending like a sentence ("…한다.", "…다",
 * "?", "!"). A Markdown "#" heading always counts.
 */
export function looksLikeHeading(text: string): boolean {
	const line = text.trim();
	if (/^#{1,6}\s/.test(line)) return true;
	if (line.length === 0 || line.length > 40) return false;
	return !/(?:[.!?。！？…:;,]|다)$/.test(line);
}

/**
 * Where in the document a hunk is: its first unchanged line when that line is a heading (the section the change sits
 * in), else null — a document without headings shows its changes with no label, the line above staying plain text.
 */
export function hunkPlace(hunk: FsVersionDiffHunk): { readonly title: string | null; readonly rows: readonly DocDiffRow[] } {
	const rows = docDiffRows(hunk.lines);
	const first = rows[0];
	if (first?.kind === "context" && looksLikeHeading(first.text) && rows.length > 1) {
		return { title: first.text.trim().replace(/^#{1,6}\s+/, ""), rows: rows.slice(1) };
	}
	return { title: null, rows };
}
