import { describe, expect, it } from "vitest";
import { createWindowDrag, type DraggableWindow, type Point } from "../src/main/window-drag";

function harness(options: { readonly fullScreen?: boolean } = {}) {
	let cursor: Point = { x: 500, y: 300 };
	let tick: (() => void) | null = null;
	const moves: Array<[number, number]> = [];
	let maximized = false;
	const window: DraggableWindow = {
		isDestroyed: () => false,
		isFullScreen: () => options.fullScreen === true,
		isMaximized: () => maximized,
		maximize: () => {
			maximized = true;
		},
		unmaximize: () => {
			maximized = false;
		},
		getPosition: () => [100, 50],
		setPosition: (x, y) => moves.push([x, y]),
	};
	const drag = createWindowDrag({
		cursor: () => cursor,
		every: (fn) => {
			tick = fn;
			return () => {
				tick = null;
			};
		},
	});
	return {
		drag,
		window,
		moves,
		moveCursor: (next: Point) => {
			cursor = next;
			tick?.();
		},
		running: () => tick !== null,
		maximized: () => maximized,
	};
}

describe("createWindowDrag (moving the window from a remote screen's toolbar)", () => {
	it("keeps the window's offset to the pointer while held and stops when let go", () => {
		const h = harness();
		h.drag.start(h.window);
		h.moveCursor({ x: 540, y: 290 });
		h.moveCursor({ x: 600, y: 400 });
		expect(h.moves).toEqual([
			[140, 40],
			[200, 150],
		]);
		h.drag.end();
		expect(h.running()).toBe(false);
		h.moveCursor({ x: 0, y: 0 });
		expect(h.moves).toHaveLength(2);
	});

	it("does not move a full-screen window", () => {
		const h = harness({ fullScreen: true });
		h.drag.start(h.window);
		expect(h.running()).toBe(false);
	});

	it("zooms and restores on a double click, like the title bar", () => {
		const h = harness();
		h.drag.zoom(h.window);
		expect(h.maximized()).toBe(true);
		h.drag.zoom(h.window);
		expect(h.maximized()).toBe(false);
	});
});
