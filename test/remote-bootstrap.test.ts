import { describe, expect, it } from "vitest";
import { NO_CAPABILITIES } from "../src/shared/actions-contract";
import { buildRemoteBootstrapScript } from "../src/main/remote/bootstrap";
import {
	REMOTE_PREVIEW_FOLDER_CODE,
	REMOTE_PREVIEW_UNSUPPORTED_CODE,
	remotePreviewMime,
} from "../src/shared/remote-contract";

/** A minimal browser the generated script can run against, so its shape is checked, not just its text. */
function runBootstrap(script: string, parent?: Record<string, unknown>): Record<string, unknown> {
	const documentElement = { dataset: {} as Record<string, string> };
	const messageListeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
	const window: Record<string, unknown> = {
		addEventListener: (type: string, listener: (event: { source: unknown; data: unknown }) => void) => {
			if (type === "message") messageListeners.push(listener);
		},
		// Test hook: deliver a postMessage event to this window.
		deliverMessage: (source: unknown, data: unknown) => {
			for (const listener of messageListeners) listener({ source, data });
		},
	};
	// A phone browser's page is its own top window; a desktop machine frame has a parent.
	window.parent = parent ?? window;
	const document = {
		documentElement,
		createElement: () => ({ click: () => {}, remove: () => {}, style: {} }),
		body: { append: () => {} },
	};
	const location = { href: "http://127.0.0.1:9999/?token=T" };
	const fetch = async () => new Response(JSON.stringify({ ok: true, value: null }), { status: 200 });
	class EventSource {
		onmessage: ((message: { data: string }) => void) | null = null;
		onerror: (() => void) | null = null;
	}
	const navigator = { clipboard: { writeText: async () => {} } };
	const run = new Function("window", "document", "location", "fetch", "EventSource", "navigator", "crypto", script);
	run(window, document, location, fetch, EventSource, navigator, { randomUUID: () => "session-1" });
	return window;
}

