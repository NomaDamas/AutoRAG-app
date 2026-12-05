import { describe, expect, it, vi } from "vitest";
import { createOfficeEditorHost, type OfficeHostModule, type OfficeHostViewLike, type OfficeHostWindowLike } from "../src/main/office-editor-host";

function makeFakeView(): OfficeHostViewLike & {
	bounds: { x: number; y: number; width: number; height: number } | null;
	visible: boolean;
	closed: boolean;
	throttled: boolean;
} {
	const listeners = new Map<string, Array<() => void>>();
	const view = {
		bounds: null as { x: number; y: number; width: number; height: number } | null,
		visible: true,
		closed: false,
		throttled: false,
		webContents: {
			id: Math.floor(Math.random() * 100_000),
			isDestroyed: () => view.closed,
			close: () => {
				view.closed = true;
			},
			once: (event: string, listener: () => void) => {
				const list = listeners.get(event) ?? [];
				list.push(listener);
				listeners.set(event, list);
			},
			setBackgroundThrottling: (allowed: boolean) => {
				view.throttled = allowed;
			},
		},
		setBounds(next: { x: number; y: number; width: number; height: number }) {
			view.bounds = next;
		},
		setVisible(next: boolean) {
			view.visible = next;
		},
	};
	return view;
}

function makeFakeWindow(): OfficeHostWindowLike & { readonly views: Set<OfficeHostViewLike> } {
	const views = new Set<OfficeHostViewLike>();
	return {
		views,
		isDestroyed: () => false,
		contentView: {
			addChildView: (view) => {
				views.add(view);
			},
			removeChildView: (view) => {
				views.delete(view);
			},
		},
	};
}

