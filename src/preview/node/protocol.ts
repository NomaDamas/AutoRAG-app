import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import { Readable } from "node:stream";
import { pathFromPreviewUrl, videoAudioTrackFromUrl } from "../shared/contract";
import { parseByteRange } from "../shared/range";
import { mimeForExtension } from "../shared/registry";
import { videoAudioResponse } from "./video-audio";
import { coordinatedRange, isDatalessFile, needsFileCoordination } from "./provider-access";
function isEnoent(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

async function* fileChunks(filePath: string, start: number, end: number): AsyncGenerator<Buffer> {
	if (await isDatalessFile(filePath)) {
		yield* coordinatedRange(filePath, start, end);
		return;
	}
	let offset = start;
	try {
		for await (const chunk of createReadStream(filePath, { start, end })) {
			offset += chunk.length;
			yield chunk;
		}
	} catch (error) {
		if (!needsFileCoordination(error)) throw error;
		// A provider may fail after some bytes were sent; resume without duplicating the prefix.
		if (offset <= end) yield* coordinatedRange(filePath, offset, end);
	}
}

function body(filePath: string, start: number, end: number): ReadableStream<Uint8Array> {
	return Readable.toWeb(Readable.from(fileChunks(filePath, start, end), { objectMode: false, highWaterMark: 64 * 1024 })) as ReadableStream<Uint8Array>;
}

/**
 * Streams a local file with HTTP range support. Chromium's media pipeline only
 * marks a source seekable when the server answers ranges with 206, so video
 * and audio scrubbing depend on this; PDF.js also fetches ranges on demand.
 * `?audio=<n>` asks instead for the file's n-th audio track decoded to WAV by
 * ffmpeg (see ./video-audio.ts). The remote server reuses the file streaming
 * through {@link previewResponseForPath}.
 */
export async function handlePreviewRequest(request: Request): Promise<Response> {
	const filePath = pathFromPreviewUrl(request.url);
	if (filePath === null || !isAbsolute(filePath) || filePath.includes("\0")) return new Response("bad path", { status: 400 });
	const track = videoAudioTrackFromUrl(request.url);
	if (track !== null) return videoAudioResponse(filePath, track, request.headers.get("range"));
	return previewResponseForPath(filePath, request.headers.get("range"));
}

/** The same byte-range streaming without an Electron `Request`, for remote serving. */
export async function previewResponseForPath(filePath: string, rangeHeader: string | null, contentType?: string): Promise<Response> {
	if (!isAbsolute(filePath) || filePath.includes("\0")) return new Response("bad path", { status: 400 });
	let size: number;
	let modified: Date;
	try {
		const followed = await stat(filePath);
		if (!followed.isFile()) return new Response("not a file", { status: 404 });
		size = followed.size;
		modified = followed.mtime;
	} catch (error) {
		if (isEnoent(error)) return new Response("missing", { status: 404 });
		throw error;
	}
	const headers = new Headers({
		"accept-ranges": "bytes",
		"content-type": contentType ?? mimeForExtension(extname(filePath).slice(1)),
		"cache-control": "no-store",
		// A remote viewer keys its copy of the file on this, so an edited file is fetched again.
		"last-modified": modified.toUTCString(),
	});
	const header = rangeHeader;
	if (header === null) {
		headers.set("content-length", String(size));
		return new Response(size === 0 ? null : body(filePath, 0, size - 1), { status: 200, headers });
	}
	const range = parseByteRange(header, size);
	if (range === null) {
		headers.set("content-range", `bytes */${size}`);
		return new Response(null, { status: 416, headers });
	}
	headers.set("content-range", `bytes ${range.start}-${range.end}/${size}`);
	headers.set("content-length", String(range.end - range.start + 1));
	return new Response(body(filePath, range.start, range.end), { status: 206, headers });
}
