// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toolbar } from "../src/renderer/src/components/Toolbar";
import type { ViewMode } from "../src/renderer/src/state/view-mode";
import { TOOLBAR_FULL_WIDTH } from "../src/renderer/src/state/window-layout";
import { setAppLanguage } from "../src/shared/i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** The width every ResizeObserver reports for the toolbar's content box. */
let observedWidth = 900;
const observers = new Set<ResizeObserverCallback>();

class FakeResizeObserver {
	readonly #callback: ResizeObserverCallback;
	constructor(callback: ResizeObserverCallback) {
		this.#callback = callback;
	}
	observe(target: Element): void {
		observers.add(this.#callback);
		this.#callback([{ target, contentRect: { width: observedWidth } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
	}
	unobserve(): void {}
	disconnect(): void {
		observers.delete(this.#callback);
	}
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
	setAppLanguage("en");
	vi.stubGlobal("ResizeObserver", FakeResizeObserver);
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	vi.unstubAllGlobals();
	observers.clear();
});

function renderToolbar(onViewModeChange: (mode: ViewMode) => void = () => {}, viewMode: ViewMode = "list"): void {
	act(() =>
		root.render(
			<Toolbar
				title="Quarterly Reports"
				canGoBack={false}
				canGoForward={false}
				onBack={() => {}}
				onForward={() => {}}
				viewMode={viewMode}
				onViewModeChange={onViewModeChange}
				sort={null}
				grouping="none"
				onApplySort={() => {}}
				onSetGrouping={() => {}}
				inspectorHidden={false}
				onShowInspector={() => {}}
				shareAvailable={false}
				canShare={false}
				onShare={() => {}}
				trashActive={false}
				canPutBack={false}
				onPutBack={() => {}}
				onEmptyTrash={() => {}}
				sidebarHidden={false}
				onShowSidebar={() => {}}
				fileControls
			/>,
		),
	);
}

const click = (element: Element): void => {
	act(() => {
		element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
};

describe("Toolbar at narrow widths", () => {
	it("shows the segmented view control while the toolbar is wide enough", () => {
		observedWidth = TOOLBAR_FULL_WIDTH + 40;
		renderToolbar();
		const toolbar = host.querySelector(".toolbar");
		expect(toolbar?.hasAttribute("data-compact")).toBe(false);
		expect(host.querySelectorAll(".seg__button")).toHaveLength(3);
		expect(host.querySelector('[data-action="view-menu"]')).toBeNull();
	});

	it("turns the view control into one pop-up when the toolbar is narrow, and the pop-up switches the view", () => {
		observedWidth = TOOLBAR_FULL_WIDTH - 40;
		const onViewModeChange = vi.fn();
		renderToolbar(onViewModeChange);
		expect(host.querySelector(".toolbar")?.hasAttribute("data-compact")).toBe(true);
		expect(host.querySelectorAll(".seg__button")).toHaveLength(0);
		const trigger = host.querySelector<HTMLButtonElement>('[data-action="view-menu"]');
		expect(trigger?.getAttribute("aria-label")).toBe("View");
		click(trigger!);
		const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitemradio"]')];
		expect(items.map((item) => item.textContent)).toEqual(["Icons", "List", "Columns"]);
		expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
		click(items[2]!);
		expect(onViewModeChange).toHaveBeenCalledWith("columns");
		expect(document.querySelector('[role="menu"]')).toBeNull();
	});

	it("keeps Sort and Group, without their chevrons, in the compact toolbar", () => {
		observedWidth = TOOLBAR_FULL_WIDTH - 40;
		renderToolbar();
		for (const label of ["Sort", "Group"]) {
			const control = host.querySelector(`.toolbar__control[aria-label="${label}"]`);
			expect(control).not.toBeNull();
			expect(control?.querySelectorAll("svg")).toHaveLength(1);
		}
	});

	it("lets the folder title shrink instead of pushing the controls out", () => {
		observedWidth = TOOLBAR_FULL_WIDTH - 40;
		renderToolbar();
		const title = host.querySelector(".toolbar-title");
		expect(title?.className).toContain("min-w-0");
		expect(title?.className).not.toContain("min-w-150");
	});
});
