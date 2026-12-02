import { describe, expect, it } from "vitest";
import { sameWindowColumns, windowColumns, windowColumnsSlide } from "../src/renderer/src/state/window-layout";

const BASE = { sidebarVisible: true, sidebarWidth: 240, inspectorVisible: true, inspectorWidth: 320, settingsOpen: false };

describe("windowColumns", () => {
	it("lays out left sidebar, content, right sidebar", () => {
		expect(windowColumns(BASE)).toBe("240px minmax(0,1fr) 320px");
	});

	it("collapses a hidden sidebar to zero", () => {
		expect(windowColumns({ ...BASE, sidebarVisible: false, inspectorVisible: false })).toBe("0px minmax(0,1fr) 0px");
	});

	it("keeps the left column for Settings' own sidebar even when the Finder sidebar is hidden", () => {
		expect(windowColumns({ ...BASE, sidebarVisible: false, settingsOpen: true })).toBe("240px minmax(0,1fr) 320px");
	});

	it("leaves the right sidebar to its own visibility while Settings is open", () => {
		expect(windowColumns({ ...BASE, inspectorVisible: false, settingsOpen: true })).toBe("240px minmax(0,1fr) 0px");
	});
});

describe("windowColumnsSlide", () => {
	it("slides when a sidebar is shown or hidden", () => {
		expect(windowColumnsSlide(BASE, { ...BASE, sidebarVisible: false })).toBe(true);
		expect(windowColumnsSlide({ ...BASE, sidebarVisible: false }, BASE)).toBe(true);
		expect(windowColumnsSlide(BASE, { ...BASE, inspectorVisible: false })).toBe(true);
		expect(windowColumnsSlide(BASE, { ...BASE, sidebarVisible: false, inspectorVisible: false })).toBe(true);
	});

	it("follows the pointer at once while a sidebar is dragged wider or narrower", () => {
		expect(windowColumnsSlide(BASE, { ...BASE, sidebarWidth: 260 })).toBe(false);
		expect(windowColumnsSlide(BASE, { ...BASE, inspectorWidth: 340 })).toBe(false);
	});

	it("changes at once when Settings opens or closes, also over a hidden sidebar", () => {
		const hidden = { ...BASE, sidebarVisible: false };
		expect(windowColumnsSlide(hidden, { ...hidden, settingsOpen: true })).toBe(false);
		expect(windowColumnsSlide({ ...hidden, settingsOpen: true }, hidden)).toBe(false);
	});

	it("changes at once when a toggle comes together with another change", () => {
		expect(windowColumnsSlide(BASE, { ...BASE, sidebarVisible: false, settingsOpen: true })).toBe(false);
		expect(windowColumnsSlide(BASE, { ...BASE, inspectorVisible: false, inspectorWidth: 340 })).toBe(false);
	});

	it("does not slide when nothing changed", () => {
		expect(windowColumnsSlide(BASE, { ...BASE })).toBe(false);
	});
});

describe("sameWindowColumns", () => {
	it("compares every input, not the resulting columns", () => {
		expect(sameWindowColumns(BASE, { ...BASE })).toBe(true);
		// Settings open over a shown sidebar gives the same columns, but it is another state to slide from.
		expect(sameWindowColumns(BASE, { ...BASE, settingsOpen: true })).toBe(false);
		expect(sameWindowColumns(BASE, { ...BASE, sidebarVisible: false })).toBe(false);
		expect(sameWindowColumns(BASE, { ...BASE, inspectorVisible: false })).toBe(false);
		expect(sameWindowColumns(BASE, { ...BASE, sidebarWidth: 241 })).toBe(false);
		expect(sameWindowColumns(BASE, { ...BASE, inspectorWidth: 321 })).toBe(false);
	});
});