describe("remote bootstrap", () => {
	it("is valid JavaScript that defines window.autorag for a browser session", () => {
		// Given the generated script.
		const script = buildRemoteBootstrapScript({ token: "T", platform: "darwin", appearance: "light", language: "ko", version: "0.1.0" });

		// When it runs against a minimal browser.
		const window = runBootstrap(script);

		// Then the bridge surface the Finder reads exists.
		expect(window.autorag).toBeDefined();
		const autorag = window.autorag as Record<string, unknown>;
		expect(autorag.platform).toBe("darwin");
		expect(typeof autorag.pathForFile).toBe("function");
		for (const target of ["fs", "live", "settings", "search", "preview", "interaction", "onboarding", "errorFix", "appCustomizer", "magicAction"]) {
			expect(autorag[target], `${target} bridge`).toBeDefined();
		}
	});

	it("exposes the value-shaped members and browser-only behaviors the page reads", () => {
		// Given the generated script.
		const script = buildRemoteBootstrapScript({ token: "T", platform: "darwin", appearance: "dark", language: "en", version: "0.1.0" });

		// When it runs.
		const window = runBootstrap(script);
		const autorag = window.autorag as Record<string, Record<string, unknown>>;

		// Then onboarding reports no pending flow, the fs bridge can upload, and
		// the native-only gestures are functions a browser can actually perform.
		expect(autorag.onboarding?.pending).toBe(false);
		expect(typeof (autorag.remote as Record<string, unknown>)?.status).toBe("function");
		// A subscription must hand back an unsubscribe function, never a promise:
		// the Finder's effect cleanup calls it synchronously.
		const unsubscribe = (autorag.fs?.onLocationsChanged as (listener: () => void) => unknown)(() => {});
		expect(typeof unsubscribe).toBe("function");
		expect(typeof (autorag.fs?.onIndexRefreshed as (listener: () => void) => unknown)(() => {})).toBe("function");
		expect(typeof (autorag.live?.onMessage as (listener: () => void) => unknown)(() => {})).toBe("function");
		expect(window.autoragIsRemote).toBe(true);
		expect(typeof autorag.fs?.uploadFiles).toBe("function");
		expect(typeof autorag.fs?.startDrag).toBe("function");
		expect(typeof autorag.fs?.open).toBe("function");
		expect(typeof autorag.fs?.clipboardGet).toBe("function");
		expect(typeof autorag.fs?.quickLook).toBe("function");
	});

	it("publishes the preview URL mapping the shared helpers consult", () => {
		// Given the generated script.
		const script = buildRemoteBootstrapScript({ token: "T", platform: "darwin", appearance: "light", language: "ko", version: "0.1.0" });

		// When it runs.
		const window = runBootstrap(script);

		// Then a preview URL for a path resolves to the token-carrying HTTP route.
		const remote = window.__autoragRemote as { routes: { preview: string }; url: (route: string, params?: Record<string, unknown>) => string };
		const resolved = remote.url(remote.routes.preview, { path: "/tmp/a.png" });
		expect(resolved).toContain("/remote/preview");
		expect(resolved).toContain("path=%2Ftmp%2Fa.png");
		expect(resolved).toContain("token=T");
	});

	it("closes the preview state after opening a preview tab so selection clicks never spawn new tabs", async () => {
		// Given a bootstrap session with a window.open spy and an onClosed listener.
		const script = buildRemoteBootstrapScript({ token: "T", platform: "darwin", appearance: "light", language: "ko", version: "0.1.0" });
		const window = runBootstrap(script);
		const opened: string[] = [];
		window.open = (target: string) => {
			opened.push(target);
			return null;
		};
		const autorag = window.autorag as {
			fs: { quickLook: (path: string) => Promise<void> };
			preview: { show: (target: { path: string; name: string }) => Promise<void>; onClosed: (listener: () => void) => () => void };
			actions: { capabilities: () => Promise<{ archive: boolean; openWith: boolean; share: boolean }> };
		};
		let closedCount = 0;
		autorag.preview.onClosed(() => {
			closedCount += 1;
		});

		// When Quick Look runs (`presentQuickLook` calls both preview.show and fs.quickLook).
		await autorag.preview.show({ path: "/tmp/a.png", name: "a.png" });
		await autorag.fs.quickLook("/tmp/a.png");
		await Promise.resolve();

		// Then only one preview tab opened, and onClosed fired so single/right clicks stay focus-only.
		expect(opened).toHaveLength(1);
		expect(opened[0]).toContain("/remote/preview");
		expect(closedCount).toBe(1);
		expect(await autorag.actions.capabilities()).toEqual(NO_CAPABILITIES);
	});

	it("inside a desktop machine frame, hands Quick Look to the parent and learns when its native window closes", async () => {
		// Given the bootstrap running in a frame whose parent records posted messages.
		const posted: unknown[] = [];
		const parent = { postMessage: (data: unknown) => posted.push(data) };
		const script = buildRemoteBootstrapScript({ token: "T", platform: "darwin", appearance: "light", language: "ko", version: "0.1.0" });
		const window = runBootstrap(script, parent);
		const deliver = window.deliverMessage as (source: unknown, data: unknown) => void;
		const autorag = window.autorag as {
			preview: {
				show: (target: { path: string; name: string }) => Promise<void>;
				onClosed: (listener: () => void) => () => void;
				onNavigate: (listener: (delta: number) => void) => () => void;
			};
		};
		let closedCount = 0;
		const deltas: number[] = [];
		autorag.preview.onClosed(() => {
			closedCount += 1;
		});
		autorag.preview.onNavigate((delta) => deltas.push(delta));

		// When Quick Look opens, stays open until the parent reports its window closed.
		await autorag.preview.show({ path: "/Users/a/spec.md", name: "spec.md" });
		await Promise.resolve();
		expect(posted).toEqual([{ type: "dazzi:remote-quicklook", path: "/Users/a/spec.md", name: "spec.md" }]);
		expect(closedCount).toBe(0);

		// Then only messages from the parent close it or move the selection.
		deliver({}, { type: "dazzi:remote-quicklook-closed" });
		expect(closedCount).toBe(0);
		deliver(parent, { type: "dazzi:remote-quicklook-navigate", delta: 1 });
		deliver(parent, { type: "dazzi:remote-quicklook-closed" });
		expect(deltas).toEqual([1]);
		expect(closedCount).toBe(1);
	});

	it("inside a desktop machine frame, copies to and pastes from the clipboard of the machine the person sits at", async () => {
		const posted: Record<string, unknown>[] = [];
		const parent = { postMessage: (data: Record<string, unknown>) => posted.push(data) };
		const script = buildRemoteBootstrapScript({ token: "T", platform: "darwin", appearance: "light", language: "ko", version: "0.1.0" });
		const window = runBootstrap(script, parent);
		const deliver = window.deliverMessage as (source: unknown, data: unknown) => void;
		const fs = (window.autorag as { fs: { clipboardSet: (c: unknown) => Promise<void>; clipboardGet: () => Promise<unknown> } }).fs;
		const relay = (window.autorag as { remoteRelay?: { pullPeerFiles?: unknown; status?: unknown } }).remoteRelay;

		await fs.clipboardSet({ op: "cut", paths: ["/Users/m/a.txt"] });
		expect(posted.at(-1)).toEqual({ type: "dazzi:clipboard-set", clipboard: { op: "cut", paths: ["/Users/m/a.txt"] } });

		const pending = fs.clipboardGet();
		const ask = posted.at(-1) as { type: string; id: string };
		expect(ask.type).toBe("dazzi:clipboard-get");
		deliver({}, { type: "dazzi:clipboard", id: ask.id, clipboard: { op: "copy", paths: ["forged"] } });
		deliver(parent, { type: "dazzi:clipboard", id: ask.id, clipboard: { op: "copy", paths: ["dazzi-peer://viewer/Users/v/b.txt"] } });
		expect(await pending).toEqual({ op: "copy", paths: ["dazzi-peer://viewer/Users/v/b.txt"] });

		// The frame can pull another machine's files, but sees no relay controls of its host.
		expect(typeof relay?.pullPeerFiles).toBe("function");
		expect(relay?.status).toBeUndefined();
	});

	it("refuses Quick Look for archives, non-browser formats, and folders without opening a tab", async () => {
		expect(remotePreviewMime("/tmp/photo.png")).toBe("image/png");
		expect(remotePreviewMime("/tmp/manual.pdf")).toBe("application/pdf");
		expect(remotePreviewMime("C:\\Users\\admin\\notes.md")).toBe("text/plain; charset=utf-8");
		expect(remotePreviewMime("/tmp/clip.mp4")).toBe("video/mp4");
		expect(remotePreviewMime("/tmp/song.mp3")).toBe("audio/mpeg");
		expect(remotePreviewMime("/tmp/bundle.zip")).toBeNull();
		expect(remotePreviewMime("/tmp/report.docx")).toBeNull();
		expect(remotePreviewMime("/tmp/report.hwp")).toBeNull();
		expect(remotePreviewMime("/tmp/clip.mov")).toBeNull();
		expect(remotePreviewMime("/tmp/font.ttf")).toBeNull();
		expect(remotePreviewMime("/tmp/dir.png/Makefile")).toBeNull();

		const script = buildRemoteBootstrapScript({ token: "T", platform: "darwin", appearance: "light", language: "ko", version: "0.1.0" });
		const window = runBootstrap(script);
		const opened: string[] = [];
		window.open = (target: string) => {
			opened.push(target);
			return null;
		};
		const autorag = window.autorag as {
			preview: {
				show: (target: { path: string; name: string; kind?: "file" | "folder" }) => Promise<void>;
				onClosed: (listener: () => void) => () => void;
			};
		};
		let closedCount = 0;
		autorag.preview.onClosed(() => {
			closedCount += 1;
		});

		await expect(autorag.preview.show({ path: "/tmp/archive.zip", name: "archive.zip", kind: "file" })).rejects.toMatchObject({
			code: REMOTE_PREVIEW_UNSUPPORTED_CODE,
		});
		await expect(autorag.preview.show({ path: "/tmp/folder.png", name: "folder.png", kind: "folder" })).rejects.toMatchObject({
			code: REMOTE_PREVIEW_FOLDER_CODE,
		});
		await Promise.resolve();

		expect(opened).toEqual([]);
		expect(closedCount).toBe(2);
	});

	it("omits ?token= on cookie-paired sessions and exposes pairing and device management methods", () => {
		const script = buildRemoteBootstrapScript({
			via: "device",
			deviceId: "dev-123",
			platform: "darwin",
			appearance: "light",
			language: "en",
			version: "0.1.0",
		});
		const window = runBootstrap(script);
		const remote = window.__autoragRemote as { routes: { preview: string }; url: (route: string, params?: Record<string, unknown>) => string };
		const resolved = remote.url(remote.routes.preview, { path: "/tmp/a.png" });
		expect(resolved).toContain("/remote/preview");
		expect(resolved).not.toContain("token=");

		const autorag = window.autorag as Record<string, Record<string, unknown>>;
		const bridge = autorag.remote;
		expect(typeof bridge?.startPairing).toBe("function");
		expect(typeof bridge?.devices).toBe("function");
		expect(typeof bridge?.renameDevice).toBe("function");
		expect(typeof bridge?.revokeDevice).toBe("function");
		expect(typeof bridge?.revokeAllDevices).toBe("function");
		expect(typeof bridge?.onChange).toBe("function");
	});
});
