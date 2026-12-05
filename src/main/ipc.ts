import { extname, isAbsolute } from "node:path";
import { app, BrowserWindow, ipcMain, nativeImage, type WebContents } from "electron";
import {
	ACTIONS_CHANNELS,
	isActionAnchor,
	isActionPaths,
	isActionRequest,
} from "../shared/actions-contract";
import { FS_CHANNELS } from "../shared/fs-contract";
import { isSearchRouteOverride, SEARCH_CHANNELS, type SearchBridge } from "../shared/search-contract";
import { GMAIL_CHANNELS } from "../shared/gmail-contract";
import type { GmailConnectService } from "./gmail-connect";
import { INTERACTION_CHANNELS, isApprovalMode, type ApprovalMode } from "../shared/interaction-contract";
import type { InteractionHub } from "./interaction-hub";
import { ERROR_FIX_CHANNELS, isErrorFixRequest } from "../shared/error-fix-contract";
import { APP_CUSTOMIZER_CHANNELS, isAppCustomizerPromptAnswer, isAppCustomizerRequest } from "../shared/app-customizer-contract";
import {
	isMagicActionRunRequest,
	isMagicActionSaveRequest,
	isMagicActionVerifyRequest,
	MAGIC_ACTION_CHANNELS,
} from "../shared/magic-actions-contract";
import type { MagicActionRunLog } from "./magic-action-runs";
import type { ChatStore } from "./chat-store";
import { saveMagicActionToHistory } from "./magic-action-history";
import { OS_REQUEST_CHANNELS } from "../shared/os-request-contract";
import { SETTINGS_CHANNELS, type EmbeddingChangeRequest, type JsonValue, type McpServerInput, type ProviderAuthKind, type ProviderServerInput, type SettingsBridge } from "../shared/settings-contract";
import { ACCOUNT_CHANNELS, isAccountSignInOptions, isMarketingConsentSource, isPaidPlanId } from "../shared/account-contract";
import { isPickPathKind, ONBOARDING_CHANNELS } from "../shared/onboarding-contract";
import { isRevealLightFrame, type RevealLightFrame } from "../shared/reveal-light";
import { isServiceRunRequest, SERVICES_CHANNELS } from "../shared/services-contract";
import { t } from "../shared/i18n/core";
import { INDEX_ACTIVITY_CHANNELS } from "../shared/index-activity-contract";
import { INDEX_PROBLEM_CHANNELS } from "../shared/index-problem-contract";
import { AUTOMATION_CHANNELS, type AutomationDraft, type AutomationEventType, type AutomationRemoval } from "../shared/automation-contract";
import { DEMO_CHANNELS, type DemoBridge } from "../shared/demo-contract";
import { LTR_CHANNELS } from "../shared/ltr-contract";
import { APP_UPDATE_CHANNELS } from "../shared/update-contract";
import { TOOL_VERSIONS_CHANNELS } from "../shared/tool-versions-contract";
import { ANALYTICS_CHANNELS } from "../shared/analytics-contract";
import type { AppUpdaterService } from "./app-updater";
import type { ToolVersionsService } from "./tool-versions";
import type { ActionService } from "./action-service";
import type { ConversionService } from "./conversion-service";
import { CONVERSION_CHANNELS, isConversionRequest } from "../shared/conversion-contract";
import {
	DEFAULT_FILE_MANAGER_CHANNELS,
	isDefaultFileManagerApplyRequest,
	type DefaultFileManagerApplyRequest,
	type DefaultFileManagerStatus,
} from "../shared/default-file-manager-contract";
import { VOICE_CHANNELS, isVoiceClip } from "../shared/voice-contract";
import type { VoiceService } from "./voice-service";
import type { Analytics } from "./analytics-core";
import type { IndexActivityService } from "./index-activity";
import type { IndexProblemService } from "./index-problem-service";
import type { AutomationService } from "./automation-service";
import type { LtrService } from "./ltr-service";
import { MODEL_DOWNLOAD_CHANNELS } from "../shared/model-download-contract";
import type { ModelDownloadService } from "./model-download";
import { dragOutPaths } from "./drag-out";
import type { AccountService } from "./account-service";
import type { FirstRunService } from "./first-run-service";
import type { OsRequestService } from "./os-request-service";
import type { ServicesService } from "./services-service";
import type { ErrorFixService } from "./error-fix-service";
import type { AppCustomizerService } from "./app-customizer-service";
import type { MagicActionService } from "./magic-action-service";
import type { DocumentEditService } from "./document-edit-service";
import { isVersionDiffSummaryRequest, type VersionDiffSummaryService } from "./version-diff-summary";
import { openDocumentForEditor, saveDocumentText } from "./document-editor-io";
import { saveEditedImage } from "./image-editor-io";
import type { PdfEditorIo } from "./pdf-editor-io";
import { decodeImageForPdf, MAIN_DECODED_IMAGE_EXTENSIONS } from "./pdf-image-decode";
import { createPdfAssetBridge, type PdfAssetBridge } from "./pdf-asset-bridge";
import { createImageAssetBridge, type ImageAssetBridge } from "./image-asset-bridge";
import { wrapBrowserWindow, type OfficeEditorHost } from "./office-editor-host";
import { isDocumentEditRequest, type DocumentEditEvent } from "../preview/shared/annotation";
import {
	DOCUMENT_EDITOR_CHANNELS,
	isDocumentEditorAiCapture,
	isDocumentEditorSaveRequest,
	isImageEditorSaveRequest,
	isImagePickSavePathRequest,
	isOfficeHostBounds,
	isOfficeOpenRequest,
	officeEditorKind,
	isPdfApplyRequest,
	isPdfExtractRequest,
	isPdfFormSaveRequest,
	isPdfSplitRequest,
	type ImageAssetRequest,
	type ImageAssetResult,
	type ImageChangedEvent,
	type ImagePickSavePathRequest,
	type OfficeChangedEvent,
	type PdfAssetRequest,
	type PdfAssetResult,
} from "../shared/document-editor-contract";

/**
 * The row drag-out: the renderer has already cancelled its own drag
 * (`preventDefault`), so the main process starts the OS file drag here. The
 * image under the cursor is the first row's OS icon, with a transparent tile as
 * the fallback — `startDrag` refuses an empty image.
 */
