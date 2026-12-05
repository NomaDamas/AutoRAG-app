/**
 * The desktop half of the Ready → Finder reveal.
 *
 * When the user sits on the Ready screen, `prewarm()` can spawn hidden, click-through `BrowserWindow`s per
 * connected display so Chromium finishes loading the shader page before "시작하기" is pressed. When the reveal
 * starts, the windows are shown at once and drive their own VSync `requestAnimationFrame` clock synced from a
 * single clock command — eliminating per-frame `executeJavaScript` traffic and per-frame `target.moveTop()` calls
 * that stalled Windows DWM on low-spec VMs.
 *
 * Safety invariants:
 * - Never spawns if the main window is fullscreen, minimized, or destroyed.
 * - Click-through (`setIgnoreMouseEvents(true)`) and non-focusable (`focusable: false`).
 * - Destroys all backdrop windows and restores the normal window level when a frame has nothing left to draw, the
 *   main window closes, on explicit `clear()`, or after a hard safety timeout (`BACKDROP_SAFETY_TIMEOUT_MS`).
 */

import { BrowserWindow, screen, type Rectangle } from "electron";
import { type RevealLightFrame, type RevealLightScene, revealBackdropPageHtml } from "../shared/reveal-light";

/** The strongest the dusk gets on the desktop: dark, with a hint of the desktop still showing through. */
export const BACKDROP_DUSK_MAX = 0.86;

/** Hard upper bound so a crashed renderer can never strand an overlay over the user's desktop. */
export const BACKDROP_SAFETY_TIMEOUT_MS = 12_000;

/** Max time a hidden prewarmed backdrop may sit idle on the Ready screen before tearing itself down. */
const BACKDROP_PREWARM_TIMEOUT_MS = 300_000;

/** Below this, a frame draws nothing visible and the backdrop is torn down. */
const BACKDROP_VISIBLE_EPSILON = 0.002;

/** Maximum clock drift (seconds) tolerated before resyncing the backdrop's self-driven `rAF` clock. */
const BACKDROP_CLOCK_DRIFT_EPSILON_S = 0.08;

export interface BackdropDisplay {
	readonly id: number;
	readonly bounds: Rectangle;
	readonly workArea: Rectangle;
}

export interface BackdropWindowLike {
	isDestroyed(): boolean;
	setAlwaysOnTop(flag: boolean, level?: "normal" | "floating" | "torn-off-menu" | "modal-panel" | "main-menu" | "status" | "pop-up-menu" | "screen-saver"): void;
	setIgnoreMouseEvents(ignore: boolean): void;
	setVisibleOnAllWorkspaces?(visible: boolean, options?: { visibleOnFullScreen?: boolean }): void;
	showInactive(): void;
	destroy(): void;
	/** Updates window coordinates on a prewarmed backdrop if the main window moved before reveal began. */
	updateScene?(scene: RevealLightScene): void;
	/** Draws one frame of the light (or syncs the backdrop's self-driven clock). */
	drawFrame(frame: RevealLightFrame): void;
}

export interface TargetWindowLike {
	isDestroyed(): boolean;
	isFullScreen(): boolean;
	isMinimized(): boolean;
	getContentBounds(): Rectangle;
	setAlwaysOnTop(flag: boolean, level?: "normal" | "floating" | "torn-off-menu" | "modal-panel" | "main-menu" | "status" | "pop-up-menu" | "screen-saver"): void;
	moveTop(): void;
	once(event: "closed", listener: () => void): void;
}

export interface RevealBackdropController {
	/** Pre-creates hidden backdrop windows while on the Ready screen so reveal starts with zero spawn hitch. */
	prewarm(): void;
	/** Draws one frame on every display; a frame with no dusk and no light (or `null`) tears the backdrop down. */
	setFrame(frame: RevealLightFrame | null): void;
	/** Immediately destroys all backdrop windows and restores normal z-order. */
	clear(): void;
	/** Number of live backdrop windows (primarily for diagnostics & tests). */
	activeCount(): number;
}

export interface RevealBackdropDeps {
	readonly platform: NodeJS.Platform;
	readonly getDisplays: () => readonly BackdropDisplay[];
	readonly getTargetWindow: () => TargetWindowLike | null;
	readonly createBackdropWindow: (bounds: Rectangle, scene: RevealLightScene) => BackdropWindowLike;
}

interface ManagedBackdrop {
	readonly win: BackdropWindowLike;
	readonly originX: number;
	readonly originY: number;
}

/** The display that holds the centre of `rect`, or the first display. */
function displayHolding(displays: readonly BackdropDisplay[], rect: Rectangle): BackdropDisplay {
	const cx = rect.x + rect.width / 2;
	const cy = rect.y + rect.height / 2;
	return (
		displays.find((d) => cx >= d.bounds.x && cx < d.bounds.x + d.bounds.width && cy >= d.bounds.y && cy < d.bounds.y + d.bounds.height) ??
		displays[0]!
	);
}

