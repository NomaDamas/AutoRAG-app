import { describe, expect, it } from "vitest";
import { resolveKeyAction, type KeyEventLike } from "../src/renderer/src/state/keymap";
import {
	activeShortcutPreset,
	DEFAULT_SHORTCUT_SETTINGS,
	findShortcutConflict,
	formatShortcutChord,
	normalizeShortcutActionId,
	normalizeShortcutSettings,
	resolveEffectiveShortcuts,
	SHORTCUT_BY_ID,
	SHORTCUT_CATALOG,
	shortcutScopesOverlap,
	shortcutSettingsForPreset,
	type ShortcutSettings,
} from "../src/shared/shortcuts-contract";

const finder = { zone: "finder" as const, typing: false };
const typing = { zone: "finder" as const, typing: true };

/** A key as macOS reports it: with Option held `key` is another character, and only `code` names the physical key. */
const press = (key: string, code: string, mods: Partial<Pick<KeyEventLike, "meta" | "ctrl" | "shift" | "alt">> = {}): KeyEventLike => ({
	key,
	code,
	meta: mods.meta ?? false,
	ctrl: mods.ctrl ?? false,
	shift: mods.shift ?? false,
	alt: mods.alt ?? false,
});

const optionCommandS = press("ß", "KeyS", { meta: true, alt: true });
const shiftCommandP = press("P", "KeyP", { meta: true, shift: true });
const controlCommandS = press("s", "KeyS", { meta: true, ctrl: true });

/** Every pair of actions that share a scope and a chord under `settings`. */
function clashes(settings: ShortcutSettings): string[] {
	const effective = resolveEffectiveShortcuts(settings);
	const found: string[] = [];
	for (const a of SHORTCUT_CATALOG) {
		for (const b of SHORTCUT_CATALOG) {
			if (a.id < b.id && shortcutScopesOverlap(a.scope, b.scope) && effective[a.id] === effective[b.id]) found.push(`${a.id}=${b.id}`);
		}
	}
	return found;
}

describe("the sidebar and inspector toggles in the shortcut catalog", () => {
	it("are window-wide view actions on Finder's chords, usable while typing", () => {
		expect(SHORTCUT_BY_ID.toggleSidebar).toEqual({ id: "toggleSidebar", group: "view", scope: "window", defaultChord: "Mod+Alt+S", allowWhileTyping: true });
		expect(SHORTCUT_BY_ID.toggleInspector).toEqual({ id: "toggleInspector", group: "view", scope: "window", defaultChord: "Mod+Shift+P", allowWhileTyping: true });
		expect(formatShortcutChord("Mod+Alt+S", "darwin")).toBe("⌘⌥S");
		expect(formatShortcutChord("Mod+Shift+P", "darwin")).toBe("⌘⇧P");
		expect(formatShortcutChord("Mod+Alt+S", "win32")).toBe("Ctrl+Alt+S");
	});

	it("clash with nothing by default or under either preset", () => {
		expect(clashes(DEFAULT_SHORTCUT_SETTINGS)).toEqual([]);
		for (const preset of ["macFinder", "windowsExplorer"] as const) {
			const settings = shortcutSettingsForPreset(preset);
			expect(clashes(settings), preset).toEqual([]);
			// The preset is still recognized: no binding was dropped or added to make room.
			expect(activeShortcutPreset(settings), preset).toBe(preset);
			expect(resolveEffectiveShortcuts(settings).toggleSidebar, preset).toBe("Mod+Alt+S");
			expect(resolveEffectiveShortcuts(settings).toggleInspector, preset).toBe("Mod+Shift+P");
		}
	});

	it("are found by the names people use for them", () => {
		for (const name of ["toggleSidebar", "sidebar", "Hide Sidebar", "사이드바", "사이드바 가리기", "サイドバー", "边栏"]) {
			expect(normalizeShortcutActionId(name), name).toBe("toggleSidebar");
		}
		for (const name of ["toggleInspector", "inspector", "right sidebar", "정보 패널", "인스펙터", "情報パネル", "检查器"]) {
			expect(normalizeShortcutActionId(name), name).toBe("toggleInspector");
		}
	});
});

describe("resolveKeyAction for the sidebar and inspector toggles", () => {
	it("answers ⌥⌘S and ⇧⌘P, also from inside a text field", () => {
		for (const context of [finder, typing, { zone: "evidence" as const, typing: false }]) {
			expect(resolveKeyAction(optionCommandS, context)).toEqual({ type: "toggleSidebar" });
			expect(resolveKeyAction(shiftCommandP, context)).toEqual({ type: "toggleInspector" });
		}
	});

	it("answers Ctrl+Alt+S and Ctrl+Shift+P on Windows", () => {
		expect(resolveKeyAction(press("s", "KeyS", { ctrl: true, alt: true }), finder, DEFAULT_SHORTCUT_SETTINGS, "win32")).toEqual({ type: "toggleSidebar" });
		expect(resolveKeyAction(press("P", "KeyP", { ctrl: true, shift: true }), finder, DEFAULT_SHORTCUT_SETTINGS, "win32")).toEqual({ type: "toggleInspector" });
	});

	it("leaves plain ⌘S, ⌃S and ⌘P alone", () => {
		expect(resolveKeyAction(press("s", "KeyS", { meta: true }), finder)).toBeNull();
		expect(resolveKeyAction(press("s", "KeyS", { ctrl: true }), finder)).toBeNull();
		expect(resolveKeyAction(press("p", "KeyP", { meta: true }), finder)).toBeNull();
	});

	it("follows a changed binding and lets go of the old one", () => {
		const custom = normalizeShortcutSettings({ overrides: { toggleSidebar: "Mod+B", toggleInspector: "Mod+I" } });
		expect(resolveKeyAction(press("b", "KeyB", { meta: true }), finder, custom)).toEqual({ type: "toggleSidebar" });
		expect(resolveKeyAction(press("i", "KeyI", { meta: true }), finder, custom)).toEqual({ type: "toggleInspector" });
		expect(resolveKeyAction(optionCommandS, finder, custom)).toBeNull();
		expect(resolveKeyAction(shiftCommandP, finder, custom)).toBeNull();
	});
});