async function startNativeDrag(webContents: WebContents, paths: readonly string[]): Promise<void> {
	let icon = nativeImage.createEmpty();
	try {
		icon = await app.getFileIcon(paths[0] as string);
	} catch (error) {
		console.error("drag-out icon failed", error);
	}
	if (icon.isEmpty()) icon = nativeImage.createFromBitmap(Buffer.alloc(4), { width: 1, height: 1 });
	if (webContents.isDestroyed()) return;
	// Electron's type requires `file`; `files` overrides it at runtime for multi-select.
	webContents.startDrag({ file: paths[0] as string, files: [...paths], icon });
}

/** One `send` channel: a Finder row drag-out the OS will carry as real files. */
export function registerDragOutIpcHandlers(): void {
	ipcMain.on(FS_CHANNELS.startDrag, (event, paths: unknown) => {
		const valid = dragOutPaths(paths);
		if (valid === null) return;
		void startNativeDrag(event.sender, valid);
	});
}

/** Concise sLLM summary for version history diffs (reuses the query-decomposition sLLM). */
export function registerVersionDiffSummaryIpcHandlers(service: VersionDiffSummaryService): void {
	ipcMain.handle(FS_CHANNELS.summarizeVersionDiff, (_event, request: unknown) => {
		if (!isVersionDiffSummaryRequest(request)) return { summary: null };
		return service.summarize(request);
	});
}

/** Renderer analytics events: one-way, and untrusted — the analytics service validates every one against the contract. */
export function registerAnalyticsIpcHandlers(analytics: Analytics): void {
	ipcMain.on(ANALYTICS_CHANNELS.track, (_event, name: unknown, properties: unknown) => analytics.ingest(name, properties));
}

/** Inspector file actions: probe once, run one request, or pop the share sheet. */
export function registerActionsIpcHandlers(service: ActionService): void {
	ipcMain.handle(ACTIONS_CHANNELS.capabilities, () => service.capabilities());
	ipcMain.handle(ACTIONS_CHANNELS.run, (event, paths: unknown, request: unknown) => {
		if (!isActionPaths(paths)) throw new Error(t("main.ipc.invalidPaths"));
		if (!isActionRequest(request)) throw new Error(t("main.ipc.unknownAction"));
		return service.run(paths, request, BrowserWindow.fromWebContents(event.sender));
	});
	ipcMain.handle(ACTIONS_CHANNELS.openWithApplications, (_event, path: unknown) => {
		if (typeof path !== "string" || path.length === 0) throw new Error(t("main.ipc.invalidPaths"));
		return service.openWithApplications(path);
	});
	ipcMain.handle(ACTIONS_CHANNELS.share, (event, paths: unknown, anchor: unknown) => {
		if (!isActionPaths(paths)) throw new Error(t("main.ipc.invalidPaths"));
		if (!isActionAnchor(anchor)) throw new Error(t("main.ipc.invalidAnchor"));
		return service.share(paths, anchor, BrowserWindow.fromWebContents(event.sender));
	});
	ipcMain.handle(ACTIONS_CHANNELS.cancel, (_event, id: unknown) => {
		if (typeof id !== "string" || id.length === 0) throw new Error(t("main.ipc.unknownAction"));
		return service.cancel(id);
	});
}

/** Dictation: transcribe one recorded clip, the readiness check (sign-in, microphone permission) before recording, and the OS microphone settings. */
export function registerVoiceIpcHandlers(service: VoiceService): void {
	ipcMain.handle(VOICE_CHANNELS.transcribe, (_event, clip: unknown) => {
		if (!isVoiceClip(clip)) throw new Error(t("main.ipc.invalidVoiceRequest"));
		return service.transcribe(clip);
	});
	ipcMain.handle(VOICE_CHANNELS.prepare, () => service.prepare());
	ipcMain.handle(VOICE_CHANNELS.openMicrophoneSettings, () => service.openMicrophoneSettings());
}

/** Convert-on-rename: ask what a rename means, run the conversion into the new name, or stop one. */
export function registerConversionIpcHandlers(service: ConversionService): void {
	ipcMain.handle(CONVERSION_CHANNELS.plan, (_event, oldName: unknown, newName: unknown) => {
		if (typeof oldName !== "string" || typeof newName !== "string") throw new Error(t("main.ipc.invalidConversionRequest"));
		return service.plan(oldName, newName);
	});
	ipcMain.handle(CONVERSION_CHANNELS.run, (_event, request: unknown) => {
		if (!isConversionRequest(request)) throw new Error(t("main.ipc.invalidConversionRequest"));
		return service.run(request);
	});
	ipcMain.handle(CONVERSION_CHANNELS.cancel, (_event, id: unknown) => {
		if (typeof id !== "string") throw new Error(t("main.ipc.invalidConversionRequest"));
		return service.cancel(id);
	});
}

/** The OS Services submenu: list what the system offers for a selection, and perform one. */
export function registerServicesIpcHandlers(service: ServicesService): void {
	ipcMain.handle(SERVICES_CHANNELS.list, (_event, paths: unknown) => {
		if (!isActionPaths(paths)) throw new Error(t("main.ipc.invalidPaths"));
		return service.list(paths);
	});
	ipcMain.handle(SERVICES_CHANNELS.run, (_event, id: unknown, paths: unknown) => {
		if (typeof id !== "string" || !isServiceRunRequest(id, paths)) throw new Error(t("main.ipc.invalidServiceRequest"));
		return service.run(id, paths);
	});
}

export interface InteractionIpcDeps {
	readonly hub: InteractionHub;
	getMode(): Promise<ApprovalMode>;
	setMode(mode: ApprovalMode): Promise<ApprovalMode>;
}

export function registerInteractionIpcHandlers(deps: InteractionIpcDeps): void {
	ipcMain.handle(INTERACTION_CHANNELS.getMode, () => deps.getMode());
	ipcMain.handle(INTERACTION_CHANNELS.setMode, (_event, mode: unknown) => {
		if (!isApprovalMode(mode)) throw new TypeError("interaction:setMode expects readonly or full");
		return deps.setMode(mode);
	});
	ipcMain.handle(INTERACTION_CHANNELS.pending, () => deps.hub.pending());
	// The hub checks the answer against the request it names; an id or shape it does not know is just refused.
	ipcMain.handle(INTERACTION_CHANNELS.answer, (_event, id: unknown, answer: unknown) =>
		typeof id === "string" ? deps.hub.answer(id, answer) : false,
	);
}

