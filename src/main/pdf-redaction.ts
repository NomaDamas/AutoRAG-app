/**
 * True redaction for the PDF editor's `redactRect` (redact / whiteout).
 *
 * Drawing a box over a page hides nothing from a parser: the text, the invisible OCR layer of a scan, the image pixels
 * and the annotations stay in the file. This module removes what lies under the box from the file itself:
 *
 * - glyphs whose box is mostly inside the rectangle are deleted from the content stream (pages and the form XObjects
 *   they draw, any font: simple, Type3 and CID), and replaced by kerning so the glyphs that stay keep their positions;
 * - `/ActualText`, `/Alt` and `/E` of the marked-content sequences that held them are dropped;
 * - vector paths that lie entirely inside the rectangle are no longer painted;
 * - covered image pixels are blanked (Flate/LZW/ASCII/RunLength or unfiltered images and JPEG); an image in a codec
 *   that cannot be rewritten makes the whole edit fail instead of silently leaving its pixels behind;
 * - inline images and annotations that touch the rectangle are removed, and a covered form field loses its value;
 * - objects no longer reachable from the document (the replaced streams) are dropped before saving.
 *
 * A shared form XObject or image is never rewritten in place: the page gets a redacted copy under a new name, so other
 * pages that draw the same object are unchanged.
 */
import {
	decodePDFRawStream,
	PDFArray,
	PDFBool,
	PDFDict,
	type PDFDocument,
	type PDFFont,
	PDFFlateStream,
	PDFName,
	PDFNumber,
	type PDFObject,
	type PDFPage,
	PDFRawStream,
	PDFRef,
	PDFStream,
	StandardFontEmbedder,
	StandardFonts,
	degrees,
	type RGB,
	rgb,
} from "pdf-lib";

type Matrix = readonly [number, number, number, number, number, number];

interface Box {
	readonly x0: number;
	readonly y0: number;
	readonly x1: number;
	readonly y1: number;
}

/** A rectangle in the page's PDF user space (origin bottom-left), as `visualRectToPdfCoords` returns it. */
export interface RedactionRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** A glyph is redacted when at least this share of its box lies under the rectangle. */
const GLYPH_COVER_RATIO = 0.3;
const MAX_FORM_DEPTH = 12;
const COUNTERS_KEY = PDFName.of("DazziRedactionCounters");

function multiply(m: Matrix, n: Matrix): Matrix {
	return [
		m[0] * n[0] + m[1] * n[2],
		m[0] * n[1] + m[1] * n[3],
		m[2] * n[0] + m[3] * n[2],
		m[2] * n[1] + m[3] * n[3],
		m[4] * n[0] + m[5] * n[2] + n[4],
		m[4] * n[1] + m[5] * n[3] + n[5],
	];
}

function transformPoint(m: Matrix, x: number, y: number): [number, number] {
	return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
}

