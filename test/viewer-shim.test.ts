// @vitest-environment happy-dom
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { buildViewerShimScript, injectViewerShim, VIEWER_SHIM_PATH } from "../src/main/remote/viewer-shim";

interface SeenKey {
	readonly key: string;
	readonly code: string;
	readonly meta: boolean;
	readonly ctrl: boolean;
	readonly shift: boolean;
	readonly alt: boolean;
}

interface KeyPress {
	readonly key: string;
	readonly code: string;
	readonly metaKey?: boolean;
	readonly ctrlKey?: boolean;
	readonly altKey?: boolean;
	readonly shiftKey?: boolean;
}

interface Page {
	readonly seen: SeenKey[];
	press(init: KeyPress, target?: "body" | "input"): void;
	postFromParent(data: unknown): Promise<void>;
}

/** A fresh window per case, so one case's adapter never answers another's keys. */
async function page(viewerPlatform: string, host: { platform: string; viewerPlatform?: string; overrides?: Record<string, string> }): Promise<Page> {
	const win = new Window();
	Reflect.set(win, "autorag", {
		platform: host.platform,
		...(host.viewerPlatform === undefined ? {} : { viewerPlatform: host.viewerPlatform }),
		settings: { get: async () => ({ shortcuts: { overrides: host.overrides ?? {} } }) },
	});
	const globals = ["window", "document", "KeyboardEvent", "HTMLElement", "Element", "MutationObserver", "getComputedStyle"];
	new Function(...globals, buildViewerShimScript({ viewerPlatform }))(
		win,
		win.document,
		win.KeyboardEvent,
		win.HTMLElement,
		win.Element,
		win.MutationObserver,
		win.getComputedStyle.bind(win),
	);
	await new Promise((resolve) => setTimeout(resolve, 0));
	const seen: SeenKey[] = [];
	win.document.body.addEventListener("keydown", (event) => {
		const key = event as unknown as KeyboardEvent;
		seen.push({ key: key.key, code: key.code, meta: key.metaKey, ctrl: key.ctrlKey, shift: key.shiftKey, alt: key.altKey });
	});
	const input = win.document.createElement("input");
	win.document.body.append(input);
	return {
		seen,
		press(init, target = "body") {
			const node = target === "input" ? input : win.document.body;
			node.dispatchEvent(new win.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
		},
		async postFromParent(data) {
			win.postMessage(data, "*");
			await new Promise((resolve) => setTimeout(resolve, 10));
		},
	};
}

describe("viewer adapter: shortcuts follow the machine the person sits at", () => {
	it("sends ⌘C from a Mac to a Windows machine (any version) as Ctrl+C", async () => {
		const p = await page("darwin", { platform: "win32" });
		p.press({ key: "c", code: "KeyC", metaKey: true });
		expect(p.seen).toEqual([{ key: "c", code: "KeyC", meta: false, ctrl: true, shift: false, alt: false }]);
	});

	it("passes Ctrl+W from Windows to a Mac machine through, since the Mac page already reads Ctrl as its shortcut key", async () => {
		const p = await page("win32", { platform: "darwin" });
		p.press({ key: "w", code: "KeyW", ctrlKey: true });
		expect(p.seen).toEqual([{ key: "w", code: "KeyW", meta: false, ctrl: true, shift: false, alt: false }]);
	});

	it("passes a chord through untouched when the page already reads this machine's keyboard", async () => {
		const p = await page("darwin", { platform: "win32", viewerPlatform: "darwin" });
		p.press({ key: "c", code: "KeyC", metaKey: true });
		expect(p.seen).toEqual([{ key: "c", code: "KeyC", meta: true, ctrl: false, shift: false, alt: false }]);
	});

	it("translates by action: this machine's own binding reaches the other machine's binding for it", async () => {
		const p = await page("darwin", { platform: "win32", overrides: { newTab: "Mod+Shift+N" } });
		await p.postFromParent({ type: "dazzi:viewer-shortcuts", chords: { newTab: "Mod+Alt+T" } });
		p.press({ key: "t", code: "KeyT", metaKey: true, altKey: true });
		expect(p.seen).toEqual([{ key: "N", code: "KeyN", meta: false, ctrl: true, shift: true, alt: false }]);
	});

	it("leaves native text editing (⌘C in a text field) to the browser", async () => {
		const p = await page("darwin", { platform: "win32" });
		p.press({ key: "c", code: "KeyC", metaKey: true }, "input");
		expect(p.seen).toEqual([{ key: "c", code: "KeyC", meta: true, ctrl: false, shift: false, alt: false }]);
	});

	it("ignores keys bound to nothing", async () => {
		const p = await page("darwin", { platform: "win32" });
		p.press({ key: "q", code: "KeyQ", metaKey: true, altKey: true, shiftKey: true });
		expect(p.seen).toEqual([{ key: "q", code: "KeyQ", meta: true, ctrl: false, shift: true, alt: true }]);
	});
});

describe("injectViewerShim", () => {
	it("puts the adapter right after the remote bootstrap, once", () => {
		const html = `<html><head>\n\t\t<script src="/remote/bootstrap.js"></script></head><body></body></html>`;
		const once = injectViewerShim(html);
		expect(once).toContain(`<script src="/remote/bootstrap.js"></script>\n\t\t<script src="${VIEWER_SHIM_PATH}"></script>`);
		expect(injectViewerShim(once)).toBe(once);
	});
});
