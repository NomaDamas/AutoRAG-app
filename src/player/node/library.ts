import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { ffmpegListing } from "../../preview/node/video-audio";
import type { PlayerAdmitted, PlayerVideo, SubtitleSource, SubtitleText } from "../shared/contract";
import { isPlayableVideoName, parseSubtitleStreams, sidecarSubtitles, subtitleFormatOf } from "../shared/subtitles";

/**
 * What the player window may touch. The page names paths, so main keeps the
 * set it handed out (videos opened from the Finder, files dropped on the window
 * or chosen in an open panel, and the subtitles found beside those videos) and
 * refuses anything else: a page bug or a crafted message cannot read an
 * arbitrary file through the subtitle reader.
 */

const LISTING_TIMEOUT_MS = 10_000;
const EXTRACT_TIMEOUT_MS = 60_000;
/** Subtitle files past this are not subtitles; the cap keeps a mislabelled file out of the page. */
const SUBTITLE_BYTE_CAP = 16 * 1024 * 1024;

export interface PlayerLibraryDeps {
	/** `ffmpeg -i` stderr for a video, or null without ffmpeg. */
	readonly listing?: (path: string) => Promise<string | null>;
	/** The `index`-th subtitle stream of a video as WebVTT text. */
	readonly extract?: (path: string, index: number) => Promise<string>;
}

export interface PlayerLibrary {
	admit(paths: readonly string[]): Promise<PlayerAdmitted>;
	isVideo(path: string): boolean;
	subtitles(videoPath: string): Promise<SubtitleSource[]>;
	subtitleText(videoPath: string, source: SubtitleSource): Promise<SubtitleText>;
}

function extractWithFfmpeg(path: string, index: number): Promise<string> {
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	execFile(
		"ffmpeg",
		["-hide_banner", "-nostdin", "-loglevel", "error", "-i", path, "-map", `0:s:${index}`, "-f", "webvtt", "-"],
		{ encoding: "utf8", timeout: EXTRACT_TIMEOUT_MS, maxBuffer: SUBTITLE_BYTE_CAP, windowsHide: true },
		(error, stdout, stderr) => {
			if (error !== null) reject(new Error(stderr.trim() || error.message, { cause: error }));
			else resolve(stdout);
		},
	);
	return promise;
}

/**
 * Subtitle text from its bytes: UTF-8 (with or without a BOM), UTF-16 with a
 * BOM, and otherwise CP949/EUC-KR, which most Korean `.srt` files written by
 * older tools still use and which is not valid UTF-8.
 */
export function decodeSubtitleBytes(bytes: Uint8Array): string {
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
	} catch {
		return new TextDecoder("euc-kr").decode(bytes);
	}
}

async function regularFile(path: string): Promise<{ readonly size: number; readonly modifiedAt: string } | null> {
	if (!isAbsolute(path) || path.includes("\0")) return null;
	try {
		const info = await stat(path);
		return info.isFile() ? { size: info.size, modifiedAt: info.mtime.toISOString() } : null;
	} catch {
		return null;
	}
}

export function createPlayerLibrary(deps: PlayerLibraryDeps = {}): PlayerLibrary {
	const listing = deps.listing ?? ((path: string) => ffmpegListing("ffmpeg", path, LISTING_TIMEOUT_MS));
	const extract = deps.extract ?? extractWithFfmpeg;
	const videos = new Set<string>();
	const subtitleFiles = new Set<string>();

	const requireVideo = (path: string): void => {
		if (!videos.has(path)) throw new Error("This video is not in the player");
	};

	return {
		async admit(paths) {
			const admittedVideos: PlayerVideo[] = [];
			const subtitles: SubtitleSource[] = [];
			for (const path of paths) {
				const name = basename(path);
				const video = isPlayableVideoName(name);
				const format = video ? null : subtitleFormatOf(name);
				if (!video && format === null) continue;
				const file = await regularFile(path);
				if (file === null) continue;
				if (video) {
					videos.add(path);
					admittedVideos.push({ path, ...file });
				} else if (format !== null) {
					subtitleFiles.add(path);
					subtitles.push({ kind: "file", path, format, label: null });
				}
			}
			return { videos: admittedVideos, subtitles };
		},
		isVideo: (path) => videos.has(path),
		async subtitles(videoPath) {
			requireVideo(videoPath);
			const folder = dirname(videoPath);
			const names = await readdir(folder).catch(() => [] as string[]);
			const files: SubtitleSource[] = sidecarSubtitles(basename(videoPath), names).map((found) => {
				const path = join(folder, found.name);
				subtitleFiles.add(path);
				return { kind: "file", path, format: found.format, label: found.label };
			});
			const listed = await listing(videoPath);
			const streams: SubtitleSource[] = listed === null ? [] : parseSubtitleStreams(listed).map((stream) => ({ kind: "stream", ...stream }));
			return [...files, ...streams];
		},
		async subtitleText(videoPath, source) {
			requireVideo(videoPath);
			if (source.kind === "stream") return { format: "vtt", text: await extract(videoPath, source.index) };
			const format = subtitleFormatOf(source.path);
			if (!subtitleFiles.has(source.path) || format === null) throw new Error("This subtitle file is not in the player");
			const file = await regularFile(source.path);
			if (file === null || file.size > SUBTITLE_BYTE_CAP) throw new Error("This subtitle file cannot be read");
			return { format, text: decodeSubtitleBytes(await readFile(source.path)) };
		},
	};
}
