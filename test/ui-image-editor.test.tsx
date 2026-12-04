// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/shared/i18n";
import { setAppLanguage } from "../src/shared/i18n";
import type {
	DocumentEditorBridge,
	DocumentEditorImagePayload,
	ImageAssetReply,
	ImageAssetRequest,
	ImageChangedEvent,
	ImageEditorSaveRequest,
	ImageEditorSaveResult,
} from "../src/shared/document-editor-contract";

vi.mock("../src/renderer/src/components/ImageEditorCanvas", () => ({
	ImageEditorCanvas: ({ snapshot, tool }: { readonly snapshot: { readonly rotation: number; readonly flipH: boolean }; readonly tool: string }) => (
		<div
			data-mock-image-canvas="true"
			data-rotation={String(snapshot.rotation)}
			data-flip-h={String(snapshot.flipH)}
			data-tool={tool}
		/>
	),
}));

vi.mock("../src/renderer/src/lib/image-editor-export", () => ({
	exportEditedImageDataUrl: vi.fn(
		(_img: HTMLImageElement, _snap: unknown, format: string) =>
			`data:image/${format};base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==`,
	),
	renderOrientedSourceCanvas: vi.fn(() => document.createElement("canvas")),
}));

import { ImageDocumentEditor } from "../src/renderer/src/components/ImageDocumentEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class MockImage {
	naturalWidth = 800;
	naturalHeight = 600;
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	set src(_value: string) {
		queueMicrotask(() => this.onload?.());
	}
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const originalImage = globalThis.Image;
const originalFetch = globalThis.fetch;

beforeEach(async () => {
	await setAppLanguage("en");
	(globalThis as unknown as { Image: typeof MockImage }).Image = MockImage;
	globalThis.fetch = vi.fn(async () => new Response(new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }))) as unknown as typeof fetch;
});

afterEach(() => {
	if (root !== null) {
		act(() => root!.unmount());
		root = null;
	}
	if (container !== null) {
		container.remove();
		container = null;
	}
	globalThis.Image = originalImage;
	globalThis.fetch = originalFetch;
});

function createMockBridge(saveResult: ImageEditorSaveResult) {
	const saves: ImageEditorSaveRequest[] = [];
	const assetReplies: Array<{ readonly id: string; readonly reply: ImageAssetReply }> = [];
	const assetListeners = new Set<(id: string, request: ImageAssetRequest) => void>();
	const changedListeners = new Set<(event: ImageChangedEvent) => void>();
	let currentResult = saveResult;
	const bridge: DocumentEditorBridge = {
		open: vi.fn(),
		save: vi.fn(),
		imageSave: vi.fn(async (req) => {
			saves.push(req);
			return currentResult;
		}),
		imagePickSavePath: vi.fn(async ({ defaultPath }) => defaultPath),
		onImageAssetRequest: (listener) => {
			assetListeners.add(listener);
			return () => assetListeners.delete(listener);
		},
		imageAssetReply: vi.fn(async (id, reply) => {
			assetReplies.push({ id, reply });
		}),
		onImageChanged: (listener) => {
			changedListeners.add(listener);
			return () => changedListeners.delete(listener);
		},
		pdfApply: vi.fn(),
		pdfExtract: vi.fn(),
		pdfSplit: vi.fn(),
		pdfPickMergeFiles: vi.fn(async () => []),
		pdfRestore: vi.fn(),
		pdfReadMetadata: vi.fn(),
		pdfReadFormFields: vi.fn(),
		pdfSaveFormFields: vi.fn(),
		pdfDecodeImage: vi.fn(),
		onPdfChanged: () => () => undefined,
		onPdfAssetRequest: () => () => undefined,
		pdfAssetReply: vi.fn(),
		aiStart: vi.fn(),
		aiCancel: vi.fn(),
		aiUndo: vi.fn(),
		onAiEvent: () => () => undefined,
	};
	return {
		bridge,
		saves,
		assetReplies,
		requestAsset(id: string, request: ImageAssetRequest) {
			for (const listener of assetListeners) listener(id, request);
		},
		emitChanged(event: ImageChangedEvent) {
			for (const listener of changedListeners) listener(event);
		},
		setSaveResult(next: ImageEditorSaveResult) {
			currentResult = next;
		},
	};
}

