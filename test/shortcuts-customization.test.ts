import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSettingsService } from "../src/main/settings-service";
import { resolveKeyAction } from "../src/renderer/src/state/keymap";
import {
	activeShortcutPreset,
	chordFromKeyEvent,
	DEFAULT_SHORTCUT_SETTINGS,
	findShortcutConflict,
	formatShortcutChord,
	isDefaultShortcutSettings,
	isLockedShortcutId,
	isShortcutId,
	MAC_FINDER_SHORTCUT_OVERRIDES,
	normalizeShortcutActionId,
	normalizeShortcutSettings,
	parseShortcutChord,
	resolveEffectiveShortcuts,
	SHORTCUT_CATALOG,
	SHORTCUT_IDS,
	shortcutSettingsForPreset,
	swapShortcutBinding,
	WINDOWS_EXPLORER_SHORTCUT_OVERRIDES,
} from "../src/shared/shortcuts-contract";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("shortcuts-contract fixed catalog & normalization", () => {
	it("binds Back and Forward to Finder's ⌘[ and ⌘], and to Explorer's Alt+← and Alt+→ on Windows", () => {
		expect(SHORTCUT_CATALOG.find((item) => item.id === "goBack")?.defaultChord).toBe("Mod+[");
		expect(SHORTCUT_CATALOG.find((item) => item.id === "goForward")?.defaultChord).toBe("Mod+]");
		expect(WINDOWS_EXPLORER_SHORTCUT_OVERRIDES.goBack).toBe("Alt+ArrowLeft");
		expect(WINDOWS_EXPLORER_SHORTCUT_OVERRIDES.goForward).toBe("Alt+ArrowRight");
		expect(normalizeShortcutActionId("뒤로 가기")).toBe("goBack");
		expect(normalizeShortcutActionId("앞으로")).toBe("goForward");
	});

	it("binds Previous and Next Tab to Finder's ⇧⌘[ and ⇧⌘], and to Explorer's Ctrl+Shift+Tab and Ctrl+Tab on Windows", () => {
		expect(SHORTCUT_CATALOG.find((item) => item.id === "prevTab")?.defaultChord).toBe("Mod+Shift+[");
		expect(SHORTCUT_CATALOG.find((item) => item.id === "nextTab")?.defaultChord).toBe("Mod+Shift+]");
		expect(WINDOWS_EXPLORER_SHORTCUT_OVERRIDES.prevTab).toBe("Mod+Shift+Tab");
		expect(WINDOWS_EXPLORER_SHORTCUT_OVERRIDES.nextTab).toBe("Mod+Tab");
		expect(normalizeShortcutActionId("이전 탭")).toBe("prevTab");
		expect(normalizeShortcutActionId("next tab")).toBe("nextTab");
	});

	it("contains only existing default-bound shortcuts, keeps dismiss (Esc) locked, and rejects arbitrary unknown actions", () => {
		expect(SHORTCUT_IDS.length).toBe(32);
		expect(SHORTCUT_CATALOG.map((item) => item.id)).toEqual([...SHORTCUT_IDS]);

		for (const locked of ["dismiss", "escape", "esc", "닫기", "취소"]) {
			expect(isLockedShortcutId(locked), locked).toBe(true);
		}
		expect(isLockedShortcutId("rename")).toBe(false);

		expect(normalizeShortcutActionId("이름 변경")).toBe("rename");
		expect(normalizeShortcutActionId("새 폴더")).toBe("newFolder");
		expect(normalizeShortcutActionId("AI 채팅")).toBe("focusComposer");
		expect(normalizeShortcutActionId("AI 에이전트")).toBe("focusComposer");
		expect(normalizeShortcutActionId("훑어보기")).toBe("quickLook");
		expect(normalizeShortcutActionId("다시 실행")).toBe("redo");

		// Arbitrary/unbound actions do not resolve to any catalog ID
		expect(normalizeShortcutActionId("터미널 열기")).toBeNull();
		expect(normalizeShortcutActionId("openTerminal")).toBeNull();
		expect(normalizeShortcutActionId("compressArchive")).toBeNull();
		expect(isShortcutId("openTerminal")).toBe(false);
	});

	it("parses canonical, platform-glyph, and natural chords and formats them per platform", () => {
		expect(parseShortcutChord("⌘⇧P")).toEqual({ ok: true, chord: "Mod+Shift+P" });
		expect(parseShortcutChord("Ctrl+Shift+p")).toEqual({ ok: true, chord: "Mod+Shift+P" });
		expect(parseShortcutChord("Cmd + Alt + N")).toEqual({ ok: true, chord: "Mod+Alt+N" });
		expect(parseShortcutChord("⌥↑")).toEqual({ ok: true, chord: "Alt+ArrowUp" });
		expect(parseShortcutChord("F2")).toEqual({ ok: true, chord: "F2" });
		expect(parseShortcutChord("Space")).toEqual({ ok: true, chord: "Space" });
		expect(parseShortcutChord("↩")).toEqual({ ok: true, chord: "Enter" });

		// Invalid chords
		expect(parseShortcutChord("Escape")).toEqual({ ok: false, reason: "reserved-escape" });
		expect(parseShortcutChord("ArrowDown")).toEqual({ ok: false, reason: "reserved-navigation" });
		expect(parseShortcutChord("a")).toEqual({ ok: false, reason: "missing-modifier" });
		expect(parseShortcutChord("Shift+A")).toEqual({ ok: false, reason: "missing-modifier" });
		expect(parseShortcutChord("Cmd+Shift")).toEqual({ ok: false, reason: "modifier-only" });

		// Formatting
		expect(formatShortcutChord("Mod+Shift+P", "darwin")).toBe("⌘⇧P");
		expect(formatShortcutChord("Mod+Shift+P", "win32")).toBe("Ctrl+Shift+P");
		expect(formatShortcutChord("Alt+ArrowUp", "darwin")).toBe("⌥↑");
		expect(formatShortcutChord("Alt+ArrowUp", "win32")).toBe("Alt+↑");
		expect(formatShortcutChord("Enter", "darwin")).toBe("↩");
		expect(formatShortcutChord("Enter", "win32")).toBe("Enter");
		expect(formatShortcutChord("Backspace", "darwin")).toBe("⌫");
	});

	it("records live keyboard events accurately across modifier-only holds, Escape cancel, Korean IME, and macOS Option dead-keys", () => {
		expect(
			chordFromKeyEvent({ key: "Meta", code: "MetaLeft", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }),
		).toEqual({
			kind: "modifier-only",
			mod: true,
			alt: false,
			shift: true,
		});

		expect(
			chordFromKeyEvent({ key: "Escape", code: "Escape", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }),
		).toEqual({ kind: "cancel" });

		// Korean 2-set IME pressing ⌘ㅍ on physical KeyP
		expect(
			chordFromKeyEvent({ key: "ㅍ", code: "KeyP", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }),
		).toEqual({ kind: "valid", chord: "Mod+P" });

		// macOS Option+Command+V producing '√' on physical KeyV
		expect(
			chordFromKeyEvent({ key: "√", code: "KeyV", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false }),
		).toEqual({ kind: "valid", chord: "Mod+Alt+V" });

		// Function key without modifiers (Windows Explorer-style F2 rename)
		expect(
			chordFromKeyEvent({ key: "F2", code: "F2", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }),
		).toEqual({ kind: "valid", chord: "F2" });

		// Bare character key rejected with reason
		expect(
			chordFromKeyEvent({ key: "p", code: "KeyP", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }),
		).toEqual({ kind: "invalid", reason: "missing-modifier", rawChord: "P" });
	});

	it("detects scope-aware conflicts and supports atomic swaps without leaving any action unbound", () => {
		// newFolder (finder) using Mod+N does NOT conflict with aiNewChat (aiSearch, Mod+N)
		expect(findShortcutConflict("newFolder", "Mod+N", DEFAULT_SHORTCUT_SETTINGS)).toBeNull();

		// rename (finder) using Mod+D conflicts with duplicate (finder)
		expect(findShortcutConflict("rename", "Mod+D", DEFAULT_SHORTCUT_SETTINGS)).toBe("duplicate");

		// newFolder (finder) using Mod+T conflicts with newTab (window)
		expect(findShortcutConflict("newFolder", "Mod+T", DEFAULT_SHORTCUT_SETTINGS)).toBe("newTab");

		// Swapping rename <-> duplicate gives rename=Mod+D and duplicate=Mod+R
		const swapped = swapShortcutBinding(DEFAULT_SHORTCUT_SETTINGS, "rename", "Mod+D");
		const effective = resolveEffectiveShortcuts(swapped);
		expect(effective.rename).toBe("Mod+D");
		expect(effective.duplicate).toBe("Mod+R");
		expect(findShortcutConflict("rename", "Mod+D", swapped)).toBeNull();
	});

	it("sanitizes unknown keys, default-matching overrides, invalid chords, and persisted conflicts in settings-state.json", async () => {
		const normalized = normalizeShortcutSettings({
			overrides: {
				rename: "f2",
				focusSearch: "Mod+F", // matches default -> stripped from overrides
				openTerminal: "Mod+J", // unknown -> stripped
				dismiss: "Mod+Q", // locked/unknown -> stripped
				undo: "Escape", // invalid -> stripped
				copy: "Mod+D", // conflicts with duplicate's default unless duplicate changed -> wait: copy overrides Mod+D? No: copy has explicit override Mod+D, duplicate has no override (default Mod+D) -> conflict!
			},
		});

		expect(normalized.overrides.rename).toBe("F2");
		expect(normalized.overrides.focusSearch).toBeUndefined();
		expect("openTerminal" in normalized.overrides).toBe(false);
		expect(normalized.overrides.undo).toBeUndefined();
		// Explicit override conflicting with an untouched default action is dropped so defaults never break silently
		expect(normalized.overrides.copy).toBeUndefined();
		expect(isDefaultShortcutSettings(normalized)).toBe(false);
		expect(isDefaultShortcutSettings(DEFAULT_SHORTCUT_SETTINGS)).toBe(true);

		const dir = await mkdtemp(join(tmpdir(), "shortcuts-settings-"));
		cleanups.push(() => rm(dir, { recursive: true, force: true }));
		const file = join(dir, "settings-state.json");
		await writeFile(
			file,
			JSON.stringify({
				settings: {
					shortcuts: {
						overrides: {
							rename: "⌘⇧R",
							redo: "Ctrl+Y",
							nonExistentFeature: "Mod+9",
						},
					},
				},
				permissions: {},
			}),
			"utf8",
		);

		const service = createSettingsService({
			directory: dir,
			dataSources: { list: vi.fn(), setEnabled: vi.fn(), setDescription: vi.fn(), sync: vi.fn() } as never,
			models: { resolve: vi.fn(), catalog: vi.fn() } as never,
			config: { get: vi.fn(), set: vi.fn(), remove: vi.fn(), patch: vi.fn(), rename: vi.fn() } as never,
			refreshConfig: vi.fn() as never,
			credentials: { list: vi.fn(), set: vi.fn(), remove: vi.fn() } as never,
		});

		const loaded = await service.get();
		expect(loaded.shortcuts.overrides).toEqual({
			rename: "Mod+Shift+R",
			redo: "Mod+Y",
		});

		await service.set({ shortcuts: { overrides: { focusSearch: "Mod+P" } } });
		const rawOnDisk = JSON.parse(await readFile(file, "utf8"));
		// Bindings set by hand are also the remembered 사용자 지정.
		expect(rawOnDisk.settings.shortcuts).toEqual({ overrides: { focusSearch: "Mod+P" }, custom: { focusSearch: "Mod+P" } });
	});
});

