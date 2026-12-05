import type { IpcRenderer, IpcRendererEvent, WebUtils } from "electron";
import { isAppLanguage, LANGUAGE_CHANNELS } from "../../shared/language-contract";
import type { AppSettings } from "../../shared/settings-contract";
import { isVideoPlaybackProgress } from "../../preview/shared/video-playback";
import { isPlayerLoad, PLAYER_CHANNELS, type PlayerBridge, type PlayerWindowBridge } from "../shared/contract";

function subscribe(ipcRenderer: IpcRenderer, channel: string, listener: (payload: unknown) => void): () => void {
	const handler = (_event: IpcRendererEvent, payload: unknown): void => listener(payload);
	ipcRenderer.on(channel, handler);
	return () => {
		ipcRenderer.off(channel, handler);
	};
}

export function createPlayerBridge(ipcRenderer: IpcRenderer): PlayerBridge {
	return {
		open: async (request) => {
			await ipcRenderer.invoke(PLAYER_CHANNELS.open, { paths: [...request.paths], mode: request.mode, ...(request.start === undefined ? {} : { start: request.start }) });
		},
		isOpen: () => ipcRenderer.invoke(PLAYER_CHANNELS.isOpen),
		onOpenChanged: (listener) =>
			subscribe(ipcRenderer, PLAYER_CHANNELS.openChanged, (open) => {
				if (typeof open === "boolean") listener(open);
			}),
	};
}

export function createPlayerWindowBridge(ipcRenderer: IpcRenderer, webUtils: WebUtils, platform: string, language: AppSettings["language"]): PlayerWindowBridge {
	return {
		platform,
		language,
		onLanguage: (listener) =>
			subscribe(ipcRenderer, LANGUAGE_CHANNELS.changed, (next) => {
				if (isAppLanguage(next)) listener(next);
			}),
		onLoad: (listener) =>
			subscribe(ipcRenderer, PLAYER_CHANNELS.load, (load) => {
				if (isPlayerLoad(load)) listener(load);
			}),
		ready: () => ipcRenderer.send(PLAYER_CHANNELS.ready),
		pathsForFiles: (files) => files.map((file) => webUtils.getPathForFile(file)).filter((path) => path.length > 0),
		admit: (paths) => ipcRenderer.invoke(PLAYER_CHANNELS.admit, [...paths]),
		pick: (kind) => ipcRenderer.invoke(PLAYER_CHANNELS.pick, kind),
		subtitles: (videoPath) => ipcRenderer.invoke(PLAYER_CHANNELS.subtitles, videoPath),
		subtitleText: (videoPath, source) => ipcRenderer.invoke(PLAYER_CHANNELS.subtitleText, videoPath, source),
		screenshot: (rect, videoPath, seconds) => ipcRenderer.invoke(PLAYER_CHANNELS.screenshot, { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, videoPath, seconds),
		videoAudio: (path) => ipcRenderer.invoke(PLAYER_CHANNELS.videoAudio, path),
		videoPlayback: (path, id, options) => ipcRenderer.invoke(PLAYER_CHANNELS.videoPlayback, path, id, options),
		cancelVideoPlayback: (id) => ipcRenderer.send(PLAYER_CHANNELS.videoPlaybackCancel, id),
		onVideoPlaybackProgress: (listener) =>
			subscribe(ipcRenderer, PLAYER_CHANNELS.videoPlaybackProgress, (progress) => {
				if (isVideoPlaybackProgress(progress)) listener(progress);
			}),
	};
}