/** Settings → Apps → Send mail with Gmail: the Google login, its status, and its removal. No argument is read from the page. */
export function registerGmailIpcHandlers(service: GmailConnectService): void {
	ipcMain.handle(GMAIL_CHANNELS.status, () => service.status());
	ipcMain.handle(GMAIL_CHANNELS.connect, () => service.connect());
	ipcMain.handle(GMAIL_CHANNELS.cancel, () => service.cancel());
	ipcMain.handle(GMAIL_CHANNELS.disconnect, () => service.disconnect());
}

export function registerErrorFixIpcHandlers(service: ErrorFixService): void {
	ipcMain.handle(ERROR_FIX_CHANNELS.start, (_event, runId: unknown, request: unknown) => {
		if (typeof runId !== "string" || !isErrorFixRequest(request)) throw new TypeError("errorFix:start expects a run id and a request with a message and a surface");
		return service.start(runId, request);
	});
	ipcMain.handle(ERROR_FIX_CHANNELS.cancel, (_event, runId: unknown) => (typeof runId === "string" ? service.cancel(runId) : undefined));
}

export function registerAppCustomizerIpcHandlers(service: AppCustomizerService): void {
	ipcMain.handle(APP_CUSTOMIZER_CHANNELS.send, (_event, runId: unknown, request: unknown) => {
		if (typeof runId !== "string" || !isAppCustomizerRequest(request)) {
			throw new TypeError("appCustomizer:send expects a run id and { sessionId, message }");
		}
		return service.send(runId, request);
	});
	ipcMain.handle(APP_CUSTOMIZER_CHANNELS.cancel, (_event, runId: unknown) =>
		typeof runId === "string" ? service.cancel(runId) : undefined,
	);
	ipcMain.handle(APP_CUSTOMIZER_CHANNELS.reset, (_event, sessionId: unknown) =>
		typeof sessionId === "string" ? service.reset(sessionId) : undefined,
	);
	ipcMain.handle(APP_CUSTOMIZER_CHANNELS.answer, (_event, promptId: unknown, answer: unknown) => {
		if (typeof promptId !== "string" || !isAppCustomizerPromptAnswer(answer)) {
			throw new TypeError("appCustomizer:answer expects a prompt id and an answer");
		}
		service.answerPrompt(promptId, answer);
	});
}

export function registerMagicActionIpcHandlers(service: MagicActionService, chatStore: ChatStore, runLog?: MagicActionRunLog): void {
	ipcMain.handle(MAGIC_ACTION_CHANNELS.history, (_event, actionId: unknown) => (typeof actionId === "string" && runLog !== undefined ? runLog.history(actionId) : []));
	ipcMain.handle(MAGIC_ACTION_CHANNELS.saveToHistory, (_event, request: unknown) => {
		if (!isMagicActionSaveRequest(request)) throw new TypeError("magicAction:saveToHistory expects { actionLabel, paths, output }");
		return saveMagicActionToHistory(chatStore, request);
	});
	ipcMain.handle(MAGIC_ACTION_CHANNELS.start, (_event, runId: unknown, request: unknown) => {
		if (typeof runId !== "string" || !isMagicActionRunRequest(request)) {
			throw new TypeError("magicAction:start expects a run id and { actionId, paths }");
		}
		return service.start(runId, request);
	});
	ipcMain.handle(MAGIC_ACTION_CHANNELS.cancel, (_event, runId: unknown) =>
		typeof runId === "string" ? service.cancel(runId) : undefined,
	);
	ipcMain.handle(MAGIC_ACTION_CHANNELS.verify, (_event, request: unknown) => {
		if (!isMagicActionVerifyRequest(request)) {
			throw new TypeError("magicAction:verify expects { action }");
		}
		return service.verify(request);
	});
}

export function registerSearchIpcHandlers(service: SearchBridge): void {
	ipcMain.handle(SEARCH_CHANNELS.start, (_event, searchId: string, chatId: string, query: string, attachments, viewingFolder: unknown, routeOverride: unknown) =>
		service.start(
			searchId,
			chatId,
			query,
			attachments,
			typeof viewingFolder === "string" ? viewingFolder : undefined,
			isSearchRouteOverride(routeOverride) ? routeOverride : undefined,
		),
	);
	ipcMain.handle(SEARCH_CHANNELS.steer, (_event, searchId: unknown, text: unknown) =>
		typeof searchId === "string" && typeof text === "string" ? service.steer(searchId, text) : false,
	);
	ipcMain.handle(SEARCH_CHANNELS.classifyFollowUp, (_event, searchId: unknown, text: unknown) =>
		typeof searchId === "string" && typeof text === "string" ? (service.classifyFollowUp?.(searchId, text) ?? "next") : "next",
	);
	ipcMain.handle(SEARCH_CHANNELS.cancel, (_event, searchId: string) => service.cancel(searchId));
	ipcMain.handle(SEARCH_CHANNELS.pasteImage, (_event, mimeType: unknown, base64: unknown) =>
		typeof mimeType === "string" && typeof base64 === "string" ? service.pasteImage(mimeType, base64) : null,
	);
	ipcMain.handle(SEARCH_CHANNELS.historyList, () => service.historyList());
	ipcMain.handle(SEARCH_CHANNELS.historyGet, (_event, chatId: string) => service.historyGet(chatId));
	ipcMain.handle(SEARCH_CHANNELS.historySearch, (_event, query: string) => service.historySearch(query));
	ipcMain.handle(SEARCH_CHANNELS.historyClear, () => service.historyClear());
}

interface ConfigUpdatePayload {
	readonly path: readonly string[];
	readonly value?: unknown;
	readonly remove?: true;
}

/** A config:patch item is a set (`value` present) or a removal (`remove: true`). */
function isConfigUpdatePayload(value: unknown): value is ConfigUpdatePayload {
	if (value === null || typeof value !== "object" || !("path" in value)) return false;
	const path = value.path;
	if (!Array.isArray(path) || path.some((segment) => typeof segment !== "string")) return false;
	if ("remove" in value) return value.remove === true;
	return "value" in value;
}

function requireNonEmptyString(value: unknown, label: string): string {
	if (typeof value !== "string" || value.length === 0) throw new TypeError(`${label} must be a non-empty string`);
	return value;
}

function requireProviderAuthKind(value: unknown): ProviderAuthKind {
	if (value !== "api_key" && value !== "oauth") throw new TypeError("authType must be 'api_key' or 'oauth'");
	return value;
}

