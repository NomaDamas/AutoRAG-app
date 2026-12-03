/**
 * The quick-search launcher window: a small frameless window a system-wide shortcut summons over whatever app is in
 * front (Raycast / Spotlight style). It is created hidden at startup, so a press only has to place and show it.
 *
 * macOS gets a `panel` window, which floats over full-screen apps and appears on every Space without activating the
 * app; hiding just the panel returns keyboard focus to whatever app stayed frontmost without disturbing Dazzi's own
 * windows. Windows gets an always-on-top window without a taskbar button and minimizes before hiding on `restore` so
 * the previous window regains the foreground.
 *
 * Space previews the focused row in a Quick Look panel of the launcher's own (`attachPreview`), floated above it. Focus
 * moving between the launcher and that panel is not a dismissal; focus leaving both is.
 */

import { BrowserWindow, ipcMain, screen } from "electron";
import { LANGUAGE_FLAG } from "../shared/language-contract";
import { QUICK_SEARCH_CHANNELS, type QuickSearchHideMode, type QuickSearchMaterial, type QuickSearchStatus } from "../shared/quick-search-contract";
import type { AppSettings } from "../shared/settings-contract";
import { loadGlassAddon } from "./mac-glass";
import { applyLauncherMaterial, LAUNCHER_CORNER_RADIUS, launcherWindowOptions } from "./quick-search-material";
import { whenQuitting } from "./quit-signal";

export const QUICK_SEARCH_WIDTH = 750;
export const QUICK_SEARCH_HEIGHT = 475;
/** The launcher's top edge sits this far down the work area, like Spotlight's. */
const TOP_FRACTION = 0.2;

export interface QuickSearchWindowDeps {
	readonly preload: string;
	readonly appearance: AppSettings["appearance"] | (() => AppSettings["appearance"]);
	readonly language: AppSettings["language"] | (() => AppSettings["language"]);
	readonly loadPage: (window: BrowserWindow) => void;
	/** Show this path selected in the Dazzi Finder (the os-request `reveal` path). */
	readonly revealInApp: (path: string) => Promise<void>;
	/** A new AI Search tab asks the question. */
	readonly ask: (query: string) => void;
	/** The paths become drafts of the nearest AI Search tab. */
	readonly attach: (paths: readonly string[]) => Promise<void>;
	/** Settings' status read and its recording pause, answered by the global shortcut. */
	readonly status: () => QuickSearchStatus;
	readonly setRecording: (recording: boolean) => void;
	/**
	 * Registers the launcher's own Quick Look session. With `lazy` its BrowserWindow is only built on the first Space press, so
	 * `onWindowCreated` hands the window over when that happens (the launcher listens for its blur to dismiss itself).
	 */
	readonly attachPreview: (owner: BrowserWindow, onWindowCreated: (preview: BrowserWindow) => void) => BrowserWindow | null;
	/**
	 * Defer creating the hidden launcher BrowserWindow until the first `toggle()`.
	 * Saves ~130-150 MB of renderer RAM at startup when the global launcher shortcut is unused.
	 */
	readonly lazy?: boolean;
	/** Closes the launcher's Quick Look panel, if it is open. */
	readonly hidePreview: (owner: BrowserWindow) => void;
}

/** How long focus may take to land on the other window before a blur counts as leaving Dazzi. */
const FOCUS_SETTLE_MS = 80;
/**
 * On Windows, summoning via global Alt+Space over another app can emit a transient blur while Alt releases or
 * while the newly created window settles focus. Ignore blur-dismissals during this short window so the launcher
 * does not immediately hide itself on summon.
 */
const WINDOWS_SUMMON_GRACE_MS = 200;

export interface QuickSearchWindow {
	/** The shortcut's action: show and focus the launcher, or hide it when it is already in front. */
	toggle(): void;
	/** Ends the window and its IPC (quit). */
	destroy(): void;
}

/** Where the launcher goes: centred on the display's work area, a fifth of the way down. */
export function launcherBounds(workArea: Electron.Rectangle): Electron.Rectangle {
	const width = Math.min(QUICK_SEARCH_WIDTH, workArea.width);
	const height = Math.min(QUICK_SEARCH_HEIGHT, workArea.height);
	return {
		x: Math.round(workArea.x + (workArea.width - width) / 2),
		y: Math.round(workArea.y + Math.min(workArea.height * TOP_FRACTION, workArea.height - height)),
		width,
		height,
	};
}

