import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { homedir } from "node:os";
import { access, open, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { applyBundledTools } from "./bundled-tools";
import { inlModelCacheRoot } from "./inl-paths";
import { createModelDownloadService, localModelPresent, nativeEmbeddingGemma2Spec } from "./model-download";
import { MODEL_DOWNLOAD_CHANNELS } from "../shared/model-download-contract";
import { TOOL_VERSIONS_CHANNELS } from "../shared/tool-versions-contract";
import toolPins from "../shared/tool-pins.json";
import { createToolVersionsService } from "./tool-versions";
// Expand libuv's default 4-thread pool before any async fs work runs so concurrent
// multi-pane listings, watches, and previews never queue behind 4 worker threads.
process.env.UV_THREADPOOL_SIZE ??= "16";
import {
	app,
	autoUpdater as nativeAutoUpdater,
	BrowserWindow,
	clipboard,
	ClipboardItem,
	dialog,
	globalShortcut,
	ipcMain,
	nativeTheme,
	Notification,
	powerMonitor,
	powerSaveBlocker,
	protocol,
	safeStorage,
	screen,
	ShareMenu,
	shell,
	systemPreferences,
	type OpenDialogOptions,
} from "electron";
import { APPEARANCE_CHANNELS } from "../shared/appearance-contract";
import { WINDOW_DRAG_CHANNELS } from "../shared/window-drag-contract";
import { createWindowDrag } from "./window-drag";
import { setAppLanguage, t } from "../shared/i18n/core";
import { LANGUAGE_CHANNELS, LANGUAGE_FLAG } from "../shared/language-contract";
import { ONBOARDING_CHANNELS, ONBOARDING_PENDING_FLAG } from "../shared/onboarding-contract";
import { ERROR_FIX_CHANNELS } from "../shared/error-fix-contract";
import { DOCUMENT_EDITOR_CHANNELS } from "../shared/document-editor-contract";
import { APP_CUSTOMIZER_CHANNELS } from "../shared/app-customizer-contract";
import { MAGIC_ACTION_CHANNELS } from "../shared/magic-actions-contract";
import { createMagicActionRunLog } from "./magic-action-runs";
import { ACTIONS_CHANNELS } from "../shared/actions-contract";
import type { AppAppearance, AppSettings, ConfigRefreshResult } from "../shared/settings-contract";
import { resolveEffectiveShortcuts } from "../shared/shortcuts-contract";
import { registerPlayer } from "../player/node/window";
import { PLAYER_CHANNELS } from "../player/shared/contract";
import { attachQuickLook, hideQuickLookOf, PREVIEW_PRIVILEGED_SCHEME, registerPreviewProtocol, registerQuickLookIpc, setQuickLookDocumentEdit, setQuickLookEditHandoff, type QuickLookWindowOptions } from "../preview/node/register";
import { PREVIEW_CHANNELS } from "../preview/shared/contract";
import { AutoRAGLite, connectGmail, createDefaultParserRegistry, DEFAULT_MAX_SOURCE_BYTES, gmailLoginStatus, resolveGoogleClient, writeDefaultConfig } from "@autorag/librarian";
import { readRawConfigObject, resolveConfigPath, resolveConfigReadOnly, writeConfigObject } from "@autorag/librarian/core";
import { DEFAULT_CODE_FOLDER_NAMES, DEFAULT_SETTINGS, isJsonObject, SETTINGS_CHANNELS } from "../shared/settings-contract";
import { LOCAL_REFRESH_METHODS } from "./index-refresh";
import { INDEX_ACTIVITY_CHANNELS } from "../shared/index-activity-contract";
import { AUTOMATION_CHANNELS } from "../shared/automation-contract";
import { LTR_CHANNELS } from "../shared/ltr-contract";
import { autoragHome } from "./autorag-home";
import { seedFromLaunchFolder, withoutRootWorkspace } from "./workspace-seed";
import { createAutomationService, librarianCommand, runLibrarianCli } from "./automation-service";
import { createDemoService } from "./demo-service";
import { DEMO_CHANNELS } from "../shared/demo-contract";
import { createLtrService } from "./ltr-service";
import { readAppIndexing } from "./app-indexing";
import { createIndexActivityService } from "./index-activity";
import { APP_UPDATE_CHANNELS } from "../shared/update-contract";
import type { AppUpdaterService } from "./app-updater";
import { createAppUpdateHost, installCheckForUpdatesMenuItem } from "./app-update-host";
import { runQuitCleanup, whenQuitting } from "./quit-signal";
import { LOCAL_ITEM } from "./index-activity-journal";
import { busyMessage, lockDataSources } from "./locked-datasources";
import { createRefreshQueue } from "./refresh-queue";
import { createIndexProblemService } from "./index-problem-service";
import { modelDownloadFailure } from "./index-failure";
import { createIndexReadiness } from "./index-readiness";
import { INDEX_PROBLEM_CHANNELS } from "../shared/index-problem-contract";
import type { RefreshLockHolder } from "./refresh-lock";
import { schedulePaths } from "./refresh-schedule";
import { createRefreshScheduleMonitor } from "./refresh-schedule-monitor";
import { createRefreshScheduler } from "./refresh-scheduler";
import { createIconProvider } from "./file-icon";
import { registerIconProtocol, THUMB_PRIVILEGED_SCHEME } from "./icon-register";
import { createFinderTags } from "./finder-tags";
import { createPlaces } from "./places";
import type { KnownFolders } from "../shared/fs-worker-contract";
import { hasErrorCode } from "./fs-entry";
import { refreshAutoragIndex, resolveEffectiveConfig } from "./index-refresh";
import { terminateMinSyncChildren } from "./minsync-watchdog";
import { createFolderScanCoordinator, supportedExtensionsFromRegistry } from "./onboarding-scan";
import { createAccountService } from "./account-service";
import { createMessengerService } from "./messenger-service";
import { resolveAnonymousDeviceId } from "./device-id";
import { readDazziGuestCredential } from "./dazzi-plan-credential";
import { quotaBlock } from "./quota-guard";
import { createFirstRunService, type FirstRunService } from "./first-run-service";
import { createDemoQuestionJudge } from "./demo-question-judge";
import { closeDecision } from "./onboarding-window";
import { FS_CHANNELS, type FsBatchResult } from "../shared/fs-contract";
import dockIconPath from "../../build/icon.png?asset";
import windowIconPath from "../../build/icons/512x512.png?asset";
import { APP_FULL_NAME, APP_VERSION, formatWindowTitle, type DevLabel } from "../shared/app-info";
import { createChatSessionIndex } from "./chat-sessions";
import { createChatStore } from "./chat-store";
import { createChatTitler } from "./chat-title";
import { createFollowUpSorter } from "./follow-up-sorter";
import { createDataSourceStatusService } from "./datasource-status";
import { readDevLabel, resolveClonePath } from "./dev-label";
import { createOsClipboard } from "./os-clipboard";
import { createFsWorkerHost, registerFsWorkerIpc, type FsWorkerHost } from "./fs-worker-host";
import { createRemoteHost, type RemoteHost } from "./remote/host";
import { createRemoteKeepAwake } from "./remote/keep-awake";
import { REMOTE_CHANNELS, type RemoteAccessStatus } from "../shared/remote-contract";
import { REMOTE_RELAY_CHANNELS, type RelayAgentAccessMode, type RemoteRelayConnectOptions } from "../shared/remote-relay-contract";
import { createE2eeRelayService } from "./remote/e2ee-relay";
import { createRemoteDispatcher } from "./remote/registry";
import { SEARCH_CHANNELS } from "../shared/search-contract";
import { ACCOUNT_CHANNELS, AUTORAG_PROVIDER_ID } from "../shared/account-contract";
import { ANALYTICS_CHANNELS } from "../shared/analytics-contract";
import { CONVERSION_CHANNELS } from "../shared/conversion-contract";
import { SERVICES_CHANNELS } from "../shared/services-contract";
import { createAutoRagConfigService } from "./autorag-config-service";
import { createGmailConnectService, standInFetch, standInOpen } from "./gmail-connect";
import { createModelStatusService, modelAcceptsImages } from "./model-status";
import { createPastedImageStore } from "./pasted-images";
import { createProviderAuthService, type ProviderAuthService } from "./provider-auth-service";
import { createProviderCredentialService } from "./provider-credentials";
import { createLocalSpecProbe } from "./hardware-probe";
import {
	configureEmbeddingDaemon,
	DEFAULT_LOCAL_EMBEDDING_MODEL,
	embeddingDaemonStatus,
	ensureEmbeddingForConfig,
	localEmbeddingModel,
	restartEmbeddingDaemon,
	stopEmbeddingDaemon,
} from "./embedding-daemon";
import { findFfmpeg } from "./ffmpeg";
import { migrateLegacyEmbedding } from "./embedding-migration";
import { migrateLegacyJev } from "./jev-migration";
import { migrateLegacyPermissionMode } from "./permission-migration";
import { createEmbeddingSettingsService } from "./embedding-settings-service";
import { createMcpSettingsService } from "./mcp-settings-service";
import { createChatSourcesService } from "./chat-sources";
import { resolveMcpConnectInfo } from "./mcp-connect-info";
import { answerQuestion, createDefaultAgentFactory, createSearchService } from "./search-service";
import { createInteractionHub } from "./interaction-hub";
import { INTERACTION_CHANNELS, type ApprovalMode } from "../shared/interaction-contract";
import { openPlanRuntime, resolveConfiguredSessionModel } from "@autorag/librarian/profiles";
import { createErrorFixService } from "./error-fix-service";
import { createAppCustomizerService } from "./app-customizer-service";
import { createMagicActionService } from "./magic-action-service";
import { createDocumentEditService } from "./document-edit-service";
import { createPdfEditorIo } from "./pdf-editor-io";
import { createPdfAssetBridge } from "./pdf-asset-bridge";
import { createImageAssetBridge } from "./image-asset-bridge";
import { createPdfEditorSubagent } from "./pdf-editor-subagent";
import { createOriginalCopier } from "./pdf-original-copy";
import type { SubagentDefinition } from "@autorag/librarian";
import { createWriteJudge } from "./agents/write-judge";
import { resolveDecisionBackendsForConfig } from "./decision-model";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { appWindowSize } from "./window-size";
import { createSettingsService } from "./settings-service";
import { detectSystemLanguage } from "./system-language";
import {
	registerAccountIpcHandlers,
	registerActionsIpcHandlers,
	registerAnalyticsIpcHandlers,
	registerAppCustomizerIpcHandlers,
	registerDocumentEditorIpcHandlers,
	registerMagicActionIpcHandlers,
	registerAppUpdateIpcHandlers,
	registerToolVersionsIpcHandlers,
	registerConversionIpcHandlers,
	registerAutomationIpcHandlers,
	registerDemoIpcHandlers,
	registerLtrIpcHandlers,
	registerDragOutIpcHandlers,
	registerIndexActivityIpcHandlers,
	registerErrorFixIpcHandlers,
	registerGmailIpcHandlers,
	registerInteractionIpcHandlers,
	registerIndexProblemIpcHandlers,
	registerModelDownloadIpcHandlers,
	registerOnboardingIpcHandlers,
	registerOsRequestIpcHandlers,
	registerDefaultFileManagerIpcHandlers,
	registerSearchIpcHandlers,
	registerServicesIpcHandlers,
	registerSettingsIpcHandlers,
	registerVersionDiffSummaryIpcHandlers,
	registerVoiceIpcHandlers,
} from "./ipc";
import { createVersionDiffSummaryService } from "./version-diff-summary";
import { createActionService } from "./action-service";
import { createVoiceService, systemMicrophoneAccess } from "./voice-service";
import { readDazziPlanCredential } from "./dazzi-plan-credential";
import { createFileeConversionService, readFileeSettings } from "./conversion-service";
import { createFileePdfReducer } from "./pdf-reducer";
import { createServicesService } from "./services-service";
import { DEFAULT_SCAN_INTERVAL_MINUTES } from "./version-family-service";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { normalizeOsLaunchRequest, OS_REQUEST_CHANNELS, parseOsRequestArgv, type OsLaunchRequest } from "../shared/os-request-contract";
import { DEFAULT_FILE_MANAGER_CHANNELS } from "../shared/default-file-manager-contract";
import {
	classifyDefaultOpenTarget,
	createDefaultFileManagerService,
	createMacDiskImageMountDetector,
	createRecentHandoffGuard,
	parseExternalOpenArgv,
} from "./default-file-manager";
import { installMacRevealHook } from "./mac-reveal-hook";
import { createMacFinderWatcher, type MacFinderWatcher } from "./mac-finder-watcher";
import { createWindowsExplorerWatcher, type WindowsExplorerWatcher } from "./windows-explorer-watcher";
import { listenForOsRequests, osRequestEndpoint, sendOsRequest } from "./os-request-channel";
import { createOsRequestService, diskKindOf } from "./os-request-service";
import { createQuickSearchShortcut, type QuickSearchShortcut } from "./quick-search-shortcut";
import { createQuickSearchWindow, type QuickSearchWindow } from "./quick-search-window";
import { createOsMenuIntegration, menuLabels } from "./os-menu-integration";
import { installCli } from "./cli-install";
import { initErrorReporting, setErrorReportingEnabled } from "./error-reporting";
import { readErrorReportingEnabled } from "./error-report-core";
import { createAnalytics, createInstallIdStore, readUsageAnalyticsEnabled, resolveAnalyticsTarget, settingChangeEvents } from "./analytics-core";
import { hasInWindowMenuBar, mainWindowChrome, windowControlsOverlay } from "./window-chrome";
import { createPostHogSink } from "./analytics";
import { createElectronRevealBackdrop } from "./reveal-backdrop";

const execFileAsync = promisify(execFile);

// Before `ready`, so a crash during startup is reported. The Settings toggle is read from disk because the settings service loads later.
initErrorReporting({ dsn: import.meta.env.MAIN_VITE_SENTRY_DSN, enabled: readErrorReportingEnabled(app.getPath("userData")), version: APP_VERSION, packaged: app.isPackaged });

/**
 * Usage statistics: anonymous, content-free (see `analytics-core.ts`). Off until the user has continued from onboarding's
 * welcome step with the box ticked, or turned it on in Settings; read from disk because the settings service loads later. A build with no PostHog key has no sink and sends nothing.
 */
const analyticsTarget = resolveAnalyticsTarget({
	packaged: app.isPackaged,
	buildKey: import.meta.env.MAIN_VITE_POSTHOG_KEY,
	buildHost: import.meta.env.MAIN_VITE_POSTHOG_HOST,
	env: process.env,
});
const analytics = createAnalytics({
	sink: analyticsTarget === null ? null : createPostHogSink(analyticsTarget),
	installId: createInstallIdStore(join(app.getPath("userData"), "analytics", "install-id")),
	context: () => ({ app_version: APP_VERSION, platform: process.platform, arch: process.arch, packaged: app.isPackaged, language: currentLanguage }),
	enabled: readUsageAnalyticsEnabled(app.getPath("userData")),
});

/** The one AutoRAG config every surface (CLI, TUI, serve, this app) resolves. */
function autoragConfigPath(): string {
	return resolveConfigPath({ flags: {}, env: process.env, cwd: process.cwd() }).configPath;
}

/** Seed the app's indexing policy once, so the metadata is visible and editable. */
function ensureAppIndexingMetadata(configPath: string): void {
	try {
		const raw = readRawConfigObject(configPath);
		if (isJsonObject(raw.appIndexing)) return;
		writeConfigObject(configPath, {
			...raw,
			appIndexing: { excludeCodeFolders: true, codeFolderNames: [...DEFAULT_CODE_FOLDER_NAMES] },
		});
	} catch (error) {
		console.error("AutoRAG appIndexing metadata initialization failed", error);
	}
}

/** Rewrite what an earlier Dazzi left in the config for the embedding runtime it no longer has, and the Jev / permission settings the librarian now refuses. */
function migrateEmbeddingConfig(configPath: string): void {
	try {
		const embedding = migrateLegacyEmbedding(readRawConfigObject(configPath));
		const jev = migrateLegacyJev(embedding.raw);
		const permission = migrateLegacyPermissionMode(jev.raw);
		if (embedding.changed || jev.changed || permission.changed) writeConfigObject(configPath, permission.raw);
	} catch (error) {
		console.error("AutoRAG config migration failed", error);
	}
}

/** An earlier Dazzi seeded `workspacePath` with the launch folder, `/` for a packaged app, where `.autorag` cannot be created. */
function migrateRootWorkspace(configPath: string): void {
	try {
		const next = withoutRootWorkspace(readRawConfigObject(configPath), process.env, homedir());
		if (next !== null) writeConfigObject(configPath, next);
	} catch (error) {
		console.error("AutoRAG workspace migration failed", error);
	}
}

async function ensureAutoRAGConfig(): Promise<void> {
	const configPath = autoragConfigPath();
	if (await access(configPath).then(() => true, () => false)) {
		migrateEmbeddingConfig(configPath);
		migrateRootWorkspace(configPath);
		ensureAppIndexingMetadata(configPath);
		return;
	}
	try {
		writeDefaultConfig(
			configPath,
			seedFromLaunchFolder(process.cwd(), process.env, homedir()),
			{ atomicCreate: true, cwd: process.cwd(), env: process.env },
		);
		ensureAppIndexingMetadata(configPath);
	} catch (error) {
		console.error("AutoRAG config initialization failed", error);
	}
}

/** Manual index refresh from Settings (shared with onboarding's first run). */
function refreshConfig(methods?: readonly string[]): Promise<ConfigRefreshResult> {
	return refreshAutoragIndex({ env: process.env, cwd: process.cwd() }, methods);
}

/** Unpackaged runs (and AUTORAG_DEV_LABEL=1) carry the clone label. */
function resolveDevLabel(): DevLabel | null {
	if (app.isPackaged && process.env.AUTORAG_DEV_LABEL !== "1") return null;
	return readDevLabel(resolveClonePath(app.getAppPath()));
}

function loadRendererPage(window: BrowserWindow, page: string): void {
	const rendererUrl = process.env.ELECTRON_RENDERER_URL;
	if (rendererUrl) {
		void window.loadURL(new URL(page, `${rendererUrl}/`).toString());
	} else {
		void window.loadFile(join(import.meta.dirname, "../renderer", page));
	}
}

function createAppWindow(devLabel: DevLabel | null, appearance: AppAppearance, pending: boolean): BrowserWindow {
	const workArea = screen.getPrimaryDisplay().workAreaSize;
	const windowSize = appWindowSize(workArea, "finder");
	const window = new BrowserWindow({
		...windowSize,
		// Shown on `ready-to-show` (below): on a slow disk the bundle takes seconds to parse, and an empty white frame
		// (a flash in dark mode) is what the person would see meanwhile.
		show: false,
		backgroundColor: appearance === "dark" ? "#1E1E20" : "#FFFFFF",
		title: formatWindowTitle(APP_FULL_NAME, APP_VERSION, devLabel),
		// Windows and Linux take the window/taskbar icon here; macOS uses the bundle icon (the Dock icon below when unpackaged).
		...(process.platform === "darwin" ? {} : { icon: windowIconPath }),
		// The native title strip is gone on every OS (see `window-chrome.ts`): macOS keeps its traffic lights, Windows/Linux get the window controls only.
		...mainWindowChrome(process.platform, appearance, "finder"),
		webPreferences: {
			preload: join(import.meta.dirname, "../preload/index.mjs"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false,
			scrollBounce: false,
			additionalArguments: [
				...(devLabel === null ? [] : [`--autorag-dev-label=${JSON.stringify(devLabel)}`]),
				`--autorag-appearance=${appearance}`,
				`${LANGUAGE_FLAG}${currentLanguage}`,
				// The renderer's first-run layer mounts only while the flag is present; `load` is authoritative.
				...(pending ? [ONBOARDING_PENDING_FLAG] : []),
			],
		},
	});

	// No `File Edit View Window` strip inside the window on Windows/Linux: nothing here is reachable only through it.
	if (hasInWindowMenuBar(process.platform)) window.removeMenu();

	// The renderer's static <title> would otherwise replace the window title.
	window.webContents.on("page-title-updated", (event) => {
		event.preventDefault();
		window.setTitle(formatWindowTitle(APP_FULL_NAME, APP_VERSION, devLabel));
	});

	// Safety net: a page that never reports `ready-to-show` must not leave the app invisible.
	const showFallback = setTimeout(() => {
		if (!window.isDestroyed() && !window.isVisible()) window.show();
	}, 8000);
	window.once("ready-to-show", () => {
		clearTimeout(showFallback);
		if (!window.isDestroyed()) window.show();
	});
	window.once("closed", () => clearTimeout(showFallback));

	loadRendererPage(window, "index.html");
	attachQuickLook(window, quickLookOptions(appearance));
	return window;
}

/** The Quick Look panel's options; the Finder and the quick-search launcher each own one panel. */
function quickLookOptions(appearance: AppAppearance): QuickLookWindowOptions {
	return {
		preload: join(import.meta.dirname, "../preload/quick-look.mjs"),
		appearance,
		language: currentLanguage,
		loadPage: (preview) => loadRendererPage(preview, "quick-look.html"),
		// The hidden panel is built on the first Space press, not at startup: an idle renderer costs ~120-150 MB.
		lazy: true,
		// Spawning osascript blocks the caller for the fork; the worker pays it.
		defaultApp: (path) => (fsWorker === null ? Promise.resolve(null) : fsWorker.client.call<string | null>("defaultApp", [path])),
		quickLookChord: () => currentQuickLookChord,
	};
}

let fsWorker: FsWorkerHost | null = null;
/** Remote browser access; null until its host is built (and while the setting is off). */
let remoteHost: RemoteHost | null = null;
/** Holds the OS awake while the remote server is listening, so a paired device can reach this computer. */
const remoteKeepAwake = createRemoteKeepAwake({
	start: () => powerSaveBlocker.start("prevent-app-suspension"),
	stop: (id) => powerSaveBlocker.stop(id),
});
let remoteServing = false;
let remoteKeepAwakeSetting = DEFAULT_SETTINGS.remoteKeepAwake;
function syncRemoteKeepAwake(): void {
	remoteKeepAwake.update({ serving: remoteServing, enabled: remoteKeepAwakeSetting });
}
let providerAuthService: ProviderAuthService | null = null;
let currentQuickLookChord = "Space";
/** The system-wide quick-search shortcut; null until startup built the launcher it summons. */
let quickSearchShortcut: QuickSearchShortcut | null = null;
/** The one app window: the Finder, which also hosts the first-run overlay while onboarding is unfinished. */
let mainWindow: BrowserWindow | null = null;
let currentAppearance: AppAppearance = "light";
/** The app's own windows that are still open (never a Quick Look panel). */
function appWindows(): BrowserWindow[] {
	return [mainWindow].filter((window): window is BrowserWindow => window !== null && !window.isDestroyed());
}
/** The window-controls overlay of the window is as tall as that page's top bar. */
function syncWindowControls(): void {
	if (!hasInWindowMenuBar(process.platform)) return;
	if (mainWindow !== null && !mainWindow.isDestroyed()) mainWindow.setTitleBarOverlay(windowControlsOverlay(currentAppearance, "finder"));
}
let currentLanguage: AppSettings["language"] = "ko";
/** One push to the app's window (the Finder, which also hosts the first-run overlay) and any remote session. */
function sendToMainWindow(channel: string, payload: unknown): void {
	for (const window of appWindows()) window.webContents.send(channel, payload);
	remoteHost?.push(channel, payload);
}

function sendToAllWindows(channel: string, payload: unknown): void {
	for (const window of BrowserWindow.getAllWindows()) {
		if (!window.isDestroyed()) window.webContents.send(channel, payload);
	}
	remoteHost?.push(channel, payload);
}

/** macOS Full Disk Access probe: open (never read) a TCC-protected path. */
async function probeFullDiskAccess(home: string): Promise<boolean> {
	const candidates = [
		join(home, "Library", "Application Support", "com.apple.TCC", "TCC.db"),
		join(home, "Library", "Safari"),
	];
	for (const path of candidates) {
		try {
			const handle = await open(path, "r");
			await handle.close();
			return true;
		} catch (error) {
			if (hasErrorCode(error, "EACCES") || hasErrorCode(error, "EPERM")) continue;
		}
	}
	return false;
}

/** macOS cloud placeholders under a root, batched into one `find`; local roots short-circuit. */
async function listMacDatalessPaths(root: string): Promise<ReadonlySet<string>> {
	if (!/Library\/(CloudStorage|Mobile Documents)|CloudDocs/u.test(root)) return new Set();
	try {
		const stdout = await new Promise<string>((resolve, reject) => {
			execFile(
				"/usr/bin/find",
				[root, "-flags", "+dataless"],
				{ timeout: 10_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
				(error, out) => (error !== null ? reject(error) : resolve(out)),
			);
		});
		return new Set(stdout.split("\n").filter((line: string) => line.length > 0));
	} catch {
		return new Set();
	}
}

// Chromium decodes JPEG XL only behind this feature, which the Quick Look image viewer relies on for `.jxl`.
// Merged with any `--enable-features` the app was launched with, because appendSwitch replaces a value.
app.commandLine.appendSwitch("enable-features", [app.commandLine.getSwitchValue("enable-features"), "JXLImageFormat"].filter((value) => value !== "").join(","));
// Electron keeps only the last `registerSchemesAsPrivileged` call: every scheme registers here, together.
protocol.registerSchemesAsPrivileged([PREVIEW_PRIVILEGED_SCHEME, THUMB_PRIVILEGED_SCHEME]);
// A menu/default-manager request that finds a running app only hands over and exits; keep it out of the Dock meanwhile.
const externalLaunch = parseExternalOpenArgv(process.argv, {
	isPackaged: app.isPackaged,
	platform: process.platform,
	appPath: app.getAppPath(),
});
if (parseOsRequestArgv(process.argv) !== null || externalLaunch !== null) app.dock?.hide();
let onOsRequestQueued: () => void = () => undefined;
/** macOS `open-file` / AppleEvent `misc`/`mvis` arrivals before `osRequests` is ready wait here. */
const earlyExternalRequests: OsLaunchRequest[] = [];
let pushExternalRequest: (request: OsLaunchRequest) => void = (request) => {
	earlyExternalRequests.push(request);
};
const isMacDiskImageMount = process.platform === "darwin" ? createMacDiskImageMountDetector() : async () => false;
const recentNativeHandoff = createRecentHandoffGuard(3_000);
let suppressOsWatchers: (ms: number) => void = () => undefined;

async function handOffToNativeOs(disposition: Awaited<ReturnType<typeof classifyDefaultOpenTarget>>): Promise<void> {
	if (disposition.kind === "ignore" || disposition.kind === "dazzi-folder") return;
	recentNativeHandoff.mark(disposition.path);
	if (disposition.kind === "native-finder") {
		suppressOsWatchers(3_000);
		const child = spawn("/usr/bin/open", ["-a", "Finder", disposition.path], { detached: true, stdio: "ignore" });
		child.unref();
		return;
	}
	if (disposition.kind === "native-explorer") {
		suppressOsWatchers(3_000);
		const child = spawn("explorer.exe", [disposition.path], { detached: true, stdio: "ignore", windowsHide: false });
		child.unref();
		return;
	}
	// `native-open`: regular files (.dmg, .pkg, .exe, .msi, .pdf, ...) or macOS bundles (.app, .sparsebundle, .pages, ...).
	suppressOsWatchers(3_000);
	const message = await shell.openPath(disposition.path);
	if (message !== "") {
		console.warn("[default-file-manager] native open handoff failed:", disposition.path, message);
	}
}

async function routeDefaultOpenPath(filePath: string): Promise<void> {
	if (recentNativeHandoff.wasRecentlyHandedOff(filePath)) return;
	const disposition = await classifyDefaultOpenTarget(filePath, {
		platform: process.platform,
		statKind: diskKindOf,
		isMacDiskImageMount,
	});
	if (disposition.kind === "dazzi-folder") {
		const request = normalizeOsLaunchRequest({ action: "open", paths: [disposition.path] });
		if (request !== null) pushExternalRequest(request);
		return;
	}
	await handOffToNativeOs(disposition);
}

// macOS sends `open-file` when Dazzi is the default handler for `public.folder` (e.g. `open /some/dir`).
// Non-folders (.dmg, .pkg, .app, .sparsebundle, regular files) and mounted disk images (/Volumes/<DMG>)
// are never hijacked into Dazzi — they are handed back to their native OS handler / Finder.
app.on("open-file", (event, filePath) => {
	event.preventDefault();
	void routeDefaultOpenPath(filePath);
});

app.setMaxListeners(24);
app.whenReady().then(async () => {
	// Windows virtual shell targets (`::{CLSID}`, Control Panel, Network, GodMode .{GUID}, etc.) must hand back to explorer.exe.
	if (process.platform === "win32" && externalLaunch?.kind === "fallback-explorer") {
		const child = spawn("explorer.exe", [externalLaunch.rawTarget], { detached: true, stdio: "ignore", windowsHide: false });
		child.unref();
		app.exit(0);
		return;
	}
	nativeTheme.on("updated", () => {
		sendToAllWindows(APPEARANCE_CHANNELS.changed, nativeTheme.shouldUseDarkColors ? "dark" : "light");
	});
	// Classify default-file-manager launch targets before handing over to the running app or opening a window:
	// only real folders open in Dazzi; .dmg/.exe/.msi/.zip/packages/mounted DMG volumes hand off to the OS and exit.
	let externalFolderPaths: string[] = [];
	if (externalLaunch?.kind === "paths") {
		let handedOffAny = false;
		for (const targetPath of externalLaunch.paths) {
			const disposition = await classifyDefaultOpenTarget(targetPath, {
				platform: process.platform,
				statKind: diskKindOf,
				isMacDiskImageMount,
			});
			if (disposition.kind === "dazzi-folder") {
				externalFolderPaths.push(disposition.path);
			} else if (disposition.kind !== "ignore") {
				handedOffAny = true;
				await handOffToNativeOs(disposition);
			}
		}
		if (externalFolderPaths.length === 0 && handedOffAny) {
			app.exit(0);
			return;
		}
	}
	// A menu or default-file-manager request goes to the app that is already running: the helper process hands it over and exits.
	const externalOsRequest: OsLaunchRequest | null =
		externalFolderPaths.length > 0
			? normalizeOsLaunchRequest({ action: "open", paths: externalFolderPaths })
			: externalLaunch?.kind === "new-window"
				? { action: "focus", paths: [] }
				: null;
	const launchRequest = parseOsRequestArgv(process.argv) ?? externalOsRequest;
	const endpoint = osRequestEndpoint(app.getPath("userData"));
	if (launchRequest !== null && (await sendOsRequest(endpoint, launchRequest))) {
		app.exit(0);
		return;
	}
	const osRequests = createOsRequestService({ kindOf: diskKindOf, onQueued: () => onOsRequestQueued() });
	pushExternalRequest = (request) => void osRequests.push(request);
	const macRevealHook = installMacRevealHook((paths) => {
		void (async () => {
			// DiskImageMounter opens newly mounted .dmg volumes via NSFileViewer (`misc`/`mvis`).
			// Hand mounted disk-image roots back to Finder so the DMG installer window opens normally.
			const keepForDazzi: string[] = [];
			for (const targetPath of paths) {
				if (await isMacDiskImageMount(targetPath)) {
					await handOffToNativeOs({ kind: "native-finder", path: targetPath });
				} else {
					keepForDazzi.push(targetPath);
				}
			}
			if (keepForDazzi.length === 0) return;
			const request = normalizeOsLaunchRequest({ action: "reveal", paths: keepForDazzi });
			if (request !== null) void osRequests.push(request);
		})();
	});
	app.once("will-quit", () => macRevealHook.uninstall());
	const listener = await listenForOsRequests(endpoint, (request) => void osRequests.push(request));
	// Explorer starts one process per selected file; the ones that lost the race for the socket hand over to the winner.
	if (listener === null && launchRequest !== null && (await sendOsRequest(endpoint, launchRequest))) {
		app.exit(0);
		return;
	}
	void app.dock?.show();
	// A packaged macOS build gets its Dock icon from the bundle (build/icon.icns); `electron .` would show Electron's.
	if (!app.isPackaged) app.dock?.setIcon(dockIconPath);
	app.setAboutPanelOptions({ applicationName: APP_FULL_NAME, applicationVersion: APP_VERSION, iconPath: windowIconPath });
	registerPreviewProtocol();
	const iconProvider = createIconProvider();
	registerIconProtocol(iconProvider);
	registerQuickLookIpc(iconProvider);
	registerPlayer({
		preload: join(import.meta.dirname, "../preload/player.mjs"),
		loadPage: (window) => loadRendererPage(window, "player.html"),
		language: () => currentLanguage,
		notifyOpen: (open) => sendToMainWindow(PLAYER_CHANNELS.openChanged, open),
	});
	// Packaged builds carry the dependency CLIs: they go first on PATH before anything reads the environment.
	// The on-device embedding model is not bundled; `modelDownload` below fetches it when the user picks local embedding.
	applyBundledTools({ resourcesPath: process.resourcesPath, env: process.env, augmentUserPaths: true });
	// The `dazzi` command ships in the app; every start puts (or repairs) it where a terminal finds it.
	if (app.isPackaged) {
		void installCli({
			platform: process.platform,
			homeDir: homedir(),
			bundledBinDir: join(process.resourcesPath, "bin"),
			shell: process.env.SHELL,
			run: async (command, args) => (await execFileAsync(command, [...args], { windowsHide: true })).stdout,
		}).then(
			(result) => console.log(`[cli] ${JSON.stringify(result)}`),
			(error: unknown) => console.error("[cli] installing the dazzi command failed:", error),
		);
	}
	// The local embedding model is served by the shared im-not-llm (`inl`) loopback daemon, which the app runs
	// while it is open and stops on quit (preferring `inl`, else the bundled MinSync, same crates and root). It
	// never starts before the model is downloaded (`modelDownload`), because the daemon would fetch the 1.2 GB
	// itself without any way to show progress.
	// Audio and video search needs ffmpeg and ffprobe. Settle on one pair now (the PATH just got Homebrew's directories
	// added), and tell every child (the embedding server, MinSync, the librarian) so they all use the same one.
	const ffmpeg = findFfmpeg({ env: process.env, platform: process.platform });
	if (ffmpeg !== undefined) process.env.INL_FFMPEG = ffmpeg;
	configureEmbeddingDaemon({
		env: process.env,
		home: homedir(),
		ownerFile: join(app.getPath("userData"), "embedding-daemon.json"),
		modelPresent: localModelPresent({ home: homedir(), env: process.env }),
		...(ffmpeg === undefined ? {} : { ffmpeg }),
		// The size in the config is what the running server reports, not what an older config or a table remembers.
		adoptDimension: async (dimension) => {
			await createAutoRagConfigService({ env: process.env, cwd: process.cwd() }).patch([{ path: ["minSync", "embedder", "dimension"], value: dimension }]);
		},
	});
	await ensureAutoRAGConfig();
	const devLabel = resolveDevLabel();
	console.log(`[autorag] ${formatWindowTitle(APP_FULL_NAME, APP_VERSION, devLabel)}`);
	const qaRoot = process.env.AUTORAG_QA_ROOT?.trim() ?? "";
	const rawFixtureHome = !app.isPackaged ? (process.env.AUTORAG_ONBOARDING_FIXTURE_HOME?.trim() ?? "") : "";
	const fixtureHome = rawFixtureHome !== "" && isAbsolute(rawFixtureHome) ? rawFixtureHome : null;
	// Windows can redirect the known folders (OneDrive backup moves Desktop/Documents),
	// so Explorer's real paths come from Electron; on macOS they always live under $HOME.
	// A profile without a resolvable known folder (a throwaway USERPROFILE) makes
	// app.getPath throw; that must fall back to `<home>\<Folder>`, never abort startup.
	const knownFolder = (name: Parameters<typeof app.getPath>[0], fallback: string): string => {
		if (fixtureHome !== null) return fallback;
		try {
			return app.getPath(name);
		} catch (error) {
			console.warn(`places: app.getPath("${name}") failed, using ${fallback}: ${error instanceof Error ? error.message : String(error)}`);
			return fallback;
		}
	};
	const home = fixtureHome ?? app.getPath("home");
	const knownFolders: KnownFolders | undefined =
		process.platform === "win32"
			? {
					desktop: knownFolder("desktop", join(home, "Desktop")),
					documents: knownFolder("documents", join(home, "Documents")),
					downloads: knownFolder("downloads", join(home, "Downloads")),
					music: knownFolder("music", join(home, "Music")),
					videos: knownFolder("videos", join(home, "Videos")),
					pictures: knownFolder("pictures", join(home, "Pictures")),
				}
			: undefined;
	// Stored provider keys reach process.env before the fs worker or any agent
	// resolves, so the worker, LLM, embedding, and reranker all see the same credential.
	const credentials = createProviderCredentialService({
		filePath: join(app.getPath("userData"), "credentials.enc.json"),
		safeStorage,
		env: process.env,
	});
	await credentials.load();
	// OS file-manager window watchers; created before fsWorker so intentional
	// "Reveal in Finder / Show in Explorer" calls from inside Dazzi can briefly suppress interception.
	const macFinderWatcher: MacFinderWatcher = createMacFinderWatcher({
		platform: process.platform,
		isDiskImageMount: isMacDiskImageMount,
		onIntercept: (event) => {
			const request = normalizeOsLaunchRequest({ action: event.action, paths: [event.path] });
			if (request !== null) void osRequests.push(request);
		},
		onError: (message) => console.warn("[default-file-manager] finder watcher:", message),
	});
	const windowsExplorerWatcher: WindowsExplorerWatcher = createWindowsExplorerWatcher({
		platform: process.platform,
		onIntercept: (event) => {
			const request = normalizeOsLaunchRequest({ action: event.action, paths: [event.path] });
			if (request !== null) void osRequests.push(request);
		},
		onError: (message) => console.warn("[default-file-manager] explorer watcher:", message),
	});
	suppressOsWatchers = (ms) => {
		macFinderWatcher.suppressFor(ms);
		windowsExplorerWatcher.suppressFor(ms);
	};
	// Listings, watches, Finder metadata, places, dupey scans, and the index
	// badges run in the fs worker, off this event loop; a native fault there
	// ends only that process (FS roadmap #101). Main keeps the Electron-only
	// pieces it lends the worker: thumbnails, the shell, the clipboard.
	const workerShell =
		process.platform === "win32" || process.platform === "darwin"
			? {
					trashItem: (target: string) => shell.trashItem(target),
					showItemInFolder: (target: string) => {
						// Dazzi intentionally asked Finder/Explorer to reveal this item; do not intercept it back.
						macFinderWatcher.suppressFor(2500);
						windowsExplorerWatcher.suppressFor(2500);
						shell.showItemInFolder(target);
					},
					openPath: (target: string) => shell.openPath(target),
					openExternal: (url: string) => shell.openExternal(url),
				}
			: shell;
	const workerHost = createFsWorkerHost({
		config: {
			userDataDir: app.getPath("userData"),
			...(qaRoot !== "" && isAbsolute(qaRoot) ? { qaRoot } : {}),
			...(fixtureHome === null ? {} : { homeDir: fixtureHome }),
			...(knownFolders === undefined ? {} : { knownFolders }),
		},
		shell: workerShell,
		clipboard: createOsClipboard({ clipboard, ClipboardItem }),
		icons: iconProvider,
		// A fresh worker starts in Korean; give it the current Interface language.
		onFork: (client) => {
			if (currentLanguage !== "ko") void client.call("setLanguage", [currentLanguage]).catch((error: unknown) => console.error("[fs-worker] language:", error));
		},
	});
	fsWorker = workerHost;
	registerFsWorkerIpc(workerHost, ipcMain);
	// Row drag-out: the renderer hands the gesture to the OS as real files.
	registerDragOutIpcHandlers();
	// Inspector actions: a chooser for "Open with" and the macOS share sheet,
	// anchored to the button that opened it.
	registerActionsIpcHandlers(
		createActionService({
			pdf: createFileePdfReducer(() => readFileeSettings(autoragConfigPath())),
			trash: async (target) => {
				const result = (await workerHost.client.call("trash", [[target]])) as FsBatchResult;
				const failure = result.failed[0];
				if (failure !== undefined) throw new Error(failure.message);
			},
			onProgress: (event, window) => {
				if (window !== null && !window.isDestroyed()) window.webContents.send(ACTIONS_CHANNELS.progress, event);
				else sendToMainWindow(ACTIONS_CHANNELS.progress, event);
			},
			applications: {
				async pick(window) {
					const options: OpenDialogOptions = {
						title: t("main.dialogs.openWithTitle"),
						buttonLabel: t("main.dialogs.openButton"),
						properties: ["openFile"],
						...(process.platform === "darwin" ? { defaultPath: "/Applications" } : {}),
					};
					const result =
						window === null
							? await dialog.showOpenDialog(options)
							: await dialog.showOpenDialog(window, options);
					return result.canceled ? null : (result.filePaths[0] ?? null);
				},
			},
			async applicationIcon(applicationPath) {
				// The provider's listing tier renders the app's own icon (Quick Look
				// thumbnail) and caches it; `getFileIcon` would return the generic bundle glyph.
				const { mtimeMs } = await stat(applicationPath);
				const icons = await iconProvider.icons([{ path: applicationPath, ext: "app", mtimeMs }]);
				return icons.get(applicationPath) ?? null;
			},
			share:
				process.platform === "darwin"
					? {
							present(paths, anchor, window) {
								if (window === null) return;
								new ShareMenu({ filePaths: [...paths] }).popup({
									window,
									x: Math.round(anchor.x),
									y: Math.round(anchor.y + anchor.height + 4),
								});
							},
						}
					: null,
		}),
	);
	const applyScanInterval = (minutes: number): void => {
		void workerHost.client.call("setScanInterval", [minutes]).catch((error: unknown) => console.error("[fs-worker] scan interval:", error));
	};
	const interactionHub = createInteractionHub({
		emitRequest: (request) => sendToMainWindow(INTERACTION_CHANNELS.request, request),
		emitClosed: (event) => sendToMainWindow(INTERACTION_CHANNELS.closed, event),
	});
	// Each chat's model conversation is a pi session file; the index remembers which file is whose.
	const chatSessionsDirectory = join(app.getPath("userData"), "chat-sessions");
	// One store for AI 에이전트's history: the search service writes its chats, a magic action's 대화 기록에 저장 adds one.
	const chatStore = createChatStore({ directory: join(app.getPath("userData"), "chat-history") });
	// Learning to rank: the librarian's `autorag ltr`, run in a child process so fitting a model never freezes this one.
	const ltr = createLtrService({
		run: (args, options) => {
			const librarian = librarianCommand({ resourcesPath: process.resourcesPath, env: process.env, platform: process.platform });
			return runLibrarianCli(librarian.command, [...librarian.args, ...args], process.env, options);
		},
		onTraining: (running) => sendToMainWindow(LTR_CHANNELS.training, running),
	});
	let pdfEditorSubagent: SubagentDefinition | undefined;
	const messengerService = createMessengerService({
		env: process.env,
		readKey: () => readDazziPlanCredential(getAgentDir()),
		openExternal: (url) => shell.openExternal(url),
	});
	const searchService = createSearchService({
		afterAnsweredSearch: () => ltr.autoTrainIfDue(),
		// The tab's head names the chat once it has answered, with the model that answered it.
		titleChat: createChatTitler({
			resolveModel: () => resolveConfiguredSessionModel(process.env, process.cwd(), getAgentDir()),
			// Through Pi's runtime, which authenticates the plan's OAuth credential; a bare `completeSimple` has no key for it.
			complete: async (model, context, options) => (await openPlanRuntime(getAgentDir(), process.env)).completeSimple(model, context, options),
			language: () => currentLanguage,
		}),
		// A message sent while an answer is in flight: the answer model says whether it corrects it or waits.
		sortFollowUp: createFollowUpSorter({
			resolveModel: () => resolveConfiguredSessionModel(process.env, process.cwd(), getAgentDir()),
			complete: async (model, context, options) => (await openPlanRuntime(getAgentDir(), process.env)).completeSimple(model, context, options),
		}),
		agentFactory: createDefaultAgentFactory({
			sessionDir: chatSessionsDirectory,
			// The settings service is built further down; an agent is only built long after startup.
			settings: {
				get: () => settingsService.get(),
				set: (patch) => settingsService.set(patch),
			},
			language: () => currentLanguage,
			// The PDF editor is built further down with the document-edit service; an agent is only built long after startup.
			subagents: () => (pdfEditorSubagent === undefined ? [] : [pdfEditorSubagent]),
			messenger: messengerService,
		}),
		chatStore,
		sessions: createChatSessionIndex({ directory: chatSessionsDirectory }),
		pastedImages: createPastedImageStore({ directory: join(app.getPath("userData"), "pasted-images") }),
		acceptsImages: () => modelAcceptsImages({ env: process.env, cwd: process.cwd() }),
		send: sendToMainWindow,
		analytics,
		interaction: interactionHub,
		// The settings service is built further down; an agent is only built long after startup.
		approvalMode: async () => (await settingsService.get()).approvalMode,
		// A run that searches the index while it is unfinished, stopped, empty or small says so; the readiness is built further down with the index services it reads.
		indexReadiness: () => indexReadiness(),
		// A run on the Dazzi plan's model with the week's credits used up is not sent: the server would refuse every request of it.
		preflight: async () => {
			const configPath = autoragConfigPath();
			const model = existsSync(configPath) ? readRawConfigObject(configPath).model : undefined;
			const provider = isJsonObject(model) && typeof model.provider === "string" ? model.provider : undefined;
			const block = await quotaBlock({
				modelProvider: async () => provider,
				account: accountService,
				now: () => new Date(),
			});
			if (block !== null) {
				return {
					message: t("main.search.quotaExhausted", { date: block.resetsAt.toLocaleString(currentLanguage, { dateStyle: "medium", timeStyle: "short" }) }),
					action: "open-plan",
				};
			}
			// The signed-out trial runs on a guest credential with its own device cap; when it is
			// used up or already claimed, hold the run and offer to sign in/upgrade, as above.
			const guestRelevant = provider === AUTORAG_PROVIDER_ID || (provider === undefined && (await readDazziGuestCredential(getAgentDir())) !== null);
			if (!guestRelevant) return null;
			const guestState = await accountService.guestQuotaStatus();
			if (guestState === "exhausted" || guestState === "claimed") {
				return { message: t(guestState === "claimed" ? "main.search.guestAlreadyClaimed" : "main.search.guestQuotaExhausted"), action: "open-plan" };
			}
			return null;
		},
	});
	registerSearchIpcHandlers(searchService);
	registerInteractionIpcHandlers({
		hub: interactionHub,
		getMode: async () => (await settingsService.get()).approvalMode,
		setMode: async (mode) => (await settingsService.set({ approvalMode: mode })).approvalMode,
	});
	// Settings → Apps → Send mail with Gmail. The login page opens in the person's own browser. The stand-in for
	// Google exists only for the QA harness: it needs an unpackaged app and an explicit variable, and changes nothing else.
	const googleStandIn = !app.isPackaged ? process.env.AUTORAG_QA_GOOGLE_STAND_IN : undefined;
	// The login and the agent's Gmail channel both call the global fetch, so the stand-in sits there. The original is
	// passed in: standInFetch's default would be this very global, and call itself.
	if (googleStandIn !== undefined) globalThis.fetch = standInFetch(googleStandIn, globalThis.fetch.bind(globalThis));
	registerGmailIpcHandlers(
		createGmailConnectService({
			configPath: () => resolveConfigPath({ flags: {}, env: process.env, cwd: process.cwd() }).configPath,
			env: process.env,
			openExternal:
				googleStandIn === undefined
					? async (url) => {
							if (new URL(url).origin !== "https://accounts.google.com") throw new Error("Refused to open an address that is not Google's login page.");
							await shell.openExternal(url);
						}
					: standInOpen(googleStandIn),
			librarian: { connectGmail, gmailLoginStatus, resolveGoogleClient },
		}),
	);
	let appliedApprovalMode: ApprovalMode | null = null;
	// Only a change of the switch starts or stops remote access: any other settings save must leave the loopback host (and its token)
	// alone, since a relay peer's remote screen is served through it.
	// `onSettingsChanged` runs on saves only, and launch starts no remote access from the setting: off until a save turns it on.
	let appliedRemoteAccess = false;
	let previousSettings: AppSettings | null = null;
	const applyAppearance = (appearance: AppAppearance): void => {
		currentAppearance = appearance;
		nativeTheme.themeSource = appearance;
		sendToAllWindows(APPEARANCE_CHANNELS.changed, appearance);
		// The Windows/Linux window buttons are drawn by the window, not the page: recolor their symbols with the theme.
		syncWindowControls();
	};
	/** Main's own messages, the fs worker's, and Quick Look follow the Interface language; the Finder applies it itself. */
	const applyLanguage = (language: AppSettings["language"]): void => {
		if (language === currentLanguage) return;
		currentLanguage = language;
		void setAppLanguage(language);
		void workerHost.client.call("setLanguage", [language]).catch((error: unknown) => console.error("[fs-worker] language:", error));
		sendToAllWindows(LANGUAGE_CHANNELS.changed, language);
	};
	const osMenu = createOsMenuIntegration({
		platform: process.platform,
		// os.homedir() honors $HOME (and USERPROFILE), so QA and tests can aim the install at a throwaway home.
		homeDir: homedir(),
		execPath: process.execPath,
		// Unpackaged, Electron needs the app directory to know what to run. The profile always rides along,
		// so a custom --user-data-dir run (dev, QA) is the one its own menu entries reach.
		appArgs: [...(app.isPackaged ? [] : [app.getAppPath()]), `--user-data-dir=${app.getPath("userData")}`],
		run: async (command, args) => {
			await execFileAsync(command, [...args], { windowsHide: true });
		},
	});
	const defaultFileManager = createDefaultFileManagerService({
		platform: process.platform,
		isPackaged: app.isPackaged,
		execPath: process.execPath,
		appArgs: [...(app.isPackaged ? [] : [app.getAppPath()]), `--user-data-dir=${app.getPath("userData")}`],
		macRevealHookLoaded: macRevealHook.loaded,
		macWatcher: macFinderWatcher,
		windowsWatcher: windowsExplorerWatcher,
		run: async (command, args) => (await execFileAsync(command, [...args], { windowsHide: true })).stdout,
	});
	const autoRagConfig = createAutoRagConfigService({ env: process.env, cwd: process.cwd() });
	const providerAuth = createProviderAuthService({
		send: (event) => sendToMainWindow(SETTINGS_CHANNELS.providerLoginEvent, event),
		env: process.env,
		credentials,
	});
	providerAuthService = providerAuth;
	// auth.json-stored OpenRouter/Vercel keys reach process.env so the env-driven
	// Jev/rerank backends resolve the same credential.
	void providerAuth.warmEnv();
	const dataSources = createDataSourceStatusService({ env: process.env, cwd: process.cwd() });
	// Every datasource sync the app starts (Settings buttons, embedding rebuild) goes through this one wrapper:
	// it takes the shared refresh lock and is journaled, so it shows in the indexing progress.
	const schedulePath = schedulePaths(autoragConfigPath());
	const refreshQueue = createRefreshQueue(schedulePath);
	const lockedDataSources = lockDataSources(dataSources, schedulePath, refreshQueue);
	const localSpec = createLocalSpecProbe({ env: process.env, allowOverride: !app.isPackaged });
	// The on-device embedding model is downloaded on demand (onboarding, Settings), never bundled. One service for
	// the whole app, so a download started in one place shows its progress everywhere.
	const modelDownload = createModelDownloadService({
		cacheRoot: inlModelCacheRoot({ platform: process.platform, home: homedir(), env: process.env }),
		spec: nativeEmbeddingGemma2Spec(),
		onChange: (status) => {
			sendToAllWindows(MODEL_DOWNLOAD_CHANNELS.changed, status);
			// The server refused to start while the weights were missing; bring it up the moment they are here.
			if (status.state === "ready") void ensureEmbeddingForConfig(existsSync(autoragConfigPath()) ? readRawConfigObject(autoragConfigPath()) : {});
		},
	});
	registerModelDownloadIpcHandlers(modelDownload);
	/** Downloads the on-device model when it is not here yet; `null` once it is, else the reason it is not. */
	const ensureLocalModel = async (): Promise<string | null> => {
		await modelDownload.start();
		const done = await modelDownload.settled();
		return done.state === "ready" ? null : (done.error ?? t("main.modelDownload.errors.cancelled"));
	};
	const busyResult =
		(methods: readonly string[] | undefined) =>
		(holder: RefreshLockHolder): ConfigRefreshResult => ({
			ok: false,
			methods: methods ?? LOCAL_REFRESH_METHODS,
			scanned: 0,
			written: 0,
			deleted: 0,
			skipped: 0,
			diagnostics: [],
			error: busyMessage(holder),
		});
	/** Enqueues a local-index run in the shared background refresh queue, journaled so it shows in the indexing progress. */
	const runLocalIndex = <Busy extends ConfigRefreshResult | null>(
		owner: string,
		methods: readonly string[] | undefined,
		onBusy: (holder: RefreshLockHolder) => Busy,
		onResult: (result: ConfigRefreshResult) => void = () => undefined,
	): Promise<ConfigRefreshResult | Busy> =>
		refreshQueue.enqueue<ConfigRefreshResult, Busy>({
			item: LOCAL_ITEM,
			owner,
			work: async () => {
				const result = await refreshConfig(methods);
				onResult(result);
				return result;
			},
			onBusy,
		});
	// What is still wrong with the index once onboarding is over: kept across relaunches, shown by the Finder's sidebar, banner and Settings card.
	const indexProblem = createIndexProblemService({
		filePath: join(app.getPath("userData"), "index-problem.json"),
		send: (problem) => sendToMainWindow(INDEX_PROBLEM_CHANNELS.changed, problem),
		run: async () => {
			let result = await runLocalIndex("manual-refresh", undefined, () => null);
			// The on-device model is fetched here, with progress and a way to stop it, before MinSync would fetch it silently.
			if (result?.diagnostics.some((diagnostic) => diagnostic.code === "embedding-model-missing") === true) {
				const missing = await ensureLocalModel();
				if (missing !== null) return { ok: false, ...modelDownloadFailure(missing) };
				result = await runLocalIndex("manual-refresh", undefined, () => null);
			}
			return result;
		},
	});
	registerIndexProblemIpcHandlers(indexProblem);
	// A run from Settings that reached the folders tells whether the index works now.
	const recordLocalRun = (result: ConfigRefreshResult): void => {
		if (result.methods.includes("parsed") || result.methods.includes("minsync")) indexProblem.record(result);
	};
	const embeddingService = createEmbeddingSettingsService({
		env: process.env,
		cwd: process.cwd(),
		config: autoRagConfig,
		dataSources: lockedDataSources,
		localSpec,
		credentials,
		modelReady: () => modelDownload.status().state === "ready",
		// `accountService` is created further down; the service only calls this once the app is running.
		cloudEmbeddings: async () => {
			const status = await accountService.status();
			return status.state === "signedIn" && status.account !== null ? status.account.embeddings : null;
		},
	});
	// Bring the local model up in the background for the config the user has; search degrades to keywords until it answers.
	void ensureEmbeddingForConfig(existsSync(autoragConfigPath()) ? readRawConfigObject(autoragConfigPath()) : {});
	// Unpackaged, registering would add the bare Electron binary to Login Items
	// rather than AutoRAG, so only a packaged build touches the OS login item.
	const applyLoginItem = (enabled: boolean): void => {
		if (!app.isPackaged) return;
		app.setLoginItemSettings({ openAtLogin: enabled });
	};
	/**
	 * Reads the OS back: true when the login item is in the state the stored setting
	 * claims. `requires-approval` is a registered item the user still has to allow in
	 * Login Items, so it counts. An unpackaged build has no OS item to manage.
	 */
	const loginItemApplied = (enabled: boolean): boolean => {
		if (!app.isPackaged) return true;
		const { status, openAtLogin } = app.getLoginItemSettings();
		const registered = openAtLogin || status === "enabled" || status === "requires-approval";
		return registered === enabled;
	};
	let appliedLaunchAtLogin: boolean | null = null;
	// Created once settings are readable (below); settings changes before that have nothing to re-apply.
	let appUpdater: AppUpdaterService | null = null;
	const refreshScheduler = createRefreshScheduler({
		platform: process.platform,
		execPath: process.execPath,
		jobPath: join(import.meta.dirname, "refresh-job.js"),
		configPath: autoragConfigPath,
	});
	const refreshScheduleMonitor = createRefreshScheduleMonitor({
		scheduler: refreshScheduler,
		onStatus: (status) => sendToAllWindows(SETTINGS_CHANNELS.refreshScheduleChanged, status),
	});
	const monitoredRefreshScheduler = {
		status: () => refreshScheduleMonitor.status(),
		reconcile: () => refreshScheduleMonitor.apply(),
		remove: () => refreshScheduler.remove(),
	};
	const settingsService = createSettingsService({
		directory: join(app.getPath("userData"), "settings"),
		// A first run (no stored choice) follows the OS language; onboarding shows it before the user could set one.
		systemLanguage: detectSystemLanguage({
			platform: process.platform,
			preferred: () => app.getPreferredSystemLanguages(),
			systemLocale: () => app.getSystemLocale(),
			home: homedir(),
			readTextFile: (path) => (existsSync(path) ? readFileSync(path, "utf8") : null),
		}),
		dataSources: lockedDataSources,
		models: createModelStatusService({ env: process.env, cwd: process.cwd() }),
		config: autoRagConfig,
		refreshConfig: (methods) => runLocalIndex("manual-refresh", methods, busyResult(methods), recordLocalRun),
		refreshScheduler: monitoredRefreshScheduler,
		credentials,
		providers: providerAuth,
		embedding: embeddingService,
		mcp: createMcpSettingsService({ agentDir: () => getAgentDir() }),
		chats: createChatSourcesService({ platform: process.platform, env: process.env, home: homedir() }),
		mcpConnect: () => resolveMcpConnectInfo({ resourcesPath: process.resourcesPath, entryPath: join(import.meta.dirname, "mcp-server.js"), env: process.env, platform: process.platform }),
		applyOsMenu: async (next, previous) => {
			if (next.osMenuIntegration) {
				if (!previous.osMenuIntegration || next.language !== previous.language) await osMenu.install(menuLabels(next.language));
			} else if (previous.osMenuIntegration) {
				await osMenu.uninstall();
			}
		},
		applyDefaultFileManager: async (next, previous) => {
			if (
				next.defaultFileManager !== previous.defaultFileManager ||
				next.defaultFileManagerInterceptReveal !== previous.defaultFileManagerInterceptReveal
			) {
				const status = await defaultFileManager.apply({
					enabled: next.defaultFileManager,
					interceptReveal: next.defaultFileManagerInterceptReveal,
				});
				sendToAllWindows(DEFAULT_FILE_MANAGER_CHANNELS.changed, status);
			}
		},
		onSettingsChanged: (settings) => {
			// First: turning the setting off must stop everything (and delete the id) before this change's own event is considered.
			analytics.setEnabled(settings.usageAnalytics);
			if (previousSettings !== null) for (const change of settingChangeEvents(previousSettings, settings)) analytics.track("settings_changed", change);
			previousSettings = settings;
			if (appliedApprovalMode !== settings.approvalMode) {
				appliedApprovalMode = settings.approvalMode;
				searchService.setApprovalMode(settings.approvalMode);
				sendToAllWindows(INTERACTION_CHANNELS.modeChanged, settings.approvalMode);
			}
			setErrorReportingEnabled(settings.errorReporting);
			currentQuickLookChord = resolveEffectiveShortcuts(settings.shortcuts).quickLook;
			quickSearchShortcut?.apply(settings.quickSearch);
			applyAppearance(settings.appearance);
			applyLanguage(settings.language);
			applyScanInterval(settings.dupeyScanIntervalMinutes);
			// A failed start (port taken) is shown in Settings through the status's `serverError`, not thrown at nobody.
			if (appliedRemoteAccess !== settings.remoteAccess) {
				appliedRemoteAccess = settings.remoteAccess;
				applyRemoteAccess(settings.remoteAccess).catch((error: unknown) => {
					console.error("[remote] could not start remote access:", error instanceof Error ? error.message : error);
				});
			}
			void remoteHost?.setTunnelHostname(settings.remoteTunnelHostname);
			remoteKeepAwakeSetting = settings.remoteKeepAwake;
			syncRemoteKeepAwake();
			if (appliedLaunchAtLogin !== settings.launchAtLogin) {
				appliedLaunchAtLogin = settings.launchAtLogin;
				applyLoginItem(settings.launchAtLogin);
			}
			void appUpdater?.applySettings();
			sendToAllWindows(SETTINGS_CHANNELS.changed, settings);
		},
	});
	registerSettingsIpcHandlers(settingsService);
	registerDefaultFileManagerIpcHandlers({
		status: async () => {
			const current = await settingsService.get();
			return defaultFileManager.status({
				enabled: current.defaultFileManager,
				interceptReveal: current.defaultFileManagerInterceptReveal,
			});
		},
		apply: async (request) => {
			const current = await settingsService.get();
			const nextIntercept = request.interceptReveal ?? current.defaultFileManagerInterceptReveal;
			// Persist via settingsService (which calls applyDefaultFileManager and emits DEFAULT_FILE_MANAGER_CHANNELS.changed).
			const updated = await settingsService.set({
				defaultFileManager: request.enabled,
				defaultFileManagerInterceptReveal: nextIntercept,
			});
			const status = await defaultFileManager.status({
				enabled: updated.defaultFileManager,
				interceptReveal: updated.defaultFileManagerInterceptReveal,
			});
			sendToAllWindows(DEFAULT_FILE_MANAGER_CHANNELS.changed, status);
			return status;
		},
	});
	registerAnalyticsIpcHandlers(analytics);
	void settingsService.get().then((settings) => {
		previousSettings ??= settings;
		currentQuickLookChord = resolveEffectiveShortcuts(settings.shortcuts).quickLook;
	});
	analytics.track("app_opened", {});
	const indexActivity = createIndexActivityService({
		configPath: autoragConfigPath,
		resolveWorkspacePath: async () => (await resolveEffectiveConfig({ env: process.env, cwd: process.cwd() })).config.workspacePath,
		journalPath: () => schedulePath.activity,
		// Keyword-only runs MinSync too, as a keyword index; the progress screens name that stage by this switch.
		semanticSearch: () => {
			const configPath = autoragConfigPath();
			return !existsSync(configPath) || readAppIndexing(readRawConfigObject(configPath)).semanticSearch;
		},
		// The fs worker runs the checkbox-toggle refresh, so its pid marks that run as this app's own.
		ownPids: () => [workerHost.status().pid],
	});
	registerIndexActivityIpcHandlers(indexActivity);
	// Read by AI Search the moment a run takes the local track: the same activity, problem and source counts Settings → Indexing shows.
	const indexReadiness = createIndexReadiness({
		activity: () => indexActivity.snapshot(),
		problem: () => indexProblem.get(),
		sources: () => dataSources.list(),
	});
	const stopIndexActivity = indexActivity.start((snapshot) => {
		sendToMainWindow(INDEX_ACTIVITY_CHANNELS.changed, snapshot);
		// The OS-scheduled job finished a clean local refresh: whatever stopped the first index is over.
		if (snapshot.state === "done" && snapshot.origin === "scheduled" && snapshot.items.some((item) => item.kind === "local" && item.state === "done")) {
			indexProblem.clearFailure();
		}
	});
	app.once("will-quit", stopIndexActivity);
	const automations = createAutomationService({
		home: () => autoragHome(process.env, homedir()),
		// The daemon's login service records whichever node ran the install, so it is never this process's own binary.
		run: (args) => {
			const librarian = librarianCommand({ resourcesPath: process.resourcesPath, env: process.env, platform: process.platform });
			return runLibrarianCli(librarian.command, [...librarian.args, ...args], process.env);
		},
	});
	registerAutomationIpcHandlers(automations);
	registerDemoIpcHandlers(
		createDemoService({
			home: homedir(),
			downloads: knownFolder("downloads", join(homedir(), "Downloads")),
			platform: process.platform,
			automations,
			settings: settingsService,
		}),
	);
	registerLtrIpcHandlers(ltr);
	const stopAutomations = automations.start((snapshot) => {
		sendToMainWindow(AUTOMATION_CHANNELS.changed, snapshot);
	});
	app.once("will-quit", stopAutomations);
	registerOsRequestIpcHandlers(osRequests);
	// The in-app right-click → 서비스 submenu: what macOS offers for the selection, and performing one.
	registerServicesIpcHandlers(createServicesService());
	registerVersionDiffSummaryIpcHandlers(
		createVersionDiffSummaryService({
			defaultLanguage: () => currentLanguage,
		}),
	);
	// Renaming a file to another format's extension converts it (Filee); the settings are the shared AutoRAG config's `filee` block.
	registerConversionIpcHandlers(createFileeConversionService(() => readFileeSettings(autoragConfigPath())));
	// Remote access: the same Finder UI served to a browser when the setting is
	// on, each session with its own fs-worker client and its own watches.
	const remoteTargets = {
		fs: { summarizeVersionDiff: FS_CHANNELS.summarizeVersionDiff },
		settings: SETTINGS_CHANNELS,
		search: SEARCH_CHANNELS,
		interaction: INTERACTION_CHANNELS,
		account: ACCOUNT_CHANNELS,
		modelDownload: MODEL_DOWNLOAD_CHANNELS,
		errorFix: ERROR_FIX_CHANNELS,
		documentEditor: DOCUMENT_EDITOR_CHANNELS,
		appCustomizer: APP_CUSTOMIZER_CHANNELS,
		magicAction: MAGIC_ACTION_CHANNELS,
		automations: AUTOMATION_CHANNELS,
		demo: DEMO_CHANNELS,
		indexActivity: INDEX_ACTIVITY_CHANNELS,
		indexProblem: INDEX_PROBLEM_CHANNELS,
		appUpdate: APP_UPDATE_CHANNELS,
		toolVersions: TOOL_VERSIONS_CHANNELS,
		onboarding: ONBOARDING_CHANNELS,
		osRequests: OS_REQUEST_CHANNELS,
		services: SERVICES_CHANNELS,
		conversion: CONVERSION_CHANNELS,
		actions: ACTIONS_CHANNELS,
		analytics: ANALYTICS_CHANNELS,
		// A remote machine's Finder pastes files of a third machine (or of the viewer) by pulling them here; nothing else of the relay.
		remoteRelay: { pullPeerFiles: REMOTE_RELAY_CHANNELS.pullPeerFiles },
	} as const;
	const ensureRemoteHost = (): RemoteHost => {
		remoteHost ??= createRemoteHost({
			rendererRoot: join(import.meta.dirname, "../renderer"),
			stateDir: join(app.getPath("userData"), "settings"),
			host: "127.0.0.1",
			port: async () => (await settingsService.get()).remotePort,
			icons: iconProvider,
			workerHost,
			targets: remoteTargets,
			window: () => mainWindow,
			settings: () => settingsService.get(),
			onStatusChanged: (next) => {
				sendToAllWindows(REMOTE_CHANNELS.changed, next);
				remoteServing = next.serving;
				syncRemoteKeepAwake();
			},
		});
		return remoteHost;
	};
	async function applyRemoteAccess(enabled: boolean): Promise<void> {
		if (enabled) {
			await ensureRemoteHost().start();
			return;
		}
		await remoteHost?.stop();
	}
	const remoteStatus = (): Promise<RemoteAccessStatus> => ensureRemoteHost().status();
	ipcMain.handle(REMOTE_CHANNELS.status, () => remoteStatus());
	// The Settings switch reports the outcome as status (`serving` / `serverError`) instead of rejecting the call.
	ipcMain.handle(REMOTE_CHANNELS.start, async () => {
		await applyRemoteAccess(true).catch(() => undefined);
		return remoteStatus();
	});
	ipcMain.handle(REMOTE_CHANNELS.stop, async () => {
		await applyRemoteAccess(false);
		return remoteStatus();
	});
	ipcMain.handle(REMOTE_CHANNELS.startPairing, () => ensureRemoteHost().startPairing());
	ipcMain.handle(REMOTE_CHANNELS.devices, () => ensureRemoteHost().devices());
	ipcMain.handle(REMOTE_CHANNELS.renameDevice, (_event, id: string, label: string) => ensureRemoteHost().renameDevice(id, label));
	ipcMain.handle(REMOTE_CHANNELS.revokeDevice, (_event, id: string) => ensureRemoteHost().revokeDevice(id));
	ipcMain.handle(REMOTE_CHANNELS.revokeAllDevices, () => ensureRemoteHost().revokeAllDevices());
	ipcMain.handle(REMOTE_CHANNELS.refreshNetwork, () => ensureRemoteHost().refreshNetwork());
	ipcMain.handle(REMOTE_CHANNELS.startTunnel, () => ensureRemoteHost().startTunnel());
	ipcMain.handle(REMOTE_CHANNELS.stopTunnel, () => ensureRemoteHost().stopTunnel());
	ipcMain.handle(REMOTE_CHANNELS.loginTunnel, () => ensureRemoteHost().loginTunnel());
	// Dazzi E2EE relay: same-account machines browse each other, and agents reach this one, through the hosted relay.
	// Its calls run on their own fs-worker clients and only the read-only fs subset the relay service allows.
	const relayWorkers = new Map<string, ReturnType<typeof workerHost.remoteClient>>();
	const ensureLoopbackRemoteInfo = async (): Promise<{ readonly port: number; readonly token: string | null }> => {
		const host = ensureRemoteHost();
		let st = await host.status();
		if (!st.serving || st.port <= 0) {
			await host.start();
			st = await host.status();
		}
		if (!st.serving || st.port <= 0) throw new Error("local remote UI host is not running");
		let token: string | null = null;
		if (st.origin !== null) {
			try {
				token = new URL(st.origin).searchParams.get("token");
			} catch {
				token = null;
			}
		}
		return { port: st.port, token };
	};
	const loopbackProxyAgent = new HttpAgent({ keepAlive: true, maxSockets: 16 });
	const proxyToLocalUi = async (req: {
		readonly method: string;
		readonly path: string;
		readonly headers: Readonly<Record<string, string>>;
		readonly body: Buffer;
	}): Promise<{ status: number; headers: Record<string, string>; setCookies?: readonly string[]; body: Buffer }> => {
		const first = await forwardToLocalUi(req, await ensureLoopbackRemoteInfo());
		// A peer request refused right as the loopback host restarted (a new token) is sent once more with the current one,
		// so the remote screen never falls back to the pairing gate.
		if (req.headers["x-dazzi-e2ee-peer"] !== "1" || (first.status !== 401 && first.status !== 403)) return first;
		return forwardToLocalUi(req, await ensureLoopbackRemoteInfo());
	};
	const forwardToLocalUi = (
		req: { readonly method: string; readonly path: string; readonly headers: Readonly<Record<string, string>>; readonly body: Buffer },
		{ port, token }: { readonly port: number; readonly token: string | null },
	): Promise<{ status: number; headers: Record<string, string>; setCookies?: readonly string[]; body: Buffer }> => {
		const fwdHeaders: Record<string, string> = {};
		const isE2eePeer = req.headers["x-dazzi-e2ee-peer"] === "1";
		for (const [k, v] of Object.entries(req.headers)) {
			const lower = k.toLowerCase();
			if (lower === "host" || lower === "connection" || lower === "content-length" || lower === "x-dazzi-e2ee-peer") continue;
			fwdHeaders[lower] = v;
		}
		if (fwdHeaders["x-forwarded-host"]) fwdHeaders.host = fwdHeaders["x-forwarded-host"];
		if (isE2eePeer && token !== null) fwdHeaders["x-remote-token"] = token;
		if (req.body.length > 0) fwdHeaders["content-length"] = String(req.body.length);
		return new Promise((resolve, reject) => {
			const upstream = httpRequest(
				{ hostname: "127.0.0.1", port, method: req.method, path: req.path, headers: fwdHeaders, agent: loopbackProxyAgent },
				(res) => {
					const chunks: Buffer[] = [];
					res.on("data", (chunk: Buffer) => chunks.push(chunk));
					res.on("end", () => {
						const outHeaders: Record<string, string> = {};
						let setCookies: string[] | undefined;
						for (const [key, value] of Object.entries(res.headers)) {
							if (value === undefined) continue;
							const lower = key.toLowerCase();
							if (lower === "set-cookie") {
								setCookies = Array.isArray(value) ? value : [value];
								continue;
							}
							if (lower === "transfer-encoding" || lower === "connection" || lower === "content-length") continue;
							outHeaders[lower] = Array.isArray(value) ? value.join(", ") : value;
						}
						resolve({
							status: res.statusCode ?? 502,
							headers: outHeaders,
							...(setCookies !== undefined ? { setCookies } : {}),
							body: Buffer.concat(chunks),
						});
					});
				},
			);
			upstream.on("error", reject);
			if (req.body.length > 0) upstream.write(req.body);
			upstream.end();
		});
	};
	const remoteRelay = createE2eeRelayService({
		stateDir: join(app.getPath("userData"), "settings"),
		dispatchRemoteCall: createRemoteDispatcher({
			workerFor: (sessionId) => {
				let entry = relayWorkers.get(sessionId);
				if (entry === undefined) {
					entry = workerHost.remoteClient();
					relayWorkers.set(sessionId, entry);
				}
				return entry.client;
			},
			targets: {},
		}),
		readAccountToken: () => readDazziPlanCredential(getAgentDir()),
		proxyToLocalUi,
		localRendererRoot: join(import.meta.dirname, "../renderer"),
		subscribeUiEvents: (sessionId, listener) => ensureRemoteHost().subscribeUiEvents(sessionId, listener),
		transferLocal: (paths, destDir, op) => workerHost.client.call<FsBatchResult>(op, [paths, destDir]),
		mintUiPairing: async () => {
			await ensureLoopbackRemoteInfo();
			return ensureRemoteHost().startPairing();
		},
		readAutomationsSnapshot: () => automations.snapshot(),
		onStatusChanged: (next) => {
			sendToAllWindows(REMOTE_RELAY_CHANNELS.changed, next);
			remoteServing = next.state === "online";
			syncRemoteKeepAwake();
			if (next.state === "online") void ensureLoopbackRemoteInfo().catch(() => undefined);
		},
	});
	ipcMain.handle(REMOTE_RELAY_CHANNELS.status, () => remoteRelay.status());
	ipcMain.handle(REMOTE_RELAY_CHANNELS.connect, (_event, options?: RemoteRelayConnectOptions) => remoteRelay.connect(options));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.disconnect, () => remoteRelay.disconnect());
	ipcMain.handle(REMOTE_RELAY_CHANNELS.startPairing, () => remoteRelay.startPairing());
	ipcMain.handle(REMOTE_RELAY_CHANNELS.browsePeer, (_event, peerDeviceId: string, path: string) => remoteRelay.browsePeer(peerDeviceId, path));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.searchPeer, (_event, peerDeviceId: string, query: string, root?: string) => remoteRelay.searchPeer(peerDeviceId, query, root));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.previewPeer, (_event, peerDeviceId: string, path: string) => remoteRelay.previewPeer(peerDeviceId, path));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.automationsPeer, (_event, peerDeviceId: string) => remoteRelay.automationsPeer(peerDeviceId));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.openPeerUi, (_event, peerDeviceId: string) => remoteRelay.openPeerUi(peerDeviceId));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.closePeerUi, (_event, peerDeviceId: string) => remoteRelay.closePeerUi(peerDeviceId));
	const windowDrag = createWindowDrag({
		cursor: () => screen.getCursorScreenPoint(),
		every: (tick, ms) => {
			const timer = setInterval(tick, ms);
			return () => clearInterval(timer);
		},
	});
	ipcMain.on(WINDOW_DRAG_CHANNELS.start, (event) => {
		const owner = BrowserWindow.fromWebContents(event.sender);
		if (owner !== null) windowDrag.start(owner);
	});
	ipcMain.on(WINDOW_DRAG_CHANNELS.end, () => windowDrag.end());
	ipcMain.on(WINDOW_DRAG_CHANNELS.zoom, (event) => {
		const owner = BrowserWindow.fromWebContents(event.sender);
		if (owner !== null) windowDrag.zoom(owner);
	});
	ipcMain.handle(
		REMOTE_RELAY_CHANNELS.preparePeerQuickLook,
		(_event, peerDeviceId: string, remotePath: string, options?: { readonly forceDownload?: boolean }) =>
			remoteRelay.preparePeerQuickLook(peerDeviceId, remotePath, options),
	);
	ipcMain.handle(REMOTE_RELAY_CHANNELS.pullPeerFiles, (_event, refs: readonly string[], destDir: string, op: "copy" | "move") => remoteRelay.pullPeerFiles(refs, destDir, op));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.renamePeer, (_event, peerDeviceId: string, alias: string) => remoteRelay.renamePeer(peerDeviceId, alias));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.removePeer, (_event, peerDeviceId: string) => remoteRelay.removePeer(peerDeviceId));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.createAgentToken, (_event, mode: RelayAgentAccessMode, label?: string) => remoteRelay.createAgentToken(mode, label));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.revokeAgentToken, (_event, id: string) => remoteRelay.revokeAgentToken(id));
	ipcMain.handle(REMOTE_RELAY_CHANNELS.setAiAppMode, (_event, mode: RelayAgentAccessMode) => remoteRelay.setAiAppMode(mode));
	void remoteRelay.start().catch((error: unknown) => console.error("[relay] could not resume:", error instanceof Error ? error.message : error));
	app.once("will-quit", () => {
		void remoteRelay.stop();
		void remoteHost?.stop();
		remoteKeepAwake.release();
	});
	const settings = await settingsService.get();
	appliedLaunchAtLogin = settings.launchAtLogin;
	remoteKeepAwakeSetting = settings.remoteKeepAwake;
	syncRemoteKeepAwake();
	applyAppearance(settings.appearance);
	applyLanguage(settings.language);
	if (settings.dupeyScanIntervalMinutes !== DEFAULT_SCAN_INTERVAL_MINUTES) applyScanInterval(settings.dupeyScanIntervalMinutes);
	let notifiedUpdate: string | null = null;
	appUpdater = await createAppUpdateHost({
		isPackaged: app.isPackaged,
		platform: process.platform,
		resourcesPath: process.resourcesPath,
		executablePath: app.getPath("exe"),
		currentVersion: APP_VERSION,
		logPath: join(app.getPath("logs"), "updater.log"),
		autoInstall: async () => (await settingsService.get()).autoInstallUpdates,
		openExternal: (url) => shell.openExternal(url),
		onChange: (snapshot) => {
			sendToMainWindow(APP_UPDATE_CHANNELS.changed, snapshot);
			// One system notification per version: when it is installed-on-quit, or (notify mode) when it can be downloaded.
			const { state } = snapshot;
			const version = state.kind === "ready" || (state.kind === "available" && snapshot.mode === "notify") ? state.version : null;
			if (version === null || version === notifiedUpdate || !Notification.isSupported()) return;
			notifiedUpdate = version;
			const body = t(state.kind === "ready" ? "main.update.readyNotification" : "main.update.availableNotification", { version });
			new Notification({ title: APP_FULL_NAME, body }).show();
		},
	});
	registerAppUpdateIpcHandlers(appUpdater);
	installCheckForUpdatesMenuItem(appUpdater);
	appUpdater.start();
	const readLibrarianVersion = (): string => {
		try {
			const pkg = JSON.parse(readFileSync(join(app.getAppPath(), "node_modules", "@autorag", "librarian", "package.json"), "utf8")) as { version?: string };
			if (typeof pkg.version === "string" && pkg.version.length > 0) return pkg.version;
		} catch {
			// fall back to pin
		}
		return toolPins.librarian.version;
	};
	const toolVersions = createToolVersionsService({
		appVersion: app.isPackaged ? app.getVersion() : APP_VERSION,
		librarianVersion: readLibrarianVersion(),
		resourcesPath: process.resourcesPath,
		env: process.env,
		getModel: async () => {
			try {
				const raw = JSON.parse(readFileSync(autoragConfigPath(), "utf8")) as Record<string, unknown>;
				return localEmbeddingModel(raw) ?? DEFAULT_LOCAL_EMBEDDING_MODEL;
			} catch {
				return DEFAULT_LOCAL_EMBEDDING_MODEL;
			}
		},
		daemonStatus: embeddingDaemonStatus,
		restartDaemon: restartEmbeddingDaemon,
	});
	registerToolVersionsIpcHandlers(toolVersions);
	// Check tools/manifest.json vs pins and running daemon health on launch; never kills user-started daemons or reindexes.
	void toolVersions.get().then(
		(snapshot) => {
			if (snapshot.manifestDrift.length > 0) {
				console.warn(
					`[tools] manifest drift vs pins: ${snapshot.manifestDrift.map((d) => `${d.name} (pinned ${d.pinned}, manifest ${d.manifest ?? "missing"})`).join(", ")}`,
				);
			}
			if (snapshot.daemon.outdated) {
				console.warn(
					`[tools] running embedding daemon ${snapshot.daemon.version} is older than pinned ${snapshot.daemon.pinnedVersion} (owned=${snapshot.daemon.owned}, port=${snapshot.daemon.port})`,
				);
			}
		},
		() => undefined,
	);
	const userDataDir = app.getPath("userData");
	const supportedExtensions = supportedExtensionsFromRegistry(createDefaultParserRegistry());
	const scanOptions = { supportedExtensions, maxSourceBytes: DEFAULT_MAX_SOURCE_BYTES };
	const scanCoordinator = createFolderScanCoordinator({
		options: scanOptions,
		...(process.platform === "darwin" ? { listDatalessPaths: listMacDatalessPaths } : {}),
		// Nothing streams a scan to the renderer any more: the first run waits for the totals it feeds.
		emit: () => undefined,
	});
	// "AI로 해결하기": the error-fix helper runs on the AI Search model and repairs the shared config and the index.
	registerErrorFixIpcHandlers(
		createErrorFixService({
			send: (event) => sendToMainWindow(ERROR_FIX_CHANNELS.event, event),
			resolveModel: () => resolveConfiguredSessionModel(process.env, process.cwd(), getAgentDir()),
			agentDir: getAgentDir(),
			env: process.env,
			cwd: process.cwd(),
			language: () => currentLanguage,
			config: autoRagConfig,
			diagnostics: async () => {
				const [model, sources] = await Promise.all([settingsService.modelsResolve(), dataSources.list()]);
				return {
					model: model.error !== null ? { error: model.error } : model.model === null ? null : { provider: model.model.provider, id: model.model.modelId, signedIn: model.model.auth.present },
					sources: sources.error !== null ? { error: sources.error } : sources.sources.map((source) => ({ id: source.id, type: source.type, enabled: source.enabled, install: source.install.state, index: source.index.state, indexDetail: source.index.detail })),
					localIndex: sources.local,
					indexProblem: indexProblem.get(),
				};
			},
			refreshIndex: () => runLocalIndex("manual-refresh", undefined, busyResult(undefined), recordLocalRun),
			// An open chat's agent was built on the old config; the next question rebuilds it and resumes the conversation.
			onConfigChanged: () => void searchService.resetAgents(),
		}),
	);
	const customizerPlaces = createPlaces({
		homeDir: home,
		platform: process.platform,
		...(knownFolders === undefined ? {} : { knownFolders }),
	});
	const customizerTags = createFinderTags({ homeDir: home, platform: process.platform });
	const appCustomizerService = createAppCustomizerService({
		send: (event) => sendToMainWindow(APP_CUSTOMIZER_CHANNELS.event, event),
		resolveModel: () => resolveConfiguredSessionModel(process.env, process.cwd(), getAgentDir()),
		agentDir: getAgentDir(),
		env: process.env,
		cwd: process.cwd(),
		homeDir: home,
		language: () => currentLanguage,
		settings: settingsService,
		importCustomProvider: (input) => providerAuth.importCustom(input),
		listLocations: () => customizerPlaces.list().catch(() => []),
		listTags: () => customizerTags.catalog().then((catalog) => catalog.tags.filter((tag) => tag.sidebar), () => []),
	});
	registerAppCustomizerIpcHandlers(appCustomizerService);
	app.once("will-quit", () => appCustomizerService.dispose());
	// Each finished right-click run is kept for the 자동화 tab's status dot and 실행 기록.
	const magicActionRuns = createMagicActionRunLog({ file: join(app.getPath("userData"), "magic-action-runs.json") });
	const magicActionService = createMagicActionService({
		send: (event) => {
			magicActionRuns.record(event);
			sendToMainWindow(MAGIC_ACTION_CHANNELS.event, event);
		},
		resolveModel: () => resolveConfiguredSessionModel(process.env, process.cwd(), getAgentDir()),
		agentDir: getAgentDir(),
		env: process.env,
		homeDir: home,
		language: () => currentLanguage,
		settings: settingsService,
	});
	registerMagicActionIpcHandlers(magicActionService, chatStore, magicActionRuns);
	app.once("will-quit", () => magicActionService.dispose());
	const documentEditWriteJudge = createWriteJudge({
		resolveBackends: () =>
			resolveDecisionBackendsForConfig(resolveConfigReadOnly({ flags: {}, env: process.env, cwd: process.cwd() }), process.env, process.cwd()),
	});
	const pdfEditorIo = createPdfEditorIo(join(app.getPath("userData"), "pdf-editor-backups"));
	const stopPdfChanged = pdfEditorIo.onChanged((event) => {
		sendToMainWindow(DOCUMENT_EDITOR_CHANNELS.pdfChanged, event);
	});
	app.once("will-quit", stopPdfChanged);
	const documentEditService = createDocumentEditService({
		resolveModel: () => resolveConfiguredSessionModel(process.env, process.cwd(), getAgentDir()),
		agentDir: getAgentDir(),
		env: process.env,
		homeDir: home,
		language: () => currentLanguage,
		backupDir: join(app.getPath("userData"), "document-edit-backups"),
		writeJudge: documentEditWriteJudge,
		pdfIo: pdfEditorIo,
	});
	setQuickLookDocumentEdit(documentEditService);
	const pdfAssets = createPdfAssetBridge();
	// The main AI agent delegates PDF edits to the same agent the editor's sidebar runs (librarian host subagent).
	pdfEditorSubagent = createPdfEditorSubagent({
		service: documentEditService,
		// Always keep the untouched original next to a PDF the main agent edits (원본 / original / オリジナル / 原件).
		saveOriginalCopy: createOriginalCopier({ withLock: pdfEditorIo.withLock, label: () => t("documentEditor.pdf.originalCopyLabel") }),
		renderAsset: (request, tag) => pdfAssets.request(mainWindow?.webContents, request, tag),
	});
	registerDocumentEditorIpcHandlers(
		documentEditService,
		pdfEditorIo,
		(event) => sendToMainWindow(DOCUMENT_EDITOR_CHANNELS.aiEvent, event),
		async () => {
			const options: OpenDialogOptions = {
				title: t("documentEditor.pdf.mergePickerTitle"),
				buttonLabel: t("documentEditor.pdf.mergeAction"),
				properties: ["openFile", "multiSelections"],
				filters: [{ name: "PDF", extensions: ["pdf"] }],
			};
			const parent = mainWindow;
			const result = parent === null || parent.isDestroyed() ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options);
			return result.canceled ? [] : result.filePaths;
		},
		pdfAssets,
		async ({ defaultPath, format }) => {
			const filters =
				format === "jpeg"
					? [{ name: "JPEG", extensions: ["jpg", "jpeg"] }]
					: format === "webp"
						? [{ name: "WebP", extensions: ["webp"] }]
						: [{ name: "PNG", extensions: ["png"] }];
			const parent = mainWindow;
			const result =
				parent === null || parent.isDestroyed()
					? await dialog.showSaveDialog({ defaultPath, filters })
					: await dialog.showSaveDialog(parent, { defaultPath, filters });
			return result.canceled ? null : (result.filePath ?? null);
		},
		createImageAssetBridge(),
		(event) => sendToMainWindow(DOCUMENT_EDITOR_CHANNELS.imageChanged, event),
		(sourcePath, savedPath) =>
			workerHost.client.call("linkDerivedVersion", [sourcePath, savedPath]).then(() => undefined),
	);
	// One cached promise: a device id is stable for the process lifetime, and probes must not re-run per call.
	let deviceIdPromise: Promise<string> | null = null;
	const getDeviceId = (): Promise<string> => {
		deviceIdPromise ??= resolveAnonymousDeviceId({ platform: process.platform, home, env: process.env, packaged: app.isPackaged });
		return deviceIdPromise;
	};
	const accountService = createAccountService({
		env: process.env,
		credentials,
		cachePath: join(app.getPath("userData"), "account.json"),
		configPath: autoragConfigPath(),
		deviceId: getDeviceId,
		openExternal: (url) => shell.openExternal(url),
		send: sendToMainWindow,
		// The picker lists the plan's models from the runtime's catalog. Sign-in always refreshes it from the server;
		// the picker also re-reads it (throttled) whenever it opens, so a model added later needs no new sign-in.
		onSignedIn: () => providerAuth.syncAutoragCatalog(),
		// A chat agent built on the guest key keeps that key for Jev, rerank and decomposition; sign-in, sign-out or a dropped
		// guest key must reach the next question, so idle agents are rebuilt (their conversation resumes from its file).
		onCredentialChanged: () => {
			void searchService.resetAgents();
			void remoteRelay.handleAccountChanged();
		},
	});
	registerAccountIpcHandlers(accountService);
	// Dictation for AI Search: the hosted speech-to-text endpoint with the account key, and the OS microphone permission.
	registerVoiceIpcHandlers(
		createVoiceService({
			env: process.env,
			readKey: () => readDazziPlanCredential(getAgentDir()),
			microphone: systemMicrophoneAccess({
				platform: process.platform,
				preferences: systemPreferences,
				openExternal: (url) => shell.openExternal(url),
			}),
		}),
	);
	// A fresh, unauthenticated launch provisions anonymous guest access so the plan's models work before sign-in.
	void accountService
		.refresh()
		.then((status) => {
			if (status.state === "signedOut") void accountService.ensureGuestAccess().catch(() => undefined);
		})
		.catch(() => undefined);
	app.once("will-quit", () => void accountService.dispose());
	powerMonitor.on("resume", () => void remoteRelay.handleNetworkResume());

	const firstRun: FirstRunService = createFirstRunService({
		userDataDir,
		env: process.env,
		cwd: process.cwd(),
		platform: process.platform,
		home,
		knownFolders: {
			desktop: knownFolder("desktop", join(home, "Desktop")),
			documents: knownFolder("documents", join(home, "Documents")),
			downloads: knownFolder("downloads", join(home, "Downloads")),
		},
		iCloudDrivePath: fixtureHome === null && process.platform === "darwin" ? join(home, "Library", "Mobile Documents", "com~apple~CloudDocs") : null,
		// A fixture home offers only its own folders, like iCloud Drive above.
		...(fixtureHome === null ? {} : { cloudFolders: () => [] }),
		configPath: autoragConfigPath(),
		resolveWorkspacePath: async () => (await resolveEffectiveConfig({ env: process.env, cwd: process.cwd() })).config.workspacePath,
		refresh: (methods) => runLocalIndex("onboarding-index", methods, busyResult(methods)),
		recordIndex: (outcome) => indexProblem.record(outcome),
		// The first run indexes its folders and, on the same run, scans them for duplicates so the tour can show a family.
		scanFolders: (paths) => scanCoordinator.start(paths),
		folderTotals: (paths) => scanCoordinator.totalFiles(paths),
		scanFailed: (path) => scanCoordinator.cached(path)?.error !== null && scanCoordinator.cached(path)?.error !== undefined,
		refreshDuplicates: async () => {
			await workerHost.client.call("refreshVersionFamilies");
		},
		resolveModel: () => resolveConfiguredSessionModel(process.env, process.cwd(), getAgentDir()),
		// Through Pi's runtime, which authenticates the plan's OAuth credential; a bare `completeSimple` has no key for it.
		complete: async (model, context, options) => (await openPlanRuntime(getAgentDir(), process.env)).completeSimple(model, context, options),
		// The tour's question is verified with model-free keyword retrieval over the config the app actually runs with.
		retrieve: async (query, options) => {
			const { config } = await resolveEffectiveConfig({ env: process.env, cwd: process.cwd() });
			const { results } = await new AutoRAGLite(config).retrieve(query, options);
			return results;
		},
		// Jev scores each question (a real person would recognise it as theirs, and only their own document answers it).
		judgeDemoQuestions: createDemoQuestionJudge({
			env: process.env,
			agentDir: getAgentDir(),
			model: () => {
				const jev = existsSync(autoragConfigPath()) ? readRawConfigObject(autoragConfigPath()).jev : undefined;
				return typeof jev === "object" && jev !== null && "backend" in jev && jev.backend === "dazzi" && "model" in jev && typeof jev.model === "string" ? jev.model : undefined;
			},
		}),
		// The tour's question is answered by the real AI Search agent before it is offered, so what the tour types is proven to answer.
		answerDemoQuestion: (question, signal) => answerQuestion(createDefaultAgentFactory({ sessionDir: chatSessionsDirectory }), question, signal),
		scanOptions,
		language: () => currentLanguage,
		send: sendToMainWindow,
		openExternal: (url) => shell.openExternal(url),
		pickPaths: async (kind) => {
			const options: OpenDialogOptions = {
				title: t("main.dialogs.chooseExcludeTitle"),
				buttonLabel: t("main.dialogs.addButton"),
				properties: [
					...(kind === "file" ? (["openFile"] as const) : kind === "folder" ? (["openDirectory"] as const) : (["openFile", "openDirectory"] as const)),
					"multiSelections",
				],
			};
			const parent = mainWindow;
			const result = parent === null || parent.isDestroyed() ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options);
			return result.canceled ? [] : result.filePaths;
		},
		pickFolders: async () => {
			const options: OpenDialogOptions = {
				title: t("main.dialogs.chooseFolderTitle"),
				buttonLabel: t("main.dialogs.addButton"),
				properties: ["openDirectory", "multiSelections", "createDirectory"],
			};
			const parent = mainWindow;
			const result = parent === null || parent.isDestroyed() ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options);
			return result.canceled ? [] : result.filePaths;
		},
		startPowerSaveBlocker: () => powerSaveBlocker.start("prevent-app-suspension"),
		stopPowerSaveBlocker: (id) => powerSaveBlocker.stop(id),
		probeFullDiskAccess: () => probeFullDiskAccess(home),
		// A fresh unauthenticated launch provisions the guest credential + plan models before indexing and the tour.
		ensureModelAccess: () => accountService.ensureGuestAccess(),
		onComplete: () => {
			analytics.track("onboarding_completed", {});
		},
	});
	const revealBackdrop = createElectronRevealBackdrop(() => mainWindow);
	registerOnboardingIpcHandlers(firstRun, (frame) => revealBackdrop.setFrame(frame));
	app.on("before-quit", () => revealBackdrop.clear());
	let quittingApp = false;
	let quittingForUpdate = false;
	whenQuitting(() => {
		quittingApp = true;
	});
	nativeAutoUpdater.once("before-quit-for-update", () => {
		quittingForUpdate = true;
	});
	/** Closing the last window while the first index runs would stop it, so that close asks first. */
	const confirmLastClose = (window: BrowserWindow, event: Electron.Event): void => {
		const decision = closeDecision({ indexing: firstRun.isIndexing(), windowsOpen: appWindows().length, updating: quittingForUpdate });
		if (decision === "allow") return;
		event.preventDefault();
		void dialog
			.showMessageBox(window, {
				type: "warning",
				buttons: [t("main.dialogs.quitButton"), t("main.dialogs.continueButton")],
				defaultId: 1,
				cancelId: 1,
				message: t("main.dialogs.indexingInProgress"),
				detail: t("main.dialogs.indexingQuitDetail"),
			})
			.then((result) => {
				if (result.response === 0 && !window.isDestroyed()) window.destroy();
			});
	};
	const openFinderWindow = (): BrowserWindow => {
		// The flag only reaches a window opened while the first run is still pending; `load` stays authoritative.
		const window = createAppWindow(devLabel, currentAppearance, firstRun.pending());
		const clearWatchSet = (): void => {
			void workerHost.client.call("setWatchSet", [[]]);
		};
		window.webContents.on("render-process-gone", clearWatchSet);
		window.webContents.on("destroyed", clearWatchSet);
		window.on("close", (event) => confirmLastClose(window, event));
		return window;
	};
	/** Open the Finder if it is not on screen (never while the app is quitting/updating). */
	const openWindows = (): void => {
		if (quittingApp) return;
		if (mainWindow === null || mainWindow.isDestroyed()) mainWindow = openFinderWindow();
	};
	setQuickLookEditHandoff((filePath, owner) => {
		if (mainWindow !== null && !mainWindow.isDestroyed() && owner === mainWindow) {
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.show();
			mainWindow.focus();
			mainWindow.webContents.send(PREVIEW_CHANNELS.openEdit, filePath);
			return;
		}
		if (quittingApp) return;
		if (mainWindow === null || mainWindow.isDestroyed()) {
			mainWindow = openFinderWindow();
			mainWindow.webContents.once("did-finish-load", () => {
				if (mainWindow !== null && !mainWindow.isDestroyed()) {
					mainWindow.webContents.send(PREVIEW_CHANNELS.openEdit, filePath);
				}
			});
		} else {
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.show();
			mainWindow.focus();
			mainWindow.webContents.send(PREVIEW_CHANNELS.openEdit, filePath);
		}
	});
	openWindows();
	// A first index the person left running behind the app (they started it early) and a quit cut short carries on here.
	firstRun.resumeIndexing();
	// A Dock click only brings the window back when none is left.
	app.on("activate", () => {
		if (!quittingApp && appWindows().length === 0) openWindows();
	});
	// Menu requests: queue the cold-start request, then serve the ones the running app receives.
	onOsRequestQueued = () => {
		if (quittingApp) return;
		if (mainWindow === null || mainWindow.isDestroyed()) {
			mainWindow = openFinderWindow();
		} else {
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.show();
			mainWindow.focus();
		}
		// The request came from another app (Finder / Explorer), which owns the foreground.
		app.focus({ steal: true });
		sendToMainWindow(OS_REQUEST_CHANNELS.available, null);
	};
	if (launchRequest !== null) void osRequests.push(launchRequest);
	for (const early of earlyExternalRequests.splice(0)) void osRequests.push(early);
	// The quick-search launcher: a system-wide shortcut summons it over any app (Settings → General).
	const launcher: QuickSearchWindow = createQuickSearchWindow({
		preload: join(import.meta.dirname, "../preload/quick-search.mjs"),
		appearance: () => currentAppearance,
		language: () => currentLanguage,
		loadPage: (window) => loadRendererPage(window, "quick-search.html"),
		revealInApp: (path) => osRequests.push({ action: "reveal", paths: [path] }),
		// Same checks as `dazzi --ask`: a blank, oversized, or NUL-carrying question queues nothing.
		ask: (query) => {
			const request = normalizeOsLaunchRequest({ action: "ask", paths: [], query });
			if (request !== null) void osRequests.push(request);
		},
		attach: (paths) => osRequests.push({ action: "ask", paths }),
		status: () => quickSearchShortcut?.status() ?? { registered: false, error: null },
		setRecording: (recording) => quickSearchShortcut?.setPaused(recording),
		// Above the launcher, which sits at `pop-up-menu` on macOS and `screen-saver` on Windows.
		attachPreview: (owner, onWindowCreated) => attachQuickLook(owner, { ...quickLookOptions(currentAppearance), level: "screen-saver", closeWithOwner: true, onWindowCreated }),
		// Defer creating the hidden launcher renderer until the first shortcut press (~140 MB RAM saved at startup).
		lazy: true,
		hidePreview: (owner) => hideQuickLookOf(owner),
	});
	quickSearchShortcut = createQuickSearchShortcut({
		register: (accelerator, callback) => globalShortcut.register(accelerator, callback),
		unregister: (accelerator) => globalShortcut.unregister(accelerator),
		onPress: () => launcher.toggle(),
	});
	quickSearchShortcut.apply(settings.quickSearch);
	// Windows and Linux quit when the last app window closes; the hidden launcher must not keep the app alive.
	app.on("browser-window-created", (_event, created) => {
		created.once("closed", () => {
			if (process.platform !== "darwin" && appWindows().length === 0) launcher.destroy();
		});
	});
	app.once("will-quit", () => {
		quickSearchShortcut?.dispose();
		launcher.destroy();
	});
	if (settings.osMenuIntegration) {
		// Refresh on every start: the executable path or interface language may have changed.
		osMenu.install(menuLabels(settings.language)).catch((error: unknown) => console.error("[os-menu] refresh failed:", error));
	}
	if (settings.defaultFileManager) {
		defaultFileManager
			.syncOnStartup({
				enabled: settings.defaultFileManager,
				interceptReveal: settings.defaultFileManagerInterceptReveal,
			})
			.catch((error: unknown) => console.error("[default-file-manager] startup sync failed:", error));
	}
	app.once("will-quit", () => defaultFileManager.dispose());
	app.once("will-quit", () => void providerAuthService?.dispose());
	// Audit the OS refresh job on startup and periodically: self-heal a missing/outdated job when the config wants one,
	// and broadcast schedule status changes so the Notification Center surfaces stalled/failing/conflicting routines.
	const stopRefreshScheduleMonitor = refreshScheduleMonitor.start();
	app.once("will-quit", stopRefreshScheduleMonitor);
	app.once("will-quit", () => void listener?.close());
	// The worker's native watcher must finish unsubscribing before its Node
	// environment is torn down (an unsubscribe completing inside
	// `FreeEnvironment` aborts that process). Hold the quit until the worker
	// has released its watches, bounded so a stuck worker never blocks
	// quitting. Every other `will-quit` listener has already run and the
	// windows are closed by now, so the quit finishes with `app.exit` —
	// re-entering `app.quit()` from inside its own quit can stall the teardown.
	app.once("will-quit", (event) => {
		event.preventDefault();
		// minsync outlives the app and keeps its lock; stop it so the next launch can resume instead of failing on the lock.
		void runQuitCleanup({
			tasks: [stopEmbeddingDaemon().then(() => terminateMinSyncChildren()), workerHost.dispose(), analytics.shutdown(), searchService.dispose(), documentEditService.dispose(), pdfEditorIo.dispose()],
			onError: (error) => console.error("[fs-worker] dispose on quit failed:", error),
			onExit: () => app.exit(0),
		});
	});
});

app.on("window-all-closed", () => {
	if (process.platform !== "darwin") {
		app.quit();
	}
});

