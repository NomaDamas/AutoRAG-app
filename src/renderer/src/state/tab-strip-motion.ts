/**
 * What a tab strip draws while a tab closes.
 *
 * The workspace drops a closed tab at once: its view is gone and the next tab is active in the same update. The
 * strip alone keeps the tab a little longer as a `closing` segment, in the place it had, so it can shrink away
 * while its neighbours take the room back. A closing segment is only a picture: it is not a tab any more.
 */

/** Fallback for `--dur-tab` where the token cannot be read (no stylesheet, as in a unit test). */
export const DEFAULT_TAB_MS = 250;

export interface StripSegment<T extends { readonly id: number }> {
	readonly tab: T;
	/** The tab has left the strip and is shrinking away. */
	readonly closing: boolean;
}

/** The segments of a strip that shows these tabs and nothing else. */
export function liveSegments<T extends { readonly id: number }>(tabs: readonly T[]): readonly StripSegment<T>[] {
	return tabs.map((tab) => ({ tab, closing: false }));
}

/**
 * The segments to draw after the strip's tabs changed from what `previous` showed to `tabs`.
 *
 * The live segments are `tabs`, in their order. A tab that `previous` showed and `tabs` no longer has becomes a
 * closing segment (as it last looked), and one that was already closing stays; each sits right after the nearest
 * tab before it that is still open, or at the start when there is none, so it shrinks where it stood. A closing
 * tab whose id is back in `tabs` is a tab again.
 */
export function mergeStrip<T extends { readonly id: number }>(
	previous: readonly StripSegment<T>[],
	tabs: readonly T[],
): readonly StripSegment<T>[] {
	const open = new Set(tabs.map((tab) => tab.id));
	const leading: T[] = [];
	const trailing = new Map<number, T[]>();
	let anchor: number | null = null;
	for (const segment of previous) {
		if (open.has(segment.tab.id)) {
			anchor = segment.tab.id;
			continue;
		}
		if (anchor === null) {
			leading.push(segment.tab);
			continue;
		}
		const after = trailing.get(anchor);
		if (after === undefined) trailing.set(anchor, [segment.tab]);
		else after.push(segment.tab);
	}
	const merged: StripSegment<T>[] = leading.map((tab) => ({ tab, closing: true }));
	for (const tab of tabs) {
		merged.push({ tab, closing: false });
		for (const closed of trailing.get(tab.id) ?? []) merged.push({ tab: closed, closing: true });
	}
	return merged;
}

/** The segments without the closing tab `id`, once it has shrunk away. A tab that is open is never removed. */
export function withoutClosed<T extends { readonly id: number }>(
	segments: readonly StripSegment<T>[],
	id: number,
): readonly StripSegment<T>[] {
	return segments.filter((segment) => !(segment.closing && segment.tab.id === id));
}

/**
 * How much of the close motion a tab skips, in ms, when it closes `openFor` ms after it started to open.
 *
 * The close motion is the open motion run backwards, and `--ease-tab` is symmetric, so a tab that is still
 * opening is, after `openFor` ms, exactly where the close motion is with `openFor` ms left to run. Skipping the
 * rest makes it turn around where it is instead of jumping to full width first. A tab that finished opening, or
 * was never animated in (`openFor` null), skips nothing.
 */
export function closeHeadStart(openFor: number | null, duration: number): number {
	if (openFor === null || !(openFor >= 0)) return 0;
	return Math.max(0, duration - openFor);
}
