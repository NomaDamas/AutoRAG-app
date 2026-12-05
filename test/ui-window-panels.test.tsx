// @vitest-environment happy-dom
import { act, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useWindowPanels, type WindowPanels } from "../src/renderer/src/hooks/useWindowPanels";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;
let panels: WindowPanels;
let prefs: { sidebar: boolean; inspector: boolean };

function setWidth(width: number): void {
	Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
	act(() => {
		window.dispatchEvent(new Event("resize"));
	});
}

function Harness({ sidebar = true, inspector = true }: { readonly sidebar?: boolean; readonly inspector?: boolean }): ReactElement {
	const [sidebarVisible, setSidebarVisible] = useState(sidebar);
	const [inspectorVisible, setInspectorVisible] = useState(inspector);
	panels = useWindowPanels({ sidebarVisible, setSidebarVisible, inspectorVisible, setInspectorVisible, sidebarWidth: 180, inspectorWidth: 300 });
	prefs = { sidebar: sidebarVisible, inspector: inspectorVisible };
	return (
		<>
			<div data-window-panel="sidebar" data-panel-state={panels.sidebar}>
				<button type="button" className="inside-sidebar">in</button>
			</div>
			<div data-window-panel="inspector" data-panel-state={panels.inspector}>
				<button type="button" className="inside-inspector">in</button>
			</div>
			<button type="button" data-action="show-inspector" onClick={panels.showInspector}>show</button>
			<main className="content">content</main>
		</>
	);
}

function mount(props: { sidebar?: boolean; inspector?: boolean } = {}): void {
	act(() => root.render(<Harness {...props} />));
}

const pointerDown = (selector: string): void => {
	const target = host.querySelector(selector);
	if (target === null) throw new Error(`no ${selector}`);
	act(() => {
		target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
	});
};

beforeEach(() => {
	setWidth(1440);
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

describe("useWindowPanels", () => {
	it("docks both sidebars in a wide window and folds them as it narrows, keeping the person's choice", () => {
		mount();
		expect([panels.sidebar, panels.inspector]).toEqual(["docked", "docked"]);
		setWidth(900);
		expect([panels.sidebar, panels.inspector]).toEqual(["docked", "folded"]);
		setWidth(600);
		expect([panels.sidebar, panels.inspector]).toEqual(["folded", "folded"]);
		expect(prefs).toEqual({ sidebar: true, inspector: true });
		setWidth(1440);
		expect([panels.sidebar, panels.inspector]).toEqual(["docked", "docked"]);
	});

	it("opens a folded sidebar over the content and closes it on Escape", () => {
		mount();
		setWidth(900);
		act(() => panels.showInspector());
		expect(panels.inspector).toBe("overlay");
		act(() => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(panels.inspector).toBe("folded");
		expect(prefs.inspector).toBe(true);
	});

	it("closes the overlay on a press outside it, not on one inside it or on its own show button", () => {
		mount();
		setWidth(900);
		act(() => panels.showInspector());
		pointerDown(".inside-inspector");
		expect(panels.inspector).toBe("overlay");
		pointerDown('[data-action="show-inspector"]');
		expect(panels.inspector).toBe("overlay");
		pointerDown(".content");
		expect(panels.inspector).toBe("folded");
	});

	it("shows one overlay at a time", () => {
		mount();
		setWidth(600);
		act(() => panels.showSidebar());
		expect([panels.sidebar, panels.inspector]).toEqual(["overlay", "folded"]);
		act(() => panels.showInspector());
		expect([panels.sidebar, panels.inspector]).toEqual(["folded", "overlay"]);
	});

	it("hides an overlay without changing the choice, and a docked sidebar by changing it", () => {
		mount();
		setWidth(900);
		act(() => panels.showInspector());
		act(() => panels.hideInspector());
		expect(panels.inspector).toBe("folded");
		expect(prefs.inspector).toBe(true);
		act(() => panels.hideSidebar());
		expect(panels.sidebar).toBe("hidden");
		expect(prefs.sidebar).toBe(false);
	});

	it("shows a hidden sidebar docked when it fits and as an overlay when it does not", () => {
		mount({ inspector: false });
		expect(panels.inspector).toBe("hidden");
		act(() => panels.showInspector());
		expect(panels.inspector).toBe("docked");
		act(() => panels.hideInspector());
		setWidth(800);
		act(() => panels.showInspector());
		expect(panels.inspector).toBe("overlay");
		expect(prefs.inspector).toBe(true);
	});

	it("toggles between shown (docked or overlay) and not shown", () => {
		mount();
		setWidth(900);
		act(() => panels.toggleInspector());
		expect(panels.inspector).toBe("overlay");
		act(() => panels.toggleInspector());
		expect(panels.inspector).toBe("folded");
		setWidth(1440);
		act(() => panels.toggleSidebar());
		expect(panels.sidebar).toBe("hidden");
		act(() => panels.toggleSidebar());
		expect(panels.sidebar).toBe("docked");
	});

	it("does not bring an overlay back after the window was widened and narrowed again", () => {
		mount();
		setWidth(900);
		act(() => panels.showInspector());
		setWidth(1440);
		expect(panels.inspector).toBe("docked");
		setWidth(900);
		expect(panels.inspector).toBe("folded");
	});
});
