// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../src/shared/i18n";
import { OfficeDocumentEditor } from "../src/renderer/src/components/OfficeDocumentEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
	if (root !== null) {
		act(() => {
			root?.unmount();
		});
		root = null;
	}
	container?.remove();
	container = null;
	vi.restoreAllMocks();
});

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

describe("OfficeDocumentEditor", () => {
	it("falls back to preview when embedded office runtime is unavailable", async () => {
		const fallback = vi.fn(() => <div data-testid="preview-fallback">Fallback Preview</div>);
		(window as unknown as { autorag: unknown }).autorag = {
			documentEditor: {
				officeAvailable: vi.fn(async () => false),
			},
		};

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		await act(async () => {
			root!.render(<OfficeDocumentEditor filePath="/tmp/report.docx" hidden={false} renderFallback={fallback} />);
		});
		await flush();

		expect(container.querySelector('[data-testid="preview-fallback"]')).not.toBeNull();
		expect(fallback).toHaveBeenCalled();
	});

	it("opens, hides, and closes embedded office WebContentsView when runtime is available", async () => {
		const officeOpen = vi.fn(async () => ({ ok: true as const, viewId: "ov-1", kind: "docs" as const }));
		const officeSetVisible = vi.fn(async () => {});
		const officeSetBounds = vi.fn(async () => {});
		const officeClose = vi.fn(async () => {});
		(window as unknown as { autorag: unknown }).autorag = {
			documentEditor: {
				officeAvailable: vi.fn(async () => true),
				officeOpen,
				officeSetVisible,
				officeSetBounds,
				officeClose,
				officeSave: vi.fn(async () => ({ ok: true, dirty: false })),
				officeReload: vi.fn(async () => true),
			},
		};

		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
			x: 20,
			y: 40,
			left: 20,
			top: 40,
			right: 920,
			bottom: 640,
			width: 900,
			height: 600,
			toJSON: () => ({}),
		});

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		await act(async () => {
			root!.render(
				<OfficeDocumentEditor
					filePath="/tmp/report.docx"
					hidden={false}
					renderFallback={() => <div data-testid="preview-fallback" />}
				/>,
			);
		});
		await flush();

		expect(officeOpen).toHaveBeenCalledWith({
			path: "/tmp/report.docx",
			bounds: { x: 20, y: 40, width: 900, height: 600 },
		});

		await act(async () => {
			root!.render(
				<OfficeDocumentEditor
					filePath="/tmp/report.docx"
					hidden={true}
					renderFallback={() => <div data-testid="preview-fallback" />}
				/>,
			);
		});
		await flush();
		expect(officeSetVisible).toHaveBeenCalledWith("ov-1", false);

		await act(async () => {
			root!.unmount();
		});
		root = null;
		expect(officeClose).toHaveBeenCalledWith("ov-1");
	});

	it("suspends embedded view during split-pane tab drag and shows drop zone during Finder row drag", async () => {
		const officeOpen = vi.fn(async () => ({ ok: true as const, viewId: "ov-drag", kind: "slides" as const }));
		const officeSetVisible = vi.fn(async () => {});
		const officeClose = vi.fn(async () => {});
		(window as unknown as { autorag: unknown }).autorag = {
			documentEditor: {
				officeAvailable: vi.fn(async () => true),
				officeOpen,
				officeSetVisible,
				officeSetBounds: vi.fn(async () => {}),
				officeClose,
				officeInsertFiles: vi.fn(async () => true),
			},
		};

		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
			x: 0,
			y: 40,
			left: 0,
			top: 40,
			right: 800,
			bottom: 640,
			width: 800,
			height: 600,
			toJSON: () => ({}),
		});

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		await act(async () => {
			root!.render(
				<OfficeDocumentEditor
					filePath="/tmp/deck.pptx"
					hidden={false}
					renderFallback={() => <div />}
				/>,
			);
		});
		await flush();

		await act(async () => {
			document.documentElement.dataset.officeOverlaySuspend = "tab-drag";
			await Promise.resolve();
		});
		await flush();
		expect(officeSetVisible).toHaveBeenCalledWith("ov-drag", false);

		await act(async () => {
			delete document.documentElement.dataset.officeOverlaySuspend;
			document.documentElement.dataset.rowDrag = "copy";
			await Promise.resolve();
		});
		await flush();
		expect(container.querySelector('[data-office-drop-zone="true"]')).not.toBeNull();

		await act(async () => {
			delete document.documentElement.dataset.rowDrag;
			await Promise.resolve();
		});
		await flush();
		expect(container.querySelector('[data-office-drop-zone="true"]')).toBeNull();
		expect(officeSetVisible).toHaveBeenCalledWith("ov-drag", true);
	});
});