function invert(m: Matrix): Matrix | null {
	const det = m[0] * m[3] - m[1] * m[2];
	if (Math.abs(det) < 1e-12) return null;
	return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

function boxOfPoints(points: readonly (readonly [number, number])[]): Box {
	let x0 = Number.POSITIVE_INFINITY;
	let y0 = Number.POSITIVE_INFINITY;
	let x1 = Number.NEGATIVE_INFINITY;
	let y1 = Number.NEGATIVE_INFINITY;
	for (const [x, y] of points) {
		x0 = Math.min(x0, x);
		y0 = Math.min(y0, y);
		x1 = Math.max(x1, x);
		y1 = Math.max(y1, y);
	}
	return { x0, y0, x1, y1 };
}

function transformedBox(m: Matrix, box: Box): Box {
	return boxOfPoints([
		transformPoint(m, box.x0, box.y0),
		transformPoint(m, box.x1, box.y0),
		transformPoint(m, box.x0, box.y1),
		transformPoint(m, box.x1, box.y1),
	]);
}

function overlapArea(a: Box, b: Box): number {
	const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
	const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
	return w > 0 && h > 0 ? w * h : 0;
}

function boxArea(box: Box): number {
	return Math.max(0, box.x1 - box.x0) * Math.max(0, box.y1 - box.y0);
}

function insideBox(inner: Box, outer: Box): boolean {
	const eps = 0.01;
	return inner.x0 >= outer.x0 - eps && inner.y0 >= outer.y0 - eps && inner.x1 <= outer.x1 + eps && inner.y1 <= outer.y1 + eps;
}

type Operand =
	| { readonly k: "num"; readonly v: number }
	| { readonly k: "name"; readonly v: string }
	| { readonly k: "str"; readonly v: Uint8Array }
	| { readonly k: "arr"; readonly v: Operand[] }
	| { readonly k: "dict"; readonly v: Map<string, Operand> }
	| { readonly k: "kw"; readonly v: string };

type Token = Operand | { readonly k: "op"; readonly v: string } | { readonly k: "close"; readonly v: string } | { readonly k: "end" };

interface ContentOp {
	readonly op: string;
	args: Operand[];
	readonly start: number;
	readonly end: number;
	replacement?: string;
	reserialize?: boolean;
}

const isWhite = (c: number): boolean => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelimiter = (c: number): boolean =>
	c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/u;

class ContentLexer {
	pos = 0;

	constructor(private readonly bytes: Uint8Array) {}

	private at(index: number): number {
		return this.bytes[index] ?? -1;
	}

	skipWhite(): void {
		const b = this.bytes;
		while (this.pos < b.length) {
			const c = this.at(this.pos);
			if (isWhite(c)) {
				this.pos += 1;
			} else if (c === 37) {
				while (this.pos < b.length && this.at(this.pos) !== 10 && this.at(this.pos) !== 13) this.pos += 1;
			} else {
				return;
			}
		}
	}

	next(): Token {
		this.skipWhite();
		const b = this.bytes;
		if (this.pos >= b.length) return { k: "end" };
		const c = this.at(this.pos);
		if (c === 47) return { k: "name", v: this.readName() };
		if (c === 40) return { k: "str", v: this.readLiteral() };
		if (c === 60) {
			if (this.at(this.pos + 1) === 60) {
				this.pos += 2;
				return { k: "dict", v: this.readDictBody() };
			}
			return { k: "str", v: this.readHex() };
		}
		if (c === 62) {
			this.pos += this.at(this.pos + 1) === 62 ? 2 : 1;
			return { k: "close", v: ">>" };
		}
		if (c === 91) {
			this.pos += 1;
			const items: Operand[] = [];
			for (;;) {
				const t = this.next();
				if (t.k === "end" || (t.k === "close" && t.v === "]")) break;
				if (t.k === "close") continue;
				items.push(t.k === "op" ? { k: "kw", v: t.v } : t);
			}
			return { k: "arr", v: items };
		}
		if (c === 93) {
			this.pos += 1;
			return { k: "close", v: "]" };
		}
		if (c === 123 || c === 125) {
			this.pos += 1;
			return { k: "op", v: String.fromCharCode(c) };
		}
		const start = this.pos;
		while (this.pos < b.length && !isWhite(this.at(this.pos)) && !isDelimiter(this.at(this.pos))) this.pos += 1;
		const word = latin1Decode(b.subarray(start, this.pos));
		if (NUMBER_RE.test(word)) return { k: "num", v: Number.parseFloat(word) };
		if (word === "true" || word === "false" || word === "null") return { k: "kw", v: word };
		return { k: "op", v: word };
	}

	/** Parses `BI <dict> ID <data> EI` after `BI`, leaving `pos` after `EI`. */
	skipInlineImage(): void {
		for (;;) {
			const t = this.next();
			if (t.k === "end" || (t.k === "op" && t.v === "ID")) break;
		}
		const b = this.bytes;
		let i = this.pos + 1;
		while (i < b.length - 1) {
			if (this.at(i) === 69 && this.at(i + 1) === 73 && isWhite(this.at(i - 1)) && (i + 2 >= b.length || isWhite(this.at(i + 2)) || isDelimiter(this.at(i + 2)))) {
				this.pos = i + 2;
				return;
			}
			i += 1;
		}
		this.pos = b.length;
	}

	private readName(): string {
		const b = this.bytes;
		this.pos += 1;
		let out = "";
		while (this.pos < b.length && !isWhite(this.at(this.pos)) && !isDelimiter(this.at(this.pos))) {
			if (this.at(this.pos) === 35 && this.pos + 2 < b.length) {
				const code = Number.parseInt(latin1Decode(b.subarray(this.pos + 1, this.pos + 3)), 16);
				if (Number.isFinite(code)) {
					out += String.fromCharCode(code);
					this.pos += 3;
					continue;
				}
			}
			out += String.fromCharCode(this.at(this.pos));
			this.pos += 1;
		}
		return out;
	}

	private readLiteral(): Uint8Array {
		const b = this.bytes;
		const out: number[] = [];
		let depth = 1;
		this.pos += 1;
		while (this.pos < b.length) {
			const c = this.at(this.pos);
			this.pos += 1;
			if (c === 92) {
				const e = this.at(this.pos);
				this.pos += 1;
				if (e === 110) out.push(10);
				else if (e === 114) out.push(13);
				else if (e === 116) out.push(9);
				else if (e === 98) out.push(8);
				else if (e === 102) out.push(12);
				else if (e === 13 || e === 10) {
					if (e === 13 && this.at(this.pos) === 10) this.pos += 1;
				} else if (e >= 48 && e <= 55) {
					let value = e - 48;
					for (let n = 0; n < 2 && this.at(this.pos) >= 48 && this.at(this.pos) <= 55; n += 1) {
						value = value * 8 + (this.at(this.pos) - 48);
						this.pos += 1;
					}
					out.push(value & 0xff);
				} else if (e !== undefined) {
					out.push(e);
				}
			} else if (c === 40) {
				depth += 1;
				out.push(c);
			} else if (c === 41) {
				depth -= 1;
				if (depth === 0) break;
				out.push(c);
			} else {
				out.push(c);
			}
		}
		return Uint8Array.from(out);
	}

	private readHex(): Uint8Array {
		const b = this.bytes;
		this.pos += 1;
		let digits = "";
		while (this.pos < b.length && this.at(this.pos) !== 62) {
			if (!isWhite(this.at(this.pos))) digits += String.fromCharCode(this.at(this.pos));
			this.pos += 1;
		}
		this.pos += 1;
		if (digits.length % 2 === 1) digits += "0";
		const out = new Uint8Array(digits.length / 2);
		for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(digits.slice(i * 2, i * 2 + 2), 16) || 0;
		return out;
	}

	private readDictBody(): Map<string, Operand> {
		const entries = new Map<string, Operand>();
		for (;;) {
			const key = this.next();
			if (key.k === "end" || key.k === "close") break;
			if (key.k !== "name") continue;
			const value = this.next();
			if (value.k === "end") break;
			if (value.k === "close") continue;
			entries.set(key.v, value.k === "op" ? { k: "kw", v: value.v } : value);
		}
		return entries;
	}
}

function latin1Decode(bytes: Uint8Array): string {
	let out = "";
	for (const byte of bytes) out += String.fromCharCode(byte);
	return out;
}

function latin1Encode(text: string): Uint8Array {
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
	return out;
}

function parseContent(bytes: Uint8Array): ContentOp[] {
	const lexer = new ContentLexer(bytes);
	const ops: ContentOp[] = [];
	let args: Operand[] = [];
	let start = -1;
	for (;;) {
		lexer.skipWhite();
		const tokenStart = lexer.pos;
		const token = lexer.next();
		if (token.k === "end") break;
		if (token.k === "close") continue;
		if (start < 0) start = tokenStart;
		if (token.k === "op") {
			if (token.v === "BI") lexer.skipInlineImage();
			ops.push({ op: token.v, args, start, end: lexer.pos });
			args = [];
			start = -1;
		} else {
			args.push(token);
		}
	}
	return ops;
}

function formatNumber(n: number): string {
	if (!Number.isFinite(n)) return "0";
	const rounded = Math.round(n * 10000) / 10000;
	return Object.is(rounded, -0) ? "0" : String(rounded);
}

function serializeOperand(operand: Operand): string {
	switch (operand.k) {
		case "num":
			return formatNumber(operand.v);
		case "name": {
			let out = "/";
			for (let i = 0; i < operand.v.length; i += 1) {
				const code = operand.v.charCodeAt(i);
				out += code < 0x21 || code > 0x7e || code === 35 || isDelimiter(code) ? `#${code.toString(16).padStart(2, "0")}` : operand.v[i];
			}
			return out;
		}
		case "str":
			return `<${Buffer.from(operand.v).toString("hex")}>`;
		case "arr":
			return `[${operand.v.map(serializeOperand).join(" ")}]`;
		case "dict":
			return `<<${[...operand.v].map(([key, value]) => `${serializeOperand({ k: "name", v: key })} ${serializeOperand(value)}`).join(" ")}>>`;
		case "kw":
			return operand.v;
	}
}

function writeContent(source: Uint8Array, ops: readonly ContentOp[]): Uint8Array {
	const parts: Uint8Array[] = [];
	let size = 0;
	for (const op of ops) {
		let part: Uint8Array;
		if (op.replacement !== undefined) part = latin1Encode(op.replacement);
		else if (op.reserialize === true) part = latin1Encode([...op.args.map(serializeOperand), op.op].join(" "));
		else part = source.subarray(op.start, op.end);
		if (part.length === 0) continue;
		parts.push(part);
		size += part.length + 1;
	}
	const out = new Uint8Array(size);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		out[offset + part.length] = 10;
		offset += part.length + 1;
	}
	return out;
}

function nameOf(obj: PDFObject | undefined): string | undefined {
	return obj instanceof PDFName ? obj.decodeText() : undefined;
}

function numberOf(obj: PDFObject | undefined): number | undefined {
	return obj instanceof PDFNumber ? obj.asNumber() : undefined;
}

function numbersOf(arr: PDFArray | undefined): number[] {
	if (arr === undefined) return [];
	const out: number[] = [];
	for (let i = 0; i < arr.size(); i += 1) out.push(numberOf(arr.lookup(i)) ?? 0);
	return out;
}

function matrixFrom(n: readonly number[]): Matrix | null {
	if (n.length !== 6) return null;
	const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = n;
	return [a, b, c, d, e, f];
}

