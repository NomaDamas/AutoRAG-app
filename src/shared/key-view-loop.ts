/**
 * ⌃⇥ and ⌃⇧⇥ are AppKit's key-view-loop keys. When a page leaves one unanswered, Electron hands the key back to the
 * window, AppKit moves first responder to the next key view, and the page loses keyboard focus: the selection
 * goes grey and arrows, Space, and ⌘ shortcuts stop working until the person clicks back in. Finder never does
 * that (it uses the key for Show Next Tab). This file holds the one rule both processes apply to the chord.
 */

/** The keydown fields both a DOM `KeyboardEvent` and Electron's `Input` carry under these names or close to them. */
export interface KeyViewLoopKey {
	readonly key: string;
	readonly ctrl: boolean;
	readonly meta: boolean;
}

/** ⌃⇥ with or without ⇧ or ⌥. ⌘⇥ belongs to the app switcher and never reaches the page. */
export function isKeyViewLoopChord(key: KeyViewLoopKey): boolean {
	return key.key === "Tab" && key.ctrl && !key.meta;
}
