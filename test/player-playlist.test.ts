import { describe, expect, it } from "vitest";
import {
	afterEnded,
	appendPaths,
	createPlaylist,
	cycleRepeat,
	moveItem,
	removeItem,
	selectItem,
	setShuffle,
	step,
	type Playlist,
} from "../src/player/shared/playlist";

/** A deterministic stand-in for Math.random: walks a fixed list of fractions. */
function sequence(...values: number[]): () => number {
	let index = 0;
	return () => values[index++ % values.length] ?? 0;
}

const paths = ["/v/a.mp4", "/v/b.mkv", "/v/c.mov", "/v/d.webm"];

function names(list: Playlist): string[] {
	return list.items.map((item) => item.name);
}

describe("createPlaylist", () => {
	it("keeps the selection order, names items by their file name, and starts on the first", () => {
		const list = createPlaylist(paths);
		expect(names(list)).toEqual(["a.mp4", "b.mkv", "c.mov", "d.webm"]);
		expect(list.order).toEqual(paths);
		expect(list.current).toBe("/v/a.mp4");
		expect(list.shuffle).toBe(false);
		expect(list.repeat).toBe("off");
	});

	it("starts on the requested file and drops duplicate paths", () => {
		const list = createPlaylist(["/v/a.mp4", "/v/b.mkv", "/v/a.mp4"], { start: "/v/b.mkv" });
		expect(list.items.map((item) => item.path)).toEqual(["/v/a.mp4", "/v/b.mkv"]);
		expect(list.current).toBe("/v/b.mkv");
	});

	it("handles Windows paths when naming items", () => {
		expect(createPlaylist(["C:\\Videos\\clip.mp4"]).items[0]?.name).toBe("clip.mp4");
	});

	it("is empty with no current item when given nothing", () => {
		const list = createPlaylist([]);
		expect(list.items).toEqual([]);
		expect(list.current).toBeNull();
	});
});

describe("step", () => {
	it("moves forward and back through the play order and stops at the ends without repeat", () => {
		const list = createPlaylist(paths);
		const second = step(list, 1);
		expect(second?.current).toBe("/v/b.mkv");
		expect(step(list, -1)).toBeNull();
		expect(step(createPlaylist(paths, { start: "/v/d.webm" }), 1)).toBeNull();
	});

	it("wraps around when the whole list repeats", () => {
		const list = { ...createPlaylist(paths, { start: "/v/d.webm" }), repeat: "all" as const };
		expect(step(list, 1)?.current).toBe("/v/a.mp4");
		expect(step({ ...list, current: "/v/a.mp4" }, -1)?.current).toBe("/v/d.webm");
	});
});

describe("afterEnded", () => {
	it("replays the same item when one item repeats", () => {
		expect(afterEnded({ ...createPlaylist(paths), repeat: "one" })).toEqual({ kind: "replay" });
	});

	it("advances to the next item, and stops after the last one without repeat", () => {
		const advanced = afterEnded(createPlaylist(paths));
		expect(advanced.kind).toBe("advance");
		if (advanced.kind === "advance") expect(advanced.list.current).toBe("/v/b.mkv");
		expect(afterEnded(createPlaylist(paths, { start: "/v/d.webm" }))).toEqual({ kind: "stop" });
	});

	it("goes back to the start after the last item when the whole list repeats", () => {
		const result = afterEnded({ ...createPlaylist(paths, { start: "/v/d.webm" }), repeat: "all" });
		expect(result.kind === "advance" ? result.list.current : null).toBe("/v/a.mp4");
	});
});

describe("setShuffle", () => {
	it("keeps the playing item first and shuffles the rest of the play order, not the list", () => {
		const list = createPlaylist(paths, { start: "/v/b.mkv" });
		const shuffled = setShuffle(list, true, sequence(0, 0, 0));
		expect(shuffled.shuffle).toBe(true);
		expect(shuffled.order[0]).toBe("/v/b.mkv");
		expect([...shuffled.order].sort()).toEqual([...paths].sort());
		expect(shuffled.order).not.toEqual(list.order);
		expect(names(shuffled)).toEqual(names(list));
	});

	it("turning shuffle off plays the list in its shown order again from the current item", () => {
		const shuffled = setShuffle(createPlaylist(paths, { start: "/v/c.mov" }), true, sequence(0.9, 0.1, 0.5));
		const plain = setShuffle(shuffled, false, Math.random);
		expect(plain.shuffle).toBe(false);
		expect(plain.order).toEqual(paths);
		expect(plain.current).toBe("/v/c.mov");
		expect(step(plain, 1)?.current).toBe("/v/d.webm");
	});
});