/** Validate a local/custom server payload the renderer sends to discover/upsert. */
function requireProviderServerInput(value: unknown): ProviderServerInput {
	if (value === null || typeof value !== "object") throw new TypeError("provider server input must be an object");
	const input = value as Record<string, unknown>;
	if (input.kind !== "local" && input.kind !== "custom") throw new TypeError("provider kind must be 'local' or 'custom'");
	const label = requireNonEmptyString(input.label, "provider label");
	const baseUrl = requireNonEmptyString(input.baseUrl, "provider baseUrl");
	if (input.id !== undefined && typeof input.id !== "string") throw new TypeError("provider id must be a string");
	if (input.apiKey !== undefined && typeof input.apiKey !== "string") throw new TypeError("provider apiKey must be a string");
	return {
		kind: input.kind,
		label,
		baseUrl,
		...(typeof input.id === "string" ? { id: input.id } : {}),
		...(typeof input.apiKey === "string" ? { apiKey: input.apiKey } : {}),
	};
}

/** Validate the shape of an embedding change request. */
function requireEmbeddingChangeRequest(value: unknown): EmbeddingChangeRequest {
	if (value === null || typeof value !== "object") throw new TypeError("embedding request must be an object");
	const request = value as Record<string, unknown>;
	requireNonEmptyString(request.profileId, "embedding profileId");
	return value as EmbeddingChangeRequest;
}

/** Validate the shape of an MCP server payload; the entry itself is validated by the service. */
function requireMcpServerInput(value: unknown): McpServerInput {
	if (value === null || typeof value !== "object") throw new TypeError("MCP server input must be an object");
	const input = value as Record<string, unknown>;
	const name = requireNonEmptyString(input.name, "MCP server name");
	if (input.config === null || typeof input.config !== "object" || Array.isArray(input.config)) throw new TypeError("MCP server config must be an object");
	if (input.replaces !== undefined && typeof input.replaces !== "string") throw new TypeError("MCP server replaces must be a string");
	return { name, config: input.config as McpServerInput["config"], ...(typeof input.replaces === "string" ? { replaces: input.replaces } : {}) };
}

export function registerSettingsIpcHandlers(service: SettingsBridge): void {
	ipcMain.handle(SETTINGS_CHANNELS.get, () => service.get());
	ipcMain.handle(SETTINGS_CHANNELS.set, (_event, patch) => service.set(patch));
	ipcMain.handle(SETTINGS_CHANNELS.clearHistory, () => service.clearHistory());
	ipcMain.handle(SETTINGS_CHANNELS.permGet, (_event, path: string) => service.permGet(path));
	ipcMain.handle(SETTINGS_CHANNELS.permSet, (_event, path: string, value, cascade) => service.permSet(path, value, cascade));
	ipcMain.handle(SETTINGS_CHANNELS.permClear, (_event, path: string) => service.permClear(path));
	ipcMain.handle(SETTINGS_CHANNELS.permExplicitUnder, (_event, path: string) => service.permExplicitUnder(path));
	ipcMain.handle(SETTINGS_CHANNELS.sourcesList, () => service.sourcesList());
	ipcMain.handle(SETTINGS_CHANNELS.sourcesSetEnabled, (_event, id: string, enabled: boolean) => service.sourcesSetEnabled(id, enabled));
	ipcMain.handle(SETTINGS_CHANNELS.sourcesSetDescription, (_event, id: string, description: string) =>
		service.sourcesSetDescription(id, description),
	);
	ipcMain.handle(SETTINGS_CHANNELS.modelsResolve, () => service.modelsResolve());
	ipcMain.handle(SETTINGS_CHANNELS.configGet, () => service.configGet());
	ipcMain.handle(SETTINGS_CHANNELS.configSet, (_event, path: unknown, value: unknown) => {
		if (!Array.isArray(path) || path.some((segment) => typeof segment !== "string")) {
			throw new TypeError("config:set expects a path array of strings");
		}
		return service.configSet(path, value as JsonValue);
	});
	ipcMain.handle(SETTINGS_CHANNELS.configRemove, (_event, path: unknown) => {
		if (!Array.isArray(path) || path.some((segment) => typeof segment !== "string")) {
			throw new TypeError("config:remove expects a path array of strings");
		}
		return service.configRemove(path);
	});
	ipcMain.handle(SETTINGS_CHANNELS.configPatch, (_event, updates: unknown) => {
		if (!Array.isArray(updates) || !updates.every(isConfigUpdatePayload)) {
			throw new TypeError("config:patch expects an array of { path, value } updates");
		}
		// The config service re-validates each value as JSON before writing.
		return service.configPatch(
			updates.map((update) =>
				"remove" in update && update.remove === true
					? { path: update.path, remove: true as const }
					: { path: update.path, value: update.value as JsonValue },
			),
		);
	});
	ipcMain.handle(SETTINGS_CHANNELS.configRename, (_event, from: unknown, to: unknown) => {
		if (!Array.isArray(from) || from.some((segment) => typeof segment !== "string")) {
			throw new TypeError("config:rename expects a `from` string path array");
		}
		if (!Array.isArray(to) || to.some((segment) => typeof segment !== "string")) {
			throw new TypeError("config:rename expects a `to` string path array");
		}
		return service.configRename(from as readonly string[], to as readonly string[]);
	});
	ipcMain.handle(SETTINGS_CHANNELS.modelsCatalog, () => service.modelsCatalog());
	ipcMain.handle(SETTINGS_CHANNELS.configRefresh, (_event, methods: unknown) => {
		if (methods === undefined) return service.configRefresh();
		if (!Array.isArray(methods) || methods.some((method) => typeof method !== "string")) {
			throw new TypeError("config:refresh expects an array of method names");
		}
		return service.configRefresh(methods as readonly string[]);
	});
	ipcMain.handle(SETTINGS_CHANNELS.credentialsList, (_event, envNames: unknown) => {
		if (envNames === undefined) return service.credentialsList();
		if (!Array.isArray(envNames) || envNames.some((name) => typeof name !== "string")) {
			throw new TypeError("credentials:list expects an array of env var names");
		}
		return service.credentialsList(envNames as readonly string[]);
	});
	ipcMain.handle(SETTINGS_CHANNELS.credentialsSet, (_event, envName: unknown, secret: unknown) => {
		if (typeof envName !== "string" || typeof secret !== "string") {
			throw new TypeError("credentials:set expects an env var name and a secret string");
		}
		return service.credentialsSet(envName, secret);
	});
	ipcMain.handle(SETTINGS_CHANNELS.credentialsRemove, (_event, envName: unknown) => {
		if (typeof envName !== "string") throw new TypeError("credentials:remove expects an env var name");
		return service.credentialsRemove(envName);
	});
	ipcMain.handle(SETTINGS_CHANNELS.providersList, () => service.providersList());
	ipcMain.handle(SETTINGS_CHANNELS.providerLoginStart, (_event, providerId: unknown, authType: unknown) =>
		service.providerLoginStart(requireNonEmptyString(providerId, "providerId"), requireProviderAuthKind(authType)),
	);
	ipcMain.handle(SETTINGS_CHANNELS.providerLoginRespond, (_event, sessionId: unknown, value: unknown) => {
		if (typeof value !== "string") throw new TypeError("provider:loginRespond expects a string value");
		return service.providerLoginRespond(requireNonEmptyString(sessionId, "sessionId"), value);
	});
	ipcMain.handle(SETTINGS_CHANNELS.providerLoginCancel, (_event, sessionId: unknown) =>
		service.providerLoginCancel(requireNonEmptyString(sessionId, "sessionId")),
	);
	ipcMain.handle(SETTINGS_CHANNELS.providerLogout, (_event, providerId: unknown) =>
		service.providerLogout(requireNonEmptyString(providerId, "providerId")),
	);
	ipcMain.handle(SETTINGS_CHANNELS.providersDiscover, (_event, input: unknown) => service.providersDiscover(requireProviderServerInput(input)));
	ipcMain.handle(SETTINGS_CHANNELS.providersUpsert, (_event, input: unknown) => service.providersUpsert(requireProviderServerInput(input)));
	ipcMain.handle(SETTINGS_CHANNELS.providersRemove, (_event, id: unknown) => service.providersRemove(requireNonEmptyString(id, "provider id")));
	ipcMain.handle(SETTINGS_CHANNELS.providersTest, (_event, id: unknown) => service.providersTest(requireNonEmptyString(id, "provider id")));
	ipcMain.handle(SETTINGS_CHANNELS.providersDetectDecision, (_event, id: unknown) => service.providersDetectDecision(requireNonEmptyString(id, "provider id")));
	ipcMain.handle(SETTINGS_CHANNELS.sourcesSync, (_event, id: unknown) => service.sourcesSync(requireNonEmptyString(id, "datasource id")));
	ipcMain.handle(SETTINGS_CHANNELS.refreshScheduleGet, () => service.refreshScheduleGet());
	ipcMain.handle(SETTINGS_CHANNELS.refreshScheduleApply, () => service.refreshScheduleApply());
	ipcMain.handle(SETTINGS_CHANNELS.embeddingGet, () => service.embeddingGet());
	ipcMain.handle(SETTINGS_CHANNELS.embeddingPlan, (_event, request: unknown) =>
		service.embeddingPlan(requireEmbeddingChangeRequest(request)),
	);
	ipcMain.handle(SETTINGS_CHANNELS.embeddingApply, (_event, request: unknown) =>
		service.embeddingApply(requireEmbeddingChangeRequest(request)),
	);
	ipcMain.handle(SETTINGS_CHANNELS.mcpGet, () => service.mcpGet());
	ipcMain.handle(SETTINGS_CHANNELS.mcpUpsert, (_event, input: unknown) => service.mcpUpsert(requireMcpServerInput(input)));
	ipcMain.handle(SETTINGS_CHANNELS.mcpRemove, (_event, name: unknown) => service.mcpRemove(requireNonEmptyString(name, "MCP server name")));
	ipcMain.handle(SETTINGS_CHANNELS.mcpConnectInfo, () => service.mcpConnectInfo());
	ipcMain.handle(SETTINGS_CHANNELS.chatProbe, (_event, type: unknown) => service.chatProbe(String(type)));
	ipcMain.handle(SETTINGS_CHANNELS.chatList, (_event, type: unknown) => service.chatList(String(type)));
}

