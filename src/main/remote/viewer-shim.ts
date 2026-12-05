import { CODE_PUNCTUATION_MAP, SHORTCUT_CATALOG } from "../../shared/shortcuts-contract";
import { REMOTE_BOOTSTRAP_PATH } from "./static";

/**
 * The viewer adapter: a script this machine (the one the person sits at) adds to another machine's remote screen.
 *
 * Everything else on that screen is the other machine's: its page, its bootstrap and, when the two builds differ, its
 * code. What depends on the machine the person sits at therefore lives here, served by this machine's own proxy, so it
 * works whatever version the other machine runs:
 * - shortcuts are translated by action: a chord bound on this machine (its own customizations included) is sent to
 *   the page as the chord the other machine binds to the same action, so ⌘C on a Mac copies on a Windows machine;
 * - a press on a drag area asks this window to move (Electron ignores drag areas inside an iframe);
 * - the first drawn screen is reported, so the window keeps its loading motion until then.
 */
export const VIEWER_SHIM_PATH = "/__dazzi-viewer/shim.js";

export interface ViewerShimConfig {
	/** This machine's `process.platform`. */
	readonly viewerPlatform: string;
}

/** Adds the adapter right after the remote bootstrap, so it runs before the page's own code. */
export function injectViewerShim(html: string): string {
	const tag = `<script src="${VIEWER_SHIM_PATH}"></script>`;
	const bootstrap = `<script src="${REMOTE_BOOTSTRAP_PATH}"></script>`;
	if (html.includes(tag)) return html;
	if (html.includes(bootstrap)) return html.replace(bootstrap, `${bootstrap}\n\t\t${tag}`);
	if (html.includes("<head>")) return html.replace("<head>", `<head>\n\t\t${tag}`);
	return html;
}

