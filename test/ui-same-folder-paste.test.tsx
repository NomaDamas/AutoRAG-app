// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneShell } from "../src/renderer/src/components/FinderPane";
import { createDirectoryStore } from "../src/renderer/src/data/directory-store";
import { createEntrySidecar } from "../src/renderer/src/data/entry-sidecar";
import { createFixtureSource } from "../src/renderer/src/data/source";
import { createControllerStore } from "../src/renderer/src/hooks/usePaneControllers";
import { DEFAULT_LIST_COLUMNS } from "../src/renderer/src/state/list-columns";
import { VIEW_MODE_STORAGE_KEY } from "../src/renderer/src/state/view-mode";
import { createWorkspace, focusedPane } from "../src/renderer/src/state/workspace";
import { setAppLanguage } from "../src/shared/i18n";

vi.mock("../src/renderer/src/components/IndexProblemBanner", () => ({ IndexProblemBanner: () => null }));
vi.mock("../src/renderer/src/components/AutomationsTab", () => ({ AutomationsTab: () => null }));

Reflect.set(window, "autorag", {
	pathForFile: () => "",
	fs: { startDrag: () => undefined },
});
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { FinderPane } = await import("../src/renderer/src/components/FinderPane");

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
	await setAppLanguage("en");
	localStorage.clear();
	localStorage.setItem(VIEW_MODE_STORAGE_KEY, "list");
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	act(() => root.unmount());
	host.remove();
	localStorage.clear();
	await setAppLanguage("ko");
});

async function flush(): Promise<void> {
	for (let i = 0; i < 6; i += 1) {
		await act(async () => {
			await Promise.resolve();
		});
	}
}

async function mountInDesktop() {
	const base = createFixtureSource();
	const copyInto = vi.spyOn(base, "copyInto");
	const moveInto = vi.spyOn(base, "moveInto");
	const sidecar = createEntrySidecar();
	const store = createDirectoryStore({ source: base, sidecar });
	const controllers = createControllerStore();
	const onToast = vi.fn();
	const shell: PaneShell = {
		source: base,
		store: controllers,
		directoryData: { store, sidecar },
		quickLook: { onQuickLook: () => undefined, closeQuickLook: () => undefined, isQuickLookOpen: () => false },
		update: () => undefined,
		onFocusSearch: () => undefined,
		onFocusComposer: () => undefined,
		onToast,
		deliverToAi: () => undefined,
		setListColumns: () => undefined,
		beginTabDrag: () => undefined,
		endTabDrag: () => undefined,
	};
	function Harness() {
		const [workspace, setWorkspace] = useState(() => createWorkspace("Desktop"));
		shell.update = setWorkspace;
		return createElement(FinderPane, {
			pane: focusedPane(workspace),
			focused: true,
			canCloseTabs: false,
			split: false,
			showHiddenFiles: false,
			listColumns: DEFAULT_LIST_COLUMNS,
			draggingTabId: null,
			shell,
		});
	}
	await act(async () => root.render(createElement(Harness)));
	await flush();
	const entries = await base.list("Desktop");
	const firstFile = entries.find((entry) => entry.kind === "file");
	if (firstFile === undefined) throw new Error("Fixture Desktop must contain at least one file");
	return { source: base, controllers, copyInto, moveInto, onToast, firstFile };
}

function activeController(controllers: ReturnType<typeof createControllerStore>) {
	const controller = controllers.get(1);
	if (controller === undefined) throw new Error("Pane 1 controller not registered");
	return controller;
}

describe("same-folder copy and paste", () => {
	it("duplicates a copied file in its own folder on ⌘V (same naming as Duplicate)", async () => {
		const h = await mountInDesktop();
		const target = h.firstFile;
		const dot = target.name.lastIndexOf(".");
		const baseName = dot <= 0 ? target.name : target.name.slice(0, dot);
		const ext = dot <= 0 ? "" : target.name.slice(dot);

		await act(async () => {
			activeController(h.controllers).marqueeSelect([target.path]);
		});
		await act(async () => {
			activeController(h.controllers).copySelection();
		});
		await flush();

		await act(async () => {
			activeController(h.controllers).pasteClipboard(false);
		});
		await flush();

		expect(h.copyInto).toHaveBeenCalledExactlyOnceWith([target.path], "Desktop");
		const afterFirst = (await h.source.list("Desktop")).map((entry) => entry.name);
		expect(afterFirst).toContain(target.name);
		expect(afterFirst).toContain(`${baseName} copy${ext}`);

		// Second paste in the same folder produces "copy 2"
		await act(async () => {
			activeController(h.controllers).pasteClipboard(false);
		});
		await flush();
		const afterSecond = (await h.source.list("Desktop")).map((entry) => entry.name);
		expect(afterSecond).toContain(`${baseName} copy 2${ext}`);
	});

	it("duplicates a copied file in its own folder via context-menu Paste", async () => {
		const h = await mountInDesktop();
		const target = h.firstFile;
		const dot = target.name.lastIndexOf(".");
		const baseName = dot <= 0 ? target.name : target.name.slice(0, dot);
		const ext = dot <= 0 ? "" : target.name.slice(dot);

		await act(async () => {
			activeController(h.controllers).marqueeSelect([target.path]);
		});
		await act(async () => {
			activeController(h.controllers).copySelection();
		});
		await flush();

		await act(async () => {
			activeController(h.controllers).openBackgroundContextMenu({ preventDefault: () => undefined, stopPropagation: () => undefined, clientX: 10, clientY: 10 } as never, "Desktop");
		});
		await act(async () => {
			activeController(h.controllers).runMenuAction("paste");
		});
		await flush();

		expect(h.copyInto).toHaveBeenCalledExactlyOnceWith([target.path], "Desktop");
		const names = (await h.source.list("Desktop")).map((entry) => entry.name);
		expect(names).toContain(`${baseName} copy${ext}`);
	});

	it("keeps cut+paste and move-paste (⌥⌘V) in the same folder as no-ops", async () => {
		const h = await mountInDesktop();
		const target = h.firstFile;

		await act(async () => {
			activeController(h.controllers).marqueeSelect([target.path]);
		});
		await act(async () => {
			activeController(h.controllers).cutSelection();
		});
		await flush();

		await act(async () => {
			activeController(h.controllers).pasteClipboard(false);
		});
		await flush();

		expect(h.moveInto).not.toHaveBeenCalled();
		expect(h.copyInto).not.toHaveBeenCalled();

		// Copy then move-paste (⌥⌘V) in the same folder is also a no-op
		await act(async () => {
			activeController(h.controllers).copySelection();
		});
		await flush();
		await act(async () => {
			activeController(h.controllers).pasteClipboard(true);
		});
		await flush();

		expect(h.moveInto).not.toHaveBeenCalled();
		expect(h.copyInto).not.toHaveBeenCalled();
	});
});
