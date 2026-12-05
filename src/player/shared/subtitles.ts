/**
 * Which files the player plays, and the subtitles it finds for them: text files
 * named after the video in the same folder (`Movie.srt`, `Movie.ko.srt`, the
 * names IINA and mpv auto-load), and the text subtitle streams inside the file
 * as `ffmpeg -i` lists them. Bitmap subtitles (PGS, VobSub) cannot become
 * WebVTT text and are left out.
 */
import { claimedViewerExtensions, viewerForExtension } from "../../preview/shared/registry";

export type SubtitleFormat = "srt" | "vtt" | "ass" | "ssa";

export const SUBTITLE_EXTENSIONS: readonly SubtitleFormat[] = ["srt", "vtt", "ass", "ssa"];

const FORMATS: Readonly<Record<string, SubtitleFormat>> = { srt: "srt", vtt: "vtt", ass: "ass", ssa: "ssa" };

function splitExtension(name: string): { readonly stem: string; readonly ext: string } {
	const dot = name.lastIndexOf(".");
	return dot <= 0 ? { stem: name, ext: "" } : { stem: name.slice(0, dot), ext: name.slice(dot + 1).toLowerCase() };
}

export function subtitleFormatOf(name: string): SubtitleFormat | null {
	const { ext } = splitExtension(name);
	return Object.hasOwn(FORMATS, ext) ? (FORMATS[ext] ?? null) : null;
}

/** A video file the player opens: the same extensions Quick Look plays as video. */
export function isPlayableVideoName(name: string): boolean {
	const { ext } = splitExtension(name);
	return ext !== "" && viewerForExtension(ext) === "video";
}

export function playableVideoExtensions(): readonly string[] {
	return claimedViewerExtensions()
		.filter((entry) => entry.kind === "video")
		.map((entry) => entry.ext);
}

export interface SidecarSubtitle {
	readonly name: string;
	readonly format: SubtitleFormat;
	/** The part between the video's name and the extension (`ko`, `en.forced`), or null for `Movie.srt`. */
	readonly label: string | null;
}

/** Subtitle files among `siblings` that belong to `videoName`: plain matches first, then by label. Names compare without case. */
export function sidecarSubtitles(videoName: string, siblings: readonly string[]): SidecarSubtitle[] {
	const base = splitExtension(videoName).stem.toLowerCase();
	const found: SidecarSubtitle[] = [];
	for (const name of siblings) {
		const format = subtitleFormatOf(name);
		if (format === null) continue;
		const stem = splitExtension(name).stem;
		const lower = stem.toLowerCase();
		if (lower === base) found.push({ name, format, label: null });
		else if (lower.startsWith(`${base}.`)) found.push({ name, format, label: stem.slice(base.length + 1) });
	}
	return found.sort((left, right) => {
		if (left.label === right.label) return 0;
		if (left.label === null) return -1;
		if (right.label === null) return 1;
		return left.label.localeCompare(right.label);
	});
}

export interface SubtitleStream {
	/** Position among the file's subtitle streams (`-map 0:s:<index>`), bitmap ones included. */
	readonly index: number;
	readonly language: string | null;
	readonly title: string | null;
	readonly codec: string;
}

const TEXT_SUBTITLE_CODECS: Readonly<Record<string, true>> = { subrip: true, srt: true, ass: true, ssa: true, webvtt: true, mov_text: true, text: true };
const STREAM = /^\s*Stream #\d+:\d+(?:\[[^\]]*\])?(?:\(([^)]*)\))?: (\w+): (\w+)/;
const TITLE = /^\s*title\s*:\s*(.+?)\s*$/;

/** The text subtitle streams in an `ffmpeg -i` listing, in file order. */
export function parseSubtitleStreams(listing: string): SubtitleStream[] {
	const input = listing.split(/Stream mapping:|Output #0/)[0] ?? listing;
	const streams: SubtitleStream[] = [];
	let subtitleIndex = -1;
	let open: { language: string | null; title: string | null; codec: string; index: number } | null = null;
	const close = (): void => {
		if (open !== null && Object.hasOwn(TEXT_SUBTITLE_CODECS, open.codec)) streams.push({ index: open.index, language: open.language, title: open.title, codec: open.codec });
		open = null;
	};
	for (const line of input.split("\n")) {
		const stream = STREAM.exec(line);
		if (stream !== null) {
			close();
			if (stream[2] !== "Subtitle") continue;
			subtitleIndex += 1;
			const language = stream[1] === undefined || stream[1] === "und" ? null : stream[1];
			open = { language, title: null, codec: stream[3] ?? "", index: subtitleIndex };
			continue;
		}
		const title = TITLE.exec(line);
		if (open !== null && title !== null) open.title = title[1] ?? null;
	}
	close();
	return streams;
}