/** AutoRAG account: every renderer-supplied sign-in, plan and promo payload is validated here. */
export function registerAccountIpcHandlers(service: AccountService): void {
	ipcMain.handle(ACCOUNT_CHANNELS.status, () => service.status());
	ipcMain.handle(ACCOUNT_CHANNELS.refresh, () => service.refresh());
	ipcMain.handle(ACCOUNT_CHANNELS.signIn, (_event, options: unknown) => {
		if (options !== undefined && !isAccountSignInOptions(options)) throw new TypeError("account:signIn expects \"google\" or \"github\"");
		return service.signIn(options);
	});
	ipcMain.handle(ACCOUNT_CHANNELS.sendEmailOtp, (_event, email: unknown) => {
		if (typeof email !== "string" || email.trim().length === 0) throw new TypeError("account:sendEmailOtp expects a non-empty email string");
		return service.sendEmailOtp(email);
	});
	ipcMain.handle(ACCOUNT_CHANNELS.verifyEmailOtp, (_event, email: unknown, code: unknown) => {
		if (typeof email !== "string" || email.trim().length === 0) throw new TypeError("account:verifyEmailOtp expects a non-empty email string");
		if (typeof code !== "string" || !/^\d{6}$/u.test(code.trim())) throw new TypeError("account:verifyEmailOtp expects a 6-digit code");
		return service.verifyEmailOtp(email, code);
	});
	ipcMain.handle(ACCOUNT_CHANNELS.marketingConsent, () => service.marketingConsent());
	ipcMain.handle(ACCOUNT_CHANNELS.setMarketingConsent, (_event, subscribed: unknown, source: unknown) => {
		if (typeof subscribed !== "boolean") throw new TypeError("account:setMarketingConsent expects subscribed as a boolean");
		if (!isMarketingConsentSource(source)) throw new TypeError("account:setMarketingConsent expects \"app-signup\" or \"app-settings\"");
		return service.setMarketingConsent(subscribed, source);
	});
	ipcMain.handle(ACCOUNT_CHANNELS.cancelSignIn, () => service.cancelSignIn());
	ipcMain.handle(ACCOUNT_CHANNELS.signOut, () => service.signOut());
	ipcMain.handle(ACCOUNT_CHANNELS.checkout, (_event, plan: unknown, promoCode: unknown) => {
		if (!isPaidPlanId(plan)) throw new TypeError("account:checkout expects \"air\", \"pro\" or \"max\"");
		if (promoCode !== undefined && typeof promoCode !== "string") throw new TypeError("account:checkout expects the promo code as a string");
		return service.checkout(plan, promoCode);
	});
	ipcMain.handle(ACCOUNT_CHANNELS.useManagedModel, () => service.useManagedModel());
}