const SAMPLE_PAYLOAD: DocumentEditorImagePayload = {
	kind: "image",
	surface: "image",
	path: "/tmp/photo.png",
	name: "photo.png",
	ext: "png",
	mime: "image/png",
	size: 4096,
	modifiedAt: "2026-12-03T00:00:00.000Z",
	mtimeMs: 1000,
};

describe("ImageDocumentEditor UI", () => {
	it("opens a thickness slider under each drawing tool, keeps a width per tool, and leaves it out of the color popover", async () => {
		const host = createMockBridge({ ok: true, path: SAMPLE_PAYLOAD.path, size: 5120, modifiedAt: "2026-12-03T00:01:00.000Z", mtimeMs: 2000 });
		(window as unknown as { autorag: { documentEditor: DocumentEditorBridge } }).autorag = { documentEditor: host.bridge };
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		act(() => {
			root!.render(<ImageDocumentEditor payload={SAMPLE_PAYLOAD} />);
		});
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		const tool = (id: string) => container!.querySelector<HTMLButtonElement>(`[data-image-tool="${id}"]`)!;
		const popover = () => container!.querySelector<HTMLElement>('[data-image-popover="brush-size"]');
		const slider = () => popover()!.querySelector<HTMLInputElement>('input[type="range"]')!;
		const setSlider = (value: number) => {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
			act(() => {
				setter.call(slider(), String(value));
				slider().dispatchEvent(new Event("input", { bubbles: true }));
			});
		};

		// The color popover is colors and fill only.
		act(() => container!.querySelector<HTMLButtonElement>('[data-image-action="color"]')!.click());
		expect(container!.querySelector('[data-image-popover="color"]')?.textContent).not.toMatch(/px/u);

		// Clicking the pen opens its slider; a second click closes it.
		act(() => tool("pen").click());
		expect(container!.querySelector('[data-image-popover="color"]')).toBeNull();
		expect(popover()?.textContent).toContain("Pen");
		expect(slider().value).toBe("4");
		setSlider(12);
		expect(popover()!.textContent).toContain("12 px");
		act(() => tool("pen").click());
		expect(popover()).toBeNull();

		// The highlighter keeps its own width, and the pen's survives the switch.
		act(() => tool("highlighter").click());
		expect(slider().value).toBe("16");
		act(() => tool("pen").click());
		expect(slider().value).toBe("12");

		// A tool that does not draw a line has no slider.
		act(() => tool("text").click());
		expect(popover()).toBeNull();
	});

	it("drives rotate, flip, crop bar, adjust popover, undo/redo, and save overwrite", async () => {
		const host = createMockBridge({
			ok: true,
			path: SAMPLE_PAYLOAD.path,
			size: 5120,
			modifiedAt: "2026-12-03T00:01:00.000Z",
			mtimeMs: 2000,
		});
		(window as unknown as { autorag: { documentEditor: DocumentEditorBridge } }).autorag = {
			documentEditor: host.bridge,
		};

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		act(() => {
			root!.render(<ImageDocumentEditor payload={SAMPLE_PAYLOAD} />);
		});

		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		const canvas = container.querySelector('[data-mock-image-canvas="true"]');
		expect(canvas).not.toBeNull();
		expect(canvas?.getAttribute("data-rotation")).toBe("0");

		const rotateRight = container.querySelector<HTMLButtonElement>('[data-image-action="rotate-right"]');
		const flipH = container.querySelector<HTMLButtonElement>('[data-image-action="flip-h"]');
		const undoBtn = container.querySelector<HTMLButtonElement>('[data-image-action="undo"]');
		const redoBtn = container.querySelector<HTMLButtonElement>('[data-image-action="redo"]');
		const saveBtn = container.querySelector<HTMLButtonElement>('[data-image-action="save"]');

		expect(saveBtn?.disabled).toBe(true);

		act(() => rotateRight!.click());
		expect(container.querySelector('[data-mock-image-canvas="true"]')?.getAttribute("data-rotation")).toBe("90");
		expect(saveBtn?.disabled).toBe(false);

		act(() => flipH!.click());
		expect(container.querySelector('[data-mock-image-canvas="true"]')?.getAttribute("data-flip-h")).toBe("true");

		act(() => undoBtn!.click());
		expect(container.querySelector('[data-mock-image-canvas="true"]')?.getAttribute("data-flip-h")).toBe("false");

		act(() => redoBtn!.click());
		expect(container.querySelector('[data-mock-image-canvas="true"]')?.getAttribute("data-flip-h")).toBe("true");

		const cropTool = container.querySelector<HTMLButtonElement>('[data-image-tool="crop"]');
		act(() => cropTool!.click());
		expect(container.querySelector('[data-image-crop-bar="true"]')).not.toBeNull();
		const cropCancel = container.querySelector<HTMLButtonElement>('[data-image-action="crop-cancel"]');
		act(() => cropCancel!.click());
		expect(container.querySelector('[data-image-crop-bar="true"]')).toBeNull();

		const adjustBtn = container.querySelector<HTMLButtonElement>('[data-image-action="adjust"]');
		act(() => adjustBtn!.click());
		expect(container.querySelector('[data-image-popover="adjust"]')).not.toBeNull();

		await act(async () => {
			saveBtn!.click();
			await Promise.resolve();
		});

		expect(host.saves).toHaveLength(1);
		expect(host.saves[0]?.path).toBe("/tmp/photo.png");
		expect(host.saves[0]?.saveAsCopy).toBe(true);
		expect(host.saves[0]?.expectedMtimeMs).toBe(1000);
	});

	it("shows conflict alert on mtime mismatch and supports forced overwrite", async () => {
		const host = createMockBridge({ ok: false, reason: "conflict", diskMtimeMs: 9999 });
		(window as unknown as { autorag: { documentEditor: DocumentEditorBridge } }).autorag = {
			documentEditor: host.bridge,
		};

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		act(() => {
			root!.render(<ImageDocumentEditor payload={SAMPLE_PAYLOAD} />);
		});

		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		act(() => container!.querySelector<HTMLButtonElement>('[data-image-action="rotate-left"]')!.click());

		await act(async () => {
			container!.querySelector<HTMLButtonElement>('[data-image-action="save"]')!.click();
			await Promise.resolve();
		});

		expect(container.querySelector('[role="alert"]')).not.toBeNull();

		host.setSaveResult({
			ok: true,
			path: SAMPLE_PAYLOAD.path,
			size: 5000,
			modifiedAt: "2026-12-03T00:02:00.000Z",
			mtimeMs: 10000,
		});

		const overwriteBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Overwrite");
		expect(overwriteBtn).toBeDefined();

		await act(async () => {
			overwriteBtn!.click();
			await Promise.resolve();
		});

		expect(host.saves).toHaveLength(2);
		expect(host.saves[1]?.force).toBe(true);
		expect(container.querySelector('[role="alert"]')).toBeNull();
	});

	it("commits AI tool edits into the live Undo/Redo history stack and supports Undo/Redo", async () => {
		const host = createMockBridge({
			ok: true,
			path: "/tmp/photo-edited.png",
			size: 5120,
			modifiedAt: "2026-12-03T00:01:00.000Z",
			mtimeMs: 2000,
		});
		(window as unknown as { autorag: { documentEditor: DocumentEditorBridge } }).autorag = {
			documentEditor: host.bridge,
		};

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		act(() => {
			root!.render(<ImageDocumentEditor payload={SAMPLE_PAYLOAD} />);
		});

		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(container.querySelector('[data-mock-image-canvas="true"]')?.getAttribute("data-rotation")).toBe("0");

		await act(async () => {
			host.requestAsset("req-1", {
				kind: "applyOps",
				path: SAMPLE_PAYLOAD.path,
				operations: [{ kind: "rotate", deltaDegrees: 90 }],
			});
			await Promise.resolve();
		});

		expect(host.assetReplies).toHaveLength(1);
		expect(host.assetReplies[0]?.reply.ok).toBe(true);
		expect(container.querySelector('[data-mock-image-canvas="true"]')?.getAttribute("data-rotation")).toBe("90");

		act(() => container!.querySelector<HTMLButtonElement>('[data-image-action="undo"]')!.click());
		expect(container.querySelector('[data-mock-image-canvas="true"]')?.getAttribute("data-rotation")).toBe("0");

		act(() => container!.querySelector<HTMLButtonElement>('[data-image-action="redo"]')!.click());
		expect(container.querySelector('[data-mock-image-canvas="true"]')?.getAttribute("data-rotation")).toBe("90");
	});
});
