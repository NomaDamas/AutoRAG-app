/**
 * The video player's playlist, as plain data: the list the person sees (and
 * reorders), the order it plays in (the same list, or a shuffle of it), the
 * playing item, and the repeat mode. Every change returns a new value, so the
 * window state and the tests share one implementation.
 *
 * Shuffle follows IINA/mpv: the playing item stays first and only the play
 * order is shuffled; the shown list keeps its order. Items are keyed by path,
 * and a path is listed once.
 */

export type RepeatMode = "off" | "all" | "one";

export interface PlaylistItem {
	readonly path: string;
	readonly name: string;
}

export interface Playlist {
	readonly items: readonly PlaylistItem[];
	/** Paths in play order: `items` order, or a shuffle of it. */
	readonly order: readonly string[];
	readonly current: string | null;
	readonly shuffle: boolean;
	readonly repeat: RepeatMode;
}

/** What happens when the playing item reaches its end. */
export type EndedOutcome = { readonly kind: "replay" } | { readonly kind: "advance"; readonly list: Playlist } | { readonly kind: "stop" };

function fileName(path: string): string {
	return path.split(/[\\/]/).filter((part) => part.length > 0).at(-1) ?? path;
}

function unique(paths: readonly string[], known: ReadonlySet<string> = new Set()): string[] {
	const seen = new Set(known);
	const result: string[] = [];
	for (const path of paths) {
		if (seen.has(path)) continue;
		seen.add(path);
		result.push(path);
	}
	return result;
}

function shuffled<T>(values: readonly T[], random: () => number): T[] {
	const result = [...values];
	for (let index = result.length - 1; index > 0; index -= 1) {
		const swap = Math.floor(random() * (index + 1));
		const held = result[index] as T;
		result[index] = result[swap] as T;
		result[swap] = held;
	}
	return result;
}

export function createPlaylist(paths: readonly string[], options: { readonly start?: string } = {}): Playlist {
	const listed = unique(paths);
	const start = options.start !== undefined && listed.includes(options.start) ? options.start : (listed[0] ?? null);
	return {
		items: listed.map((path) => ({ path, name: fileName(path) })),
		order: listed,
		current: start,
		shuffle: false,
		repeat: "off",
	};
}

/** The next (`1`) or previous (`-1`) item in play order, or null at an end the repeat mode does not wrap. */
export function step(list: Playlist, direction: 1 | -1): Playlist | null {
	if (list.order.length === 0) return null;
	const at = list.current === null ? -1 : list.order.indexOf(list.current);
	let next = at + direction;
	if (next < 0 || next >= list.order.length) {
		if (list.repeat !== "all") return null;
		next = (next + list.order.length) % list.order.length;
	}
	return { ...list, current: list.order[next] ?? null };
}

export function afterEnded(list: Playlist): EndedOutcome {
	if (list.repeat === "one") return { kind: "replay" };
	const next = step(list, 1);
	return next === null ? { kind: "stop" } : { kind: "advance", list: next };
}

export function setShuffle(list: Playlist, on: boolean, random: () => number): Playlist {
	const plain = list.items.map((item) => item.path);
	if (!on) return { ...list, shuffle: false, order: plain };
	const rest = plain.filter((path) => path !== list.current);
	return { ...list, shuffle: true, order: [...(list.current === null ? [] : [list.current]), ...shuffled(rest, random)] };
}

/**
 * Adds files at the end of the list. A shuffled play order takes each one at a
 * random place among the items that have not played yet, so it is still heard
 * in this pass. An empty list starts on the first file added.
 */
export function appendPaths(list: Playlist, paths: readonly string[], random: () => number): Playlist {
	const added = unique(paths, new Set(list.items.map((item) => item.path)));
	if (added.length === 0) return list;
	const items = [...list.items, ...added.map((path) => ({ path, name: fileName(path) }))];
	let order: string[];
	if (list.shuffle) {
		order = [...list.order];
		const playing = list.current === null ? -1 : order.indexOf(list.current);
		for (const path of added) {
			const upcoming = order.length - (playing + 1);
			order.splice(playing + 1 + Math.floor(random() * (upcoming + 1)), 0, path);
		}
	} else {
		order = items.map((item) => item.path);
	}
	return { ...list, items, order, current: list.current ?? added[0] ?? null };
}

/** Removes an item; when it was playing, the next item in play order plays (the previous one after the last). */
export function removeItem(list: Playlist, path: string): Playlist {
	if (!list.items.some((item) => item.path === path)) return list;
	const order = list.order.filter((entry) => entry !== path);
	let current = list.current;
	if (current === path) {
		const at = list.order.indexOf(path);
		current = order[at] ?? order[at - 1] ?? null;
	}
	return { ...list, items: list.items.filter((item) => item.path !== path), order, current };
}

/** Moves an item to `index` in the shown list; an unshuffled play order follows the list. */
export function moveItem(list: Playlist, path: string, index: number): Playlist {
	const moving = list.items.find((item) => item.path === path);
	if (moving === undefined) return list;
	const rest = list.items.filter((item) => item.path !== path);
	const target = Math.max(0, Math.min(rest.length, Math.trunc(index)));
	const items = [...rest.slice(0, target), moving, ...rest.slice(target)];
	return { ...list, items, order: list.shuffle ? list.order : items.map((item) => item.path) };
}

export function selectItem(list: Playlist, path: string): Playlist {
	return list.items.some((item) => item.path === path) ? { ...list, current: path } : list;
}

const NEXT_REPEAT: Readonly<Record<RepeatMode, RepeatMode>> = { off: "all", all: "one", one: "off" };

export function cycleRepeat(list: Playlist): Playlist {
	return { ...list, repeat: NEXT_REPEAT[list.repeat] };
}
