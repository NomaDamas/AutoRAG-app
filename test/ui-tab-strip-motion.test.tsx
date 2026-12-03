// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabStrip, type TabView } from "../src/renderer/src/components/TabStrip";
import { closeHeadStart, DEFAULT_TAB_MS, liveSegments, mergeStrip, withoutClosed } from "../src/renderer/src/state/tab-strip-motion";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const tab = (id: number, active = false): TabView => ({ id, title: `Folder ${id}`, active, flash: false, aiSearch: false });

let host: HTMLDivElement;
let root: Root;

const render = async (target: Root, tabs: readonly TabView[]): Promise<void> => {
	await act(async () => {
		target.render(
			<TabStrip
				tabs={tabs}
				canClose={tabs.length > 1}
				onSelect={() => undefined}
				onClose={() => undefined}
				onNewTab={() => undefined}
				dropTabId={null}
				onTabDragOver={() => undefined}
				onTabDragLeave={() => undefined}
				onTabDrop={() => undefined}
			/>,
		);
	});
};

/** The ids of the tabs that carry the open motion, in strip order. */
const opening = (within: HTMLElement): number[] =>
	[...within.querySelectorAll<HTMLElement>(".tab.animate-tab-open")].map((element) => Number(element.dataset.tabId));

/** The titles of the tabs that have left and are still shrinking away, in strip order. */
const closing = (within: HTMLElement): string[] =>
	[...within.querySelectorAll<HTMLElement>("[data-tab-closing]")].map((element) => element.textContent ?? "");

/** The ids of the tabs the strip offers, in strip order: what the drop layer and the QA scripts count. */
const offered = (within: HTMLElement): number[] => [...within.querySelectorAll<HTMLElement>(".tabs .tab")].map((element) => Number(element.dataset.tabId));

/** What `mergeStrip` returns, as `id` for an open tab and `-id` for a closing one. */
const shape = (segments: ReturnType<typeof mergeStrip<{ readonly id: number }>>): number[] =>
	segments.map((segment) => (segment.closing ? -segment.tab.id : segment.tab.id));

const ids = (...list: number[]): { readonly id: number }[] => list.map((id) => ({ id }));

beforeEach(() => {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("TabStrip open motion", () => {
	it("draws the tabs a strip starts with in place", async () => {
		await render(root, [tab(1, true), tab(2)]);
		expect(host.querySelectorAll(".tab")).toHaveLength(2);
		expect(opening(host)).toEqual([]);
	});

	it("grows in only the tab that joins a strip already on screen", async () => {
		await render(root, [tab(1, true), tab(2)]);
		await render(root, [tab(1), tab(2), tab(3, true)]);
		expect(opening(host)).toEqual([3]);
	});

	it("keeps the motion class through later renders, so it is neither cut short nor restarted", async () => {
		await render(root, [tab(1, true)]);
		await render(root, [tab(1), tab(2, true)]);
		const second = host.querySelector<HTMLElement>('[data-tab-id="2"]');
		await render(root, [tab(1, true), tab(2)]);
		await render(root, [tab(1, true), { ...tab(2), title: "Renamed" }]);
		expect(opening(host)).toEqual([2]);
		expect(host.querySelector('[data-tab-id="2"]')).toBe(second);
	});

	it("does not replay on the tabs that stay when one closes", async () => {
		await render(root, [tab(1, true), tab(2)]);
		await render(root, [tab(1), tab(2), tab(3, true)]);
		await render(root, [tab(1, true), tab(2)]);
		expect(opening(host)).toEqual([]);
	});

	it("starts over with a new strip: a pane created with these tabs shows them at once", async () => {
		await render(root, [tab(1, true)]);
		await render(root, [tab(1), tab(2, true)]);
		const otherHost = document.createElement("div");
		document.body.appendChild(otherHost);
		const other = createRoot(otherHost);
		await render(other, [tab(1), tab(2, true)]);
		expect(opening(otherHost)).toEqual([]);
		await act(async () => other.unmount());
		otherHost.remove();
	});
});

describe("TabStrip close motion", () => {
	it("takes the tab out of the strip's tabs at once and keeps it only as a closing picture", async () => {
		await render(root, [tab(1, true), tab(2), tab(3)]);
		const second = host.querySelector<HTMLElement>('[data-tab-id="2"]');
		await render(root, [tab(1, true), tab(3)]);
		expect(offered(host)).toEqual([1, 3]);
		expect(closing(host)).toEqual(["Folder 2"]);
		const ghost = host.querySelector<HTMLElement>("[data-tab-closing]");
		// The same element shrinks: a new one would start again from the tab's full width.
		expect(ghost).toBe(second);
		expect(ghost?.classList.contains("animate-tab-close")).toBe(true);
		expect(ghost?.classList.contains("tab")).toBe(false);
		expect(ghost?.dataset.tabId).toBeUndefined();
		expect(ghost?.getAttribute("aria-hidden")).toBe("true");
		expect(ghost?.hasAttribute("inert")).toBe(true);
		expect(ghost?.hasAttribute("draggable")).toBe(false);
		expect(ghost?.querySelectorAll("button")).toHaveLength(0);
	});

	it("keeps the closing tab where it stood, between its old neighbours", async () => {
		await render(root, [tab(1, true), tab(2), tab(3)]);
		await render(root, [tab(1, true), tab(3)]);
		const order = [...host.querySelectorAll<HTMLElement>(".tabs > div")].map((element) => element.dataset.tabId ?? "closing");
		expect(order).toEqual(["1", "closing", "3"]);
	});

	it("removes the closing tab when its motion ends", async () => {
		await render(root, [tab(1, true), tab(2)]);
		await render(root, [tab(1, true)]);
		const ghost = host.querySelector<HTMLElement>("[data-tab-closing]");
		expect(ghost).not.toBeNull();
		await act(async () => {
			ghost?.dispatchEvent(new Event("animationend", { bubbles: true }));
		});
		expect(closing(host)).toEqual([]);
		expect(offered(host)).toEqual([1]);
	});

	it("removes the closing tab by timer where the motion never reports its end", async () => {
		vi.useFakeTimers();
		await render(root, [tab(1, true), tab(2)]);
		await render(root, [tab(1, true)]);
		expect(closing(host)).toEqual(["Folder 2"]);
		await act(async () => {
			vi.advanceTimersByTime(DEFAULT_TAB_MS - 1);
		});
		expect(closing(host)).toEqual(["Folder 2"]);
		await act(async () => {
			vi.advanceTimersByTime(200);
		});
		expect(closing(host)).toEqual([]);
	});

	it("closes over the open motion, and skips the part of the close the tab never opened", async () => {
		await render(root, [tab(1, true)]);
		await render(root, [tab(1), tab(2, true)]);
		await render(root, [tab(1, true)]);
		const ghost = host.querySelector<HTMLElement>("[data-tab-closing]");
		expect(ghost?.classList.contains("animate-tab-close")).toBe(true);
		expect(ghost?.classList.contains("animate-tab-open")).toBe(false);
		// Closed within a few ms of opening: nearly the whole close is skipped, so the tab turns around near zero width.
		const skipped = -Number.parseFloat(ghost?.style.animationDelay ?? "");
		expect(skipped).toBeGreaterThan(DEFAULT_TAB_MS - 100);
		expect(skipped).toBeLessThanOrEqual(DEFAULT_TAB_MS);
	});

	it("starts a tab that was simply there from its full width", async () => {
		await render(root, [tab(1, true), tab(2)]);
		await render(root, [tab(1, true)]);
		expect(host.querySelector<HTMLElement>("[data-tab-closing]")?.style.animationDelay).toBe("");
	});

	it("keeps no closing tab under reduced motion", async () => {
		vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("prefers-reduced-motion: reduce") }));
		await render(root, [tab(1, true), tab(2)]);
		await render(root, [tab(1, true)]);
		expect(closing(host)).toEqual([]);
		expect(offered(host)).toEqual([1]);
	});
});

