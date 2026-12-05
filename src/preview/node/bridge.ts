import type { IpcRenderer, IpcRendererEvent } from "electron";
import { isAppLanguage, LANGUAGE_CHANNELS } from "../../shared/language-contract";
import type { AppSettings } from "../../shared/settings-contract";
import {
	isNavigateDelta,
	isQuickLookApp,
	isQuickLookDecoded,
	isQuickLookOffice,
	isQuickLookLoad,
	isQuickLookSlides,
	isQuickLookThumbnail,
	isQuickLookZoom,
	PREVIEW_CHANNELS,
	type ArchivePreview,
	type AudioMetadata,
	type CertificatePreview,
	type DataPreview,
	type FileDetails,
	type FolderSize,
	type PreviewBridge,
	type QuickLookWindowBridge,
} from "../shared/contract";
import { isDocumentEditEvent } from "../shared/annotation";
import type { SheetPreview } from "../shared/sheet";
import type { VideoAudioPlan } from "../shared/video-audio";
import { isVideoPlaybackProgress, type VideoPlaybackPlan } from "../shared/video-playback";

function subscribe(ipcRenderer: IpcRenderer, channel: string, listener: (payload: unknown) => void): () => void {
	const handler = (_event: IpcRendererEvent, payload: unknown): void => listener(payload);
	ipcRenderer.on(channel, handler);
	return () => {
		ipcRenderer.off(channel, handler);
	};
}

export function createPreviewBridge(ipcRenderer: IpcRenderer): PreviewBridge {
	return {
		show: async (target, origin) => {
			const anchor = target.anchor === undefined ? {} : { anchor: [...target.anchor] };
			const loading = target.loading === true ? { loading: true } : {};
			await ipcRenderer.invoke(PREVIEW_CHANNELS.show, { path: target.path, name: target.name, ...anchor, ...loading }, origin);
		},
		hide: async (origin) => {
			await ipcRenderer.invoke(PREVIEW_CHANNELS.hide, origin);
		},
		prefetch: (file) => ipcRenderer.send(PREVIEW_CHANNELS.prefetch, { path: file.path, mtimeMs: file.mtimeMs, size: file.size }),
		onClosed: (listener) => subscribe(ipcRenderer, PREVIEW_CHANNELS.closed, () => listener()),
		onNavigate: (listener) =>
			subscribe(ipcRenderer, PREVIEW_CHANNELS.navigate, (delta) => {
				if (isNavigateDelta(delta)) listener(delta);
			}),
		onOpenEdit: (listener) =>
			subscribe(ipcRenderer, PREVIEW_CHANNELS.openEdit, (path) => {
				if (typeof path === "string" && path.length > 0) listener(path);
			}),
	};
}

/**
 * Buffers the latest IPC payload that arrives between preload execution and the React window's
 * first `useEffect` subscription: `window.ts` sends `load` as soon as `did-finish-load` fires,
 * which can beat async React mounting and otherwise drop the first preview on the floor.
 */