describe("appendPaths", () => {
	it("adds new files at the end, skipping ones already listed", () => {
		const list = appendPaths(createPlaylist(["/v/a.mp4"]), ["/v/a.mp4", "/v/e.mp4", "/v/f.mp4"], Math.random);
		expect(list.items.map((item) => item.path)).toEqual(["/v/a.mp4", "/v/e.mp4", "/v/f.mp4"]);
		expect(list.order).toEqual(["/v/a.mp4", "/v/e.mp4", "/v/f.mp4"]);
		expect(list.current).toBe("/v/a.mp4");
	});

	it("starts playing the first added file when the list was empty", () => {
		expect(appendPaths(createPlaylist([]), ["/v/e.mp4"], Math.random).current).toBe("/v/e.mp4");
	});

	it("mixes added files into the part of a shuffled order that has not played yet", () => {
		const shuffled = setShuffle(createPlaylist(paths, { start: "/v/c.mov" }), true, sequence(0.3));
		const list = appendPaths(shuffled, ["/v/e.mp4"], sequence(0));
		expect(list.order).toHaveLength(5);
		expect(list.order[0]).toBe("/v/c.mov");
		expect(list.order.indexOf("/v/e.mp4")).toBeGreaterThan(0);
	});
});

describe("removeItem", () => {
	it("removes an item from both the list and the play order", () => {
		const list = removeItem(createPlaylist(paths), "/v/c.mov");
		expect(list.items.map((item) => item.path)).toEqual(["/v/a.mp4", "/v/b.mkv", "/v/d.webm"]);
		expect(list.order).not.toContain("/v/c.mov");
		expect(list.current).toBe("/v/a.mp4");
	});

	it("moves on to the next item when the playing one is removed, or the previous at the end", () => {
		expect(removeItem(createPlaylist(paths, { start: "/v/b.mkv" }), "/v/b.mkv").current).toBe("/v/c.mov");
		expect(removeItem(createPlaylist(paths, { start: "/v/d.webm" }), "/v/d.webm").current).toBe("/v/c.mov");
		expect(removeItem(createPlaylist(["/v/a.mp4"]), "/v/a.mp4").current).toBeNull();
	});
});

describe("moveItem", () => {
	it("reorders the list and, unshuffled, the play order with it", () => {
		const list = moveItem(createPlaylist(paths), "/v/d.webm", 0);
		expect(names(list)).toEqual(["d.webm", "a.mp4", "b.mkv", "c.mov"]);
		expect(list.order).toEqual(["/v/d.webm", "/v/a.mp4", "/v/b.mkv", "/v/c.mov"]);
	});

	it("clamps the target index and leaves a shuffled play order alone", () => {
		const shuffled = setShuffle(createPlaylist(paths), true, sequence(0.5));
		const moved = moveItem(shuffled, "/v/a.mp4", 99);
		expect(names(moved)).toEqual(["b.mkv", "c.mov", "d.webm", "a.mp4"]);
		expect(moved.order).toEqual(shuffled.order);
	});
});

describe("selectItem and cycleRepeat", () => {
	it("jumps to a listed item and ignores an unknown one", () => {
		const list = createPlaylist(paths);
		expect(selectItem(list, "/v/c.mov").current).toBe("/v/c.mov");
		expect(selectItem(list, "/elsewhere.mp4")).toBe(list);
	});

	it("cycles repeat off → all → one → off like IINA's loop button", () => {
		const list = createPlaylist(paths);
		const all = cycleRepeat(list);
		const one = cycleRepeat(all);
		expect([all.repeat, one.repeat, cycleRepeat(one).repeat]).toEqual(["all", "one", "off"]);
	});
});
