// @vitest-environment happy-dom
import { act, createRef, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsView } from "../src/renderer/src/components/SettingsView";
import { setAppLanguage, t } from "../src/shared/i18n";
import { DEFAULT_SETTINGS, type AutoRagConfigSnapshot } from "../src/shared/settings-contract";

const bridge = vi.hoisted(() => {
	const settings = {
		get: vi.fn(),
		configGet: vi.fn(),
		sourcesList: vi.fn(),
		refreshScheduleGet: vi.fn(),
	};
	Reflect.set(globalThis, "autorag", {
		platform: "darwin",
		settings,
		appUpdate: { get: () => new Promise(() => undefined), onChange: () => () => undefined },
		ltr: { get: () => new Promise(() => undefined), train: vi.fn(), deleteModel: vi.fn(), onTraining: () => () => undefined },
	});
	return settings;
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const CONFIG: AutoRagConfigSnapshot = { configPath: "/x/config.json", configExists: true, error: null, config: { datasources: {}, searchPaths: [] } };
const SCHEDULE = { supported: false, mechanism: null, installed: false, wanted: false, intervalMs: null, lastTickAt: null, local: null, sources: {}, conflicts: [], error: null };

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
	await setAppLanguage("en");
	bridge.get.mockReset().mockResolvedValue(DEFAULT_SETTINGS);
	bridge.configGet.mockReset().mockResolvedValue(CONFIG);
	bridge.sourcesList.mockReset().mockReturnValue(Promise.withResolvers<never>().promise);
	bridge.refreshScheduleGet.mockReset().mockResolvedValue(SCHEDULE);
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	act(() => root.unmount());
	host.remove();
	await setAppLanguage("ko");
});

interface ShellProps {
	readonly onBack?: () => void;
	readonly inspectorHidden?: boolean;
	readonly onShowInspector?: () => void;
	readonly navWidth?: number;
	readonly searchRef?: RefObject<HTMLInputElement | null>;
	readonly sidebarHidden?: boolean;
}

async function renderView(props: ShellProps = {}): Promise<void> {
	await act(async () => {
		root.render(
			<SettingsView
				navWidth={props.navWidth ?? 240}
				onBack={props.onBack ?? (() => undefined)}
				inspectorHidden={props.inspectorHidden ?? false}
				onShowInspector={props.onShowInspector ?? (() => undefined)}
				sidebarHidden={props.sidebarHidden ?? false}
				onHideSidebar={() => undefined}
				onShowSidebar={() => undefined}
				{...(props.searchRef === undefined ? {} : { searchRef: props.searchRef })}
			/>,
		);
	});
	await act(async () => {
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, 0);
		await promise;
	});
}

const nav = (): HTMLElement => host.querySelector<HTMLElement>("aside.settings-sidebar") as HTMLElement;