/** The first run: load, permissions, folders, start/status/complete. The service validates its own state. */
export function registerOnboardingIpcHandlers(service: FirstRunService, setRevealBackdrop?: (frame: RevealLightFrame | null) => void): void {
	ipcMain.handle(ONBOARDING_CHANNELS.load, () => service.load());
	ipcMain.handle(ONBOARDING_CHANNELS.permissions, () => service.permissions());
	ipcMain.handle(ONBOARDING_CHANNELS.openFullDiskAccess, () => service.openFullDiskAccess());
	ipcMain.handle(ONBOARDING_CHANNELS.folders, () => service.folders());
	ipcMain.handle(ONBOARDING_CHANNELS.pickFolders, () => service.pickFolders());
	ipcMain.handle(ONBOARDING_CHANNELS.start, (_event, folders: unknown) => {
		if (folders !== undefined && (!Array.isArray(folders) || !folders.every((path) => typeof path === "string"))) {
			throw new TypeError("onboarding:start expects an array of folder paths");
		}
		return service.start(folders as readonly string[] | undefined);
	});
	ipcMain.handle(ONBOARDING_CHANNELS.pickPaths, (_event, kind: unknown) => {
		if (!isPickPathKind(kind)) throw new TypeError("onboarding:pickPaths expects \"folder\", \"file\" or \"any\"");
		return service.pickPaths(kind);
	});
	ipcMain.handle(ONBOARDING_CHANNELS.status, () => service.status());
	ipcMain.on(ONBOARDING_CHANNELS.revealBackdrop, (_event, frame: unknown) => {
		if (frame === null || isRevealLightFrame(frame)) setRevealBackdrop?.(frame);
	});
	ipcMain.handle(ONBOARDING_CHANNELS.complete, () => service.complete());
}

/** The renderer drains requests that came from the OS file menu. */
export function registerOsRequestIpcHandlers(service: OsRequestService): void {
	ipcMain.handle(OS_REQUEST_CHANNELS.take, () => service.take());
}

/** Default file manager registration (macOS NSFileViewer/public.folder; Windows HKCU + Explorer watcher). */
export function registerDefaultFileManagerIpcHandlers(service: {
	status(): Promise<DefaultFileManagerStatus>;
	apply(request: DefaultFileManagerApplyRequest): Promise<DefaultFileManagerStatus>;
}): void {
	ipcMain.handle(DEFAULT_FILE_MANAGER_CHANNELS.status, () => service.status());
	ipcMain.handle(DEFAULT_FILE_MANAGER_CHANNELS.apply, (_event, request: unknown) => {
		if (!isDefaultFileManagerApplyRequest(request)) throw new TypeError("defaultFileManager:apply expects { enabled: boolean, interceptReveal?: boolean }");
		return service.apply(request);
	});
}

/** The renderer's one read of what is indexing right now; changes are pushed by the main process. */
export function registerIndexActivityIpcHandlers(service: IndexActivityService): void {
	ipcMain.handle(INDEX_ACTIVITY_CHANNELS.get, () => service.snapshot());
}

/** What is still wrong with the index (sidebar block, banner, Settings card); changes are pushed by the main process. */
export function registerIndexProblemIpcHandlers(service: IndexProblemService): void {
	ipcMain.handle(INDEX_PROBLEM_CHANNELS.get, () => service.get());
	ipcMain.handle(INDEX_PROBLEM_CHANNELS.retry, () => service.retry());
	ipcMain.handle(INDEX_PROBLEM_CHANNELS.dismiss, () => service.dismiss());
}

/** Validate a restore payload: the entry itself is checked by the service, the index here. */
function requireAutomationRemoval(value: unknown): AutomationRemoval {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError("automation removal must be an object");
	const removal = value as Record<string, unknown>;
	if (removal.entry === null || typeof removal.entry !== "object" || Array.isArray(removal.entry)) throw new TypeError("automation removal entry must be an object");
	if (typeof removal.index !== "number" || !Number.isInteger(removal.index) || removal.index < 0) throw new TypeError("automation removal index must be a non-negative integer");
	return { entry: removal.entry as Readonly<Record<string, unknown>>, index: removal.index };
}

const AUTOMATION_EVENTS: readonly AutomationEventType[] = ["create", "update", "delete"];

function requireStrings(value: unknown, label: string): string[] {
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new TypeError(`${label} must be an array of strings`);
	return value as string[];
}

/** Validate a new rule from the 새 자동화 card: folders, events, globs, and exactly one of an agent or a command. */
function requireAutomationDraft(value: unknown): AutomationDraft {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError("automation draft must be an object");
	const draft = value as Record<string, unknown>;
	const paths = requireStrings(draft.paths, "automation paths");
	if (paths.length === 0 || paths.some((path) => path.trim().length === 0)) throw new TypeError("automation paths must name at least one folder");
	const events = requireStrings(draft.events, "automation events");
	if (events.length === 0 || events.some((event) => !AUTOMATION_EVENTS.includes(event as AutomationEventType))) throw new TypeError("automation events must be create, update or delete");
	const include = requireStrings(draft.include, "automation include");
	if (draft.agent !== undefined) {
		const agent = draft.agent as Record<string, unknown> | null;
		if (agent === null || typeof agent !== "object") throw new TypeError("automation agent must be an object");
		return {
			paths,
			events: events as AutomationEventType[],
			include,
			agent: { profile: requireNonEmptyString(agent.profile, "automation agent profile"), task: requireNonEmptyString(agent.task, "automation agent task") },
		};
	}
	const run = requireStrings(draft.run, "automation run");
	if (run.length === 0) throw new TypeError("automation needs an agent or a command");
	return { paths, events: events as AutomationEventType[], include, run };
}