function isPathList(value: unknown): value is readonly string[] {
	return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item.length > 0);
}

export function createQuickSearchWindow(deps: QuickSearchWindowDeps): QuickSearchWindow {
	const darwin = process.platform === "darwin";
	let window: BrowserWindow | null = null;
	let loaded: Promise<void> = Promise.resolve();
	let preview: BrowserWindow | null = null;
	let material: QuickSearchMaterial = "solid";
	let blurTimer: ReturnType<typeof setTimeout> | null = null;
	let summonGraceUntil = 0;
	let destroyed = false;
	/** Set when the app starts to quit (see {@link whenQuitting}): the quit closes every window, and this one must not refuse. */
	let quitting = false;
	whenQuitting(() => {
		quitting = true;
	});

	const clearBlurTimer = (): void => {
		if (blurTimer !== null) {
			clearTimeout(blurTimer);
			blurTimer = null;
		}
	};

	const resolveAppearance = (): AppSettings["appearance"] => (typeof deps.appearance === "function" ? deps.appearance() : deps.appearance);
	const resolveLanguage = (): AppSettings["language"] => (typeof deps.language === "function" ? deps.language() : deps.language);

	const create = (): BrowserWindow => {
		const appearance = resolveAppearance();
		const language = resolveLanguage();
		const created = new BrowserWindow({
			show: false,
			width: QUICK_SEARCH_WIDTH,
			height: QUICK_SEARCH_HEIGHT,
			frame: false,
			resizable: false,
			// Windows minimizes it on a dismissal, which is what hands the foreground back (see `hide`).
			minimizable: !darwin,
			maximizable: false,
			fullscreenable: false,
			skipTaskbar: true,
			alwaysOnTop: true,
			hasShadow: true,
			title: "Quick Search",
			...launcherWindowOptions(process.platform, appearance === "dark"),
			webPreferences: {
				preload: deps.preload,
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: false,
				spellcheck: false,
				backgroundThrottling: true,
				additionalArguments: [`--autorag-appearance=${appearance}`, `${LANGUAGE_FLAG}${language}`],
			},
		});
		// Assign before loading so synchronous preload IPC (`quick-search:material`) always sees the live sender.
		window = created;
		// The material goes in before the page loads: the preload reads which one it got to draw the rest of the sheet.
		material = applyLauncherMaterial(
			{ platform: process.platform, handle: created.getNativeWindowHandle(), setVibrancy: (type) => created.setVibrancy(type) },
			loadGlassAddon(),
			LAUNCHER_CORNER_RADIUS,
		);
		// Above full-screen apps and on every Space / virtual desktop, like the system's own search.
		created.setAlwaysOnTop(true, darwin ? "pop-up-menu" : "screen-saver");
		if (process.platform !== "win32") {
			created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
		}
		if (darwin) created.setWindowButtonVisibility(false);
		created.webContents.on("will-navigate", (event) => event.preventDefault());
		created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		// Clicking anywhere else dismisses it; that click already gave the other app the foreground. Focus that went
		// to the launcher's own preview stays inside the launcher, so the check waits for it to land.
		const dismissIfFocusLeft = (): void => {
			if (Date.now() < summonGraceUntil) return;
			clearBlurTimer();
			blurTimer = setTimeout(() => {
				blurTimer = null;
				if (created.isDestroyed() || !created.isVisible()) return;
				if (Date.now() < summonGraceUntil) return;
				const focused = BrowserWindow.getFocusedWindow();
				if (focused !== null && (focused === created || focused === preview)) return;
				deps.hidePreview(created);
				created.hide();
			}, FOCUS_SETTLE_MS);
		};
		created.on("blur", dismissIfFocusLeft);
		created.on("focus", clearBlurTimer);
		// The window is reused: closing it (⌘W, Alt+F4) only hides it. A quit closes it for real, or the quit would stall.
		created.on("close", (event) => {
			if (destroyed || quitting) return;
			event.preventDefault();
			hide("restore");
		});
		loaded = new Promise<void>((resolve) => created.webContents.once("did-finish-load", () => resolve()));
		deps.loadPage(created);
		const adopt = (panel: BrowserWindow): void => {
			preview = panel;
			panel.on("blur", dismissIfFocusLeft);
			panel.on("focus", clearBlurTimer);
		};
		const attached = deps.attachPreview(created, adopt);
		if (attached !== null) adopt(attached);
		return created;
	};

	const hide = (mode: QuickSearchHideMode): void => {
		clearBlurTimer();
		const current = window;
		if (current === null || current.isDestroyed() || !current.isVisible()) return;
		// Windows activates nothing when the foreground window hides (measured: the foreground title went empty, or
		// stayed "Quick Search"). Minimizing first makes it activate the next window in z-order, which is the app the
		// person summoned the launcher over; the next summon restores the window before showing it. On macOS the
		// launcher is a non-activating `panel`, so hiding only this window hands key focus back without calling
		// `app.hide()` (which would hide every other open Dazzi window too).
		// The preview closes first, while the launcher is still up: on Windows it is an owned window, and one the system
		// hides along with its minimizing owner stayed drawn on screen as a blank box over every app after it was gone.
		deps.hidePreview(current);
		if (mode === "restore" && process.platform === "win32") current.minimize();
		current.hide();
	};

	const fromLauncher = (sender: Electron.WebContents): boolean => window !== null && !window.isDestroyed() && sender === window.webContents;
	ipcMain.on(QUICK_SEARCH_CHANNELS.hide, (event, mode: unknown) => {
		if (fromLauncher(event.sender)) hide(mode === "handoff" ? "handoff" : "restore");
	});
	ipcMain.on(QUICK_SEARCH_CHANNELS.material, (event) => {
		event.returnValue = fromLauncher(event.sender) ? material : "solid";
	});
	ipcMain.handle(QUICK_SEARCH_CHANNELS.revealInApp, async (event, path: unknown) => {
		if (!fromLauncher(event.sender) || typeof path !== "string" || path.length === 0) return;
		hide("handoff");
		await deps.revealInApp(path);
	});
	ipcMain.handle(QUICK_SEARCH_CHANNELS.ask, (event, query: unknown) => {
		if (!fromLauncher(event.sender) || typeof query !== "string") return;
		hide("handoff");
		deps.ask(query);
	});
	ipcMain.handle(QUICK_SEARCH_CHANNELS.attach, async (event, paths: unknown) => {
		if (!fromLauncher(event.sender) || !isPathList(paths)) return;
		hide("handoff");
		await deps.attach(paths);
	});
	ipcMain.handle(QUICK_SEARCH_CHANNELS.status, () => deps.status());
	ipcMain.handle(QUICK_SEARCH_CHANNELS.recording, (_event, recording: unknown) => deps.setRecording(recording === true));

	if (deps.lazy !== true) window = create();

	return {
		toggle() {
			if (destroyed || quitting) return;
			const createdNow = window === null || window.isDestroyed();
			if (createdNow) window = create();
			const current = window;
			if (current === null) return;
			if (!createdNow && current.isVisible() && (current.isFocused() || preview?.isFocused() === true)) {
				hide("restore");
				return;
			}
			clearBlurTimer();
			if (process.platform === "win32") summonGraceUntil = Date.now() + WINDOWS_SUMMON_GRACE_MS;
			const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
			if (current.isMinimized()) current.restore();
			current.setBounds(launcherBounds(display.workArea));
			// On Windows, minimize()+hide() can drop WS_EX_TOPMOST; re-assert before showing and moveTop() after.
			if (process.platform === "win32") current.setAlwaysOnTop(true, "screen-saver");
			current.show();
			if (process.platform === "win32") current.moveTop();
			current.focus();
			current.webContents.focus();
			if (createdNow) {
				void loaded.then(() => {
					if (!current.isDestroyed() && current.isVisible()) {
						current.focus();
						current.webContents.focus();
						current.webContents.send(QUICK_SEARCH_CHANNELS.shown);
					}
				});
			} else {
				current.webContents.send(QUICK_SEARCH_CHANNELS.shown);
			}
		},
		destroy() {
			destroyed = true;
			clearBlurTimer();
			for (const channel of [QUICK_SEARCH_CHANNELS.revealInApp, QUICK_SEARCH_CHANNELS.ask, QUICK_SEARCH_CHANNELS.attach, QUICK_SEARCH_CHANNELS.status, QUICK_SEARCH_CHANNELS.recording]) {
				ipcMain.removeHandler(channel);
			}
			ipcMain.removeAllListeners(QUICK_SEARCH_CHANNELS.hide);
			ipcMain.removeAllListeners(QUICK_SEARCH_CHANNELS.material);
			if (window !== null && !window.isDestroyed()) window.destroy();
			window = null;
		},
	};
}