function createBufferedChannel<T>(
	ipcRenderer: IpcRenderer,
	channel: string,
	guard: (payload: unknown) => payload is T,
	onBuffer?: () => void,
) {
	const listeners = new Set<(value: T) => void>();
	let pending: T | null = null;
	ipcRenderer.on(channel, (_event: IpcRendererEvent, payload: unknown) => {
		if (!guard(payload)) return;
		if (listeners.size === 0) {
			onBuffer?.();
			pending = payload;
			return;
		}
		for (const listener of listeners) listener(payload);
	});
	return {
		clear() {
			pending = null;
		},
		subscribe(listener: (value: T) => void): () => void {
			listeners.add(listener);
			if (pending !== null) {
				const value = pending;
				pending = null;
				listener(value);
			}
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

export function createQuickLookWindowBridge(ipcRenderer: IpcRenderer, platform: string, language: AppSettings["language"]): QuickLookWindowBridge {
	const appChannel = createBufferedChannel(ipcRenderer, PREVIEW_CHANNELS.app, isQuickLookApp);
	const officeChannel = createBufferedChannel(ipcRenderer, PREVIEW_CHANNELS.office, isQuickLookOffice);
	const slidesChannel = createBufferedChannel(ipcRenderer, PREVIEW_CHANNELS.slides, isQuickLookSlides);
	const thumbnailChannel = createBufferedChannel(ipcRenderer, PREVIEW_CHANNELS.thumbnail, isQuickLookThumbnail);
	const decodedChannel = createBufferedChannel(ipcRenderer, PREVIEW_CHANNELS.decoded, isQuickLookDecoded);
	const clearUpdates = (): void => {
		appChannel.clear();
		officeChannel.clear();
		slidesChannel.clear();
		thumbnailChannel.clear();
		decodedChannel.clear();
	};
	const loadChannel = createBufferedChannel(ipcRenderer, PREVIEW_CHANNELS.load, isQuickLookLoad, clearUpdates);
	const unloadListeners = new Set<() => void>();
	ipcRenderer.on(PREVIEW_CHANNELS.unload, () => {
		if (unloadListeners.size === 0) {
			loadChannel.clear();
			clearUpdates();
			return;
		}
		for (const listener of unloadListeners) listener();
	});

	return {
		platform,
		language,
		onLanguage: (listener) =>
			subscribe(ipcRenderer, LANGUAGE_CHANNELS.changed, (next) => {
				if (isAppLanguage(next)) listener(next);
			}),
		onLoad: (listener) => loadChannel.subscribe(listener),
		onUnload: (listener) => {
			unloadListeners.add(listener);
			return () => {
				unloadListeners.delete(listener);
			};
		},
		onZoom: (listener) =>
			subscribe(ipcRenderer, PREVIEW_CHANNELS.zoom, (zoom) => {
				if (isQuickLookZoom(zoom)) listener(zoom);
			}),
		onApp: (listener) => appChannel.subscribe(listener),
		onOffice: (listener) => officeChannel.subscribe(listener),
		onSlides: (listener) => slidesChannel.subscribe(listener),
		onThumbnail: (listener) => thumbnailChannel.subscribe(listener),
		onDecoded: (listener) => decodedChannel.subscribe(listener),
		ready: (report) => ipcRenderer.send(PREVIEW_CHANNELS.ready, report),
		zoomed: (report) => ipcRenderer.send(PREVIEW_CHANNELS.zoomed, report),
		request: async (action) => {
			await ipcRenderer.invoke(PREVIEW_CHANNELS.request, action);
		},
		details: (path): Promise<FileDetails> => ipcRenderer.invoke(PREVIEW_CHANNELS.details, path),
		sha256: (path): Promise<string> => ipcRenderer.invoke(PREVIEW_CHANNELS.sha256, path),
		folderSize: (path): Promise<FolderSize> => ipcRenderer.invoke(PREVIEW_CHANNELS.folderSize, path),
		audioMetadata: (path): Promise<AudioMetadata> => ipcRenderer.invoke(PREVIEW_CHANNELS.audioMetadata, path),
		videoAudio: (path): Promise<VideoAudioPlan> => ipcRenderer.invoke(PREVIEW_CHANNELS.videoAudio, path),
		videoPlayback: (path, id, options): Promise<VideoPlaybackPlan> => ipcRenderer.invoke(PREVIEW_CHANNELS.videoPlayback, path, id, options),
		cancelVideoPlayback: (id) => ipcRenderer.send(PREVIEW_CHANNELS.videoPlaybackCancel, id),
		onVideoPlaybackProgress: (listener) =>
			subscribe(ipcRenderer, PREVIEW_CHANNELS.videoPlaybackProgress, (progress) => {
				if (isVideoPlaybackProgress(progress)) listener(progress);
			}),
		dataPreview: (path, table): Promise<DataPreview> => ipcRenderer.invoke(PREVIEW_CHANNELS.data, path, table),
		sheetPreview: (path, sheetIndex): Promise<SheetPreview> => ipcRenderer.invoke(PREVIEW_CHANNELS.sheet, path, sheetIndex),
		pdfAnchorPages: (path, excerpts): Promise<readonly number[]> => ipcRenderer.invoke(PREVIEW_CHANNELS.pdfAnchorPages, path, [...excerpts]),
		archivePreview: (path): Promise<ArchivePreview> => ipcRenderer.invoke(PREVIEW_CHANNELS.archive, path),
		certificatePreview: (path): Promise<CertificatePreview> => ipcRenderer.invoke(PREVIEW_CHANNELS.certificate, path),
		share: async (anchor) => {
			await ipcRenderer.invoke(PREVIEW_CHANNELS.share, { x: anchor.x, y: anchor.y, width: anchor.width, height: anchor.height });
		},
		copyText: async (text) => {
			await ipcRenderer.invoke(PREVIEW_CHANNELS.copyText, text);
		},
		textEntry: (active) => ipcRenderer.send(PREVIEW_CHANNELS.textEntry, active),
		editDocument: async (runId, request) => {
			await ipcRenderer.invoke(PREVIEW_CHANNELS.editStart, runId, request);
		},
		cancelEdit: async (runId) => {
			await ipcRenderer.invoke(PREVIEW_CHANNELS.editCancel, runId);
		},
		undoEdit: (runId): Promise<boolean> => ipcRenderer.invoke(PREVIEW_CHANNELS.editUndo, runId),
		onEditEvent: (listener) =>
			subscribe(ipcRenderer, PREVIEW_CHANNELS.editEvent, (event) => {
				if (isDocumentEditEvent(event)) listener(event);
			}),
	};
}
