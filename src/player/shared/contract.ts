/**
 * The playlist video player's process boundary: the Finder asks main to open
 * (or add to) the player window, and the player page asks main for what only
 * main can do: make a playable copy of a video, find and read subtitles, ask
 * for files, and save a screenshot. Main answers only for files the player was
 * given (see ../node/library.ts), never for an arbitrary path a page names.
 */
import type { AppSettings } from "../../shared/settings-contract";
import type { VideoAudioPlan } from "../../preview/shared/video-audio";
import type { VideoPlaybackOptions, VideoPlaybackPlan, VideoPlaybackProgress } from "../../preview/shared/video-playback";
import type { SubtitleFormat } from "./subtitles";

export const PLAYER_CHANNELS = {
	/** Finder -> main (invoke): play these videos as a new playlist, or add them to the open one. */
	open: "player:open",
	/** Finder -> main (invoke): whether the player window is open (it decides "Add to Playlist"). */
	isOpen: "player:is-open",
	/** Main -> Finder: the player window opened or closed. */
	openChanged: "player:open-changed",
	/** Main -> player: videos to play or append. */
	load: "player:load",
	/** Player -> main: the page is listening for `load`. */
	ready: "player:ready",
	/** Player -> main (invoke): admit files dropped on the window or chosen in a panel. */
	admit: "player:admit",
	/** Player -> main (invoke): show an open panel for videos or a subtitle file. */
	pick: "player:pick",
	/** Player -> main (invoke): sidecar subtitle files and text subtitle streams of a video. */
	subtitles: "player:subtitles",
	/** Player -> main (invoke): the text of one subtitle source. */
	subtitleText: "player:subtitle-text",
	/** Player -> main (invoke): capture the picture's area of the window as a PNG, save it, and copy it. */
	screenshot: "player:screenshot",
	videoAudio: "player:video-audio",
	videoPlayback: "player:video-playback",
	videoPlaybackCancel: "player:video-playback-cancel",
	videoPlaybackProgress: "player:video-playback-progress",
} as const;

export type PlayerOpenMode = "replace" | "append";

export interface PlayerOpenRequest {
	readonly paths: readonly string[];
	readonly mode: PlayerOpenMode;
	/** The video to start on when replacing (the right-clicked row); the first path otherwise. */
	readonly start?: string;
}

export interface PlayerVideo {
	readonly path: string;
	readonly size: number;
	readonly modifiedAt: string;
}

export interface PlayerLoad {
	readonly mode: PlayerOpenMode;
	readonly videos: readonly PlayerVideo[];
	readonly start: string | null;
}

export type SubtitleSource =
	| { readonly kind: "file"; readonly path: string; readonly format: SubtitleFormat; readonly label: string | null }
	| { readonly kind: "stream"; readonly index: number; readonly language: string | null; readonly title: string | null; readonly codec: string };

export interface SubtitleText {
	readonly format: SubtitleFormat;
	readonly text: string;
}

/** What main accepted of the files the page offered: videos to append and subtitle files to load. */
export interface PlayerAdmitted {
	readonly videos: readonly PlayerVideo[];
	readonly subtitles: readonly SubtitleSource[];
}

export type PlayerPickKind = "videos" | "subtitle";

export interface ScreenRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export function isScreenRect(value: unknown): value is ScreenRect {
	if (typeof value !== "object" || value === null) return false;
	const { x, y, width, height } = value as Record<string, unknown>;
	return [x, y, width, height].every((part) => typeof part === "number" && Number.isFinite(part) && part >= 0) && Number(width) > 0 && Number(height) > 0;
}

function isStringArray(value: unknown): value is readonly string[] {
	return Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.length > 0);
}

export function isPlayerOpenRequest(value: unknown): value is PlayerOpenRequest {
	if (typeof value !== "object" || value === null) return false;
	const { paths, mode, start } = value as Record<string, unknown>;
	return isStringArray(paths) && (mode === "replace" || mode === "append") && (start === undefined || typeof start === "string");
}

function isPlayerVideo(value: unknown): value is PlayerVideo {
	if (typeof value !== "object" || value === null) return false;
	const { path, size, modifiedAt } = value as Record<string, unknown>;
	return typeof path === "string" && typeof size === "number" && typeof modifiedAt === "string";
}

export function isPlayerLoad(value: unknown): value is PlayerLoad {
	if (typeof value !== "object" || value === null) return false;
	const { mode, videos, start } = value as Record<string, unknown>;
	return (mode === "replace" || mode === "append") && Array.isArray(videos) && videos.every(isPlayerVideo) && (start === null || typeof start === "string");
}

export function isSubtitleSource(value: unknown): value is SubtitleSource {
	if (typeof value !== "object" || value === null) return false;
	const source = value as Record<string, unknown>;
	if (source.kind === "file") return typeof source.path === "string" && typeof source.format === "string";
	if (source.kind === "stream") return typeof source.index === "number" && Number.isInteger(source.index) && source.index >= 0;
	return false;
}

/** Exposed to the Finder page as `window.autorag.player`; absent in a remote browser session. */
export interface PlayerBridge {
	open(request: PlayerOpenRequest): Promise<void>;
	isOpen(): Promise<boolean>;
	onOpenChanged(listener: (open: boolean) => void): () => void;
}

/** Exposed to the player page as `window.player`. */
export interface PlayerWindowBridge {
	readonly platform: string;
	readonly language: AppSettings["language"];
	onLanguage(listener: (language: AppSettings["language"]) => void): () => void;
	onLoad(listener: (load: PlayerLoad) => void): () => void;
	ready(): void;
	/** Disk paths of dropped files (Electron `webUtils.getPathForFile`); files with none are left out. */
	pathsForFiles(files: readonly File[]): string[];
	admit(paths: readonly string[]): Promise<PlayerAdmitted>;
	pick(kind: PlayerPickKind): Promise<PlayerAdmitted>;
	subtitles(videoPath: string): Promise<readonly SubtitleSource[]>;
	subtitleText(videoPath: string, source: SubtitleSource): Promise<SubtitleText>;
	/**
	 * Captures `rect` (CSS pixels: the picture without its letterbox, subtitles included, as IINA does) and saves the
	 * PNG beside the person's screenshots (the Desktop), copying it too; resolves to the saved path. The page cannot
	 * export a canvas of the video itself, which the `autorag-preview:` stream taints.
	 */
	screenshot(rect: ScreenRect, videoPath: string, seconds: number): Promise<string>;
	videoAudio(path: string): Promise<VideoAudioPlan>;
	videoPlayback(path: string, id: string, options?: VideoPlaybackOptions): Promise<VideoPlaybackPlan>;
	cancelVideoPlayback(id: string): void;
	onVideoPlaybackProgress(listener: (progress: VideoPlaybackProgress) => void): () => void;
}
