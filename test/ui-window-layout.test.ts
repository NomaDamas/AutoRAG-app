import { describe, expect, it } from "vitest";
import { CONTENT_MIN_WIDTH, fitWindowPanels, sameWindowColumns, TOOLBAR_FULL_WIDTH, toolbarCompact, windowColumns, windowColumnsSlide } from "../src/renderer/src/state/window-layout";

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

describe("fitWindowPanels", () => {
	const FIT = { windowWidth: 1440, sidebarVisible: true, sidebarWidth: 180, inspectorVisible: true, inspectorWidth: 300, peek: null } as const;

	it("docks both sidebars while the content keeps its minimum width beside them", () => {
		expect(fitWindowPanels(FIT)).toEqual({ sidebar: "docked", inspector: "docked" });
		expect(fitWindowPanels({ ...FIT, windowWidth: 180 + 300 + CONTENT_MIN_WIDTH })).toEqual({ sidebar: "docked", inspector: "docked" });
	});

	it("folds the right sidebar first as the window narrows", () => {
		expect(fitWindowPanels({ ...FIT, windowWidth: 180 + 300 + CONTENT_MIN_WIDTH - 1 })).toEqual({ sidebar: "docked", inspector: "folded" });
		expect(fitWindowPanels({ ...FIT, windowWidth: 720 })).toEqual({ sidebar: "docked", inspector: "folded" });
	});

	it("folds the left sidebar too once it alone leaves the content too narrow", () => {
		expect(fitWindowPanels({ ...FIT, windowWidth: 180 + CONTENT_MIN_WIDTH })).toEqual({ sidebar: "docked", inspector: "folded" });
		expect(fitWindowPanels({ ...FIT, windowWidth: 180 + CONTENT_MIN_WIDTH - 1 })).toEqual({ sidebar: "folded", inspector: "folded" });
		expect(fitWindowPanels({ ...FIT, windowWidth: 640, sidebarWidth: 260 })).toEqual({ sidebar: "folded", inspector: "folded" });
	});

	it("gives the room of a folded left sidebar to the right one", () => {
		// 745 - 320 = 425: the wide left sidebar does not fit beside the content, while 745 - 300 = 445 leaves room for the right one.
		expect(fitWindowPanels({ ...FIT, windowWidth: 745, sidebarWidth: 320, inspectorWidth: 300 })).toEqual({ sidebar: "folded", inspector: "docked" });
	});

	it("leaves a sidebar the person hid hidden, at any width", () => {
		expect(fitWindowPanels({ ...FIT, sidebarVisible: false, inspectorVisible: false })).toEqual({ sidebar: "hidden", inspector: "hidden" });
		expect(fitWindowPanels({ ...FIT, windowWidth: 640, inspectorVisible: false })).toEqual({ sidebar: "docked", inspector: "hidden" });
		// With the left sidebar hidden, the right one has its room.
		expect(fitWindowPanels({ ...FIT, windowWidth: 760, sidebarVisible: false })).toEqual({ sidebar: "hidden", inspector: "docked" });
	});

	it("draws the folded sidebar that was asked for over the content", () => {
		expect(fitWindowPanels({ ...FIT, windowWidth: 720, peek: "inspector" })).toEqual({ sidebar: "docked", inspector: "overlay" });
		expect(fitWindowPanels({ ...FIT, windowWidth: 600, peek: "sidebar" })).toEqual({ sidebar: "overlay", inspector: "folded" });
	});

	it("ignores a request to overlay a sidebar that is docked or hidden", () => {
		expect(fitWindowPanels({ ...FIT, peek: "inspector" })).toEqual({ sidebar: "docked", inspector: "docked" });
		expect(fitWindowPanels({ ...FIT, windowWidth: 720, inspectorVisible: false, peek: "inspector" })).toEqual({ sidebar: "docked", inspector: "hidden" });
	});
});

describe("toolbarCompact", () => {
	it("keeps the full toolbar while it fits", () => {
		expect(toolbarCompact(TOOLBAR_FULL_WIDTH, 0)).toBe(false);
		expect(toolbarCompact(900, 0)).toBe(false);
	});

	it("turns compact below the full toolbar's width", () => {
		expect(toolbarCompact(TOOLBAR_FULL_WIDTH - 1, 0)).toBe(true);
		expect(toolbarCompact(400, 0)).toBe(true);
	});

	it("counts the room the show-sidebar button takes at the start", () => {
		expect(toolbarCompact(TOOLBAR_FULL_WIDTH + 50, 108)).toBe(true);
		expect(toolbarCompact(TOOLBAR_FULL_WIDTH + 108, 108)).toBe(false);
	});
});
