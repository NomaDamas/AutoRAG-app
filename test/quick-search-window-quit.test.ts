import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** BrowserWindow stand-in that tracks visibility, focus, IPC hide calls, and close listeners. */
const electron = vi.hoisted(() => {
	const { EventEmitter: Emitter } = require("node:events") as typeof import("node:events");
	const ipcListeners = new Map<string, Array<(...args: unknown[]) => void>>();
	class FakeWindow extends Emitter {
		static all: FakeWindow[] = [];
		static focused: FakeWindow | null = null;
		static getFocusedWindow() {
			return FakeWindow.focused;
		}
		visible = false;
		minimized = false;
		destroyed = false;
		hides = 0;
		minimizes = 0;
		moveTops = 0;
		alwaysOnTopCalls: Array<{ flag: boolean; level?: string }> = [];
		visibleOnAllWorkspacesCalls = 0;
		readonly options: Record<string, unknown>;
		readonly webContents = Object.assign(new Emitter(), { setWindowOpenHandler: () => undefined, send: () => undefined, focus: () => undefined });
		constructor(options: Record<string, unknown> = {}) {
			super();
			this.options = options;
			FakeWindow.all.push(this);
		}
		setAlwaysOnTop(flag: boolean, level?: string) {
			this.alwaysOnTopCalls.push({ flag, ...(level === undefined ? {} : { level }) });
		}
		getNativeWindowHandle() {
			return Buffer.alloc(8);
		}
		setVibrancy() {}
		setVisibleOnAllWorkspaces() {
			this.visibleOnAllWorkspacesCalls += 1;
		}
		setWindowButtonVisibility() {}
		setBounds() {}
		moveTop() {
			this.moveTops += 1;
		}
		isDestroyed() {
			return this.destroyed;
		}
		isVisible() {
			return this.visible;
		}
		isFocused() {
			return FakeWindow.focused === this;
		}
		isMinimized() {
			return this.minimized;
		}
		restore() {
			this.minimized = false;
		}
		minimize() {
			this.minimizes += 1;
			this.minimized = true;
		}
		show() {
			this.visible = true;
		}
		focus() {
			FakeWindow.focused = this;
		}
		hide() {
			this.hides += 1;
			this.visible = false;
			if (FakeWindow.focused === this) FakeWindow.focused = null;
		}
		destroy() {
			this.destroyed = true;
		}
		/** Electron's close: listeners may veto with `preventDefault`; returns whether the window really closed. */
		requestClose(): boolean {
			let prevented = false;
			this.emit("close", { preventDefault: () => (prevented = true) });
			if (!prevented) this.destroyed = true;
			return !prevented;
		}
	}
	const app = Object.assign(new Emitter(), {
		hides: 0,
		hide() {
			this.hides += 1;
		},
	});
	return {
		app,
		autoUpdater: new Emitter(),
		BrowserWindow: FakeWindow,
		ipcMain: {
			on: (channel: string, listener: (...args: unknown[]) => void) => {
				const list = ipcListeners.get(channel) ?? [];
				list.push(listener);
				ipcListeners.set(channel, list);
			},
			emit: (channel: string, ...args: unknown[]) => {
				for (const listener of ipcListeners.get(channel) ?? []) listener(...args);
			},
			handle: () => undefined,
			removeHandler: () => undefined,
			removeAllListeners: (channel?: string) => {
				if (channel === undefined) ipcListeners.clear();
				else ipcListeners.delete(channel);
			},
		},
		nativeTheme: { shouldUseDarkColors: false },
		screen: {
			getCursorScreenPoint: () => ({ x: 0, y: 0 }),
			getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
		},
	};
});
vi.mock("electron", () => electron);

import { createQuickSearchWindow } from "../src/main/quick-search-window";
import { QUICK_SEARCH_CHANNELS } from "../src/shared/quick-search-contract";
function launcher(hidePreview: (owner: unknown) => void = () => undefined) {
	electron.BrowserWindow.all.length = 0;
	const controller = createQuickSearchWindow({
		preload: "preload.js",
		appearance: "light",
		language: "en",
		loadPage: () => undefined,
		revealInApp: async () => undefined,
		ask: () => undefined,
		attach: async () => undefined,
		status: () => ({}) as never,
		setRecording: () => undefined,
		attachPreview: () => new electron.BrowserWindow() as never,
		hidePreview,
	});
	const window = electron.BrowserWindow.all[0];
	if (window === undefined) throw new Error("the launcher window was not created");
	window.visible = true;
	return { window, controller };
}

