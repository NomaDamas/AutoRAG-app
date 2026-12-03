import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import {
	imageMimeForExtension,
	type DocumentEditorImagePayload,
	type ImageEditorSaveRequest,
	type ImageEditorSaveResult,
	type ImageSaveFormat,
} from "../shared/document-editor-contract";

export const MAX_EDITOR_IMAGE_BYTES = 64 * 1024 * 1024;

const IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/i;

export function resolveNextCopyPath(originalPath: string, format: ImageSaveFormat): string {
	const dir = dirname(originalPath);
	const ext = extname(originalPath);
	const stem = ext.length > 0 ? basename(originalPath, ext) : basename(originalPath);
	const targetExt = format === "jpeg" ? ".jpg" : `.${format}`;
	const first = join(dir, `${stem}-edited${targetExt}`);
	if (!existsSync(first)) return first;
	for (let i = 2; i < 10_000; i += 1) {
		const candidate = join(dir, `${stem}-edited-${i}${targetExt}`);
		if (!existsSync(candidate)) return candidate;
	}
	return join(dir, `${stem}-edited-${randomBytes(3).toString("hex")}${targetExt}`);
}

function assertAbsolutePath(filePath: string): void {
	if (!isAbsolute(filePath) || filePath.includes("\0")) {
		throw new Error("Image editor requires an absolute file path.");
	}
}

export async function openImageForEditor(filePath: string): Promise<DocumentEditorImagePayload> {
	assertAbsolutePath(filePath);
	const ext = extname(filePath).slice(1).toLowerCase();
	const mime = imageMimeForExtension(ext);
	if (mime === null) {
		throw new Error(`Dazzi cannot edit ${ext ? `.${ext}` : "this kind of"} image files.`);
	}
	const info = await stat(filePath);
	if (!info.isFile()) {
		throw new Error(`${filePath} is not a file.`);
	}
	return {
		kind: "image",
		surface: "image",
		path: filePath,
		name: basename(filePath),
		ext,
		mime,
		size: info.size,
		modifiedAt: info.mtime.toISOString(),
		mtimeMs: info.mtimeMs,
	};
}

export async function saveEditedImage(request: ImageEditorSaveRequest): Promise<ImageEditorSaveResult> {
	assertAbsolutePath(request.path);

	const match = IMAGE_DATA_URL_RE.exec(request.dataUrl);
	if (match === null) {
		throw new Error("Invalid image data URL payload.");
	}
	const detectedFormat = match[1]!.toLowerCase() as ImageSaveFormat;
	const targetPath =
		request.outputPath ??
		(request.saveAsCopy === true ? resolveNextCopyPath(request.path, request.format ?? detectedFormat) : request.path);
	assertAbsolutePath(targetPath);

	const payload = Buffer.from(match[2]!, "base64");
	if (payload.byteLength === 0 || payload.byteLength > MAX_EDITOR_IMAGE_BYTES) {
		throw new Error("Edited image payload is empty or exceeds the 64 MB limit.");
	}

	const isOverwrite = targetPath === request.path;
	if (isOverwrite && request.force !== true && request.expectedMtimeMs !== undefined) {
		const current = await stat(targetPath);
		if (!current.isFile()) {
			throw new Error(`${targetPath} is not a file.`);
		}
		if (Math.abs(current.mtimeMs - request.expectedMtimeMs) > 2) {
			return { ok: false, reason: "conflict", diskMtimeMs: current.mtimeMs };
		}
	}

	const dir = dirname(targetPath);
	const tempPath = join(dir, `.dazzi-img-${randomBytes(6).toString("hex")}.tmp`);
	try {
		await writeFile(tempPath, payload);
		await rename(tempPath, targetPath);
	} catch (error) {
		await writeFile(targetPath, payload).catch(() => {
			throw error;
		});
	}

	const saved = await stat(targetPath);
	return {
		ok: true,
		path: targetPath,
		size: saved.size,
		modifiedAt: saved.mtime.toISOString(),
		mtimeMs: saved.mtimeMs,
	};
}
