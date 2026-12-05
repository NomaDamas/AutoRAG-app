import "@sentry/electron/preload";
import { createAccountBridge } from "./account-bridge";
import { createAnalyticsBridge } from "./analytics-bridge";
import { createAppUpdateBridge } from "./app-update-bridge";
import { createToolVersionsBridge } from "./tool-versions-bridge";
import { createAutomationBridge } from "./automation-bridge";
import { createDemoBridge } from "./demo-bridge";
import { createLtrBridge } from "./ltr-bridge";
import { createConversionBridge } from "./conversion-bridge";
import { createDefaultFileManagerBridge } from "./default-file-manager-bridge";
import { contextBridge, ipcRenderer, webUtils, type IpcRenderer, type IpcRendererEvent } from "electron";
import { WINDOW_DRAG_CHANNELS, type WindowDragBridge } from "../shared/window-drag-contract";
import { createBridge } from "../shared/bridge";
import type { DevLabel } from "../shared/app-info";
import { isAppLanguage, LANGUAGE_FLAG } from "../shared/language-contract";
import type { AppSettings } from "../shared/settings-contract";
import { createPreviewBridge } from "../preview/node/bridge";
import { createPlayerBridge } from "../player/node/bridge";
import { REMOTE_CHANNELS, type RemoteAccessBridge, type RemoteAccessStatus } from "../shared/remote-contract";
import { REMOTE_RELAY_CHANNELS, type RemoteRelayBridge, type RemoteRelayStatus } from "../shared/remote-relay-contract";
import { QUICK_SEARCH_CHANNELS, type QuickSearchSettingsBridge } from "../shared/quick-search-contract";
import { createActionsBridge } from "./actions-bridge";
import { createAppCustomizerBridge } from "./app-customizer-bridge";
import { createErrorFixBridge } from "./error-fix-bridge";
import { createDocumentEditorBridge } from "./document-editor-bridge";
import { createMagicActionBridge } from "./magic-action-bridge";
import { createFsBridge } from "./fs-bridge";
import { createIndexActivityBridge } from "./index-activity-bridge";
import { createGmailBridge } from "./gmail-bridge";
import { createInteractionBridge } from "./interaction-bridge";
import { createIndexProblemBridge } from "./index-problem-bridge";
import { createLiveBridge } from "./live-bridge";
import { createModelDownloadBridge } from "./model-download-bridge";
import { createOnboardingBridge } from "./onboarding-bridge";
import { createOsRequestBridge } from "./os-request-bridge";
import { createSearchBridge } from "./search-bridge";
import { createSettingsBridge } from "./settings-bridge";
import { createServicesBridge } from "./services-bridge";
import { createVoiceBridge } from "./voice-bridge";
import { installAppearancePreload } from "./appearance";
import { connectFsWorker } from "./worker-link";

const DEV_LABEL_FLAG = "--autorag-dev-label=";

function readDevLabelArg(): DevLabel | null {
	const arg = process.argv.find((value) => value.startsWith(DEV_LABEL_FLAG));
	if (arg === undefined) return null;
	try {
		return JSON.parse(arg.slice(DEV_LABEL_FLAG.length)) as DevLabel;
	} catch {
		return null;
	}
}

function readLanguageArg(): AppSettings["language"] | undefined {
	const raw = process.argv.find((value) => value.startsWith(LANGUAGE_FLAG))?.slice(LANGUAGE_FLAG.length);
	return isAppLanguage(raw) ? raw : undefined;
}

installAppearancePreload(ipcRenderer);
const fsWorker = connectFsWorker(ipcRenderer);
contextBridge.exposeInMainWorld("autorag", {
	...createBridge(readDevLabelArg(), process.platform, readLanguageArg()),
	fs: createFsBridge(ipcRenderer, fsWorker),
	actions: createActionsBridge(ipcRenderer),
	analytics: createAnalyticsBridge(ipcRenderer),
	appCustomizer: createAppCustomizerBridge(ipcRenderer),
	appUpdate: createAppUpdateBridge(ipcRenderer),
	toolVersions: createToolVersionsBridge(ipcRenderer),
	account: createAccountBridge(ipcRenderer),
	automations: createAutomationBridge(ipcRenderer),
	demo: createDemoBridge(ipcRenderer),
	ltr: createLtrBridge(ipcRenderer),
	voice: createVoiceBridge(ipcRenderer),
	conversion: createConversionBridge(ipcRenderer),
	defaultFileManager: createDefaultFileManagerBridge(ipcRenderer),
	indexActivity: createIndexActivityBridge(ipcRenderer),
	gmail: createGmailBridge(ipcRenderer),
	interaction: createInteractionBridge(ipcRenderer),
	indexProblem: createIndexProblemBridge(ipcRenderer),
	errorFix: createErrorFixBridge(ipcRenderer),
	documentEditor: createDocumentEditorBridge(ipcRenderer),
	magicAction: createMagicActionBridge(ipcRenderer),
	live: createLiveBridge(fsWorker),
	modelDownload: createModelDownloadBridge(ipcRenderer),
	onboarding: createOnboardingBridge(ipcRenderer),
	osRequests: createOsRequestBridge(ipcRenderer),
	preview: createPreviewBridge(ipcRenderer),
	player: createPlayerBridge(ipcRenderer),
	search: createSearchBridge(ipcRenderer),
	settings: createSettingsBridge(ipcRenderer),
	services: createServicesBridge(ipcRenderer),
	remote: createRemoteBridge(ipcRenderer),
	remoteRelay: createRemoteRelayBridge(ipcRenderer),
	windowDrag: {
		start: () => ipcRenderer.send(WINDOW_DRAG_CHANNELS.start),
		end: () => ipcRenderer.send(WINDOW_DRAG_CHANNELS.end),
		zoom: () => ipcRenderer.send(WINDOW_DRAG_CHANNELS.zoom),
	} satisfies WindowDragBridge,
	quickSearch: {
		status: () => ipcRenderer.invoke(QUICK_SEARCH_CHANNELS.status),
		setRecording: (recording: boolean) => ipcRenderer.invoke(QUICK_SEARCH_CHANNELS.recording, recording),
	} satisfies QuickSearchSettingsBridge,
	// Electron dropped `File.path`; only the preload can map a dropped file to its disk path.
	pathForFile: (file: File) => webUtils.getPathForFile(file),
});