describe("mergeStrip", () => {
	it("keeps a closed tab after the open tab that stood before it", () => {
		expect(shape(mergeStrip(liveSegments(ids(1, 2, 3)), ids(1, 3)))).toEqual([1, -2, 3]);
		expect(shape(mergeStrip(liveSegments(ids(1, 2, 3)), ids(1, 2)))).toEqual([1, 2, -3]);
	});

	it("leads with a closed tab that had no open tab before it", () => {
		expect(shape(mergeStrip(liveSegments(ids(1, 2, 3)), ids(2, 3)))).toEqual([-1, 2, 3]);
	});

	it("carries the tabs that are still closing, in their order, when another closes", () => {
		const once = mergeStrip(liveSegments(ids(1, 2, 3, 4)), ids(1, 3, 4));
		expect(shape(mergeStrip(once, ids(1, 4)))).toEqual([1, -2, -3, 4]);
		// The tab a closing one followed closes too: both now follow the open tab before them.
		expect(shape(mergeStrip(once, ids(3, 4)))).toEqual([-1, -2, 3, 4]);
	});

	it("puts a new tab where the tabs put it, leaving the closing ones in place", () => {
		const once = mergeStrip(liveSegments(ids(1, 2, 3)), ids(1, 3));
		expect(shape(mergeStrip(once, ids(1, 3, 4)))).toEqual([1, -2, 3, 4]);
	});

	it("makes a closing tab a tab again when its id is back, and shows it as the tabs now have it", () => {
		const once = mergeStrip(liveSegments([{ id: 1 }, { id: 2, title: "old" }]), [{ id: 1 }]);
		const back = mergeStrip(once, [{ id: 1 }, { id: 2, title: "new" }]);
		expect(shape(back)).toEqual([1, 2]);
		expect(back[1]?.tab).toEqual({ id: 2, title: "new" });
	});

	it("draws a closing tab as it last looked", () => {
		const merged = mergeStrip(liveSegments([{ id: 1 }, { id: 2, title: "Reports" }]), [{ id: 1 }]);
		expect(merged[1]).toEqual({ tab: { id: 2, title: "Reports" }, closing: true });
	});

	it("removes a closing tab once it is gone, and never an open one", () => {
		const merged = mergeStrip(liveSegments(ids(1, 2, 3)), ids(1, 3));
		expect(shape(withoutClosed(merged, 2))).toEqual([1, 3]);
		expect(shape(withoutClosed(merged, 3))).toEqual([1, -2, 3]);
	});
});

describe("closeHeadStart", () => {
	it("skips nothing for a tab that was never animated in or has finished opening", () => {
		expect(closeHeadStart(null, 250)).toBe(0);
		expect(closeHeadStart(250, 250)).toBe(0);
		expect(closeHeadStart(900, 250)).toBe(0);
	});

	it("skips the part of the close that mirrors what the tab had not opened yet", () => {
		expect(closeHeadStart(0, 250)).toBe(250);
		expect(closeHeadStart(100, 250)).toBe(150);
	});

	it("skips nothing for a time it cannot use", () => {
		expect(closeHeadStart(Number.NaN, 250)).toBe(0);
		expect(closeHeadStart(-5, 250)).toBe(0);
	});
});