beforeEach(() => {
	electron.app.removeAllListeners();
	electron.app.hides = 0;
	electron.autoUpdater.removeAllListeners();
	electron.ipcMain.removeAllListeners();
	electron.BrowserWindow.focused = null;
});
describe("quick-search launcher on quit", () => {
	it("hides instead of closing while the app keeps running", () => {
		const { window } = launcher();
		expect(window.requestClose()).toBe(false);
		expect(window.hides).toBe(1);
	});

	it("closes on a normal quit", () => {
		const { window } = launcher();
		(electron.app as EventEmitter).emit("before-quit");
		expect(window.requestClose()).toBe(true);
	});

	it("closes when an update is installed, so quitAndInstall can finish closing every window", () => {
		const { window } = launcher();
		(electron.autoUpdater as EventEmitter).emit("before-quit-for-update");
		expect(window.requestClose()).toBe(true);
	});

	it("ignores toggle once the app is quitting so a late shortcut cannot recreate a window during shutdown", () => {
		const { window, controller } = launcher();
		(electron.autoUpdater as EventEmitter).emit("before-quit-for-update");
		expect(window.requestClose()).toBe(true);
		const countAfterClose = electron.BrowserWindow.all.length;
		controller.toggle();
		expect(electron.BrowserWindow.all.length).toBe(countAfterClose);
	});
});

describe("quick-search launcher dismiss", () => {
	it("hides only the launcher window on Escape when summoned over another app, without calling app.hide()", () => {
		const { window, controller } = launcher();
		window.visible = false;
		// Another app is in front, so no Dazzi BrowserWindow is focused when ⌥Space fires.
		electron.BrowserWindow.focused = null;
		controller.toggle();
		expect(window.isVisible()).toBe(true);
		expect(window.isFocused()).toBe(true);

		// Renderer sends Escape -> hide("restore").
		electron.ipcMain.emit(QUICK_SEARCH_CHANNELS.hide, { sender: window.webContents }, "restore");
		expect(window.isVisible()).toBe(false);
		expect(window.hides).toBe(1);
		// Calling app.hide() on macOS would hide every other open Dazzi window on screen.
		expect(electron.app.hides).toBe(0);
	});

	it("hides only the launcher window on second toggle or close, without calling app.hide()", () => {
		const { window, controller } = launcher();
		window.visible = false;
		electron.BrowserWindow.focused = null;
		controller.toggle();
		expect(window.isVisible()).toBe(true);

		controller.toggle();
		expect(window.isVisible()).toBe(false);
		expect(electron.app.hides).toBe(0);

		controller.toggle();
		expect(window.requestClose()).toBe(false);
		expect(window.isVisible()).toBe(false);
		expect(electron.app.hides).toBe(0);
	});

	it("defers creating the BrowserWindow until first toggle when lazy: true", () => {
		electron.BrowserWindow.all.length = 0;
		const controller = createQuickSearchWindow({
			preload: "preload.js",
			appearance: "light",
			language: "en",
			loadPage: () => undefined,
			revealInApp: async () => undefined,
			ask: () => undefined,
			attach: async () => undefined,
			status: () => ({}) as never,
			setRecording: () => undefined,
			attachPreview: () => null,
			hidePreview: () => undefined,
			lazy: true,
		});
		expect(electron.BrowserWindow.all).toHaveLength(0);
		controller.toggle();
		expect(electron.BrowserWindow.all).toHaveLength(1);
		expect(electron.BrowserWindow.all[0]?.isVisible()).toBe(true);
		controller.toggle();
		expect(electron.BrowserWindow.all[0]?.isVisible()).toBe(false);
		controller.destroy();
	});
});

describe("quick-search launcher preview", () => {
	it("closes the Quick Look panel before the launcher minimizes, so Windows never hides it along with its owner", () => {
		const platform = Object.getOwnPropertyDescriptor(process, "platform");
		Object.defineProperty(process, "platform", { value: "win32" });
		try {
			const order: string[] = [];
			const { window, controller } = launcher((owner) => order.push(`preview:minimized=${(owner as { minimized: boolean }).minimized}:visible=${(owner as { visible: boolean }).visible}`));
			window.visible = false;
			controller.toggle();
			const minimize = window.minimize.bind(window);
			window.minimize = () => {
				order.push("minimize");
				minimize();
			};
			electron.ipcMain.emit(QUICK_SEARCH_CHANNELS.hide, { sender: window.webContents }, "restore");
			expect(order).toEqual(["preview:minimized=false:visible=true", "minimize"]);
			expect(window.isVisible()).toBe(false);
		} finally {
			if (platform !== undefined) Object.defineProperty(process, "platform", platform);
		}
	});
});