/** Dazzi E2EE relay: connection, same-account peers, remote Finder calls, and agent tokens. */
function createRemoteRelayBridge(ipcRenderer: IpcRenderer): RemoteRelayBridge {
	return {
		status: () => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.status),
		connect: (options) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.connect, options),
		disconnect: () => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.disconnect),
		startPairing: () => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.startPairing),
		browsePeer: (peerDeviceId, path) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.browsePeer, peerDeviceId, path),
		searchPeer: (peerDeviceId, query, root) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.searchPeer, peerDeviceId, query, root),
		previewPeer: (peerDeviceId, path) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.previewPeer, peerDeviceId, path),
		automationsPeer: (peerDeviceId) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.automationsPeer, peerDeviceId),
		openPeerUi: (peerDeviceId) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.openPeerUi, peerDeviceId),
		closePeerUi: (peerDeviceId) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.closePeerUi, peerDeviceId),
		preparePeerQuickLook: (peerDeviceId, remotePath, options) =>
			ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.preparePeerQuickLook, peerDeviceId, remotePath, options),
		pullPeerFiles: (refs, destDir, op) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.pullPeerFiles, refs, destDir, op),
		renamePeer: (peerDeviceId, alias) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.renamePeer, peerDeviceId, alias),
		removePeer: (peerDeviceId) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.removePeer, peerDeviceId),
		createAgentToken: (mode, label) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.createAgentToken, mode, label),
		revokeAgentToken: (id) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.revokeAgentToken, id),
		setAiAppMode: (mode) => ipcRenderer.invoke(REMOTE_RELAY_CHANNELS.setAiAppMode, mode),
		onChange: (listener) => {
			const handler = (_event: IpcRendererEvent, status: RemoteRelayStatus): void => listener(status);
			ipcRenderer.on(REMOTE_RELAY_CHANNELS.changed, handler);
			return () => {
				ipcRenderer.removeListener(REMOTE_RELAY_CHANNELS.changed, handler);
			};
		},
	};
}

/** Remote access: live status, pairing codes, paired devices, and Quick Tunnel. */
function createRemoteBridge(ipcRenderer: IpcRenderer): RemoteAccessBridge {
	return {
		status: () => ipcRenderer.invoke(REMOTE_CHANNELS.status),
		start: () => ipcRenderer.invoke(REMOTE_CHANNELS.start),
		stop: () => ipcRenderer.invoke(REMOTE_CHANNELS.stop),
		startPairing: () => ipcRenderer.invoke(REMOTE_CHANNELS.startPairing),
		devices: () => ipcRenderer.invoke(REMOTE_CHANNELS.devices),
		renameDevice: (id, label) => ipcRenderer.invoke(REMOTE_CHANNELS.renameDevice, id, label),
		revokeDevice: (id) => ipcRenderer.invoke(REMOTE_CHANNELS.revokeDevice, id),
		revokeAllDevices: () => ipcRenderer.invoke(REMOTE_CHANNELS.revokeAllDevices),
		refreshNetwork: () => ipcRenderer.invoke(REMOTE_CHANNELS.refreshNetwork),
		startTunnel: () => ipcRenderer.invoke(REMOTE_CHANNELS.startTunnel),
		stopTunnel: () => ipcRenderer.invoke(REMOTE_CHANNELS.stopTunnel),
		loginTunnel: () => ipcRenderer.invoke(REMOTE_CHANNELS.loginTunnel),
		onChange: (listener) => {
			const handler = (_event: IpcRendererEvent, status: RemoteAccessStatus): void => listener(status);
			ipcRenderer.on(REMOTE_CHANNELS.changed, handler);
			return () => {
				ipcRenderer.removeListener(REMOTE_CHANNELS.changed, handler);
			};
		},
	};
}