describe("resolveKeyAction with custom ShortcutSettings", () => {
	it("dispatches customized bindings while unbinding replaced defaults and keeping typing/zone guards intact", () => {
		const custom = normalizeShortcutSettings({
			overrides: {
				focusSearch: "Mod+P",
				rename: "F2",
				redo: "Mod+Y",
			},
		});

		// Customized Mod+P triggers focusSearch even while typing; old Mod+F no longer triggers focusSearch
		expect(resolveKeyAction({ key: "p", meta: true, shift: false, alt: false }, { zone: "finder", typing: true }, custom)).toEqual({
			type: "focusSearch",
		});
		expect(resolveKeyAction({ key: "f", meta: true, shift: false, alt: false }, { zone: "finder", typing: false }, custom)).toBeNull();

		// Customized F2 triggers rename in finder zone when not typing, ignored while typing
		expect(resolveKeyAction({ key: "F2", meta: false, shift: false, alt: false }, { zone: "finder", typing: false }, custom)).toEqual({
			type: "rename",
		});
		expect(resolveKeyAction({ key: "F2", meta: false, shift: false, alt: false }, { zone: "finder", typing: true }, custom)).toBeNull();
		expect(resolveKeyAction({ key: "r", meta: true, shift: false, alt: false }, { zone: "finder", typing: false }, custom)).toBeNull();

		// Customized Mod+Y triggers redo; Undo remains Mod+Z
		expect(resolveKeyAction({ key: "y", meta: true, shift: false, alt: false }, { zone: "finder", typing: false }, custom)).toEqual({
			type: "redo",
		});
		expect(resolveKeyAction({ key: "z", meta: true, shift: false, alt: false }, { zone: "finder", typing: false }, custom)).toEqual({
			type: "undo",
		});

		// Escape always dismisses
		expect(resolveKeyAction({ key: "Escape", meta: false, shift: false, alt: false }, { zone: "finder", typing: true }, custom)).toEqual({
			type: "dismiss",
		});
	});

	it("maps Mac Finder and Windows File Explorer presets cleanly without conflicts and dispatches every mapped binding", () => {
		const mac = shortcutSettingsForPreset("macFinder");
		expect(mac.overrides).toEqual(MAC_FINDER_SHORTCUT_OVERRIDES);
		expect(activeShortcutPreset(mac)).toBe("macFinder");

		// Mac Finder: Return renames, ⌘O opens, ⌘⌫ trashes, ⌘↑ goes to parent folder, ⇧⌘G edits path
		expect(resolveKeyAction({ key: "Enter", meta: false, shift: false, alt: false }, { zone: "finder", typing: false }, mac)).toEqual({
			type: "rename",
		});
		expect(resolveKeyAction({ key: "o", meta: true, shift: false, alt: false }, { zone: "finder", typing: false }, mac)).toEqual({
			type: "open",
		});
		expect(resolveKeyAction({ key: "Backspace", meta: true, shift: false, alt: false }, { zone: "finder", typing: false }, mac)).toEqual({
			type: "trash",
		});
		expect(resolveKeyAction({ key: "ArrowUp", meta: true, shift: false, alt: false }, { zone: "finder", typing: false }, mac)).toEqual({
			type: "parentFolder",
		});
		expect(resolveKeyAction({ key: "g", meta: true, shift: true, alt: false }, { zone: "finder", typing: true }, mac)).toEqual({
			type: "editPath",
		});
		// A Mac Finder preset saved when ⇧⌘G was still an override keeps that preset after it became the default.
		const storedMacFinder = { overrides: { ...MAC_FINDER_SHORTCUT_OVERRIDES, editPath: "Mod+Shift+G" } };
		expect(activeShortcutPreset(storedMacFinder)).toBe("macFinder");

		const win = shortcutSettingsForPreset("windowsExplorer");
		expect(win.overrides).toEqual(WINDOWS_EXPLORER_SHORTCUT_OVERRIDES);
		expect(activeShortcutPreset(win)).toBe("windowsExplorer");

		// Windows File Explorer: F2 renames, Enter opens, Delete trashes, Ctrl+Y redoes, Alt+D edits path, Alt+P Quick Look, Ctrl+Shift+2/6/5 views
		expect(resolveKeyAction({ key: "F2", meta: false, shift: false, alt: false }, { zone: "finder", typing: false }, win)).toEqual({
			type: "rename",
		});
		expect(resolveKeyAction({ key: "Enter", meta: false, shift: false, alt: false }, { zone: "finder", typing: false }, win)).toEqual({
			type: "open",
		});
		expect(resolveKeyAction({ key: "Delete", meta: false, shift: false, alt: false }, { zone: "finder", typing: false }, win)).toEqual({
			type: "trash",
		});
		expect(resolveKeyAction({ key: "Backspace", meta: false, shift: false, alt: false }, { zone: "finder", typing: false }, win)).toBeNull();
		expect(resolveKeyAction({ key: "y", meta: true, shift: false, alt: false }, { zone: "finder", typing: false }, win)).toEqual({
			type: "redo",
		});
		expect(resolveKeyAction({ key: "d", code: "KeyD", meta: false, shift: false, alt: true }, { zone: "finder", typing: false }, win)).toEqual({
			type: "editPath",
		});
		expect(resolveKeyAction({ key: "p", code: "KeyP", meta: false, shift: false, alt: true }, { zone: "finder", typing: false }, win)).toEqual({
			type: "quickLook",
		});
		expect(resolveKeyAction({ key: "2", code: "Digit2", meta: true, shift: true, alt: false }, { zone: "finder", typing: false }, win)).toEqual({
			type: "setViewMode",
			mode: "icons",
		});
		expect(resolveKeyAction({ key: "6", code: "Digit6", meta: true, shift: true, alt: false }, { zone: "finder", typing: false }, win)).toEqual({
			type: "setViewMode",
			mode: "list",
		});
		expect(resolveKeyAction({ key: "5", code: "Digit5", meta: true, shift: true, alt: false }, { zone: "finder", typing: false }, win)).toEqual({
			type: "setViewMode",
			mode: "columns",
		});

		expect(activeShortcutPreset(DEFAULT_SHORTCUT_SETTINGS)).toBe("default");
		expect(activeShortcutPreset({ overrides: { focusSearch: "Mod+P" } })).toBeNull();
	});

	it("treats Ctrl as Mod on Windows/Linux and never conflates the OS Windows/Super (Meta) key with Ctrl", () => {
		// Bare Windows key hold does not report Mod held
		expect(
			chordFromKeyEvent({ key: "Meta", code: "MetaLeft", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, "win32"),
		).toEqual({
			kind: "modifier-only",
			mod: false,
			alt: false,
			shift: false,
		});

		// Win+V (Windows Clipboard History) and Win+D (Show Desktop) are rejected on win32
		expect(
			chordFromKeyEvent({ key: "v", code: "KeyV", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, "win32").kind,
		).toBe("invalid");
		expect(
			resolveKeyAction(
				{ key: "v", code: "KeyV", meta: true, ctrl: false, shift: false, alt: false },
				{ zone: "finder", typing: false },
				DEFAULT_SHORTCUT_SETTINGS,
				"win32",
			),
		).toBeNull();

		// Win+ArrowLeft (Windows Aero Snap) does not trigger folder collapse
		expect(
			resolveKeyAction(
				{ key: "ArrowLeft", code: "ArrowLeft", meta: true, ctrl: false, shift: false, alt: false },
				{ zone: "finder", typing: false, viewMode: "list" },
				DEFAULT_SHORTCUT_SETTINGS,
				"win32",
			),
		).toBeNull();

		// Ctrl+V and Ctrl+P work as Mod on win32
		expect(
			resolveKeyAction(
				{ key: "v", code: "KeyV", meta: false, ctrl: true, shift: false, alt: false },
				{ zone: "finder", typing: false },
				DEFAULT_SHORTCUT_SETTINGS,
				"win32",
			),
		).toEqual({ type: "paste", move: false });
	});
});
