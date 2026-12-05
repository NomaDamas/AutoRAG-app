import { writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { LANGUAGE_FLAG } from "../../shared/language-contract";
import type { AppSettings } from "../../shared/settings-contract";
import { planVideoAudio } from "../../preview/node/video-audio";
import { createVideoPlayback } from "../../preview/node/video-playback";
import { isVideoPlaybackOptions, needsPlaybackCopy, type VideoPlaybackPlan } from "../../preview/shared/video-playback";
import { viewerForExtension } from "../../preview/shared/registry";
import { isPlayerOpenRequest, isScreenRect, isSubtitleSource, PLAYER_CHANNELS, type PlayerAdmitted, type PlayerLoad, type PlayerOpenRequest, type PlayerPickKind } from "../shared/contract";
import { playableVideoExtensions, SUBTITLE_EXTENSIONS } from "../shared/subtitles";
import { createPlayerLibrary, type PlayerLibrary } from "./library";

/**
 * The one playlist player window. The Finder opens it with videos (or adds
 * videos to it); closing it forgets the playlist and every file it was given.
 */

export interface PlayerWindowOptions {
	readonly preload: string;
	readonly loadPage: (window: BrowserWindow) => void;
	readonly language: () => AppSettings["language"];
	/** Tells the Finder that the player opened or closed, which decides whether "Add to Playlist" shows. */
	readonly notifyOpen: (open: boolean) => void;
}

export interface PlayerHost {
	open(request: PlayerOpenRequest): Promise<void>;
	isOpen(): boolean;
}

const WINDOW_SIZE = { width: 1120, height: 700, minWidth: 520, minHeight: 320 } as const;

function live(window: BrowserWindow | null): window is BrowserWindow {
	return window !== null && !window.isDestroyed();
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/** `Movie 00.12.34.png` on the Desktop (macOS screenshots land there), numbered when the name is taken. */
async function saveScreenshot(png: Uint8Array, videoPath: string, seconds: number): Promise<string> {
	const stem = basename(videoPath, extname(videoPath));
	const whole = Math.max(0, Math.floor(seconds));
	const clock = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60].map((part) => String(part).padStart(2, "0")).join(".");
	const folder = app.getPath("desktop");
	for (let attempt = 1; ; attempt += 1) {
		const target = join(folder, attempt === 1 ? `${stem} ${clock}.png` : `${stem} ${clock} (${attempt}).png`);
		try {
			await writeFile(target, png, { flag: "wx" });
			await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) })]);
			return target;
		} catch (error) {
			if (!(typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")) throw error;
		}
	}
}