function sameRect(a: Rectangle | null, b: Rectangle): boolean {
	return a !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** Pure factory with injectable Electron primitives so unit tests exercise every lifecycle path. */
export function createRevealBackdropController(deps: RevealBackdropDeps): RevealBackdropController {
	let backdrops: ManagedBackdrop[] = [];
	let shown = false;
	let lastContent: Rectangle | null = null;
	let elevatedTarget: TargetWindowLike | null = null;
	let closedBoundTarget: TargetWindowLike | null = null;
	let safetyTimer: ReturnType<typeof setTimeout> | null = null;

	const clearSafetyTimer = (): void => {
		if (safetyTimer !== null) {
			clearTimeout(safetyTimer);
			safetyTimer = null;
		}
	};

	const clear = (): void => {
		clearSafetyTimer();
		const oldBackdrops = backdrops;
		backdrops = [];
		shown = false;
		lastContent = null;
		closedBoundTarget = null;
		for (const entry of oldBackdrops) {
			try {
				if (!entry.win.isDestroyed()) entry.win.destroy();
			} catch {
				// Window may already be tearing down during app quit
			}
		}
		const target = elevatedTarget;
		elevatedTarget = null;
		if (target !== null && !target.isDestroyed()) {
			try {
				target.setAlwaysOnTop(false);
			} catch {
				// Ignore during teardown
			}
		}
	};

	const armSafetyTimer = (ms: number): void => {
		clearSafetyTimer();
		safetyTimer = setTimeout(() => {
			clear();
		}, ms);
	};

	const spawnHiddenBackdrops = (target: TargetWindowLike): boolean => {
		if (backdrops.length > 0 && backdrops.every((entry) => !entry.win.isDestroyed())) return true;
		if (backdrops.length > 0) clear();
		if (target.isDestroyed() || target.isFullScreen() || target.isMinimized()) return false;

		const displays = deps.getDisplays();
		if (displays.length === 0) return false;

		const content = target.getContentBounds();
		const unit = displayHolding(displays, content).bounds.height;
		const created: ManagedBackdrop[] = [];
		for (const display of displays) {
			// On macOS keep the menu bar clear (workArea); on Windows/Linux cover the full display bounds.
			const rect = deps.platform === "darwin" ? display.workArea : display.bounds;
			const scene: RevealLightScene = {
				originX: rect.x,
				originY: rect.y,
				windowX: content.x,
				windowY: content.y,
				windowWidth: content.width,
				windowHeight: content.height,
				unit,
				duskMax: BACKDROP_DUSK_MAX,
			};
			const win = deps.createBackdropWindow(rect, scene);
			win.setIgnoreMouseEvents(true);
			win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: false });
			created.push({ win, originX: rect.x, originY: rect.y });
		}
		backdrops = created;
		lastContent = content;
		if (closedBoundTarget !== target) {
			closedBoundTarget = target;
			target.once("closed", clear);
		}
		return true;
	};

	const showBackdrops = (target: TargetWindowLike): boolean => {
		if (shown && backdrops.length > 0 && backdrops.every((entry) => !entry.win.isDestroyed())) return true;
		if (!spawnHiddenBackdrops(target)) return false;

		// If the user moved or resized the window while on the Ready screen, refresh prewarmed scene coordinates.
		const content = target.getContentBounds();
		if (!sameRect(lastContent, content)) {
			const displays = deps.getDisplays();
			const unit = displays.length > 0 ? displayHolding(displays, content).bounds.height : content.height;
			for (const entry of backdrops) {
				if (!entry.win.isDestroyed()) {
					entry.win.updateScene?.({
						originX: entry.originX,
						originY: entry.originY,
						windowX: content.x,
						windowY: content.y,
						windowWidth: content.width,
						windowHeight: content.height,
						unit,
						duskMax: BACKDROP_DUSK_MAX,
					});
				}
			}
			lastContent = content;
		}

		for (const entry of backdrops) {
			if (!entry.win.isDestroyed()) {
				entry.win.setAlwaysOnTop(true, "floating");
				entry.win.showInactive();
			}
		}
		shown = true;

		// Elevate the Dazzi window directly above the backdrops ONCE (never per-frame: 60Hz SetWindowPos stalls Windows DWM).
		elevatedTarget = target;
		target.setAlwaysOnTop(true, "floating");
		target.moveTop();
		return true;
	};

	const prewarm = (): void => {
		if (shown) return;
		const target = deps.getTargetWindow();
		if (target === null) return;
		if (spawnHiddenBackdrops(target)) {
			armSafetyTimer(BACKDROP_PREWARM_TIMEOUT_MS);
		}
	};

	const setFrame = (frame: RevealLightFrame | null): void => {
		if (frame === null || (frame.dusk <= BACKDROP_VISIBLE_EPSILON && frame.light <= BACKDROP_VISIBLE_EPSILON)) {
			clear();
			return;
		}
		const target = deps.getTargetWindow();
		if (target === null) {
			clear();
			return;
		}
		if (!showBackdrops(target)) return;

		armSafetyTimer(BACKDROP_SAFETY_TIMEOUT_MS);
		for (const entry of backdrops) {
			if (!entry.win.isDestroyed()) entry.win.drawFrame(frame);
		}
	};

	return {
		prewarm,
		setFrame,
		clear,
		activeCount: () => backdrops.filter((entry) => !entry.win.isDestroyed()).length,
	};
}

