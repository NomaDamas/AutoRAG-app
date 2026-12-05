import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteKeyLabel, enterKeyLabel, formatShortcut, hostPlatform, inputPlatform } from "../src/renderer/src/lib/shortcuts";
import { chordFromKeyEvent } from "../src/shared/shortcuts-contract";

describe("cross-OS remote keyboard shortcuts (inputPlatform vs hostPlatform)", () => {
	const previousAutorag = Reflect.get(globalThis, "autorag");

	afterEach(() => {
		if (previousAutorag === undefined) Reflect.deleteProperty(globalThis, "autorag");
		else Reflect.set(globalThis, "autorag", previousAutorag);
	});

	it("uses macOS Cmd shortcuts when a Mac viewer controls a Windows host while keeping hostPlatform as win32", () => {
		Reflect.set(globalThis, "autorag", { platform: "win32", viewerPlatform: "darwin" });

		expect(hostPlatform()).toBe("win32");
		expect(inputPlatform()).toBe("darwin");
		expect(formatShortcut({ key: "C" })).toBe("⌘C");
		expect(deleteKeyLabel()).toBe("⌫");
		expect(enterKeyLabel()).toBe("↩");
		expect(chordFromKeyEvent({ key: "c", code: "KeyC", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, inputPlatform())).toEqual({
			kind: "valid",
			chord: "Mod+C",
		});
	});

	it("uses Windows Ctrl shortcuts when a Windows viewer controls a macOS host while keeping hostPlatform as darwin", () => {
		Reflect.set(globalThis, "autorag", { platform: "darwin", viewerPlatform: "win32" });

		expect(hostPlatform()).toBe("darwin");
		expect(inputPlatform()).toBe("win32");
		expect(formatShortcut({ key: "C" })).toBe("Ctrl+C");
		expect(deleteKeyLabel()).toBe("Del");
		expect(enterKeyLabel()).toBe("Enter");
		expect(chordFromKeyEvent({ key: "c", code: "KeyC", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }, inputPlatform())).toEqual({
			kind: "valid",
			chord: "Mod+C",
		});
		expect(chordFromKeyEvent({ key: "c", code: "KeyC", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, inputPlatform()).kind).not.toBe("valid");
	});

	it("reads the viewer's own keyboard when an older host's remote page gives no viewerPlatform", () => {
		Reflect.set(globalThis, "autorag", { platform: "win32" });
		Reflect.set(globalThis, "autoragIsRemote", true);
		const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
		try {
			expect(hostPlatform()).toBe("win32");
			expect(inputPlatform()).toBe("darwin");
			expect(formatShortcut({ key: "C" })).toBe("⌘C");
		} finally {
			platform.mockRestore();
			Reflect.deleteProperty(globalThis, "autoragIsRemote");
		}
	});

	it("falls back to hostPlatform when viewerPlatform is absent (local desktop)", () => {
		Reflect.set(globalThis, "autorag", { platform: "win32" });
		expect(hostPlatform()).toBe("win32");
		expect(inputPlatform()).toBe("win32");
		expect(formatShortcut({ key: "F" })).toBe("Ctrl+F");
	});
});