describe("quick-search launcher on Windows", () => {
	const withPlatform = (value: NodeJS.Platform, run: () => void): void => {
		const original = Object.getOwnPropertyDescriptor(process, "platform");
		Object.defineProperty(process, "platform", { value });
		try {
			run();
		} finally {
			if (original !== undefined) Object.defineProperty(process, "platform", original);
		}
	};

	it("cancels a pending blur-dismiss timer when re-summoned after minimize+hide", () => {
		vi.useFakeTimers();
		try {
			withPlatform("win32", () => {
				const { window, controller } = launcher();
				window.visible = false;
				controller.toggle();
				expect(window.isVisible()).toBe(true);

				// On Windows, minimize() triggers a blur right before hide().
				const origMinimize = window.minimize.bind(window);
				window.minimize = () => {
					origMinimize();
					electron.BrowserWindow.focused = null;
					window.emit("blur");
				};
				electron.ipcMain.emit(QUICK_SEARCH_CHANNELS.hide, { sender: window.webContents }, "restore");
				expect(window.isVisible()).toBe(false);

				// Re-summon before the 80ms blur timer fires; simulate Windows delaying foreground focus.
				controller.toggle();
				electron.BrowserWindow.focused = null;
				vi.advanceTimersByTime(100);
				expect(window.isVisible()).toBe(true);
				controller.destroy();
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("re-asserts screen-saver alwaysOnTop and moveTop on Windows re-summon and skips macOS-only setVisibleOnAllWorkspaces", () => {
		withPlatform("win32", () => {
			const { window, controller } = launcher();
			window.visible = false;
			expect(window.visibleOnAllWorkspacesCalls).toBe(0);

			controller.toggle();
			expect(window.moveTops).toBeGreaterThanOrEqual(1);
			const topCallsBeforeHide = window.alwaysOnTopCalls.length;

			electron.ipcMain.emit(QUICK_SEARCH_CHANNELS.hide, { sender: window.webContents }, "restore");
			expect(window.minimized).toBe(true);

			controller.toggle();
			expect(window.minimized).toBe(false);
			expect(window.alwaysOnTopCalls.length).toBeGreaterThan(topCallsBeforeHide);
			expect(window.alwaysOnTopCalls.at(-1)).toEqual({ flag: true, level: "screen-saver" });
			expect(window.moveTops).toBeGreaterThanOrEqual(2);
			controller.destroy();
		});
	});

	it("closes the Quick Look preview when dismissed by blur so Windows never orphans the owned panel", () => {
		vi.useFakeTimers();
		try {
			withPlatform("win32", () => {
				let previewHides = 0;
				const { window, controller } = launcher(() => {
					previewHides += 1;
				});
				window.visible = false;
				controller.toggle();
				// Advance past any summon grace window, then blur to another app.
				vi.advanceTimersByTime(300);
				electron.BrowserWindow.focused = null;
				window.emit("blur");
				vi.advanceTimersByTime(100);
				expect(window.isVisible()).toBe(false);
				expect(previewHides).toBe(1);
				controller.destroy();
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("registers material IPC and assigns window before loadPage so synchronous preload reads never race", () => {
		withPlatform("win32", () => {
			electron.BrowserWindow.all.length = 0;
			let observedMaterial: unknown = null;
			const controller = createQuickSearchWindow({
				preload: "preload.js",
				appearance: "dark",
				language: "ko",
				loadPage: (win) => {
					const event: { sender: unknown; returnValue?: unknown } = { sender: win.webContents };
					electron.ipcMain.emit(QUICK_SEARCH_CHANNELS.material, event);
					observedMaterial = event.returnValue;
				},
				revealInApp: async () => undefined,
				ask: () => undefined,
				attach: async () => undefined,
				status: () => ({ registered: true, error: null }),
				setRecording: () => undefined,
				attachPreview: () => null,
				hidePreview: () => undefined,
				lazy: false,
			});
			expect(observedMaterial).toBe("solid");
			// Background color follows the app appearance setting ("dark"), not nativeTheme (light in mock).
			expect(electron.BrowserWindow.all[0]?.options.backgroundColor).toBe("#1E1E20");
			controller.destroy();
		});
	});
});
