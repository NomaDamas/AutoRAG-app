import type { IpcRenderer, IpcRendererEvent } from "electron";
import { isDocumentEditEvent } from "../preview/shared/annotation";
import {
	DOCUMENT_EDITOR_CHANNELS,
	isImageAssetRequest,
	isImageChangedEvent,
	isOfficeChangedEvent,
	isOfficeHostStateEvent,
	isPdfAssetRequest,
	isPdfChangedEvent,
	type DocumentEditorBridge,
} from "../shared/document-editor-contract";

export function createDocumentEditorBridge(ipcRenderer: IpcRenderer): DocumentEditorBridge {
	return {
		open: (path) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.open, path),
		save: (request) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.save, request),
		imageSave: (request) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.imageSave, request),
		imagePickSavePath: (request) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.imagePickSavePath, request),
		onImageAssetRequest: (listener) => {
			const handler = (_event: IpcRendererEvent, payload: unknown): void => {
				if (typeof payload !== "object" || payload === null) return;
				const { id, request } = payload as { id?: unknown; request?: unknown };
				if (typeof id === "string" && isImageAssetRequest(request)) listener(id, request);
			};
			ipcRenderer.on(DOCUMENT_EDITOR_CHANNELS.imageAssetRequest, handler);
			return () => {
				ipcRenderer.removeListener(DOCUMENT_EDITOR_CHANNELS.imageAssetRequest, handler);
			};
		},
		imageAssetReply: (id, reply) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.imageAssetReply, id, reply),
		onImageChanged: (listener) => {
			const handler = (_event: IpcRendererEvent, event: unknown): void => {
				if (isImageChangedEvent(event)) listener(event);
			};
			ipcRenderer.on(DOCUMENT_EDITOR_CHANNELS.imageChanged, handler);
			return () => {
				ipcRenderer.removeListener(DOCUMENT_EDITOR_CHANNELS.imageChanged, handler);
			};
		},
		pdfApply: (request) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.pdfApply, request),
		pdfExtract: (request) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.pdfExtract, request),
		pdfSplit: (request) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.pdfSplit, request),
		pdfPickMergeFiles: () => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.pdfPickMergeFiles),
		pdfRestore: (snapshotId) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.pdfRestore, snapshotId),
		pdfReadMetadata: (path) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.pdfReadMetadata, path),
		pdfReadFormFields: (path) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.pdfReadFormFields, path),
		pdfSaveFormFields: (request) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.pdfSaveFormFields, request),
		pdfDecodeImage: (path) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.pdfDecodeImage, path),
		onPdfChanged: (listener) => {
			const handler = (_event: IpcRendererEvent, event: unknown): void => {
				if (isPdfChangedEvent(event)) listener(event);
			};
			ipcRenderer.on(DOCUMENT_EDITOR_CHANNELS.pdfChanged, handler);
			return () => {
				ipcRenderer.removeListener(DOCUMENT_EDITOR_CHANNELS.pdfChanged, handler);
			};
		},
		onPdfAssetRequest: (listener) => {
			const handler = (_event: IpcRendererEvent, payload: unknown): void => {
				if (typeof payload !== "object" || payload === null) return;
				const { id, request } = payload as { id?: unknown; request?: unknown };
				if (typeof id === "string" && isPdfAssetRequest(request)) listener(id, request);
			};
			ipcRenderer.on(DOCUMENT_EDITOR_CHANNELS.pdfAssetRequest, handler);
			return () => {
				ipcRenderer.removeListener(DOCUMENT_EDITOR_CHANNELS.pdfAssetRequest, handler);
			};
		},
		pdfAssetReply: (id, reply) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.pdfAssetReply, id, reply),
		aiStart: (runId, request, capture) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.aiStart, runId, request, capture),
		aiCancel: (runId) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.aiCancel, runId),
		aiUndo: (runId) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.aiUndo, runId),
		onAiEvent: (listener) => {
			const handler = (_event: IpcRendererEvent, event: unknown): void => {
				if (isDocumentEditEvent(event)) listener(event);
			};
			ipcRenderer.on(DOCUMENT_EDITOR_CHANNELS.aiEvent, handler);
			return () => {
				ipcRenderer.removeListener(DOCUMENT_EDITOR_CHANNELS.aiEvent, handler);
			};
		},
		officeAvailable: () => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.officeAvailable),
		officeOpen: (request) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.officeOpen, request),
		officeSetBounds: (viewId, bounds) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.officeSetBounds, viewId, bounds),
		officeSetVisible: (viewId, visible) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.officeSetVisible, viewId, visible),
		officeSave: (viewId) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.officeSave, viewId),
		officeReload: (viewId) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.officeReload, viewId),
		officeInsertFiles: (viewId, filePaths) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.officeInsertFiles, viewId, filePaths),
		officeClose: (viewId) => ipcRenderer.invoke(DOCUMENT_EDITOR_CHANNELS.officeClose, viewId),
		onOfficeChanged: (listener) => {
			const handler = (_event: IpcRendererEvent, event: unknown): void => {
				if (isOfficeChangedEvent(event)) listener(event);
			};
			ipcRenderer.on(DOCUMENT_EDITOR_CHANNELS.officeChanged, handler);
			return () => {
				ipcRenderer.removeListener(DOCUMENT_EDITOR_CHANNELS.officeChanged, handler);
			};
		},
		onOfficeState: (listener) => {
			const handler = (_event: IpcRendererEvent, event: unknown): void => {
				if (isOfficeHostStateEvent(event)) listener(event);
			};
			ipcRenderer.on(DOCUMENT_EDITOR_CHANNELS.officeState, handler);
			return () => {
				ipcRenderer.removeListener(DOCUMENT_EDITOR_CHANNELS.officeState, handler);
			};
		},
	};
}