describe("createOfficeEditorHost", () => {
	it("returns unavailable when runtime module cannot be loaded", async () => {
		const host = createOfficeEditorHost({
			runtimeDir: () => null,
			loadHostModule: () => null,
			getShellWindow: () => null,
			getLanguage: () => "ko",
		});
		expect(host.isAvailable()).toBe(false);
		const opened = await host.open(makeFakeWindow(), {
			path: "/tmp/a.docx",
			bounds: { x: 0, y: 36, width: 800, height: 600 },
		});
		expect(opened.ok).toBe(false);
	});

	it("opens, resizes, hides, saves, reloads, and disposes an embedded office view", async () => {
		const createdViews: Array<ReturnType<typeof makeFakeView>> = [];
		const mod: OfficeHostModule = {
			registerIeumOfficeHost: vi.fn(),
			setHostShellWindow: vi.fn(),
			setHostLanguage: vi.fn(),
			createOfficeView: vi.fn(() => {
				const v = makeFakeView();
				createdViews.push(v);
				return v;
			}),
			isOfficeViewDirty: vi.fn(async () => false),
			saveOfficeView: vi.fn(async () => true),
			disposeOfficeView: vi.fn(),
			stopOfficeRuntime: vi.fn(),
		};

		const win = makeFakeWindow();
		const host = createOfficeEditorHost({
			runtimeDir: () => "/tmp/ieumoffice-runtime",
			loadHostModule: () => mod,
			getShellWindow: () => win,
			getLanguage: () => "ko",
			maxCachedViews: 0,
		});

		expect(host.isAvailable()).toBe(true);
		const opened = await host.open(win, {
			path: "/tmp/proposal.hwpx",
			bounds: { x: 10.4, y: 36.2, width: 900.8, height: 620.1 },
		});
		expect(opened.ok).toBe(true);
		if (!opened.ok) return;
		expect(opened.kind).toBe("hwp");
		expect(createdViews).toHaveLength(1);
		expect(createdViews[0]?.bounds).toEqual({ x: 10, y: 36, width: 901, height: 620 });
		expect(win.views.size).toBe(1);

		host.setBounds(opened.viewId, { x: 0, y: 40, width: 1000, height: 700 });
		expect(createdViews[0]?.bounds).toEqual({ x: 0, y: 40, width: 1000, height: 700 });

		host.setVisible(opened.viewId, false);
		expect(createdViews[0]?.visible).toBe(false);

		const saved = await host.save(opened.viewId);
		expect(saved).toEqual({ ok: true, dirty: false });
		expect(mod.saveOfficeView).toHaveBeenCalledTimes(1);

		const reloaded = await host.reload(opened.viewId);
		expect(reloaded).toBe(true);
		expect(createdViews).toHaveLength(2);
		expect(createdViews[0]?.closed).toBe(true);
		expect(createdViews[1]?.bounds).toEqual({ x: 0, y: 40, width: 1000, height: 700 });
		expect(createdViews[1]?.visible).toBe(false);

		host.close(opened.viewId);
		await new Promise((r) => setTimeout(r, 10));
		expect(createdViews[1]?.closed).toBe(true);
		expect(win.views.size).toBe(0);

		host.disposeAll();
		expect(mod.stopOfficeRuntime).toHaveBeenCalledTimes(1);
	});

	it("pins dirty views across tab switches, flushes before AI edits, reloads after AI, and forwards dropped files", async () => {
		const createdViews: Array<ReturnType<typeof makeFakeView>> = [];
		let dirty = true;
		const insertFilesIntoOfficeView = vi.fn(async () => true);
		const mod: OfficeHostModule = {
			registerIeumOfficeHost: vi.fn(),
			setHostShellWindow: vi.fn(),
			setHostLanguage: vi.fn(),
			createOfficeView: vi.fn(() => {
				const v = makeFakeView();
				createdViews.push(v);
				return v;
			}),
			isOfficeViewDirty: vi.fn(async () => dirty),
			saveOfficeView: vi.fn(async () => {
				dirty = false;
				return true;
			}),
			insertFilesIntoOfficeView,
			disposeOfficeView: vi.fn(),
			stopOfficeRuntime: vi.fn(),
		};

		const win = makeFakeWindow();
		const host = createOfficeEditorHost({
			runtimeDir: () => "/tmp/ieumoffice-runtime",
			loadHostModule: () => mod,
			getShellWindow: () => win,
			getLanguage: () => "ko",
			maxCachedViews: 0,
		});

		const bounds = { x: 0, y: 36, width: 900, height: 600 };
		const opened = await host.open(win, { path: "/tmp/deck.pptx", bounds });
		expect(opened.ok).toBe(true);
		if (!opened.ok) return;

		expect(await host.insertFiles(opened.viewId, ["/tmp/photo.png"])).toBe(true);
		expect(insertFilesIntoOfficeView).toHaveBeenCalledWith("slides", createdViews[0]?.webContents, ["/tmp/photo.png"]);

		host.close(opened.viewId);
		await new Promise((r) => setTimeout(r, 10));
		expect(createdViews[0]?.closed).toBe(false);
		expect(mod.saveOfficeView).toHaveBeenCalledTimes(1);

		const reopened = await host.open(win, { path: "/tmp/deck.pptx", bounds });
		expect(reopened.ok).toBe(true);
		expect(mod.createOfficeView).toHaveBeenCalledTimes(1);

		dirty = true;
		await host.flushPath("/tmp/deck.pptx");
		expect(mod.saveOfficeView).toHaveBeenCalledTimes(2);

		await host.reloadPath("/tmp/deck.pptx");
		expect(createdViews[0]?.closed).toBe(true);
		expect(createdViews).toHaveLength(2);
	});

	it("reuses warm cached views on tab switch and evicts LRU views when exceeding low-spec limit", async () => {
		const createdViews: Array<ReturnType<typeof makeFakeView>> = [];
		const mod: OfficeHostModule = {
			registerIeumOfficeHost: vi.fn(),
			setHostShellWindow: vi.fn(),
			setHostLanguage: vi.fn(),
			createOfficeView: vi.fn(() => {
				const v = makeFakeView();
				createdViews.push(v);
				return v;
			}),
			isOfficeViewDirty: vi.fn(async () => false),
			saveOfficeView: vi.fn(async () => true),
			disposeOfficeView: vi.fn(),
			stopOfficeRuntime: vi.fn(),
		};

		const win = makeFakeWindow();
		const host = createOfficeEditorHost({
			runtimeDir: () => "/tmp/ieumoffice-runtime",
			loadHostModule: () => mod,
			getShellWindow: () => win,
			getLanguage: () => "ko",
			maxCachedViews: 2,
		});

		const bounds = { x: 0, y: 36, width: 900, height: 600 };
		const a1 = await host.open(win, { path: "/tmp/a.docx", bounds });
		expect(a1.ok).toBe(true);
		if (!a1.ok) return;
		host.close(a1.viewId);
		await new Promise((r) => setTimeout(r, 10));
		expect(createdViews[0]?.visible).toBe(false);
		expect(createdViews[0]?.throttled).toBe(true);

		const a2 = await host.open(win, { path: "/tmp/a.docx", bounds });
		expect(a2.ok).toBe(true);
		expect(mod.createOfficeView).toHaveBeenCalledTimes(1);
		expect(createdViews[0]?.visible).toBe(true);
		expect(createdViews[0]?.throttled).toBe(false);
		if (!a2.ok) return;
		host.close(a2.viewId);
		await new Promise((r) => setTimeout(r, 10));

		const b = await host.open(win, { path: "/tmp/b.xlsx", bounds });
		expect(b.ok).toBe(true);
		if (b.ok) host.close(b.viewId);
		await new Promise((r) => setTimeout(r, 10));

		const c = await host.open(win, { path: "/tmp/c.pptx", bounds });
		expect(c.ok).toBe(true);
		if (c.ok) host.close(c.viewId);
		await new Promise((r) => setTimeout(r, 10));

		expect(createdViews[0]?.closed).toBe(true);
		expect(createdViews[1]?.closed).toBe(false);
		expect(createdViews[2]?.closed).toBe(false);
	});
});
