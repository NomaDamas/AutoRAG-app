import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PhotonImage } from "@silvia-odwyer/photon-node";
import { zlibSync } from "fflate";
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, StandardFonts } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, describe, expect, it } from "vitest";
import { createPdfEditorIo } from "../src/main/pdf-editor-io";
import { isPdfEditOperation, type PdfEditOperation } from "../src/shared/document-editor-contract";

const PAGE_W = 600;
const PAGE_H = 800;
const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function workDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dazzi-pdf-redaction-"));
	tempDirs.push(dir);
	return dir;
}

/** A redaction op for a box given in PDF points (origin bottom-left) on an unrotated 600x800 page. */
function redactBox(
	pageIndex: number,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	extra: { color?: string; label?: string } = {},
): PdfEditOperation {
	return {
		kind: "redactRect",
		pageIndex,
		x: x0 / PAGE_W,
		y: 1 - y1 / PAGE_H,
		width: (x1 - x0) / PAGE_W,
		height: (y1 - y0) / PAGE_H,
		color: extra.color ?? "#000000",
		...(extra.label === undefined ? {} : { label: extra.label }),
	};
}

/** Builds a PDF from raw object bodies (1-based, object 1 must be the catalog). Streams are given as `{ dict, data }`. */
function buildRawPdf(objects: readonly (string | { readonly dict: string; readonly data: Uint8Array })[]): Uint8Array {
	const header = Buffer.from("%PDF-1.7\n", "latin1");
	const chunks: Buffer[] = [header];
	let length = header.length;
	const offsets: number[] = [];
	objects.forEach((body, i) => {
		offsets.push(length);
		const parts =
			typeof body === "string"
				? [Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`, "latin1")]
				: [
						Buffer.from(`${i + 1} 0 obj\n<< ${body.dict} /Length ${body.data.length} >>\nstream\n`, "latin1"),
						Buffer.from(body.data),
						Buffer.from("\nendstream\nendobj\n", "latin1"),
					];
		for (const part of parts) {
			chunks.push(part);
			length += part.length;
		}
	});
	let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets) xref += `${String(offset).padStart(10, "0")} 00000 n \n`;
	xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`;
	chunks.push(Buffer.from(xref, "latin1"));
	return new Uint8Array(Buffer.concat(chunks));
}

const latin1 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "latin1"));
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex").toUpperCase();
const utf16Hex = (text: string): string =>
	Array.from(text)
		.map((ch) => ch.charCodeAt(0).toString(16).padStart(4, "0"))
		.join("")
		.toUpperCase();

async function everythingInFile(bytes: Uint8Array): Promise<string> {
	const doc = await PDFDocument.load(bytes);
	const parts: string[] = [Buffer.from(bytes).toString("latin1")];
	for (const [, obj] of doc.context.enumerateIndirectObjects()) {
		if (obj instanceof PDFRawStream) {
			parts.push(obj.dict.toString());
			try {
				parts.push(Buffer.from(decodePDFRawStream(obj).decode()).toString("latin1"));
			} catch {
				parts.push("");
			}
		} else {
			parts.push(obj.toString());
		}
	}
	return parts.join("\n");
}

async function expectNoTrace(bytes: Uint8Array, secret: string): Promise<void> {
	const all = await everythingInFile(bytes);
	const upper = all.toUpperCase();
	expect(all.includes(secret), `plain "${secret}" still in file`).toBe(false);
	expect(upper.includes(hex(latin1(secret))), `hex "${secret}" still in file`).toBe(false);
	expect(upper.includes(utf16Hex(secret)), `utf16 "${secret}" still in file`).toBe(false);
}

interface TextItem {
	readonly str: string;
	readonly x: number;
}

async function pdfjsPages(bytes: Uint8Array): Promise<TextItem[][]> {
	const task = getDocument({ data: bytes.slice(), disableFontFace: true, verbosity: 0 });
	const doc = await task.promise;
	const pages: TextItem[][] = [];
	for (let i = 1; i <= doc.numPages; i += 1) {
		const content = await (await doc.getPage(i)).getTextContent();
		pages.push(
			content.items
				.filter((item): item is typeof item & { str: string; transform: number[] } => "str" in item)
				.map((item) => ({ str: item.str, x: item.transform[4] })),
		);
	}
	await task.destroy();
	return pages;
}

const pageText = (items: readonly TextItem[] | undefined): string => (items ?? []).map((item) => item.str).join(" ");

async function latinDoc(path: string, lines: readonly { text: string; x: number; y: number }[]): Promise<void> {
	const pdf = await PDFDocument.create();
	const page = pdf.addPage([PAGE_W, PAGE_H]);
	const font = await pdf.embedFont(StandardFonts.Helvetica);
	for (const line of lines) page.drawText(line.text, { x: line.x, y: line.y, size: 20, font });
	writeFileSync(path, await pdf.save());
}

describe("redactRect removes what it covers from the file, not just from view", () => {
	it("deletes covered glyphs, keeps the rest of the line in place, and prints a numbered placeholder", async () => {
		const dir = workDir();
		const path = join(dir, "letter.pdf");
		const advance = 0.6 * 20;
		const widths = Array.from({ length: 95 }, () => "600").join(" ");
		writeFileSync(
			path,
			buildRawPdf([
				"<< /Type /Catalog /Pages 2 0 R >>",
				"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
				"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
				{ dict: "", data: latin1("BT /F1 20 Tf 50 700 Td (Name: Hong Gildong \\(CEO\\)) Tj 0 -100 Td (Public line stays) Tj ET") },
				`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 32 /LastChar 126 /Widths [${widths}] >>`,
			]),
		);
		const secretStart = 50 + "Name: ".length * advance;
		const secretEnd = secretStart + "Hong Gildong".length * advance;
		const ceoX = 50 + "Name: Hong Gildong ".length * advance;
		const io = createPdfEditorIo(join(dir, "backups"));

		const result = await io.apply({ path, operations: [redactBox(0, secretStart - 1, 693, secretEnd + 1, 718, { label: "name" })] });
		expect(result.ok).toBe(true);

		const bytes = new Uint8Array(readFileSync(path));
		await expectNoTrace(bytes, "Gildong");
		await expectNoTrace(bytes, "Hong");
		const page = (await pdfjsPages(bytes))[0] ?? [];
		const text = pageText(page);
		expect(text).not.toMatch(/Hong|Gildong/);
		expect(text).toContain("Name:");
		expect(text).toContain("Public line stays");
		expect(text).toContain("name-1");
		const ceo = page.find((item) => item.str.includes("(CEO)"));
		expect(ceo, text).toBeDefined();
		expect(ceo!.x).toBeCloseTo(ceoX, 1);
	});

	it("numbers placeholders across saves and reuses one for the same text within a save", async () => {
		const dir = workDir();
		const path = join(dir, "list.pdf");
		await latinDoc(path, [
			{ text: "Kim Minsu", x: 50, y: 700 },
			{ text: "Kim Minsu", x: 50, y: 650 },
			{ text: "Lee Jiwoo", x: 50, y: 600 },
			{ text: "Park Hana", x: 50, y: 550 },
		]);
		const io = createPdfEditorIo(join(dir, "backups"));
		await io.apply({
			path,
			operations: [
				redactBox(0, 45, 693, 200, 718, { label: "name" }),
				redactBox(0, 45, 643, 200, 668, { label: "name" }),
				redactBox(0, 45, 593, 200, 618, { label: "name" }),
			],
		});
		await io.apply({ path, operations: [redactBox(0, 45, 543, 200, 568, { label: "name" })] });
		await io.apply({ path, operations: [redactBox(0, 300, 300, 400, 320)] });

		const bytes = new Uint8Array(readFileSync(path));
		const text = pageText((await pdfjsPages(bytes))[0]);
		for (const secret of ["Kim", "Minsu", "Lee", "Jiwoo", "Park", "Hana"]) await expectNoTrace(bytes, secret);
		expect(text.match(/name-1/g)?.length).toBe(2);
		expect(text).toContain("name-2");
		expect(text).toContain("name-3");
		expect(text).toContain("redacted-1");
	});

	it("whiteout erases the text and writes no placeholder", async () => {
		const dir = workDir();
		const path = join(dir, "erase.pdf");
		await latinDoc(path, [
			{ text: "Account 1234-5678", x: 50, y: 700 },
			{ text: "Footer", x: 50, y: 100 },
		]);
		const io = createPdfEditorIo(join(dir, "backups"));
		await io.apply({ path, operations: [redactBox(0, 45, 693, 300, 718, { color: "#FFFFFF" })] });

		const bytes = new Uint8Array(readFileSync(path));
		await expectNoTrace(bytes, "1234-5678");
		const text = pageText((await pdfjsPages(bytes))[0]);
		expect(text).toBe("Footer");
	});

	it("removes CID (Korean) text, the invisible OCR layer, form XObject text and covered annotations without touching other pages", async () => {
		const dir = workDir();
		const path = join(dir, "scan.pdf");
		const toUnicode = latin1(
			[
				"/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
				"/CMapName /Dazzi-Test def 1 begincodespacerange <0000> <FFFF> endcodespacerange",
				"3 beginbfchar <0001> <D64D> <0002> <AE38> <0003> <B3D9> endbfchar",
				"endcmap CMapName currentdict /CMap defineresource pop end end",
			].join("\n"),
		);
		const page1 = latin1(
			[
				"BT /F1 20 Tf 50 700 Td <000100020003> Tj ET",
				"BT 3 Tr /F2 12 Tf 50 650 Td (SECRET-OCR) Tj ET",
				"BT /F2 12 Tf 50 620 Td (Visible keep) Tj ET",
				"q 1 0 0 1 50 500 cm /Fm1 Do Q",
			].join("\n"),
		);
		const page2 = latin1("q 1 0 0 1 50 500 cm /Fm1 Do Q");
		const form = latin1("BT /F2 14 Tf 0 4 Td (FORM-SECRET) Tj ET");
		const pdf = buildRawPdf([
			"<< /Type /Catalog /Pages 2 0 R >>",
			"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
			"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources 5 0 R /Contents 10 0 R /Annots [12 0 R 13 0 R] >>",
			"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources 5 0 R /Contents 11 0 R >>",
			"<< /Font << /F1 6 0 R /F2 9 0 R >> /XObject << /Fm1 14 0 R >> >>",
			"<< /Type /Font /Subtype /Type0 /BaseFont /TestCJK /Encoding /Identity-H /DescendantFonts [7 0 R] /ToUnicode 15 0 R >>",
			"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /TestCJK /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 /FontDescriptor 8 0 R >>",
			"<< /Type /FontDescriptor /FontName /TestCJK /Flags 32 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>",
			"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
			{ dict: "", data: page1 },
			{ dict: "", data: page2 },
			"<< /Type /Annot /Subtype /FreeText /Rect [300 690 500 720] /Contents (ANNOT-SECRET) /DA (/Helv 12 Tf 0 g) >>",
			"<< /Type /Annot /Subtype /FreeText /Rect [300 100 500 130] /Contents (ANNOT-KEEP) /DA (/Helv 12 Tf 0 g) >>",
			{ dict: "/Type /XObject /Subtype /Form /BBox [0 0 300 40] /Resources << /Font << /F2 9 0 R >> >>", data: form },
			{ dict: "", data: toUnicode },
		]);
		writeFileSync(path, pdf);
		const before = await pdfjsPages(pdf);
		expect(pageText(before[0])).toContain("홍길동");
		expect(pageText(before[0])).toContain("SECRET-OCR");
		expect(pageText(before[0])).toContain("FORM-SECRET");

		const io = createPdfEditorIo(join(dir, "backups"));
		await io.apply({
			path,
			operations: [redactBox(0, 40, 640, 520, 725, { label: "name" }), redactBox(0, 40, 495, 320, 530)],
		});

		const bytes = new Uint8Array(readFileSync(path));
		const [p1, p2] = await pdfjsPages(bytes);
		expect(pageText(p1)).not.toMatch(/홍|길|동|SECRET/);
		expect(pageText(p1)).toContain("Visible keep");
		expect(pageText(p2)).toContain("FORM-SECRET");
		const after = await PDFDocument.load(bytes);
		const annots = after.getPage(0).node.Annots();
		expect(annots?.size()).toBe(1);
		expect(after.getPage(0).node.Annots()?.lookup(0, PDFDict).get(PDFName.of("Contents"))?.toString()).toContain("ANNOT-KEEP");
		const all = await everythingInFile(bytes);
		expect(all).not.toContain("ANNOT-SECRET");
		expect(all).not.toContain("SECRET-OCR");
		expect(all.toUpperCase()).not.toContain("<000100020003>");
	});

	it("blanks the covered pixels of a Flate image and leaves the rest of it intact", async () => {
		const dir = workDir();
		const path = join(dir, "image.pdf");
		const pixels = new Uint8Array(64).fill(200);
		const pdf = buildRawPdf([
			"<< /Type /Catalog /Pages 2 0 R >>",
			"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
			"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>",
			{ dict: "", data: latin1("q 80 0 0 80 300 300 cm /Im1 Do Q") },
			{ dict: "/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode", data: zlibSync(pixels) },
		]);
		writeFileSync(path, pdf);
		const io = createPdfEditorIo(join(dir, "backups"));
		await io.apply({ path, operations: [redactBox(0, 300, 340, 340, 380)] });

		const after = await PDFDocument.load(readFileSync(path));
		const xobjects = after.getPage(0).node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
		const images = xobjects
			.keys()
			.map((key) => xobjects.lookup(key, PDFStream))
			.filter((stream) => stream.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"));
		expect(images).toHaveLength(1);
		const data = decodePDFRawStream(images[0] as PDFRawStream).decode();
		for (let row = 0; row < 8; row += 1) {
			for (let col = 0; col < 8; col += 1) {
				expect(data[row * 8 + col], `pixel ${row},${col}`).toBe(row < 4 && col < 4 ? 0 : 200);
			}
		}
	});

	it("blanks the covered pixels of a JPEG image", async () => {
		const dir = workDir();
		const path = join(dir, "photo.pdf");
		const rgba = new Uint8Array(32 * 32 * 4);
		for (let i = 0; i < rgba.length; i += 4) rgba.set([128, 128, 128, 255], i);
		const jpeg = new PhotonImage(rgba, 32, 32).get_bytes_jpeg(95);
		const pdf = buildRawPdf([
			"<< /Type /Catalog /Pages 2 0 R >>",
			"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
			"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>",
			{ dict: "", data: latin1("q 320 0 0 320 100 100 cm /Im1 Do Q") },
			{ dict: "/Type /XObject /Subtype /Image /Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", data: jpeg },
		]);
		writeFileSync(path, pdf);
		const io = createPdfEditorIo(join(dir, "backups"));
		await io.apply({ path, operations: [redactBox(0, 100, 100, 260, 420)] });

		const after = await PDFDocument.load(readFileSync(path));
		const xobjects = after.getPage(0).node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
		const image = xobjects
			.keys()
			.map((key) => xobjects.lookup(key, PDFStream))
			.find((stream) => stream.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) as PDFRawStream;
		const decoded = PhotonImage.new_from_byteslice(image.getContents());
		const out = decoded.get_raw_pixels();
		const at = (x: number, y: number): number => out[(y * 32 + x) * 4] ?? -1;
		expect(at(4, 16)).toBeLessThan(40);
		expect(at(12, 3)).toBeLessThan(40);
		expect(Math.abs(at(26, 16) - 128)).toBeLessThan(20);
	});

	it("refuses to save when a covered image uses a codec it cannot rewrite, leaving the file untouched", async () => {
		const dir = workDir();
		const path = join(dir, "fax.pdf");
		const pdf = buildRawPdf([
			"<< /Type /Catalog /Pages 2 0 R >>",
			"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
			"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>",
			{ dict: "", data: latin1("q 600 0 0 800 0 0 cm /Im1 Do Q") },
			{ dict: "/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode", data: latin1("not-really-jbig2") },
		]);
		writeFileSync(path, pdf);
		const io = createPdfEditorIo(join(dir, "backups"));
		await expect(io.apply({ path, operations: [redactBox(0, 100, 100, 200, 200)] })).rejects.toThrow(/JBIG2Decode/);
		expect(Buffer.from(readFileSync(path)).equals(Buffer.from(pdf))).toBe(true);
	});

	it("drops the XFA copy of the form and the structure-tree alternate text of what it removes", async () => {
		const dir = workDir();
		const path = join(dir, "tagged.pdf");
		const content = latin1(
			[
				"/Span <</MCID 0>> BDC BT /F1 20 Tf 50 700 Td (Tagged secret) Tj ET EMC",
				"/P <</MCID 1>> BDC BT /F1 20 Tf 50 600 Td (Kept line) Tj ET EMC",
			].join("\n"),
		);
		writeFileSync(
			path,
			buildRawPdf([
				"<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 6 0 R /AcroForm << /Fields [] /XFA [(template) 9 0 R (datasets) 10 0 R] >> >>",
				"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
				"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R /StructParents 0 >>",
				{ dict: "", data: content },
				"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
				"<< /Type /StructTreeRoot /K [7 0 R 8 0 R] >>",
				"<< /Type /StructElem /S /Span /P 6 0 R /Pg 3 0 R /K 0 /ActualText (STRUCT-SECRET) /Alt (ALT-SECRET) >>",
				"<< /Type /StructElem /S /P /P 6 0 R /Pg 3 0 R /K [1] /ActualText (STRUCT-KEPT) >>",
				{ dict: "", data: latin1("<template><draw><text>XFA-TEMPLATE-SECRET</text></draw></template>") },
				{ dict: "", data: latin1("<xfa:datasets><name>XFA-DATA-SECRET</name></xfa:datasets>") },
			]),
		);
		const io = createPdfEditorIo(join(dir, "backups"));
		await io.apply({ path, operations: [redactBox(0, 45, 690, 300, 725)] });

		const bytes = new Uint8Array(readFileSync(path));
		for (const secret of ["Tagged secret", "STRUCT-SECRET", "ALT-SECRET", "XFA-TEMPLATE-SECRET", "XFA-DATA-SECRET"]) await expectNoTrace(bytes, secret);
		const all = await everythingInFile(bytes);
		expect(all).toContain("STRUCT-KEPT");
		expect(pageText((await pdfjsPages(bytes))[0])).toContain("Kept line");
	});

	it("accepts an optional placeholder label and rejects a malformed one", () => {
		expect(isPdfEditOperation(redactBox(0, 10, 10, 50, 50, { label: "phone_number" }))).toBe(true);
		expect(isPdfEditOperation(redactBox(0, 10, 10, 50, 50, { label: "이름" }))).toBe(false);
		expect(isPdfEditOperation(redactBox(0, 10, 10, 50, 50, { label: "" }))).toBe(false);
	});
});