export function buildViewerShimScript(config: ViewerShimConfig): string {
	const defaults = Object.fromEntries(SHORTCUT_CATALOG.map((item) => [item.id, item.defaultChord]));
	return `/* Dazzi viewer adapter */
(() => {
	const viewerPlatform = ${JSON.stringify(config.viewerPlatform)};
	const defaults = ${JSON.stringify(defaults)};
	const punctuation = ${JSON.stringify(CODE_PUNCTUATION_MAP)};
	const machineActions = new Set(["cycleMachine", "selectMachine1", "selectMachine2", "selectMachine3", "selectMachine4"]);
	const nativeEditKeys = new Set(["A", "C", "V", "X", "Z", "Y"]);
	const inFrame = window.parent !== window;
	let viewerChords = Object.assign({}, defaults);
	let hostChords = Object.assign({}, defaults);

	const keyName = (event) => {
		const code = String(event.code || "");
		if (/^Key[A-Z]$/.test(code)) return code.slice(3);
		if (/^Digit[0-9]$/.test(code)) return code.slice(5);
		if (/^F([1-9]|1[0-2])$/.test(code)) return code;
		if (code === "NumpadEnter") return "Enter";
		if (["Space", "Enter", "Backspace", "Delete", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(code)) return code;
		if (punctuation[code] !== undefined) return punctuation[code];
		return null;
	};
	const chordOf = (event, platform) => {
		const key = keyName(event);
		if (key === null) return null;
		const isMac = platform === "darwin";
		if (!isMac && event.metaKey) return null;
		const mod = isMac ? event.metaKey || event.ctrlKey : event.ctrlKey;
		return [mod ? "Mod" : null, event.altKey ? "Alt" : null, event.shiftKey ? "Shift" : null, key].filter(Boolean).join("+");
	};
	const keyFields = (key, shift) => {
		if (/^[A-Z]$/.test(key)) return { key: shift ? key : key.toLowerCase(), code: "Key" + key };
		if (/^[0-9]$/.test(key)) return { key, code: "Digit" + key };
		if (key === "Space") return { key: " ", code: "Space" };
		for (const [code, char] of Object.entries(punctuation)) if (char === key) return { key: char, code };
		return { key, code: key };
	};
	const hostPlatform = () => {
		const bridge = window.autorag;
		return (bridge && (bridge.viewerPlatform || bridge.platform)) || viewerPlatform;
	};
	const editable = (target) =>
		target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);

	const loadHostChords = () => {
		const settings = window.autorag && window.autorag.settings;
		if (!settings || typeof settings.get !== "function") return;
		Promise.resolve(settings.get())
			.then((value) => {
				const overrides = (value && value.shortcuts && value.shortcuts.overrides) || {};
				hostChords = Object.assign({}, defaults, overrides);
			})
			.catch(() => {});
		if (typeof settings.onChanged === "function") {
			try {
				settings.onChanged((value) => {
					const overrides = (value && value.shortcuts && value.shortcuts.overrides) || {};
					hostChords = Object.assign({}, defaults, overrides);
				});
			} catch {}
		}
	};
	loadHostChords();

	window.addEventListener("keydown", (event) => {
		if (event.__dazziTranslated === true) return;
		const pressed = chordOf(event, viewerPlatform);
		if (pressed === null) return;
		const action = Object.keys(viewerChords).find((id) => viewerChords[id] === pressed);
		if (action === undefined) return;
		if (machineActions.has(action)) {
			if (!inFrame) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			window.parent.postMessage({ type: "dazzi:machine-chord", chord: pressed, action }, "*");
			return;
		}
		const target = hostChords[action];
		if (typeof target !== "string") return;
		const platform = hostPlatform();
		if (chordOf(event, platform) === target) return;
		const parts = target.split("+");
		const key = parts[parts.length - 1];
		const shift = parts.includes("Shift");
		if (editable(event.target) && parts.includes("Mod") && nativeEditKeys.has(key)) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		const mod = parts.includes("Mod");
		const synthetic = new KeyboardEvent("keydown", Object.assign({
			bubbles: true,
			cancelable: true,
			composed: true,
			metaKey: mod && platform === "darwin",
			ctrlKey: mod && platform !== "darwin",
			altKey: parts.includes("Alt"),
			shiftKey: shift,
		}, keyFields(key, shift)));
		Object.defineProperty(synthetic, "__dazziTranslated", { value: true });
		(event.target || document).dispatchEvent(synthetic);
	}, true);

	window.addEventListener("message", (event) => {
		if (event.source !== window.parent || !event.data) return;
		if (event.data.type === "dazzi:viewer-shortcuts" && event.data.chords && typeof event.data.chords === "object") {
			viewerChords = Object.assign({}, defaults, event.data.chords);
		}
	});
	if (!inFrame) return;

	const appRegionAt = (node) => {
		for (let el = node instanceof Element ? node : null; el !== null; el = el.parentElement) {
			const style = getComputedStyle(el);
			const region = String(style.getPropertyValue("-webkit-app-region") || style.webkitAppRegion || style.getPropertyValue("app-region") || "").trim();
			if (region === "drag" || region === "no-drag") return region;
		}
		return "none";
	};
	let dragging = false;
	const endDrag = () => {
		if (!dragging) return;
		dragging = false;
		window.parent.postMessage({ type: "dazzi:window-drag-end" }, "*");
	};
	window.addEventListener("pointerdown", (event) => {
		if (event.button !== 0 || event.detail > 1 || appRegionAt(event.target) !== "drag") return;
		dragging = true;
		try { event.target.setPointerCapture(event.pointerId); } catch {}
		window.parent.postMessage({ type: "dazzi:window-drag-start" }, "*");
	}, true);
	window.addEventListener("pointerup", endDrag, true);
	window.addEventListener("pointercancel", endDrag, true);
	window.addEventListener("blur", endDrag);
	window.addEventListener("dblclick", (event) => {
		if (appRegionAt(event.target) === "drag") window.parent.postMessage({ type: "dazzi:window-zoom" }, "*");
	}, true);

	let ready = false;
	const checkReady = () => {
		if (ready || document.querySelector(".toolbar, [data-testid='mobile-app']") === null) return;
		ready = true;
		observer.disconnect();
		window.parent.postMessage({ type: "dazzi:remote-ready" }, "*");
	};
	const observer = new MutationObserver(checkReady);
	const watch = () => {
		observer.observe(document.documentElement, { childList: true, subtree: true });
		checkReady();
	};
	if (document.documentElement) watch();
	else document.addEventListener("DOMContentLoaded", watch);
})();
`;
}
