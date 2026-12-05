// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InspectorColumn } from "../src/renderer/src/components/InspectorColumn";
import { Toolbar } from "../src/renderer/src/components/Toolbar";
import { useLingering } from "../src/renderer/src/hooks/useLingering";
import { ShortcutSettingsContext } from "../src/renderer/src/hooks/useShortcutSettings";
import { DEFAULT_SIDEBAR_MS } from "../src/renderer/src/state/window-layout";
import { setAppLanguage } from "../src/shared/i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;

const render = (element: ReactElement): void => act(() => root.render(element));
const pass = (ms: number): void => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
	vi.useFakeTimers();
	setAppLanguage("en");
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function Probe({ present }: { readonly present: boolean }): ReactElement {
	return <output>{useLingering(present, "--dur-sidebar", DEFAULT_SIDEBAR_MS) ? "drawn" : "gone"}</output>;
}

const probe = (): string => host.querySelector("output")?.textContent ?? "";

describe("useLingering", () => {
	it("is drawn while present, and for one motion after", () => {
		render(<Probe present />);
		expect(probe()).toBe("drawn");
		render(<Probe present={false} />);
		expect(probe()).toBe("drawn");
		pass(DEFAULT_SIDEBAR_MS - 1);
		expect(probe()).toBe("drawn");
		pass(1);
		expect(probe()).toBe("gone");
	});

	it("is gone from the start when it was never present", () => {
		render(<Probe present={false} />);
		expect(probe()).toBe("gone");
	});

	it("stays drawn when it comes back before the motion is over, with no late removal", () => {
		render(<Probe present />);
		render(<Probe present={false} />);
		pass(100);
		render(<Probe present />);
		pass(DEFAULT_SIDEBAR_MS * 2);
		expect(probe()).toBe("drawn");
	});

	it("does not linger under reduced motion", () => {
		vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("prefers-reduced-motion: reduce") }));
		render(<Probe present />);
		render(<Probe present={false} />);
		expect(probe()).toBe("gone");
	});
});

function toolbar(sidebarHidden: boolean, inspectorHidden: boolean): ReactElement {
	return (
		<Toolbar
			title="Docs"
			canGoBack={false}
			canGoForward={false}
			onBack={() => {}}
			onForward={() => {}}
			viewMode="list"
			onViewModeChange={() => {}}
			sort={null}
			grouping="none"
			onApplySort={() => {}}
			onSetGrouping={() => {}}
			inspectorHidden={inspectorHidden}
			onShowInspector={() => {}}
			shareAvailable={false}
			canShare={false}
			onShare={() => {}}
			trashActive={false}
			canPutBack={false}
			onPutBack={() => {}}
			onEmptyTrash={() => {}}
			sidebarHidden={sidebarHidden}
			onShowSidebar={() => {}}
			fileControls
		/>
	);
}

const edge = (name: "lead" | "trail"): HTMLElement => {
	const element = host.querySelector<HTMLElement>(`.toolbar-${name}`);
	if (element === null) throw new Error(`no toolbar ${name}`);
	return element;
};

describe("Toolbar edges while a sidebar slides", () => {
	it("holds no show button and takes no room while both sidebars are shown", () => {
		render(toolbar(false, false));
		for (const name of ["lead", "trail"] as const) {
			expect(edge(name).querySelector("button")).toBeNull();
			expect(edge(name).classList.contains("w-0")).toBe(true);
			expect(edge(name).hasAttribute("inert")).toBe(true);
			expect(edge(name).getAttribute("aria-hidden")).toBe("true");
		}
	});

	it("offers the show-sidebar button as soon as the sidebar is hidden", () => {
		render(toolbar(false, false));
		render(toolbar(true, false));
		expect(edge("lead").querySelector('button[aria-label="Show sidebar"]')).not.toBeNull();
		expect(edge("lead").classList.contains("w-0")).toBe(false);
		expect(edge("lead").hasAttribute("inert")).toBe(false);
		expect(edge("lead").getAttribute("aria-hidden")).toBe("false");
	});

	it("keeps the show-sidebar button drawn but out of reach while the sidebar slides back over it", () => {
		render(toolbar(true, false));
		render(toolbar(false, false));
		// Its room closes at once (the width transition does the rest); the button is still there to be slid over.
		expect(edge("lead").classList.contains("w-0")).toBe(true);
		expect(edge("lead").hasAttribute("inert")).toBe(true);
		expect(edge("lead").getAttribute("aria-hidden")).toBe("true");
		expect(edge("lead").querySelector('button[aria-label="Show sidebar"]')).not.toBeNull();
		pass(DEFAULT_SIDEBAR_MS);
		expect(host.querySelector('[aria-label="Show sidebar"]')).toBeNull();
	});

	it("does the same at the other end for the inspector", () => {
		render(toolbar(false, true));
		expect(edge("trail").querySelector('button[aria-label="Show inspector"]')).not.toBeNull();
		expect(edge("trail").hasAttribute("inert")).toBe(false);
		render(toolbar(false, false));
		expect(edge("trail").hasAttribute("inert")).toBe(true);
		expect(edge("trail").querySelector('button[aria-label="Show inspector"]')).not.toBeNull();
		pass(DEFAULT_SIDEBAR_MS);
		expect(host.querySelector('[aria-label="Show inspector"]')).toBeNull();
	});

	it("carries the sidebar's time and curve on both edges and on its own padding", () => {
		render(toolbar(false, false));
		for (const element of [edge("lead"), edge("trail"), host.querySelector<HTMLElement>(".toolbar")]) {
			expect(element?.className).toContain("duration-(--dur-sidebar)");
			expect(element?.className).toContain("ease-(--ease-sidebar)");
			expect(element?.className).toContain("motion-reduce:transition-none");
		}
	});
});

const column = (visible: boolean): ReactElement => (
	<InspectorColumn visible={visible} width={300} onHide={() => {}}>
		<p data-body="">details</p>
	</InspectorColumn>
);

describe("InspectorColumn while it slides shut", () => {
	it("keeps its body until the slide is over, inert and out of the accessibility tree", () => {
		render(column(true));
		render(column(false));
		expect(host.querySelector("[data-body]")).not.toBeNull();
		expect(host.firstElementChild?.hasAttribute("inert")).toBe(true);
		expect(host.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
		pass(DEFAULT_SIDEBAR_MS);
		expect(host.querySelector("[data-body]")).toBeNull();
	});

	it("mounts no body in a column that starts hidden", () => {
		render(column(false));
		expect(host.querySelector("[data-body]")).toBeNull();
	});
});

describe("the show and hide buttons name their keys", () => {
	const titleOf = (label: string): string | null => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.getAttribute("title") ?? null;

	it("puts the sidebar's and the inspector's keys in the toolbar's show buttons, and keeps the accessible names plain", () => {
		render(toolbar(true, true));
		expect(titleOf("Show sidebar")).toBe("Show sidebar (⌘⌥S)");
		expect(titleOf("Show inspector")).toBe("Show inspector (⌘⇧P)");
	});

	it("puts the inspector's key in its hide button", () => {
		render(column(true));
		expect(titleOf("Hide inspector")).toBe("Hide inspector (⌘⇧P)");
	});

	it("follows a key rebound in Settings", () => {
		render(
			<ShortcutSettingsContext.Provider value={{ overrides: { toggleSidebar: "Mod+B" } }}>
				{toolbar(true, false)}
			</ShortcutSettingsContext.Provider>,
		);
		expect(titleOf("Show sidebar")).toBe("Show sidebar (⌘B)");
	});
});