export function registerPlayer(options: PlayerWindowOptions, ipc: IpcMain = ipcMain): PlayerHost {
	let window: BrowserWindow | null = null;
	let ready = false;
	let pending: PlayerLoad[] = [];
	let library: PlayerLibrary = createPlayerLibrary();
	const videoPlayback = createVideoPlayback({ dir: join(app.getPath("userData"), "player-playback") });
	const videoJobs = new Map<string, AbortController>();

	const send = (load: PlayerLoad): void => {
		if (live(window) && ready) window.webContents.send(PLAYER_CHANNELS.load, load);
		else pending.push(load);
	};

	const create = (): BrowserWindow => {
		const created = new BrowserWindow({
			...WINDOW_SIZE,
			show: false,
			backgroundColor: "#000000",
			title: "",
			webPreferences: {
				preload: options.preload,
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: false,
				additionalArguments: [`${LANGUAGE_FLAG}${options.language()}`],
			},
		});
		if (process.platform !== "darwin") created.removeMenu();
		created.once("ready-to-show", () => {
			if (!created.isDestroyed()) created.show();
		});
		created.on("closed", () => {
			if (window !== created) return;
			window = null;
			ready = false;
			pending = [];
			library = createPlayerLibrary();
			for (const job of videoJobs.values()) job.abort();
			videoJobs.clear();
			options.notifyOpen(false);
		});
		options.loadPage(created);
		options.notifyOpen(true);
		return created;
	};

	const fromPlayer = (event: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow => {
		if (!live(window) || event.sender !== window.webContents) throw new Error("Not the player window");
		return window;
	};

	const requireVideo = (path: unknown): string => {
		if (typeof path !== "string" || !library.isVideo(path)) throw new Error("This video is not in the player");
		return path;
	};

	const pick = async (event: IpcMainInvokeEvent, kind: PlayerPickKind): Promise<PlayerAdmitted> => {
		const owner = fromPlayer(event);
		const videos = kind === "videos";
		const result = await dialog.showOpenDialog(owner, {
			properties: videos ? ["openFile", "multiSelections"] : ["openFile"],
			filters: [{ name: "", extensions: videos ? [...playableVideoExtensions()] : [...SUBTITLE_EXTENSIONS] }],
		});
		return result.canceled ? { videos: [], subtitles: [] } : library.admit(result.filePaths);
	};

	ipc.handle(PLAYER_CHANNELS.open, async (_event, request: unknown) => {
		if (!isPlayerOpenRequest(request)) throw new Error("Invalid player request");
		await host.open(request);
	});
	ipc.handle(PLAYER_CHANNELS.isOpen, () => live(window));
	ipc.on(PLAYER_CHANNELS.ready, (event) => {
		fromPlayer(event);
		ready = true;
		const queued = pending;
		pending = [];
		for (const load of queued) send(load);
	});
	ipc.handle(PLAYER_CHANNELS.admit, (event, paths: unknown) => {
		fromPlayer(event);
		return isStringArray(paths) ? library.admit(paths) : { videos: [], subtitles: [] };
	});
	ipc.handle(PLAYER_CHANNELS.pick, (event, kind: unknown) => {
		if (kind !== "videos" && kind !== "subtitle") throw new Error("Invalid pick");
		return pick(event, kind);
	});
	ipc.handle(PLAYER_CHANNELS.subtitles, (event, path: unknown) => {
		fromPlayer(event);
		return library.subtitles(requireVideo(path));
	});
	ipc.handle(PLAYER_CHANNELS.subtitleText, (event, path: unknown, source: unknown) => {
		fromPlayer(event);
		if (!isSubtitleSource(source)) throw new Error("Invalid subtitle");
		return library.subtitleText(requireVideo(path), source);
	});
	ipc.handle(PLAYER_CHANNELS.screenshot, async (event, rect: unknown, path: unknown, seconds: unknown) => {
		const owner = fromPlayer(event);
		if (!isScreenRect(rect) || typeof seconds !== "number") throw new Error("Invalid screenshot");
		const video = requireVideo(path);
		const image = await owner.webContents.capturePage({ x: Math.floor(rect.x), y: Math.floor(rect.y), width: Math.ceil(rect.width), height: Math.ceil(rect.height) });
		if (image.isEmpty()) throw new Error("Nothing to capture");
		return saveScreenshot(image.toPNG(), video, seconds);
	});
	ipc.handle(PLAYER_CHANNELS.videoAudio, (event, path: unknown) => {
		fromPlayer(event);
		return planVideoAudio(requireVideo(path));
	});
	ipc.handle(PLAYER_CHANNELS.videoPlayback, async (event, path: unknown, id: unknown, playbackOptions: unknown): Promise<VideoPlaybackPlan> => {
		const owner = fromPlayer(event);
		const video = requireVideo(path);
		const ext = extname(video).slice(1);
		const forceTranscode = isVideoPlaybackOptions(playbackOptions) && playbackOptions.forceTranscode === true;
		const allowed = needsPlaybackCopy(ext) || (forceTranscode && viewerForExtension(ext) === "video");
		if (typeof id !== "string" || id === "" || !allowed) return { kind: "native" };
		videoJobs.get(id)?.abort();
		const controller = new AbortController();
		videoJobs.set(id, controller);
		try {
			return await videoPlayback.prepare(video, {
				signal: controller.signal,
				forceTranscode,
				onProgress: (fraction) => {
					if (!owner.isDestroyed()) owner.webContents.send(PLAYER_CHANNELS.videoPlaybackProgress, { id, fraction });
				},
			});
		} finally {
			if (videoJobs.get(id) === controller) videoJobs.delete(id);
		}
	});
	ipc.on(PLAYER_CHANNELS.videoPlaybackCancel, (event, id: unknown) => {
		fromPlayer(event);
		if (typeof id === "string") videoJobs.get(id)?.abort();
	});

	const host: PlayerHost = {
		async open(request) {
			const admitted = await library.admit(request.paths);
			if (admitted.videos.length === 0) return;
			const opening = !live(window);
			if (opening) {
				ready = false;
				window = create();
			}
			const mode = opening ? "replace" : request.mode;
			const start = request.start !== undefined && admitted.videos.some((video) => video.path === request.start) ? request.start : null;
			send({ mode, videos: admitted.videos, start });
			if (mode === "replace" && live(window) && !opening) {
				if (window.isMinimized()) window.restore();
				window.focus();
			}
		},
		isOpen: () => live(window),
	};
	return host;
}