function matrixOf(arr: PDFArray | undefined): Matrix {
	return matrixFrom(numbersOf(arr)) ?? IDENTITY;
}

function normalizedBox(n: readonly number[]): Box | null {
	if (n.length !== 4) return null;
	const [ax = 0, ay = 0, bx = 0, by = 0] = n;
	return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
}

function lookupDict(dict: PDFDict | undefined, key: string): PDFDict | undefined {
	const value = dict?.lookup(PDFName.of(key));
	return value instanceof PDFDict ? value : undefined;
}

function lookupArray(dict: PDFDict | undefined, key: string): PDFArray | undefined {
	const value = dict?.lookup(PDFName.of(key));
	return value instanceof PDFArray ? value : undefined;
}

function streamBytes(stream: PDFStream): Uint8Array {
	if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
	if (stream instanceof PDFFlateStream) return stream.getUnencodedContents();
	return stream.getContents();
}

function filterNames(dict: PDFDict): string[] {
	const filter = dict.lookup(PDFName.of("Filter"));
	if (filter instanceof PDFName) return [filter.decodeText()];
	if (filter instanceof PDFArray) return numbersOrNames(filter);
	return [];
}

function numbersOrNames(arr: PDFArray): string[] {
	const out: string[] = [];
	for (let i = 0; i < arr.size(); i += 1) out.push(nameOf(arr.lookup(i)) ?? "");
	return out;
}

interface FontModel {
	readonly key: string;
	readonly vertical: boolean;
	readonly ascent: number;
	readonly descent: number;
	readCode(bytes: Uint8Array, at: number): { readonly code: number; readonly length: number };
	/** Horizontal advance (or vertical advance, negative = down, for vertical fonts) per unit of font size. */
	advance(code: number): number;
}

const STANDARD_NAMES = new Set<string>(Object.values(StandardFonts));
const standardWidthCache = new Map<string, Map<number, number>>();

function standardFontFor(baseFont: string): StandardFonts | undefined {
	const base = baseFont.replace(/^[A-Z]{6}\+/u, "");
	if (STANDARD_NAMES.has(base)) return base as StandardFonts;
	const lower = base.toLowerCase().replace(/[\s_]/gu, "");
	const bold = /bold|black|heavy/u.test(lower);
	const italic = /italic|oblique/u.test(lower);
	if (lower.includes("courier")) {
		return bold ? (italic ? StandardFonts.CourierBoldOblique : StandardFonts.CourierBold) : italic ? StandardFonts.CourierOblique : StandardFonts.Courier;
	}
	if (lower.includes("times")) {
		return bold ? (italic ? StandardFonts.TimesRomanBoldItalic : StandardFonts.TimesRomanBold) : italic ? StandardFonts.TimesRomanItalic : StandardFonts.TimesRoman;
	}
	if (lower.includes("helvetica") || lower.includes("arial")) {
		return bold
			? italic
				? StandardFonts.HelveticaBoldOblique
				: StandardFonts.HelveticaBold
			: italic
				? StandardFonts.HelveticaOblique
				: StandardFonts.Helvetica;
	}
	if (lower.includes("symbol")) return StandardFonts.Symbol;
	if (lower.includes("zapf") || lower.includes("dingbat")) return StandardFonts.ZapfDingbats;
	return undefined;
}

function standardWidths(font: StandardFonts): Map<number, number> {
	const cached = standardWidthCache.get(font);
	if (cached !== undefined) return cached;
	const embedder = StandardFontEmbedder.for(font as unknown as Parameters<typeof StandardFontEmbedder.for>[0]);
	const widths = new Map<number, number>();
	for (const codePoint of embedder.encoding.supportedCodePoints) {
		const { code, name } = embedder.encoding.encodeUnicodeCodePoint(codePoint);
		const width = embedder.font.getWidthOfGlyph(name);
		if (width !== undefined) widths.set(code, width / 1000);
	}
	standardWidthCache.set(font, widths);
	return widths;
}

interface CodespaceRange {
	readonly length: number;
	readonly low: Uint8Array;
	readonly high: Uint8Array;
}

function hexBytes(hex: string): Uint8Array {
	return Uint8Array.from(Buffer.from(hex.length % 2 === 1 ? `${hex}0` : hex, "hex"));
}

function bytesToInt(bytes: Uint8Array): number {
	let value = 0;
	for (const byte of bytes) value = value * 256 + byte;
	return value;
}

function parseEmbeddedCMap(text: string): { ranges: CodespaceRange[]; cids: (code: number) => number | undefined; vertical: boolean } {
	const ranges: CodespaceRange[] = [];
	for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/gu)) {
		for (const [, low = "", high = ""] of (block[1] ?? "").matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/gu)) {
			ranges.push({ length: Math.ceil(low.length / 2), low: hexBytes(low), high: hexBytes(high) });
		}
	}
	const cidRanges: { lo: number; hi: number; cid: number }[] = [];
	for (const block of text.matchAll(/begincidrange([\s\S]*?)endcidrange/gu)) {
		for (const [, lo = "0", hi = "0", cid = "0"] of (block[1] ?? "").matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\d+)/gu)) {
			cidRanges.push({ lo: Number.parseInt(lo, 16), hi: Number.parseInt(hi, 16), cid: Number(cid) });
		}
	}
	for (const block of text.matchAll(/begincidchar([\s\S]*?)endcidchar/gu)) {
		for (const [, hex = "0", cid = "0"] of (block[1] ?? "").matchAll(/<([0-9a-fA-F]+)>\s*(\d+)/gu)) {
			const code = Number.parseInt(hex, 16);
			cidRanges.push({ lo: code, hi: code, cid: Number(cid) });
		}
	}
	return {
		ranges,
		cids: (code) => {
			for (const range of cidRanges) if (code >= range.lo && code <= range.hi) return range.cid + (code - range.lo);
			return undefined;
		},
		vertical: /\/WMode\s+1/u.test(text),
	};
}

function codespaceReader(ranges: readonly CodespaceRange[], fallback: number): FontModel["readCode"] {
	const sorted = [...ranges].sort((a, b) => a.length - b.length);
	return (bytes, at) => {
		for (const range of sorted) {
			if (at + range.length > bytes.length) continue;
			let match = true;
			for (let i = 0; i < range.length; i += 1) {
				const byte = bytes[at + i];
				if (byte === undefined || byte < (range.low[i] ?? 0) || byte > (range.high[i] ?? 0xff)) {
					match = false;
					break;
				}
			}
			if (match) return { code: bytesToInt(bytes.subarray(at, at + range.length)), length: range.length };
		}
		const length = Math.min(fallback, bytes.length - at);
		return { code: bytesToInt(bytes.subarray(at, at + length)), length };
	};
}