/** File automations: read the rules, delete one, undo that, and start or stop the daemon; changes are pushed by the main process. */
export function registerAutomationIpcHandlers(service: AutomationService): void {
	ipcMain.handle(AUTOMATION_CHANNELS.get, () => service.snapshot());
	ipcMain.handle(AUTOMATION_CHANNELS.remove, (_event, id: unknown) => service.remove(requireNonEmptyString(id, "automation id")));
	ipcMain.handle(AUTOMATION_CHANNELS.restore, (_event, removal: unknown) => service.restore(requireAutomationRemoval(removal)));
	ipcMain.handle(AUTOMATION_CHANNELS.create, (_event, draft: unknown) => service.create(requireAutomationDraft(draft)));
	ipcMain.handle(AUTOMATION_CHANNELS.update, (_event, id: unknown, draft: unknown) => service.update(requireNonEmptyString(id, "automation id"), requireAutomationDraft(draft)));
	ipcMain.handle(AUTOMATION_CHANNELS.history, (_event, id: unknown) => service.history(requireNonEmptyString(id, "automation id")));
	ipcMain.handle(AUTOMATION_CHANNELS.setDaemon, (_event, enabled: unknown) => {
		if (typeof enabled !== "boolean") throw new TypeError("automation daemon enabled must be a boolean");
		return service.setDaemon(enabled);
	});
	ipcMain.handle(AUTOMATION_CHANNELS.setEnabled, (_event, id: unknown, enabled: unknown) => {
		if (typeof enabled !== "boolean") throw new TypeError("automation enabled must be a boolean");
		return service.setEnabled(requireNonEmptyString(id, "automation id"), enabled);
	});
}

/** The tutorials' practice material: the sample photo, the automation daemon and the example Magic Action. */
export function registerDemoIpcHandlers(service: DemoBridge): void {
	ipcMain.handle(DEMO_CHANNELS.preparePhoto, () => service.preparePhoto());
	ipcMain.handle(DEMO_CHANNELS.ensureDaemon, () => service.ensureDaemon());
	ipcMain.handle(DEMO_CHANNELS.prepareSample, () => service.prepareSample());
}

/** Learning to rank: read the log's state and the models, fit one now, delete one; a training run is pushed by the main process. */
export function registerLtrIpcHandlers(service: LtrService): void {
	// The renderer's extra arguments are dropped, never forwarded: nothing the page sends reaches a command line but a validated model id.
	ipcMain.handle(LTR_CHANNELS.get, () => service.get());
	ipcMain.handle(LTR_CHANNELS.train, () => service.train());
	ipcMain.handle(LTR_CHANNELS.deleteModel, (_event, id: unknown) => service.deleteModel(requireNonEmptyString(id, "model id")));
}

/** The on-device embedding model's download: a status read, start and cancel; progress is pushed by the main process. */
export function registerModelDownloadIpcHandlers(service: ModelDownloadService): void {
	ipcMain.handle(MODEL_DOWNLOAD_CHANNELS.get, () => service.status());
	ipcMain.handle(MODEL_DOWNLOAD_CHANNELS.start, () => service.start());
	ipcMain.handle(MODEL_DOWNLOAD_CHANNELS.cancel, () => service.cancel());
}

/** Self-update: one snapshot read and three user actions; state changes are pushed by the main process. */
export function registerAppUpdateIpcHandlers(service: AppUpdaterService): void {
	ipcMain.handle(APP_UPDATE_CHANNELS.get, () => service.snapshot());
	ipcMain.handle(APP_UPDATE_CHANNELS.check, () => service.check());
	ipcMain.handle(APP_UPDATE_CHANNELS.download, () => service.download());
	ipcMain.handle(APP_UPDATE_CHANNELS.install, () => service.install());
}

/** Resolved versions of the app, librarian, bundled tools, and embedding daemon. */
export function registerToolVersionsIpcHandlers(service: ToolVersionsService): void {
	ipcMain.handle(TOOL_VERSIONS_CHANNELS.get, () => service.get());
	ipcMain.handle(TOOL_VERSIONS_CHANNELS.restartDaemon, () => service.restartDaemon());
}

/** The widest screenshot of an editor tab handed to the AI document-edit model. */
const EDITOR_SCREENSHOT_WIDTH = 1600;

