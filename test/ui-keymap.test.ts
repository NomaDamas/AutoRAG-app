import { describe, expect, it } from "vitest";
import { mouseNavDirection, resolveKeyAction } from "../src/renderer/src/state/keymap";
import { DEFAULT_SHORTCUT_SETTINGS } from "../src/shared/shortcuts-contract";

const finder = { zone: "finder" as const, typing: false };
const key = (k: string, mods: Partial<{ meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }> = {}) => ({
	key: k,
	meta: mods.meta ?? false,
	ctrl: mods.ctrl ?? false,
	shift: mods.shift ?? false,
	alt: mods.alt ?? false,
});

describe("resolveKeyAction", () => {
	it("toggles Quick Look with space in the Finder zone", () => {
		expect(resolveKeyAction(key(" "), finder)).toEqual({ type: "quickLook" });
	});

	it("never steals space while the user is typing", () => {
		expect(resolveKeyAction(key(" "), { ...finder, typing: true })).toBeNull();
	});

	it("moves the selection with the arrow keys", () => {
		expect(resolveKeyAction(key("ArrowDown"), finder)).toEqual({ type: "moveSelection", delta: 1 });
		expect(resolveKeyAction(key("ArrowUp"), finder)).toEqual({ type: "moveSelection", delta: -1 });
	});

	it("moves the evidence number in the evidence zone", () => {
		const evidence = { zone: "evidence" as const, typing: false };
		expect(resolveKeyAction(key("ArrowDown"), evidence)).toEqual({ type: "moveEvidence", delta: 1 });
		expect(resolveKeyAction(key("ArrowLeft"), evidence)).toEqual({ type: "moveEvidence", delta: -1 });
		expect(resolveKeyAction(key("ArrowRight"), evidence)).toEqual({ type: "moveEvidence", delta: 1 });
	});

	it("discloses folders with left and right in the Finder zone, never while typing", () => {
		expect(resolveKeyAction(key("ArrowRight"), finder)).toEqual({ type: "disclose", direction: "expand" });
		expect(resolveKeyAction(key("ArrowLeft"), finder)).toEqual({ type: "disclose", direction: "collapse" });
		expect(resolveKeyAction(key("ArrowLeft"), { ...finder, typing: true })).toBeNull();
	});

	it("opens the selection with Enter", () => {
		expect(resolveKeyAction(key("Enter"), finder)).toEqual({ type: "open" });
		expect(resolveKeyAction(key("Enter"), { ...finder, typing: true })).toBeNull();
	});

	it("trashes with Delete and Backspace, never while typing", () => {
		expect(resolveKeyAction(key("Delete"), finder)).toEqual({ type: "trash" });
		expect(resolveKeyAction(key("Backspace"), finder)).toEqual({ type: "trash" });
		expect(resolveKeyAction(key("Backspace"), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("Delete"), { zone: "evidence", typing: false })).toBeNull();
	});

	it("dismisses with Escape even while typing", () => {
		expect(resolveKeyAction(key("Escape"), finder)).toEqual({ type: "dismiss" });
		expect(resolveKeyAction(key("Escape"), { ...finder, typing: true })).toEqual({ type: "dismiss" });
	});

	it("maps the command shortcuts", () => {
		expect(resolveKeyAction(key("f", { meta: true }), finder)).toEqual({ type: "focusSearch" });
		expect(resolveKeyAction(key("F", { meta: true }), finder)).toEqual({ type: "focusSearch" });
		expect(resolveKeyAction(key("t", { meta: true }), finder)).toEqual({ type: "newTab" });
		expect(resolveKeyAction(key("w", { meta: true }), finder)).toEqual({ type: "closeTab" });
		expect(resolveKeyAction(key(",", { meta: true }), finder)).toEqual({ type: "openSettings" });
		expect(resolveKeyAction(key("k", { meta: true }), finder)).toEqual({ type: "focusComposer" });
		expect(resolveKeyAction(key("K", { meta: true }), finder)).toEqual({ type: "focusComposer" });
		expect(resolveKeyAction(key("k", { meta: true, alt: true }), finder)).toBeNull();
		expect(resolveKeyAction(key("f", { meta: true }), { ...finder, typing: true })).toEqual({ type: "focusSearch" });
		expect(resolveKeyAction(key("k", { meta: true }), { ...finder, typing: true })).toEqual({ type: "focusComposer" });
	});

	it("maps ⇧⌘T to reopen the closed tab, even from a text field, and keeps ⌘T as new tab", () => {
		expect(resolveKeyAction(key("T", { meta: true, shift: true }), finder)).toEqual({ type: "reopenTab" });
		expect(resolveKeyAction(key("t", { ctrl: true, shift: true }), finder)).toEqual({ type: "reopenTab" });
		expect(resolveKeyAction(key("T", { meta: true, shift: true }), { ...finder, typing: true })).toEqual({ type: "reopenTab" });
		expect(resolveKeyAction(key("t", { meta: true }), finder)).toEqual({ type: "newTab" });
	});

	it("maps control shortcuts for Windows and Linux", () => {
		expect(resolveKeyAction(key("f", { ctrl: true }), finder)).toEqual({ type: "focusSearch" });
	});

	it("maps the file clipboard: ⌘C copy, ⌘X cut, ⌘V paste, ⌥⌘V move-paste", () => {
		expect(resolveKeyAction(key("c", { meta: true }), finder)).toEqual({ type: "copy" });
		expect(resolveKeyAction(key("x", { meta: true }), finder)).toEqual({ type: "cut" });
		expect(resolveKeyAction(key("v", { meta: true }), finder)).toEqual({ type: "paste", move: false });
		expect(resolveKeyAction(key("V", { meta: true, alt: true }), finder)).toEqual({ type: "paste", move: true });
		expect(resolveKeyAction(key("v", { ctrl: true }), finder)).toEqual({ type: "paste", move: false });
		expect(resolveKeyAction(key("c", { meta: true, alt: true }), finder)).toBeNull();
	});

	it("maps ⌘Z to undo the last file operation, never while typing or outside the Finder zone", () => {
		expect(resolveKeyAction(key("z", { meta: true }), finder)).toEqual({ type: "undo" });
		expect(resolveKeyAction(key("Z", { meta: true }), finder)).toEqual({ type: "undo" });
		expect(resolveKeyAction(key("z", { ctrl: true }), finder)).toEqual({ type: "undo" });
		expect(resolveKeyAction(key("z", { meta: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("z", { meta: true }), { zone: "evidence", typing: false })).toBeNull();
		expect(resolveKeyAction(key("z", { meta: true, shift: true }), finder)).toEqual({ type: "redo" });
		expect(resolveKeyAction(key("Z", { meta: true, shift: true }), finder)).toEqual({ type: "redo" });
		expect(resolveKeyAction(key("z", { ctrl: true, shift: true }), finder)).toEqual({ type: "redo" });
		expect(resolveKeyAction(key("z", { meta: true, shift: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("z", { meta: true, shift: true }), { zone: "evidence", typing: false })).toBeNull();
	});

	it("leaves text copy/cut/paste to the focused field and never hijacks the evidence zone", () => {
		expect(resolveKeyAction(key("c", { meta: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("v", { meta: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("v", { meta: true, alt: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("c", { meta: true }), { zone: "evidence", typing: false })).toBeNull();
	});

	it("maps ⇧⌘N to a new folder and ⌥⌘N to a new text file", () => {
		expect(resolveKeyAction(key("n", { meta: true, shift: true }), finder)).toEqual({ type: "newFolder" });
		expect(resolveKeyAction(key("N", { meta: true, shift: true }), finder)).toEqual({ type: "newFolder" });
		expect(resolveKeyAction(key("n", { meta: true, alt: true }), finder)).toEqual({ type: "newFile", format: "text" });
		expect(resolveKeyAction(key("n", { meta: true }), finder)).toBeNull();
		expect(resolveKeyAction(key("n", { meta: true, shift: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("n", { meta: true, alt: true }), { zone: "evidence", typing: false })).toBeNull();
	});

	it("maps ⌘R to rename, never while typing or outside the Finder zone", () => {
		expect(resolveKeyAction(key("r", { meta: true }), finder)).toEqual({ type: "rename" });
		expect(resolveKeyAction(key("R", { ctrl: true }), finder)).toEqual({ type: "rename" });
		expect(resolveKeyAction(key("r", { meta: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("r", { meta: true }), { zone: "evidence", typing: false })).toBeNull();
	});

	it("maps ⌥↑ to the parent folder instead of moving the selection", () => {
		expect(resolveKeyAction(key("ArrowUp", { alt: true }), finder)).toEqual({ type: "parentFolder" });
		expect(resolveKeyAction(key("ArrowUp", { alt: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("ArrowUp", { alt: true }), { zone: "evidence", typing: false })).toBeNull();
		expect(resolveKeyAction(key("ArrowUp"), finder)).toEqual({ type: "moveSelection", delta: -1 });
	});

	it("maps ⌘[ and ⌘] to Back and Forward from any zone, never while typing", () => {
		expect(resolveKeyAction(key("[", { meta: true }), finder)).toEqual({ type: "goBack" });
		expect(resolveKeyAction(key("]", { meta: true }), finder)).toEqual({ type: "goForward" });
		expect(resolveKeyAction(key("[", { meta: true }), { zone: "evidence", typing: false })).toEqual({ type: "goBack" });
		expect(resolveKeyAction(key("[", { meta: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("]", { meta: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("[", {}), finder)).toBeNull();
	});

	it("maps ⇧↑ / ⇧↓ to extending the selection in the Finder zone", () => {
		expect(resolveKeyAction(key("ArrowDown", { shift: true }), finder)).toEqual({ type: "extendSelection", delta: 1 });
		expect(resolveKeyAction(key("ArrowUp", { shift: true }), finder)).toEqual({ type: "extendSelection", delta: -1 });
		expect(resolveKeyAction(key("ArrowDown", { shift: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("ArrowDown", { shift: true }), { zone: "evidence", typing: false })).toBeNull();
		expect(resolveKeyAction(key("ArrowDown", { shift: true, meta: true }), finder)).toBeNull();
		expect(resolveKeyAction(key("ArrowDown", { shift: true, alt: true }), finder)).toBeNull();
		expect(resolveKeyAction(key("ArrowDown", { shift: true }), finder, DEFAULT_SHORTCUT_SETTINGS, "win32")).toEqual({
			type: "extendSelection",
			delta: 1,
		});
	});

	it("maps ⇧← / ⇧→ to extending the selection sideways outside the list view only", () => {
		expect(resolveKeyAction(key("ArrowRight", { shift: true }), { ...finder, viewMode: "icons" })).toEqual({
			type: "extendSelectionSideways",
			delta: 1,
		});
		expect(resolveKeyAction(key("ArrowLeft", { shift: true }), { ...finder, viewMode: "icons" })).toEqual({
			type: "extendSelectionSideways",
			delta: -1,
		});
		expect(resolveKeyAction(key("ArrowRight", { shift: true }), finder)).toBeNull();
	});

	it("keeps ⇧↓ for the selection: a saved binding on it is reserved and ignored", () => {
		const rebound = { overrides: { duplicate: "Shift+ArrowDown" } };
		expect(resolveKeyAction(key("ArrowDown", { shift: true }), finder, rebound)).toEqual({ type: "extendSelection", delta: 1 });
	});

	it("maps ⇧⌘[ and ⇧⌘] to the previous and next tab, by key code so Shift's { and } still match, even while typing", () => {
		const shifted = (k: string, code: string) => ({ ...key(k, { meta: true, shift: true }), code });
		expect(resolveKeyAction(shifted("{", "BracketLeft"), finder)).toEqual({ type: "prevTab" });
		expect(resolveKeyAction(shifted("}", "BracketRight"), finder)).toEqual({ type: "nextTab" });
		expect(resolveKeyAction(shifted("{", "BracketLeft"), { ...finder, typing: true })).toEqual({ type: "prevTab" });
		expect(resolveKeyAction(shifted("}", "BracketRight"), { zone: "evidence", typing: false })).toEqual({ type: "nextTab" });
		expect(resolveKeyAction({ ...key("[", { meta: true }), code: "BracketLeft" }, finder)).toEqual({ type: "goBack" });
	});

	it("maps ⌘D to duplicate in the Finder zone only, leaving a text field its own ⌘D", () => {
		expect(resolveKeyAction(key("d", { meta: true }), finder)).toEqual({ type: "duplicate" });
		expect(resolveKeyAction(key("D", { ctrl: true }), finder)).toEqual({ type: "duplicate" });
		expect(resolveKeyAction(key("d", { meta: true }), { ...finder, typing: true })).toBeNull();
		expect(resolveKeyAction(key("d", { meta: true }), { zone: "evidence", typing: false })).toBeNull();
	});

	it("maps ⇧⌘G to the path field, and keeps ⌘L while that binding is still the default", () => {
		expect(resolveKeyAction(key("g", { meta: true, shift: true }), finder)).toEqual({ type: "editPath" });
		expect(resolveKeyAction(key("G", { ctrl: true, shift: true }), finder)).toEqual({ type: "editPath" });
		expect(resolveKeyAction(key("g", { meta: true, shift: true }), { ...finder, typing: true })).toEqual({ type: "editPath" });
		expect(resolveKeyAction(key("l", { meta: true }), finder)).toEqual({ type: "editPath" });
		expect(resolveKeyAction(key("L", { ctrl: true }), finder)).toEqual({ type: "editPath" });
		expect(resolveKeyAction(key("l", { meta: true }), { ...finder, typing: true })).toEqual({ type: "editPath" });
		const rebound = { overrides: { editPath: "Mod+Shift+U" } };
		expect(resolveKeyAction(key("u", { meta: true, shift: true }), finder, rebound)).toEqual({ type: "editPath" });
		expect(resolveKeyAction(key("l", { meta: true }), finder, rebound)).toBeNull();
		expect(resolveKeyAction(key("g", { meta: true, shift: true }), finder, rebound)).toBeNull();
		const taken = { overrides: { duplicate: "Mod+L" } };
		expect(resolveKeyAction(key("l", { meta: true }), finder, taken)).toEqual({ type: "duplicate" });
	});

	it("reads the mouse side buttons as Back (3) and Forward (4), and ignores the rest", () => {
		expect(mouseNavDirection(3)).toBe("back");
		expect(mouseNavDirection(4)).toBe("forward");
		for (const other of [0, 1, 2, 5]) expect(mouseNavDirection(other)).toBeNull();
	});

	it("ignores unmapped keys", () => {
		expect(resolveKeyAction(key("x"), finder)).toBeNull();
		expect(resolveKeyAction(key("t"), finder)).toBeNull();
	});
});
