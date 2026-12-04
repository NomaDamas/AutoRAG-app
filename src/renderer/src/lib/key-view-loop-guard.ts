import { isKeyViewLoopChord } from "../../../shared/key-view-loop";

/**
 * Keep ⌃⇥ / ⌃⇧⇥ inside the page for a whole window (see `shared/key-view-loop.ts` for why it otherwise drops focus).
 *
 * The Finder's own keyboard hook answers the chord, but only from a window-level bubble listener on the focused
 * pane: a key a component stops on its way up (a dialog, a menu, an editor), a key typed mid-IME composition, and
 * every key in the Quick Look and launcher windows never reach it. This capture listener runs before all of them
 * and only marks the key handled. It never stops it, so whoever answers ⌃⇥ (tab switching, a recorder in Settings)
 * still sees it.
 */
export function guardKeyViewLoop(target: Window = window): () => void {
	const onKeyDown = (event: KeyboardEvent): void => {
		if (isKeyViewLoopChord({ key: event.key, ctrl: event.ctrlKey, meta: event.metaKey })) event.preventDefault();
	};
	target.addEventListener("keydown", onKeyDown, { capture: true });
	return () => target.removeEventListener("keydown", onKeyDown, { capture: true });
}