describe("⌃⌘S, the chord Finder's View menu shows for the sidebar", () => {
	it("toggles the sidebar on macOS as a second key, also while typing", () => {
		expect(resolveKeyAction(controlCommandS, finder)).toEqual({ type: "toggleSidebar" });
		expect(resolveKeyAction(controlCommandS, typing)).toEqual({ type: "toggleSidebar" });
	});

	it("is a macOS key only", () => {
		expect(resolveKeyAction(controlCommandS, finder, DEFAULT_SHORTCUT_SETTINGS, "win32")).toBeNull();
		expect(resolveKeyAction(controlCommandS, finder, DEFAULT_SHORTCUT_SETTINGS, "linux")).toBeNull();
	});

	it("goes away once the sidebar has a binding of the person's own", () => {
		const custom = normalizeShortcutSettings({ overrides: { toggleSidebar: "Mod+B" } });
		expect(resolveKeyAction(controlCommandS, finder, custom)).toBeNull();
	});

	it("yields to an action bound to ⌘S, which ⌃⌘S is to the chord grammar", () => {
		const custom = normalizeShortcutSettings({ overrides: { duplicate: "Mod+S" } });
		expect(resolveKeyAction(controlCommandS, finder, custom)).toEqual({ type: "duplicate" });
		expect(resolveKeyAction(press("s", "KeyS", { meta: true }), finder, custom)).toEqual({ type: "duplicate" });
	});

	it("does not answer ⌃⌘ with Shift or Option added", () => {
		expect(resolveKeyAction({ ...controlCommandS, shift: true }, finder)).toBeNull();
		// ⌃⌥⌘S is ⌥⌘S to the grammar: the sidebar's own chord.
		expect(resolveKeyAction({ ...controlCommandS, alt: true }, finder)).toEqual({ type: "toggleSidebar" });
	});
});

describe("bindings saved before the toggles existed", () => {
	it("keep a chord that is now a toggle's default, and the toggle takes the chord they gave up", () => {
		const saved = normalizeShortcutSettings({ overrides: { rename: "Mod+Shift+P" } });
		expect(saved.overrides).toEqual({ rename: "Mod+Shift+P", toggleInspector: "Mod+R" });
		expect(clashes(saved)).toEqual([]);
		expect(resolveKeyAction(shiftCommandP, finder, saved)).toEqual({ type: "rename" });
		expect(resolveKeyAction(press("r", "KeyR", { meta: true }), finder, saved)).toEqual({ type: "toggleInspector" });

		const other = normalizeShortcutSettings({ overrides: { editPath: "Mod+Alt+S" } });
		expect(other.overrides).toEqual({ editPath: "Mod+Alt+S", toggleSidebar: "Mod+Shift+G" });
		expect(resolveKeyAction(optionCommandS, finder, other)).toEqual({ type: "editPath" });
	});

	it("keep it also when the chord they gave up is taken: the toggle takes another one they freed", () => {
		// Rename moved onto ⇧⌘P and Duplicate onto Rename's ⌘R: the chord nothing uses any more is Duplicate's ⌘D.
		const saved = normalizeShortcutSettings({ overrides: { rename: "Mod+Shift+P", duplicate: "Mod+R" } });
		expect(saved.overrides).toEqual({ rename: "Mod+Shift+P", duplicate: "Mod+R", toggleInspector: "Mod+D" });
		expect(clashes(saved)).toEqual([]);
	});

	it("are stable: normalizing what was normalized changes nothing", () => {
		for (const overrides of [{ rename: "Mod+Shift+P" }, { rename: "Mod+Shift+P", duplicate: "Mod+R" }, { editPath: "Mod+Alt+S", rename: "Mod+Shift+P" }]) {
			const once = normalizeShortcutSettings({ overrides });
			expect(normalizeShortcutSettings(once)).toEqual(once);
			expect(clashes(once)).toEqual([]);
		}
	});

	it("still give way to a default that was there all along", () => {
		// ⌘T has always been New Tab: an override that lands on it is the one dropped, as before.
		expect(normalizeShortcutSettings({ overrides: { rename: "Mod+T" } }).overrides).toEqual({});
	});

	it("report a toggle's default as taken when someone tries to bind it elsewhere", () => {
		expect(findShortcutConflict("rename", "Mod+Shift+P")).toBe("toggleInspector");
		expect(findShortcutConflict("editPath", "⌥⌘S")).toBe("toggleSidebar");
	});
});
