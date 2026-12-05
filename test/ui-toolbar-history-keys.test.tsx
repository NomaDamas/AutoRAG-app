// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Toolbar } from "../src/renderer/src/components/Toolbar";
import { ShortcutSettingsContext } from "../src/renderer/src/hooks/useShortcutSettings";
import { setAppLanguage } from "../src/shared/i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;

const render = (element: ReactElement): void => act(() => root.render(element));
const titleOf = (label: string): string | null => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.getAttribute("title") ?? null;

beforeEach(() => {
	setAppLanguage("en");
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

function toolbar(): ReactElement {
	return (
		<Toolbar
			title="Docs"
			canGoBack
			canGoForward
			onBack={() => {}}
			onForward={() => {}}
			viewMode="list"
			onViewModeChange={() => {}}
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
		/>
	);
}


describe("the Back and Forward buttons name their keys", () => {
	it("shows ⌘[ and ⌘] in the tooltips and keeps the accessible names plain", () => {
		render(toolbar());
		expect(titleOf("Back")).toBe("Back (⌘[)");
		expect(titleOf("Forward")).toBe("Forward (⌘])");
	});

	it("follows a key rebound in Settings", () => {
		render(<ShortcutSettingsContext.Provider value={{ overrides: { goBack: "Mod+Shift+B" } }}>{toolbar()}</ShortcutSettingsContext.Provider>);
		expect(titleOf("Back")).toBe("Back (⌘⇧B)");
		expect(titleOf("Forward")).toBe("Forward (⌘])");
	});
});