function predefinedCMapReader(name: string): FontModel["readCode"] {
	const fixed = (length: number): FontModel["readCode"] => (bytes, at) => {
		const n = Math.min(length, bytes.length - at);
		return { code: bytesToInt(bytes.subarray(at, at + n)), length: n };
	};
	if (/UTF32/u.test(name)) return fixed(4);
	if (/UTF8/u.test(name)) {
		return (bytes, at) => {
			const lead = bytes[at] ?? 0;
			const length = Math.min(lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1, bytes.length - at);
			return { code: bytesToInt(bytes.subarray(at, at + length)), length };
		};
	}
	if (/^Identity|UCS2|UTF16/u.test(name)) return fixed(2);
	if (/EUC|RKSJ|UHC|GBK|GBpc|GBT|B5|ETen|HKscs|KSC|CNS|Big5|Hojo|Ext/u.test(name)) {
		return (bytes, at) => {
			const length = (bytes[at] ?? 0) >= 0x81 && at + 1 < bytes.length ? 2 : 1;
			return { code: bytesToInt(bytes.subarray(at, at + length)), length };
		};
	}
	return fixed(2);
}

function fontMetrics(descriptor: PDFDict | undefined, fallbackAscent: number, fallbackDescent: number): { ascent: number; descent: number } {
	const ascent = numberOf(descriptor?.lookup(PDFName.of("Ascent")));
	const descent = numberOf(descriptor?.lookup(PDFName.of("Descent")));
	return {
		ascent: ascent !== undefined && ascent > 0 ? Math.min(1.2, Math.max(0.6, ascent / 1000)) : fallbackAscent,
		descent: descent !== undefined && descent < 0 ? Math.max(-0.5, Math.min(-0.1, descent / 1000)) : fallbackDescent,
	};
}

function loadFont(font: PDFDict, key: string): FontModel {
	const subtype = nameOf(font.lookup(PDFName.of("Subtype")));
	if (subtype === "Type0") {
		const descendant = lookupArray(font, "DescendantFonts")?.lookup(0);
		const cidFont = descendant instanceof PDFDict ? descendant : undefined;
		const encoding = font.lookup(PDFName.of("Encoding"));
		let readCode: FontModel["readCode"] = predefinedCMapReader("Identity-H");
		let toCid: (code: number) => number | undefined = (code) => code;
		let vertical = false;
		if (encoding instanceof PDFName) {
			const name = encoding.decodeText();
			readCode = predefinedCMapReader(name);
			vertical = name.endsWith("-V");
			if (!name.startsWith("Identity")) toCid = () => undefined;
		} else if (encoding instanceof PDFStream) {
			const cmap = parseEmbeddedCMap(latin1Decode(streamBytes(encoding)));
			readCode = cmap.ranges.length > 0 ? codespaceReader(cmap.ranges, 2) : readCode;
			toCid = cmap.cids;
			vertical = cmap.vertical;
		}
		const defaultWidth = numberOf(cidFont?.lookup(PDFName.of("DW"))) ?? 1000;
		const widths = new Map<number, number>();
		const w = lookupArray(cidFont, "W");
		for (let i = 0; w !== undefined && i < w.size(); ) {
			const first = numberOf(w.lookup(i)) ?? 0;
			const next = w.lookup(i + 1);
			if (next instanceof PDFArray) {
				numbersOf(next).forEach((value, n) => widths.set(first + n, value));
				i += 2;
			} else {
				const last = numberOf(next) ?? first;
				const value = numberOf(w.lookup(i + 2)) ?? defaultWidth;
				for (let cid = first; cid <= last && cid - first < 65536; cid += 1) widths.set(cid, value);
				i += 3;
			}
		}
		const dw2 = numbersOf(lookupArray(cidFont, "DW2"));
		const verticalAdvance = (dw2[1] ?? -1000) / 1000;
		const metrics = fontMetrics(lookupDict(cidFont, "FontDescriptor"), 0.9, -0.2);
		return {
			key,
			vertical,
			...metrics,
			readCode,
			advance: (code) => {
				if (vertical) return verticalAdvance;
				const cid = toCid(code);
				return (cid === undefined ? defaultWidth : (widths.get(cid) ?? defaultWidth)) / 1000;
			},
		};
	}
	const firstChar = numberOf(font.lookup(PDFName.of("FirstChar"))) ?? 0;
	const widthList = numbersOf(lookupArray(font, "Widths"));
	const descriptor = lookupDict(font, "FontDescriptor");
	const missingWidth = numberOf(descriptor?.lookup(PDFName.of("MissingWidth")));
	const scale = subtype === "Type3" ? (matrixOf(lookupArray(font, "FontMatrix"))[0] ?? 0.001) : 0.001;
	const standard = widthList.length === 0 ? standardFontFor(nameOf(font.lookup(PDFName.of("BaseFont"))) ?? "") : undefined;
	const standardTable = standard === undefined ? undefined : standardWidths(standard);
	const metrics = fontMetrics(descriptor, subtype === "Type3" ? 1 : 0.9, -0.2);
	return {
		key,
		vertical: false,
		...metrics,
		readCode: (bytes, at) => ({ code: bytes[at] ?? 0, length: 1 }),
		advance: (code) => {
			const listed = widthList[code - firstChar];
			if (listed !== undefined) return listed * scale;
			const known = standardTable?.get(code);
			if (known !== undefined) return known;
			return missingWidth !== undefined ? missingWidth * scale : 0.5;
		},
	};
}

const RAW_DECODABLE = new Set(["FlateDecode", "Fl", "LZWDecode", "LZW", "ASCIIHexDecode", "AHx", "ASCII85Decode", "A85", "RunLengthDecode", "RL"]);

function componentsOf(colorSpace: PDFObject | undefined): number {
	const name = nameOf(colorSpace);
	if (name !== undefined) {
		if (name === "DeviceRGB" || name === "RGB" || name === "CalRGB" || name === "Lab") return 3;
		if (name === "DeviceCMYK" || name === "CMYK") return 4;
		return 1;
	}
	if (colorSpace instanceof PDFArray) {
		const family = nameOf(colorSpace.lookup(0));
		if (family === "ICCBased") {
			const profile = colorSpace.lookup(1);
			return profile instanceof PDFStream ? (numberOf(profile.dict.lookup(PDFName.of("N"))) ?? 3) : 3;
		}
		if (family === "CalRGB" || family === "Lab") return 3;
		if (family === "DeviceN") {
			const names = colorSpace.lookup(1);
			return names instanceof PDFArray ? names.size() : 1;
		}
		return 1;
	}
	return 1;
}