/** Creates the production Electron desktop backdrop controller bound to `screen` and the main Finder window. */
export function createElectronRevealBackdrop(getMainWindow: () => BrowserWindow | null): RevealBackdropController {
	return createRevealBackdropController({
		platform: process.platform,
		getDisplays: () => screen.getAllDisplays(),
		getTargetWindow: getMainWindow,
		createBackdropWindow: (rect, scene) => {
			const win = new BrowserWindow({
				x: rect.x,
				y: rect.y,
				width: rect.width,
				height: rect.height,
				frame: false,
				...(process.platform === "win32" ? { thickFrame: false } : {}),
				transparent: true,
				backgroundColor: "#00000000",
				hasShadow: false,
				resizable: false,
				movable: false,
				minimizable: false,
				maximizable: false,
				closable: false,
				focusable: false,
				skipTaskbar: true,
				fullscreenable: false,
				show: false,
				enableLargerThanScreen: true,
				roundedCorners: false,
				webPreferences: {
					sandbox: true,
					contextIsolation: true,
					nodeIntegration: false,
					backgroundThrottling: false,
				},
			});

			let loaded = false;
			let wantsShow = false;
			let pendingScene: RevealLightScene | null = null;
			let pendingFrame: RevealLightFrame | null = null;
			let clockStartedAtMs: number | null = null;
			let inFlight = false;

			const runJs = (code: string): void => {
				if (win.isDestroyed() || !loaded || inFlight) return;
				inFlight = true;
				void win.webContents
					.executeJavaScript(code)
					.catch(() => {})
					.finally(() => {
						inFlight = false;
					});
			};

			const syncClock = (frame: RevealLightFrame): void => {
				const now = Date.now();
				if (clockStartedAtMs !== null) {
					const predicted = (now - clockStartedAtMs) / 1000;
					// Self-driven rAF inside the backdrop window is already in lockstep: skip executeJavaScript.
					if (Math.abs(predicted - frame.time) < BACKDROP_CLOCK_DRIFT_EPSILON_S) return;
				}
				clockStartedAtMs = now - frame.time * 1000;
				runJs(`window.__revealClock&&window.__revealClock(${frame.time.toFixed(4)},1,true)`);
			};

			win.webContents.once("did-finish-load", () => {
				loaded = true;
				if (win.isDestroyed()) return;
				if (pendingScene !== null) {
					const nextScene = pendingScene;
					pendingScene = null;
					void win.webContents.executeJavaScript(`window.__revealScene&&window.__revealScene(${JSON.stringify(nextScene)})`).catch(() => {});
				}
				if (pendingFrame !== null) {
					const nextFrame = pendingFrame;
					pendingFrame = null;
					syncClock(nextFrame);
				}
				if (wantsShow) {
					win.showInactive();
				}
			});

			void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(revealBackdropPageHtml(scene))}`).catch(() => {});

			return {
				isDestroyed: () => win.isDestroyed(),
				setAlwaysOnTop: (flag, level) => win.setAlwaysOnTop(flag, level),
				setIgnoreMouseEvents: (ignore) => win.setIgnoreMouseEvents(ignore),
				setVisibleOnAllWorkspaces: (visible, options) => win.setVisibleOnAllWorkspaces(visible, options),
				showInactive: () => {
					wantsShow = true;
					// On Windows, showing a transparent window before HTML loads can flash an opaque surface.
					if (loaded && !win.isDestroyed()) win.showInactive();
				},
				destroy: () => win.destroy(),
				updateScene: (nextScene) => {
					if (win.isDestroyed()) return;
					if (!loaded) {
						pendingScene = nextScene;
						return;
					}
					void win.webContents.executeJavaScript(`window.__revealScene&&window.__revealScene(${JSON.stringify(nextScene)})`).catch(() => {});
				},
				drawFrame: (frame) => {
					if (win.isDestroyed()) return;
					if (!loaded) {
						pendingFrame = frame;
						return;
					}
					syncClock(frame);
				},
			};
		},
	});
}
