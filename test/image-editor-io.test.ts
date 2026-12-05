import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDocumentForEditor } from "../src/main/document-editor-io";
import { openImageForEditor, saveEditedImage } from "../src/main/image-editor-io";

const TRANSPARENT_1X1_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const RED_1X1_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const tempDirs: string[] = [];

function makeWorkDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dazzi-image-editor-io-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("image editor main-process I/O", () => {
	it("opens supported raster images via openDocumentForEditor and openImageForEditor", async () => {
		const dir = makeWorkDir();
		const pngPath = join(dir, "sample.png");
		const original = Buffer.from(TRANSPARENT_1X1_PNG_B64, "base64");
		writeFileSync(pngPath, original);

		const loaded = await openDocumentForEditor(pngPath);
		expect(loaded.kind).toBe("image");
		if (loaded.kind !== "image") return;
		expect(loaded.surface).toBe("image");
		expect(loaded.path).toBe(pngPath);
		expect(loaded.name).toBe("sample.png");
		expect(loaded.ext).toBe("png");
		expect(loaded.mime).toBe("image/png");
		expect(loaded.size).toBe(original.byteLength);
		expect(loaded.mtimeMs).toBeGreaterThan(0);
	});

	it("atomically overwrites an image, detects mtime conflict, and supports force overwrite", async () => {
		const dir = makeWorkDir();
		const pngPath = join(dir, "photo.png");
		const original = Buffer.from(TRANSPARENT_1X1_PNG_B64, "base64");
		const updated = Buffer.from(RED_1X1_PNG_B64, "base64");
		writeFileSync(pngPath, original);

		const loaded = await openImageForEditor(pngPath);
		const saved = await saveEditedImage({
			path: pngPath,
			dataUrl: `data:image/png;base64,${RED_1X1_PNG_B64}`,
			expectedMtimeMs: loaded.mtimeMs,
		});
		expect(saved.ok).toBe(true);
		if (!saved.ok) return;
		expect(saved.path).toBe(pngPath);
		expect(saved.size).toBe(updated.byteLength);
		expect(Buffer.compare(readFileSync(pngPath), updated)).toBe(0);

		const conflict = await saveEditedImage({
			path: pngPath,
			dataUrl: `data:image/png;base64,${TRANSPARENT_1X1_PNG_B64}`,
			expectedMtimeMs: loaded.mtimeMs - 10_000,
		});
		expect(conflict.ok).toBe(false);
		if (!conflict.ok) expect(conflict.reason).toBe("conflict");
		expect(Buffer.compare(readFileSync(pngPath), updated)).toBe(0);

		const forced = await saveEditedImage({
			path: pngPath,
			dataUrl: `data:image/png;base64,${TRANSPARENT_1X1_PNG_B64}`,
			expectedMtimeMs: loaded.mtimeMs - 10_000,
			force: true,
		});
		expect(forced.ok).toBe(true);
		expect(Buffer.compare(readFileSync(pngPath), original)).toBe(0);
	});

	it("supports Save As to a new outputPath without modifying the original file", async () => {
		const dir = makeWorkDir();
		const srcPath = join(dir, "orig.png");
		const outPath = join(dir, "copy.png");
		const original = Buffer.from(TRANSPARENT_1X1_PNG_B64, "base64");
		const updated = Buffer.from(RED_1X1_PNG_B64, "base64");
		writeFileSync(srcPath, original);

		const saved = await saveEditedImage({
			path: srcPath,
			outputPath: outPath,
			dataUrl: `data:image/png;base64,${RED_1X1_PNG_B64}`,
		});
		expect(saved.ok).toBe(true);
		if (!saved.ok) return;
		expect(saved.path).toBe(outPath);
		expect(existsSync(outPath)).toBe(true);
		expect(Buffer.compare(readFileSync(srcPath), original)).toBe(0);
		expect(Buffer.compare(readFileSync(outPath), updated)).toBe(0);
	});

	it("saves sequential sibling copies when saveAsCopy is true without touching the original", async () => {
		const dir = makeWorkDir();
		const srcPath = join(dir, "photo.png");
		const original = Buffer.from(TRANSPARENT_1X1_PNG_B64, "base64");
		const updated = Buffer.from(RED_1X1_PNG_B64, "base64");
		writeFileSync(srcPath, original);

		const first = await saveEditedImage({
			path: srcPath,
			saveAsCopy: true,
			format: "png",
			dataUrl: `data:image/png;base64,${RED_1X1_PNG_B64}`,
		});
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		expect(first.path).toBe(join(dir, "photo-edited.png"));
		expect(Buffer.compare(readFileSync(srcPath), original)).toBe(0);
		expect(Buffer.compare(readFileSync(first.path), updated)).toBe(0);

		const second = await saveEditedImage({
			path: srcPath,
			saveAsCopy: true,
			format: "png",
			dataUrl: `data:image/png;base64,${RED_1X1_PNG_B64}`,
		});
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		expect(second.path).toBe(join(dir, "photo-edited-2.png"));
		expect(existsSync(second.path)).toBe(true);
	});

	it("rejects relative paths, unsupported formats, and invalid data URLs", async () => {
		const dir = makeWorkDir();
		const txtPath = join(dir, "note.txt");
		writeFileSync(txtPath, "hello", "utf8");

		await expect(openImageForEditor("relative/a.png")).rejects.toThrow();
		await expect(openImageForEditor(txtPath)).rejects.toThrow();
		await expect(
			saveEditedImage({
				path: join(dir, "photo.png"),
				dataUrl: "data:text/plain;base64,aGVsbG8=",
			}),
		).rejects.toThrow();
	});
});