function paeth(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function undoPredictor(data: Uint8Array, params: PDFDict | undefined, filterName: string): Uint8Array {
	const predictor = numberOf(params?.lookup(PDFName.of("Predictor"))) ?? 1;
	if (predictor <= 1) return data;
	const colors = numberOf(params?.lookup(PDFName.of("Colors"))) ?? 1;
	const bpc = numberOf(params?.lookup(PDFName.of("BitsPerComponent"))) ?? 8;
	const columns = numberOf(params?.lookup(PDFName.of("Columns"))) ?? 1;
	const rowLength = Math.ceil((columns * colors * bpc) / 8);
	const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
	if (predictor === 2) {
		if (bpc !== 8) throw new Error(`Cannot redact an image encoded with ${filterName} and a ${bpc}-bit TIFF predictor: nothing was saved.`);
		const out = Uint8Array.from(data);
		for (let row = 0; row * rowLength < out.length; row += 1) {
			for (let i = bpp; i < rowLength; i += 1) out[row * rowLength + i] = ((out[row * rowLength + i] ?? 0) + (out[row * rowLength + i - bpp] ?? 0)) & 0xff;
		}
		return out;
	}
	const rows = Math.floor(data.length / (rowLength + 1));
	const out = new Uint8Array(rows * rowLength);
	for (let row = 0; row < rows; row += 1) {
		const type = data[row * (rowLength + 1)] ?? 0;
		const src = row * (rowLength + 1) + 1;
		const dst = row * rowLength;
		for (let i = 0; i < rowLength; i += 1) {
			const raw = data[src + i] ?? 0;
			const left = i >= bpp ? (out[dst + i - bpp] ?? 0) : 0;
			const up = row > 0 ? (out[dst - rowLength + i] ?? 0) : 0;
			const upLeft = row > 0 && i >= bpp ? (out[dst - rowLength + i - bpp] ?? 0) : 0;
			const value = type === 1 ? raw + left : type === 2 ? raw + up : type === 3 ? raw + ((left + up) >> 1) : type === 4 ? raw + paeth(left, up, upLeft) : raw;
			out[dst + i] = value & 0xff;
		}
	}
	return out;
}

interface PixelCover {
	readonly width: number;
	readonly height: number;
	readonly covered: (col: number, row: number) => boolean;
	readonly cols: readonly [number, number];
	readonly rows: readonly [number, number];
}

function pixelCover(ctm: Matrix, rect: Box, width: number, height: number): PixelCover | null {
	const inverse = invert(ctm);
	if (inverse === null) return null;
	const uv = transformedBox(inverse, rect);
	const cols: [number, number] = [Math.max(0, Math.floor(uv.x0 * width) - 1), Math.min(width - 1, Math.ceil(uv.x1 * width) + 1)];
	const rows: [number, number] = [Math.max(0, Math.floor((1 - uv.y1) * height) - 1), Math.min(height - 1, Math.ceil((1 - uv.y0) * height) + 1)];
	if (cols[0] > cols[1] || rows[0] > rows[1]) return null;
	return {
		width,
		height,
		cols,
		rows,
		covered: (col, row) => {
			const [x, y] = transformPoint(ctm, (col + 0.5) / width, 1 - (row + 0.5) / height);
			return x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1;
		},
	};
}

function copyDictInto(source: PDFDict, target: PDFDict, skip: readonly string[]): void {
	for (const [key, value] of source.entries()) {
		if (!skip.includes(key.decodeText())) target.set(key, value);
	}
}

async function redactImage(doc: PDFDocument, image: PDFStream, ctm: Matrix, rect: Box): Promise<PDFRef | null> {
	const dict = image.dict;
	const width = numberOf(dict.lookup(PDFName.of("Width"))) ?? 0;
	const height = numberOf(dict.lookup(PDFName.of("Height"))) ?? 0;
	if (width <= 0 || height <= 0) return null;
	const filters = filterNames(dict);
	if (filters.length === 1 && (filters[0] === "DCTDecode" || filters[0] === "DCT")) return redactJpeg(doc, image, ctm, rect);
	const unsupported = filters.filter((name) => !RAW_DECODABLE.has(name));
	if (unsupported.length > 0) throw new Error(`Cannot redact an image encoded with ${unsupported.join(", ")}: nothing was saved.`);
	const cover = pixelCover(ctm, rect, width, height);
	if (cover === null) return null;

	const isMask = dict.lookup(PDFName.of("ImageMask")) === PDFBool.True;
	const bpc = isMask ? 1 : (numberOf(dict.lookup(PDFName.of("BitsPerComponent"))) ?? 8);
	const components = isMask ? 1 : componentsOf(dict.lookup(PDFName.of("ColorSpace")));
	const paramsObj = dict.lookup(PDFName.of("DecodeParms"));
	const params = paramsObj instanceof PDFArray ? paramsObj.lookup(filters.length - 1) : paramsObj;
	let data = streamBytes(image);
	data = Uint8Array.from(undoPredictor(data, params instanceof PDFDict ? params : undefined, filters.join(", ")));
	const rowBytes = Math.ceil((width * components * bpc) / 8);
	if (data.length < rowBytes * height) throw new Error("Cannot redact an image whose data is shorter than its size: nothing was saved.");
	// For a stencil mask, a sample paints when it equals the first entry of /Decode (0 by default); set it to the other.
	const decode = numbersOf(lookupArray(dict, "Decode"));
	const blank = isMask ? (decode[0] === 1 ? 0 : 1) : 0;

	let changed = false;
	for (let row = cover.rows[0]; row <= cover.rows[1]; row += 1) {
		for (let col = cover.cols[0]; col <= cover.cols[1]; col += 1) {
			if (!cover.covered(col, row)) continue;
			changed = true;
			for (let k = 0; k < components; k += 1) {
				const bit = (col * components + k) * bpc;
				const base = row * rowBytes;
				if (bpc >= 8) {
					for (let n = 0; n < bpc / 8; n += 1) data[base + bit / 8 + n] = blank === 0 ? 0 : 0xff;
				} else {
					const index = base + (bit >> 3);
					const shift = 8 - bpc - (bit & 7);
					const mask = ((1 << bpc) - 1) << shift;
					const current = data[index] ?? 0;
					data[index] = blank === 0 ? current & ~mask : current | mask;
				}
			}
		}
	}
	if (!changed) return null;
	const stream = doc.context.flateStream(data, {});
	copyDictInto(dict, stream.dict, ["Length", "Filter", "DecodeParms"]);
	return doc.context.register(stream);
}

async function redactJpeg(doc: PDFDocument, image: PDFStream, ctm: Matrix, rect: Box): Promise<PDFRef | null> {
	const { PhotonImage } = await import("@silvia-odwyer/photon-node");
	let decoded: InstanceType<typeof PhotonImage>;
	try {
		decoded = PhotonImage.new_from_byteslice(image.getContents());
	} catch {
		throw new Error("Cannot redact a JPEG image this app cannot decode: nothing was saved.");
	}
	const width = decoded.get_width();
	const height = decoded.get_height();
	const pixels = decoded.get_raw_pixels();
	decoded.free();
	const cover = pixelCover(ctm, rect, width, height);
	if (cover === null) return null;
	let changed = false;
	for (let row = cover.rows[0]; row <= cover.rows[1]; row += 1) {
		for (let col = cover.cols[0]; col <= cover.cols[1]; col += 1) {
			if (!cover.covered(col, row)) continue;
			const at = (row * width + col) * 4;
			pixels[at] = 0;
			pixels[at + 1] = 0;
			pixels[at + 2] = 0;
			changed = true;
		}
	}
	if (!changed) return null;
	const encoder = new PhotonImage(pixels, width, height);
	const jpeg = encoder.get_bytes_jpeg(92);
	encoder.free();
	const stream = doc.context.stream(jpeg, {});
	copyDictInto(image.dict, stream.dict, ["Length", "Filter", "DecodeParms", "ColorSpace", "Decode", "BitsPerComponent", "Width", "Height"]);
	stream.dict.set(PDFName.of("Filter"), PDFName.of("DCTDecode"));
	stream.dict.set(PDFName.of("ColorSpace"), PDFName.of("DeviceRGB"));
	stream.dict.set(PDFName.of("BitsPerComponent"), PDFNumber.of(8));
	stream.dict.set(PDFName.of("Width"), PDFNumber.of(width));
	stream.dict.set(PDFName.of("Height"), PDFNumber.of(height));
	return doc.context.register(stream);
}

interface GraphicsState {
	ctm: Matrix;
	font: FontModel | null;
	fontSize: number;
	charSpace: number;
	wordSpace: number;
	hScale: number;
	leading: number;
	rise: number;
}

interface Scope {
	resources: PDFDict | undefined;
	owned: boolean;
}

interface RedactionRun {
	readonly doc: PDFDocument;
	readonly rect: Box;
	readonly fonts: Map<PDFDict, FontModel>;
	readonly signature: string[];
	readonly pageMcids: Set<number>;
}

function ownXObjects(run: RedactionRun, scope: Scope): PDFDict {
	const context = run.doc.context;
	if (!scope.owned) {
		scope.resources = scope.resources === undefined ? context.obj({}) : scope.resources.clone(context);
		const xobjects = lookupDict(scope.resources, "XObject");
		scope.resources.set(PDFName.of("XObject"), xobjects === undefined ? context.obj({}) : xobjects.clone(context));
		scope.owned = true;
	}
	return lookupDict(scope.resources, "XObject") as PDFDict;
}

function registerXObject(run: RedactionRun, scope: Scope, op: ContentOp, ref: PDFRef, replaced: Set<string>): void {
	const xobjects = ownXObjects(run, scope);
	if (op.args[0]?.k === "name") replaced.add(op.args[0].v);
	let n = 1;
	while (xobjects.has(PDFName.of(`DzRedacted${n}`))) n += 1;
	const name = `DzRedacted${n}`;
	xobjects.set(PDFName.of(name), ref);
	op.args = [{ k: "name", v: name }];
	op.reserialize = true;
}

function fontFor(run: RedactionRun, scope: Scope, name: string): FontModel | null {
	const fonts = lookupDict(scope.resources, "Font");
	const raw = fonts?.get(PDFName.of(name));
	const dict = fonts?.lookup(PDFName.of(name));
	if (!(dict instanceof PDFDict)) return null;
	const cached = run.fonts.get(dict);
	if (cached !== undefined) return cached;
	const model = loadFont(dict, raw instanceof PDFRef ? raw.toString() : name);
	run.fonts.set(dict, model);
	return model;
}

const PAINT_OPS = new Set(["S", "s", "f", "F", "f*", "B", "B*", "b", "b*"]);
const MARKED_TEXT_KEYS = ["ActualText", "Alt", "E"];

/** Redacts one content stream; returns the rewritten bytes, or `null` when nothing under the rectangle was found. */
async function redactContent(
	run: RedactionRun,
	source: Uint8Array,
	scope: Scope,
	baseCtm: Matrix,
	depth: number,
): Promise<Uint8Array | null> {
	const ops = parseContent(source);
	const replaced = new Set<string>();
	let changed = false;
	let gs: GraphicsState = { ctm: baseCtm, font: null, fontSize: 0, charSpace: 0, wordSpace: 0, hScale: 1, leading: 0, rise: 0 };
	const stack: GraphicsState[] = [];
	let tm: Matrix = IDENTITY;
	let tlm: Matrix = IDENTITY;
	const marked: (ContentOp | null)[] = [];
	let path: [number, number][] = [];
	const nums = (op: ContentOp): number[] => op.args.map((arg) => (arg.k === "num" ? arg.v : 0));
	const moveLine = (tx: number, ty: number): void => {
		tlm = multiply([1, 0, 0, 1, tx, ty], tlm);
		tm = tlm;
	};

	const showText = (op: ContentOp, elements: readonly Operand[], prefix: string): void => {
		const font = gs.font;
		if (font === null) return;
		const size = gs.fontSize;
		const scaleX = font.vertical ? 1 : gs.hScale;
		const items: Operand[] = [];
		let kept: number[] = [];
		let removed = false;
		const flushKept = (): void => {
			if (kept.length > 0) items.push({ k: "str", v: Uint8Array.from(kept) });
			kept = [];
		};
		const pushGap = (value: number): void => {
			const last = items.at(-1);
			if (kept.length === 0 && last?.k === "num") items[items.length - 1] = { k: "num", v: last.v + value };
			else {
				flushKept();
				items.push({ k: "num", v: value });
			}
		};
		for (const element of elements) {
			if (element.k === "num") {
				const shift = (-element.v / 1000) * size * scaleX;
				tm = multiply(font.vertical ? [1, 0, 0, 1, 0, shift] : [1, 0, 0, 1, shift, 0], tm);
				pushGap(element.v);
				continue;
			}
			if (element.k !== "str") continue;
			const bytes = element.v;
			for (let at = 0; at < bytes.length; ) {
				const { code, length } = font.readCode(bytes, at);
				const glyph = bytes.subarray(at, at + length);
				at += length;
				const spacing = gs.charSpace + (length === 1 && code === 32 ? gs.wordSpace : 0);
				const advance = font.advance(code);
				const displacement = font.vertical ? advance * size + spacing : (advance * size + spacing) * gs.hScale;
				const glyphBox: Box = font.vertical
					? { x0: -size / 2, y0: Math.min(0, displacement), x1: size / 2, y1: Math.max(0, displacement) }
					: { x0: 0, y0: gs.rise + font.descent * size, x1: Math.max(advance, 0.2) * size * gs.hScale, y1: gs.rise + font.ascent * size };
				const onPage = transformedBox(multiply(tm, gs.ctm), glyphBox);
				const area = boxArea(onPage);
				if (area > 0 && overlapArea(onPage, run.rect) >= GLYPH_COVER_RATIO * area) {
					removed = true;
					run.signature.push(`${font.key}:${Buffer.from(glyph).toString("hex")}`);
					if (size * scaleX !== 0) pushGap((-displacement * 1000) / (size * scaleX));
				} else {
					kept.push(...glyph);
				}
				tm = multiply(font.vertical ? [1, 0, 0, 1, 0, displacement] : [1, 0, 0, 1, displacement, 0], tm);
			}
			flushKept();
		}
		if (!removed) return;
		changed = true;
		op.replacement = `${prefix}[${items.map(serializeOperand).join(" ")}] TJ`;
		for (const open of marked) {
			const properties = open?.args[1];
			if (open === null || open === undefined) continue;
			if (properties?.k === "dict") {
				for (const key of MARKED_TEXT_KEYS) {
					if (properties.v.delete(key)) open.reserialize = true;
				}
				const mcid = properties.v.get("MCID");
				if (depth === 0 && mcid?.k === "num") run.pageMcids.add(mcid.v);
			} else if (properties?.k === "name" && depth === 0) {
				const mcid = numberOf(lookupDict(lookupDict(scope.resources, "Properties"), properties.v)?.lookup(PDFName.of("MCID")));
				if (mcid !== undefined) run.pageMcids.add(mcid);
			}
		}
	};

	for (const op of ops) {
		const n = nums(op);
		switch (op.op) {
			case "q":
				stack.push({ ...gs });
				break;
			case "Q":
				gs = stack.pop() ?? gs;
				break;
			case "cm":
				gs.ctm = multiply(matrixFrom(n) ?? IDENTITY, gs.ctm);
				break;
			case "BT":
				tm = IDENTITY;
				tlm = IDENTITY;
				break;
			case "Tf": {
				const name = op.args[0];
				gs.font = name?.k === "name" ? fontFor(run, scope, name.v) : null;
				gs.fontSize = n[1] ?? 0;
				break;
			}
			case "Tc":
				gs.charSpace = n[0] ?? 0;
				break;
			case "Tw":
				gs.wordSpace = n[0] ?? 0;
				break;
			case "Tz":
				gs.hScale = (n[0] ?? 100) / 100;
				break;
			case "TL":
				gs.leading = n[0] ?? 0;
				break;
			case "Ts":
				gs.rise = n[0] ?? 0;
				break;
			case "Td":
				moveLine(n[0] ?? 0, n[1] ?? 0);
				break;
			case "TD":
				gs.leading = -(n[1] ?? 0);
				moveLine(n[0] ?? 0, n[1] ?? 0);
				break;
			case "Tm":
				tlm = matrixFrom(n) ?? tlm;
				tm = tlm;
				break;
			case "T*":
				moveLine(0, -gs.leading);
				break;
			case "Tj":
				showText(op, op.args.slice(0, 1), "");
				break;
			case "TJ":
				showText(op, op.args[0]?.k === "arr" ? op.args[0].v : [], "");
				break;
			case "'":
				moveLine(0, -gs.leading);
				showText(op, op.args.slice(0, 1), "T* ");
				break;
			case '"':
				gs.wordSpace = n[0] ?? 0;
				gs.charSpace = n[1] ?? 0;
				moveLine(0, -gs.leading);
				showText(op, op.args.slice(2, 3), `${formatNumber(gs.wordSpace)} Tw ${formatNumber(gs.charSpace)} Tc T* `);
				break;
			case "BDC":
				marked.push(op);
				break;
			case "BMC":
				marked.push(null);
				break;
			case "EMC":
				marked.pop();
				break;
			case "BI":
				if (overlapArea(transformedBox(gs.ctm, { x0: 0, y0: 0, x1: 1, y1: 1 }), run.rect) > 0) {
					op.replacement = "";
					changed = true;
				}
				break;
			case "m":
			case "l":
				path.push(transformPoint(gs.ctm, n[0] ?? 0, n[1] ?? 0));
				break;
			case "c":
			case "v":
			case "y":
				for (let i = 0; i + 1 < n.length; i += 2) path.push(transformPoint(gs.ctm, n[i] ?? 0, n[i + 1] ?? 0));
				break;
			case "re": {
				const [x, y, w, h] = [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? 0];
				path.push(transformPoint(gs.ctm, x, y), transformPoint(gs.ctm, x + w, y), transformPoint(gs.ctm, x, y + h), transformPoint(gs.ctm, x + w, y + h));
				break;
			}
			case "n":
				path = [];
				break;
			case "Do": {
				const name = op.args[0];
				if (name?.k !== "name") break;
				const xobject = lookupDict(scope.resources, "XObject")?.lookup(PDFName.of(name.v));
				if (!(xobject instanceof PDFStream)) break;
				const subtype = nameOf(xobject.dict.lookup(PDFName.of("Subtype")));
				if (subtype === "Image") {
					if (overlapArea(transformedBox(gs.ctm, { x0: 0, y0: 0, x1: 1, y1: 1 }), run.rect) <= 0) break;
					const ref = await redactImage(run.doc, xobject, gs.ctm, run.rect);
					if (ref !== null) {
						registerXObject(run, scope, op, ref, replaced);
						changed = true;
					}
				} else if (subtype === "Form" && depth < MAX_FORM_DEPTH) {
					const formCtm = multiply(matrixOf(lookupArray(xobject.dict, "Matrix")), gs.ctm);
					const bbox = normalizedBox(numbersOf(lookupArray(xobject.dict, "BBox")));
					if (bbox !== null && overlapArea(transformedBox(formCtm, bbox), run.rect) <= 0) break;
					const formScope: Scope = { resources: lookupDict(xobject.dict, "Resources") ?? scope.resources, owned: false };
					const rewritten = await redactContent(run, streamBytes(xobject), formScope, formCtm, depth + 1);
					if (rewritten === null) break;
					const stream = run.doc.context.flateStream(rewritten, {});
					copyDictInto(xobject.dict, stream.dict, ["Length", "Filter", "DecodeParms", "Resources"]);
					if (formScope.resources !== undefined) stream.dict.set(PDFName.of("Resources"), formScope.resources);
					registerXObject(run, scope, op, run.doc.context.register(stream), replaced);
					changed = true;
				}
				break;
			}
			default:
				if (PAINT_OPS.has(op.op)) {
					if (path.length > 0 && insideBox(boxOfPoints(path), run.rect)) {
						op.replacement = "n";
						changed = true;
					}
					path = [];
				}
		}
	}
	if (replaced.size > 0) {
		const stillDrawn = new Set(ops.flatMap((op) => (op.op === "Do" && op.args[0]?.k === "name" ? [op.args[0].v] : [])));
		const xobjects = ownXObjects(run, scope);
		for (const name of replaced) if (!stillDrawn.has(name)) xobjects.delete(PDFName.of(name));
	}
	return changed ? writeContent(source, ops) : null;
}

function annotationBox(annotation: PDFDict): Box | null {
	return normalizedBox(numbersOf(lookupArray(annotation, "Rect")));
}

function redactAnnotations(page: PDFPage, rect: Box, signature: string[]): void {
	const annots = page.node.Annots();
	if (annots === undefined) return;
	const removed = new Set<PDFDict>();
	for (let i = annots.size() - 1; i >= 0; i -= 1) {
		const annotation = annots.lookup(i);
		if (!(annotation instanceof PDFDict)) continue;
		const box = annotationBox(annotation);
		if (box === null || overlapArea(box, rect) <= 0) continue;
		if (nameOf(annotation.lookup(PDFName.of("Subtype"))) === "Widget") {
			const parent = annotation.lookup(PDFName.of("Parent"));
			const field = annotation.has(PDFName.of("T")) || !(parent instanceof PDFDict) ? annotation : parent;
			field.delete(PDFName.of("V"));
			field.delete(PDFName.of("DV"));
			annotation.delete(PDFName.of("AP"));
		}
		signature.push(`annot:${annots.get(i).toString()}`);
		annots.remove(i);
		removed.add(annotation);
	}
	for (let i = annots.size() - 1; i >= 0; i -= 1) {
		const annotation = annots.lookup(i);
		const parent = annotation instanceof PDFDict ? annotation.lookup(PDFName.of("Parent")) : undefined;
		if (parent instanceof PDFDict && removed.has(parent)) annots.remove(i);
	}
}

/**
 * Removes everything drawn inside `rect` on `page` from the document. Returns a signature of what was removed (fonts
 * and glyph codes, annotations), equal for two regions that held the same text in the same font.
 */
export async function redactPageRegion(doc: PDFDocument, page: PDFPage, rect: RedactionRect): Promise<string> {
	const box: Box = { x0: rect.x, y0: rect.y, x1: rect.x + rect.width, y1: rect.y + rect.height };
	const run: RedactionRun = { doc, rect: box, fonts: new Map(), signature: [], pageMcids: new Set() };
	// XFA keeps its own copy of the page text and of every field value; the AcroForm and page content stay.
	lookupDict(doc.catalog, "AcroForm")?.delete(PDFName.of("XFA"));
	const contents = page.node.Contents();
	const streams: PDFStream[] = [];
	if (contents instanceof PDFStream) streams.push(contents);
	else if (contents instanceof PDFArray) {
		for (let i = 0; i < contents.size(); i += 1) {
			const stream = contents.lookup(i);
			if (stream instanceof PDFStream) streams.push(stream);
		}
	}
	const parts = streams.map(streamBytes);
	const source = new Uint8Array(parts.reduce((sum, part) => sum + part.length + 1, 0));
	let offset = 0;
	for (const part of parts) {
		source.set(part, offset);
		source[offset + part.length] = 10;
		offset += part.length + 1;
	}
	const scope: Scope = { resources: page.node.Resources(), owned: false };
	const rewritten = await redactContent(run, source, scope, IDENTITY, 0);
	if (rewritten !== null) {
		page.node.set(PDFName.of("Contents"), doc.context.obj([doc.context.register(doc.context.flateStream(rewritten, {}))]));
		if (scope.owned && scope.resources !== undefined) page.node.set(PDFName.of("Resources"), scope.resources);
		// pdf-lib caches the page's own drawing stream; the next draw must start a new one in the new Contents.
		const cache = page as unknown as { contentStream?: unknown; contentStreamRef?: unknown };
		cache.contentStream = undefined;
		cache.contentStreamRef = undefined;
	}
	redactAnnotations(page, box, run.signature);
	if (run.pageMcids.size > 0) dropStructureAlternates(doc, page.ref, run.pageMcids);
	return run.signature.join(" ");
}

function dropStructureAlternates(doc: PDFDocument, pageRef: PDFRef, mcids: ReadonlySet<number>): void {
	const root = lookupDict(doc.catalog, "StructTreeRoot");
	if (root === undefined) return;
	const pageKey = pageRef.toString();
	const seen = new Set<PDFDict>();
	const visit = (node: PDFObject | undefined, inheritedPage: string | undefined, depth: number): boolean => {
		const value = node instanceof PDFRef ? doc.context.lookup(node) : node;
		if (depth > 256) return false;
		if (value instanceof PDFNumber) return inheritedPage === pageKey && mcids.has(value.asNumber());
		if (value instanceof PDFArray) {
			let hit = false;
			for (let i = 0; i < value.size(); i += 1) hit = visit(value.get(i), inheritedPage, depth + 1) || hit;
			return hit;
		}
		if (!(value instanceof PDFDict) || seen.has(value)) return false;
		seen.add(value);
		const pg = value.get(PDFName.of("Pg"));
		const onPage = pg instanceof PDFRef ? pg.toString() : inheritedPage;
		const mcid = numberOf(value.lookup(PDFName.of("MCID")));
		if (mcid !== undefined) return onPage === pageKey && mcids.has(mcid);
		const hit = visit(value.get(PDFName.of("K")), onPage, depth + 1);
		if (hit) for (const key of MARKED_TEXT_KEYS) value.delete(PDFName.of(key));
		return hit;
	};
	visit(root.get(PDFName.of("K")), undefined, 0);
}

/** Drops every object no longer reachable from the trailer, so replaced streams do not stay in the saved file. */
export function pruneUnreachableObjects(doc: PDFDocument): void {
	const context = doc.context;
	const reached = new Set<string>();
	const pending: PDFObject[] = [];
	if (context.trailerInfo.Root !== undefined) pending.push(context.trailerInfo.Root);
	if (context.trailerInfo.Info !== undefined) pending.push(context.trailerInfo.Info);
	if (context.trailerInfo.Encrypt !== undefined) pending.push(context.trailerInfo.Encrypt);
	while (pending.length > 0) {
		const obj = pending.pop();
		if (obj instanceof PDFRef) {
			const key = obj.toString();
			if (reached.has(key)) continue;
			reached.add(key);
			const target = context.lookup(obj);
			if (target !== undefined) pending.push(target);
		} else if (obj instanceof PDFDict) {
			for (const [, value] of obj.entries()) pending.push(value);
		} else if (obj instanceof PDFArray) {
			for (let i = 0; i < obj.size(); i += 1) pending.push(obj.get(i));
		} else if (obj instanceof PDFStream) {
			pending.push(obj.dict);
		}
	}
	for (const [ref] of context.enumerateIndirectObjects()) {
		if (!reached.has(ref.toString())) context.delete(ref);
	}
}

export interface RedactionSession {
	/** `<label>-<n>`, numbered per label across saves; the same removed text in one save reuses its placeholder. */
	placeholder(label: string, signature: string): string;
	drawPlaceholder(page: PDFPage, rect: RedactionRect, text: string, fill: RGB): Promise<void>;
	markUsed(): void;
	readonly used: boolean;
}

export function createRedactionSession(doc: PDFDocument): RedactionSession {
	const assigned = new Map<string, string>();
	let font: PDFFont | undefined;
	let used = false;
	const counters = (): PDFDict => {
		const existing = doc.catalog.lookup(COUNTERS_KEY);
		if (existing instanceof PDFDict) return existing;
		const created = doc.context.obj({});
		doc.catalog.set(COUNTERS_KEY, created);
		return created;
	};
	return {
		get used() {
			return used;
		},
		markUsed() {
			used = true;
		},
		placeholder(label, signature) {
			used = true;
			const key = `${label}\u0000${signature}`;
			const reuse = signature === "" ? undefined : assigned.get(key);
			if (reuse !== undefined) return reuse;
			const table = counters();
			const next = (numberOf(table.lookup(PDFName.of(label))) ?? 0) + 1;
			table.set(PDFName.of(label), PDFNumber.of(next));
			const text = `${label}-${next}`;
			if (signature !== "") assigned.set(key, text);
			return text;
		},
		async drawPlaceholder(page, rect, text, fill) {
			font ??= await doc.embedFont(StandardFonts.Helvetica);
			const angle = ((page.getRotation().angle % 360) + 360) % 360;
			const sideways = angle === 90 || angle === 270;
			const across = sideways ? rect.height : rect.width;
			const along = sideways ? rect.width : rect.height;
			const size = Math.min(along * 0.6, (across * 0.9) / Math.max(font.widthOfTextAtSize(text, 1), 0.001));
			if (!(size > 0)) return;
			const textWidth = font.widthOfTextAtSize(text, size);
			const offset: [number, number] = [-textWidth / 2, -size * 0.35];
			const theta = (angle * Math.PI) / 180;
			const cos = Math.cos(theta);
			const sin = Math.sin(theta);
			const luminance = 0.2126 * fill.red + 0.7152 * fill.green + 0.0722 * fill.blue;
			page.drawText(text, {
				x: rect.x + rect.width / 2 + offset[0] * cos - offset[1] * sin,
				y: rect.y + rect.height / 2 + offset[0] * sin + offset[1] * cos,
				size,
				font,
				rotate: degrees(angle),
				color: luminance < 0.5 ? rgb(1, 1, 1) : rgb(0, 0, 0),
			});
		},
	};
}

