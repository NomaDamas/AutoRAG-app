import { describe, expect, it } from "vitest";
import { appWindowSize } from "../src/main/window-size";

describe("appWindowSize", () => {
	it("opens at 1200×780 and lets the window shrink to 640×420 on a large display", () => {
		expect(appWindowSize({ width: 2560, height: 1440 }, "finder")).toEqual({
			width: 1200,
			height: 780,
			minWidth: 640,
			minHeight: 420,
		});
	});

	it("leaves room around the default on a 13-inch laptop instead of filling it", () => {
		const size = appWindowSize({ width: 1440, height: 875 }, "finder");
		expect(size.width).toBeLessThan(1440);
		expect(size.height).toBeLessThan(875);
		expect(size).toMatchObject({ minWidth: 640, minHeight: 420 });
	});

	it("fits the default inside a small display and keeps the same minimum", () => {
		expect(appWindowSize({ width: 1024, height: 768 }, "finder")).toEqual({
			width: 1024,
			height: 768,
			minWidth: 640,
			minHeight: 420,
		});
	});

	it("never asks for a minimum larger than the work area", () => {
		expect(appWindowSize({ width: 600, height: 400 }, "finder")).toEqual({
			width: 600,
			height: 400,
			minWidth: 600,
			minHeight: 400,
		});
	});
});