/** Document Editor tab: open/save editable files, edit PDFs via pdf-lib, and run/cancel/undo the AI document-edit agent. */
export function registerDocumentEditorIpcHandlers(
	service: DocumentEditService,
	pdfIo: PdfEditorIo,
	sendEvent: (event: DocumentEditEvent) => void,
	pickPdfFiles?: () => Promise<readonly string[]>,
	assets: PdfAssetBridge = createPdfAssetBridge(),
	pickImageSavePath?: (request: ImagePickSavePathRequest) => Promise<string | null>,
	imageAssets: ImageAssetBridge = createImageAssetBridge(),
	sendImageChanged?: (event: ImageChangedEvent) => void,
	onImageSavedCopy?: (sourcePath: string, savedPath: string) => void | Promise<void>,
	officeHost?: OfficeEditorHost,
	sendOfficeChanged?: (event: OfficeChangedEvent) => void,
): void {
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.open, (_event, filePath: unknown) => {
		if (typeof filePath !== "string" || filePath.length === 0) throw new Error(t("main.ipc.invalidPaths"));
		return openDocumentForEditor(filePath, pdfIo, { skipOfficePreview: officeHost?.isAvailable() === true });
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.save, (_event, request: unknown) => {
		if (!isDocumentEditorSaveRequest(request)) throw new Error(t("quickLook.errors.invalidEdit"));
		return saveDocumentText(request);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.imageSave, async (_event, request: unknown) => {
		if (!isImageEditorSaveRequest(request)) throw new Error(t("quickLook.errors.invalidEdit"));
		const saved = await saveEditedImage(request);
		if (saved.ok && saved.path !== request.path && onImageSavedCopy !== undefined) {
			await Promise.resolve(onImageSavedCopy(request.path, saved.path)).catch((error: unknown) => {
				console.error("image copy version-family link failed", error);
			});
		}
		return saved;
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.imagePickSavePath, (_event, request: unknown) => {
		if (!isImagePickSavePathRequest(request)) throw new Error(t("quickLook.errors.invalidEdit"));
		return pickImageSavePath ? pickImageSavePath(request) : null;
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.pdfApply, (_event, request: unknown) => {
		if (!isPdfApplyRequest(request)) throw new Error(t("quickLook.errors.invalidEdit"));
		return pdfIo.apply(request);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.pdfExtract, (_event, request: unknown) => {
		if (!isPdfExtractRequest(request)) throw new Error(t("quickLook.errors.invalidEdit"));
		return pdfIo.extract(request);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.pdfSplit, (_event, request: unknown) => {
		if (!isPdfSplitRequest(request)) throw new Error(t("quickLook.errors.invalidEdit"));
		return pdfIo.split(request);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.pdfPickMergeFiles, () => {
		return pickPdfFiles ? pickPdfFiles() : [];
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.pdfRestore, (_event, snapshotId: unknown) => {
		if (typeof snapshotId !== "string" || snapshotId === "") return { ok: false };
		return pdfIo.restore(snapshotId);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.pdfReadMetadata, (_event, filePath: unknown) => {
		if (typeof filePath !== "string" || filePath.length === 0) throw new Error(t("main.ipc.invalidPaths"));
		return pdfIo.readMetadata(filePath);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.pdfReadFormFields, (_event, filePath: unknown) => {
		if (typeof filePath !== "string" || filePath.length === 0) throw new Error(t("main.ipc.invalidPaths"));
		return pdfIo.readFormFields(filePath);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.pdfSaveFormFields, (_event, request: unknown) => {
		if (!isPdfFormSaveRequest(request)) throw new Error(t("quickLook.errors.invalidEdit"));
		return pdfIo.saveFormFields(request);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.pdfDecodeImage, (_event, filePath: unknown) => {
		if (typeof filePath !== "string" || !isAbsolute(filePath) || filePath.includes("\0")) throw new Error(t("main.ipc.invalidPaths"));
		if (!MAIN_DECODED_IMAGE_EXTENSIONS.has(extname(filePath).slice(1).toLowerCase())) throw new Error(t("main.ipc.invalidPaths"));
		return decodeImageForPdf(filePath);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.aiStart, async (event, runId: unknown, request: unknown, capture: unknown) => {
		if (typeof runId !== "string" || runId === "" || !isDocumentEditRequest(request)) {
			throw new Error(t("quickLook.errors.invalidEdit"));
		}
		if (capture !== undefined && !isDocumentEditorAiCapture(capture)) {
			throw new Error(t("quickLook.errors.invalidEdit"));
		}
		const sender = event.sender;
		const screenshot = async (): Promise<Buffer | null> => {
			if (sender === undefined || sender === null || sender.isDestroyed()) return null;
			const rect =
				capture !== undefined && isDocumentEditorAiCapture(capture) && capture.rect !== undefined
					? {
							x: Math.max(0, Math.round(capture.rect.x)),
							y: Math.max(0, Math.round(capture.rect.y)),
							width: Math.max(1, Math.round(capture.rect.width)),
							height: Math.max(1, Math.round(capture.rect.height)),
						}
					: undefined;
			const image = rect === undefined ? await sender.capturePage() : await sender.capturePage(rect);
			if (image.isEmpty()) return null;
			const { width } = image.getSize();
			return (width > EDITOR_SCREENSHOT_WIDTH ? image.resize({ width: EDITOR_SCREENSHOT_WIDTH, quality: "good" }) : image).toPNG();
		};
		// The agent asks this same editor window to render text boxes, notes, stamps, images and to find text,
		// so its edits look exactly like the toolbar's.
		const renderAsset = (asset: PdfAssetRequest): Promise<PdfAssetResult> => assets.request(sender, asset, runId);
		const renderImageAsset = (asset: ImageAssetRequest): Promise<ImageAssetResult> => imageAssets.request(sender, asset, runId);
		if (officeHost !== undefined && officeEditorKind(extname(request.path)) !== null) {
			await officeHost.flushPath(request.path);
		}
		return service.start(runId, request, {
			send: sendEvent,
			screenshot,
			renderAsset,
			renderImageAsset,
			...(sendImageChanged === undefined ? {} : { onImageChanged: sendImageChanged }),
			...(sendOfficeChanged === undefined ? {} : { onOfficeChanged: sendOfficeChanged }),
		});
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.officeAvailable, () => {
		return officeHost?.isAvailable() ?? false;
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.officeOpen, (event, request: unknown) => {
		if (!isOfficeOpenRequest(request)) throw new Error(t("quickLook.errors.invalidEdit"));
		if (officeHost === undefined) return { ok: false, reason: "unavailable" };
		const win = BrowserWindow.fromWebContents(event.sender);
		if (win === null || win.isDestroyed()) return { ok: false, reason: "no_window" };
		return officeHost.open(wrapBrowserWindow(win), request);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.officeSetBounds, (_event, viewId: unknown, bounds: unknown) => {
		if (typeof viewId !== "string" || !isOfficeHostBounds(bounds)) return;
		officeHost?.setBounds(viewId, bounds);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.officeSetVisible, (_event, viewId: unknown, visible: unknown) => {
		if (typeof viewId !== "string" || typeof visible !== "boolean") return;
		officeHost?.setVisible(viewId, visible);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.officeSave, (_event, viewId: unknown) => {
		if (typeof viewId !== "string" || officeHost === undefined) return { ok: false, dirty: false };
		return officeHost.save(viewId);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.officeReload, (_event, viewId: unknown) => {
		if (typeof viewId !== "string" || officeHost === undefined) return false;
		return officeHost.reload(viewId);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.officeInsertFiles, (_event, viewId: unknown, filePaths: unknown) => {
		if (typeof viewId !== "string" || officeHost === undefined || !Array.isArray(filePaths)) return false;
		const validPaths = filePaths.filter((p): p is string => typeof p === "string" && isAbsolute(p) && !p.includes("\0"));
		if (validPaths.length === 0) return false;
		return officeHost.insertFiles(viewId, validPaths);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.officeClose, (_event, viewId: unknown) => {
		if (typeof viewId !== "string") return;
		officeHost?.close(viewId);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.pdfAssetReply, (_event, id: unknown, reply: unknown) => assets.reply(id, reply));
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.imageAssetReply, (_event, id: unknown, reply: unknown) => imageAssets.reply(id, reply));
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.aiCancel, async (_event, runId: unknown) => {
		if (typeof runId !== "string" || runId === "") return;
		await service.cancel(runId);
	});
	ipcMain.handle(DOCUMENT_EDITOR_CHANNELS.aiUndo, async (_event, runId: unknown) => {
		if (typeof runId !== "string" || runId === "") return false;
		return service.undo(runId, sendEvent);
	});
}