describe("Settings as a takeover of the window", () => {
	it("has no title in the sidebar's head; the back button is the footer, under the search and the pages (Figma 403:8201)", async () => {
		await renderView();
		const head = nav().firstElementChild as HTMLElement;
		expect(head.classList.contains("settings-sidebar-head")).toBe(true);
		expect(head.textContent?.trim()).toBe("");
		expect(nav().querySelector(".settings-sidebar-title")).toBeNull();
		const search = nav().querySelector("label.side-search input") as Node;
		const back = nav().querySelector<HTMLButtonElement>(".settings-sidebar-foot button.settings-sidebar-back") as Node;
		const firstPage = nav().querySelector(".settings-nav-item") as Node;
		expect(search).not.toBeNull();
		expect(back).not.toBeNull();
		expect(search.compareDocumentPosition(firstPage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(firstPage.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(nav().lastElementChild?.classList.contains("settings-sidebar-foot")).toBe(true);
		expect(back.textContent?.trim()).toBe("Back to app");
	});

	it("wears the Finder sidebar's search: same field, a clear button once typed", async () => {
		await renderView();
		const input = nav().querySelector<HTMLInputElement>("label.side-search input") as HTMLInputElement;
		expect(input.placeholder).toBe("Search…");
		expect(input.getAttribute("aria-label")).toBe("Search settings");
		expect(nav().querySelector('button[aria-label="Clear search"]')).toBeNull();
		const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set as (value: string) => void;
		await act(async () => {
			setValue.call(input, "side");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		const clear = nav().querySelector<HTMLButtonElement>('button[aria-label="Clear search"]');
		expect(clear).not.toBeNull();
		await act(async () => {
			clear?.click();
		});
		expect(input.value).toBe("");
	});

	it("goes back when the back button is pressed", async () => {
		const onBack = vi.fn();
		await renderView({ onBack });
		await act(async () => {
			nav().querySelector<HTMLButtonElement>("button.settings-sidebar-back")?.click();
		});
		expect(onBack).toHaveBeenCalledTimes(1);
	});

	it("takes the width of the column the window gives its sidebar", async () => {
		await renderView({ navWidth: 261 });
		expect(nav().style.width).toBe("261px");
	});

	it("shows the page content straight away: no tab strip or view/sort toolbar inside it", async () => {
		await renderView();
		expect(host.querySelector(".toolbar, .tabstrip, [aria-label='View'], [aria-label='Sort']")).toBeNull();
		expect(host.querySelector("main.settings-content .linear-title")).not.toBeNull();
	});

	it("offers to bring the right sidebar back only while it is hidden", async () => {
		const onShowInspector = vi.fn();
		await renderView({ inspectorHidden: false, onShowInspector });
		expect(host.querySelector('button[aria-label="Show inspector"]')).toBeNull();
		await renderView({ inspectorHidden: true, onShowInspector });
		const show = host.querySelector<HTMLButtonElement>('button[aria-label="Show inspector"]');
		expect(show).not.toBeNull();
		await act(async () => {
			show?.click();
		});
		expect(onShowInspector).toHaveBeenCalledTimes(1);
	});

	it("hands its search box to the window so the focus-search shortcut lands there", async () => {
		const searchRef = createRef<HTMLInputElement>();
		await renderView({ searchRef });
		expect(searchRef.current).toBe(nav().querySelector("label.side-search input"));
	});

	it("lists the search-ranking page under AI, opens it from the nav, and finds it by its keywords", async () => {
		await renderView();
		const item = [...nav().querySelectorAll<HTMLButtonElement>("button.settings-nav-item")].find((button) => button.textContent?.includes(t("settingsCore.nav.ltr")));
		expect(item, "nav item for the search-ranking page").toBeDefined();
		const group = item?.closest(".settings-nav-group");
		expect(group?.querySelector(".settings-sidebar-group-title")?.textContent).toBe(t("settingsCore.nav.group.ai"));

		await act(async () => item?.click());

		expect(host.querySelector(".settings-ltr")).not.toBeNull();
		expect(item?.getAttribute("aria-current")).toBe("true");
	});

	it("shows the page for a search on its keywords, in every language", async () => {
		for (const [language, word] of [["ko", "순위 학습"], ["en", "learning to rank"], ["ja", "順位学習"], ["zh", "排序学习"]] as const) {
			await setAppLanguage(language);
			await renderView();
			const input = nav().querySelector<HTMLInputElement>("label.side-search input");
			await act(async () => {
				Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, word);
				input?.dispatchEvent(new Event("input", { bubbles: true }));
			});
			const labels = [...nav().querySelectorAll("button.settings-nav-item")].map((button) => button.textContent ?? "");
			expect(labels.some((label) => label.includes(t("settingsCore.nav.ltr"))), `${language}: "${word}" finds the page; nav shows ${labels.join(" | ")}`).toBe(true);
			act(() => root.unmount());
			root = createRoot(host);
		}
	});
});

const slot = (): HTMLElement => host.querySelector<HTMLElement>(".settings-sidebar-slot") as HTMLElement;
const showSidebarButton = (): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>('.settings-main-head button[aria-label="Show sidebar"]');
const wait = (ms: number): Promise<void> =>
	act(async () => {
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, ms);
		await promise;
	});

describe("Settings' sidebar slides in and out", () => {
	it("opens with the sidebar hidden at once: no slide, nothing drawn in the slot", async () => {
		await renderView({ sidebarHidden: true });
		expect(slot().style.width).toBe("0px");
		expect(slot().hasAttribute("data-sliding")).toBe(false);
		expect(nav()).toBeNull();
		expect(showSidebarButton()?.hasAttribute("inert")).toBe(false);
	});

	it("hiding runs the slot to zero and keeps the sidebar drawn, inert, until the slide is over", async () => {
		await renderView({ navWidth: 240 });
		expect(slot().style.width).toBe("240px");
		await renderView({ navWidth: 240, sidebarHidden: true });
		expect(slot().style.width).toBe("0px");
		expect(slot().hasAttribute("data-sliding")).toBe(true);
		expect(slot().className).toContain("transition-[width]");
		expect(nav()).not.toBeNull();
		expect(nav().style.width).toBe("240px");
		expect(nav().hasAttribute("inert")).toBe(true);
		expect(nav().getAttribute("aria-hidden")).toBe("true");
		expect(showSidebarButton()).not.toBeNull();
		await wait(300);
		expect(nav()).toBeNull();
	});

	it("showing keeps the show button drawn, inert, while the sidebar slides back over its place", async () => {
		await renderView({ navWidth: 240, sidebarHidden: true });
		await renderView({ navWidth: 240 });
		expect(slot().style.width).toBe("240px");
		expect(slot().hasAttribute("data-sliding")).toBe(true);
		expect(nav().hasAttribute("inert")).toBe(false);
		expect(showSidebarButton()?.hasAttribute("inert")).toBe(true);
		await wait(300);
		expect(showSidebarButton()).toBeNull();
	});

	it("a width change alone does not slide", async () => {
		await renderView({ navWidth: 240, sidebarHidden: true });
		await renderView({ navWidth: 240 });
		await renderView({ navWidth: 260 });
		expect(slot().style.width).toBe("260px");
		expect(slot().hasAttribute("data-sliding")).toBe(false);
	});

	it("keeps the show-inspector button drawn, inert, while the right sidebar slides back", async () => {
		await renderView({ inspectorHidden: true });
		const button = (): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>('.settings-main-head button[aria-label="Show inspector"]');
		expect(button()?.hasAttribute("inert")).toBe(false);
		await renderView({ inspectorHidden: false });
		expect(button()?.hasAttribute("inert")).toBe(true);
		await wait(300);
		expect(button()).toBeNull();
	});
});
