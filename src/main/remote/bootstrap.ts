import { APPEARANCE_CHANNELS } from "../../shared/appearance-contract";
import { ACCOUNT_CHANNELS } from "../../shared/account-contract";
import { ACTIONS_CHANNELS, NO_CAPABILITIES } from "../../shared/actions-contract";
import { APP_CUSTOMIZER_CHANNELS } from "../../shared/app-customizer-contract";
import { APP_UPDATE_CHANNELS } from "../../shared/update-contract";
import { AUTOMATION_CHANNELS } from "../../shared/automation-contract";
import { LTR_CHANNELS } from "../../shared/ltr-contract";
import { ERROR_FIX_CHANNELS } from "../../shared/error-fix-contract";
import { DOCUMENT_EDITOR_CHANNELS } from "../../shared/document-editor-contract";
import { MAGIC_ACTION_CHANNELS } from "../../shared/magic-actions-contract";
import { INDEX_ACTIVITY_CHANNELS } from "../../shared/index-activity-contract";
import { INDEX_PROBLEM_CHANNELS } from "../../shared/index-problem-contract";
import { INTERACTION_CHANNELS } from "../../shared/interaction-contract";
import { MODEL_DOWNLOAD_CHANNELS } from "../../shared/model-download-contract";
import { ONBOARDING_CHANNELS } from "../../shared/onboarding-contract";
import { OS_REQUEST_CHANNELS } from "../../shared/os-request-contract";
import { SEARCH_CHANNELS } from "../../shared/search-contract";
import { SETTINGS_CHANNELS } from "../../shared/settings-contract";
import { FS_WORKER_PUSH } from "../../shared/fs-worker-protocol";
import {
	REMOTE_CHANNELS,
	REMOTE_CSRF_HEADER,
	REMOTE_PREVIEW_FOLDER_CODE,
	REMOTE_PREVIEW_MIMES,
	REMOTE_PREVIEW_UNSUPPORTED_CODE,
	REMOTE_ROUTES,
	type RemoteBootstrapConfig,
} from "../../shared/remote-contract";

/**
 * Builds the script the remote server injects before the renderer bundle: it
 * defines `window.autorag` (the same bridge surface the preload exposes) over
 * the server's endpoints, so the Finder UI runs unmodified in a browser.
 *
 * Subscriptions become SSE channels: the main process forwards each push under
 * its IPC channel name, and the table below maps `target.method` to that name.
 */

const PUSH_CHANNELS: Readonly<Record<string, string>> = {
	"account.onChanged": ACCOUNT_CHANNELS.changed,
	"actions.onProgress": ACTIONS_CHANNELS.progress,
	"appCustomizer.onEvent": APP_CUSTOMIZER_CHANNELS.event,
	"appUpdate.onChange": APP_UPDATE_CHANNELS.changed,
	"automations.onChange": AUTOMATION_CHANNELS.changed,
	"ltr.onTraining": LTR_CHANNELS.training,
	"errorFix.onEvent": ERROR_FIX_CHANNELS.event,
	"documentEditor.onAiEvent": DOCUMENT_EDITOR_CHANNELS.aiEvent,
	"documentEditor.onPdfChanged": DOCUMENT_EDITOR_CHANNELS.pdfChanged,
	"magicAction.onEvent": MAGIC_ACTION_CHANNELS.event,
	"indexActivity.onChange": INDEX_ACTIVITY_CHANNELS.changed,
	"indexProblem.onChange": INDEX_PROBLEM_CHANNELS.changed,
	"interaction.onMode": INTERACTION_CHANNELS.modeChanged,
	"interaction.onRequest": INTERACTION_CHANNELS.request,
	"interaction.onClosed": INTERACTION_CHANNELS.closed,
	"modelDownload.onChange": MODEL_DOWNLOAD_CHANNELS.changed,
	"search.onEvent": SEARCH_CHANNELS.event,
	"settings.onChanged": SETTINGS_CHANNELS.changed,
	"settings.onProviderLoginEvent": SETTINGS_CHANNELS.providerLoginEvent,
	"settings.onRefreshScheduleChanged": SETTINGS_CHANNELS.refreshScheduleChanged,
	"osRequests.onAvailable": OS_REQUEST_CHANNELS.available,
	"onboarding.onProgress": ONBOARDING_CHANNELS.progress,
	"fs.onLocationsChanged": FS_WORKER_PUSH.locationsChanged,
	"fs.onIndexRefreshed": FS_WORKER_PUSH.indexRefreshed,
	"live.onMessage": FS_WORKER_PUSH.live,
	"remote.onChange": REMOTE_CHANNELS.changed,
};

/** The bridge names the renderer reads; a call on one posts to the dispatcher. */
const TARGETS = [
	"fs",
	"live",
	"settings",
	"search",
	"interaction",
	"preview",
	"actions",
	"services",
	"conversion",
	"errorFix",
	"documentEditor",
	"appCustomizer",
	"magicAction",
	"account",
	"automations",
	"demo",
	"ltr",
	"appUpdate",
	"toolVersions",
	"indexActivity",
	"indexProblem",
	"modelDownload",
	"onboarding",
	"osRequests",
	"analytics",
	"voice",
] as const;

export function buildRemoteBootstrapScript(config: RemoteBootstrapConfig): string {
	const bootstrapConfig = JSON.stringify(config);
	const pushChannels = JSON.stringify(PUSH_CHANNELS);
	const targets = JSON.stringify(TARGETS);
	return `/* Dazzi remote bootstrap: defines window.autorag for a browser session. */
(() => {
	const config = ${bootstrapConfig};
	const pushChannels = ${pushChannels};
	const targets = ${targets};
	const routes = ${JSON.stringify(REMOTE_ROUTES)};
	const previewMimes = ${JSON.stringify(REMOTE_PREVIEW_MIMES)};
	const remotePreviewMime = (filePath) => {
		const value = String(filePath);
		const sep = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\\\"));
		const baseName = value.slice(sep + 1);
		const dot = baseName.lastIndexOf(".");
		if (dot <= 0 || dot === baseName.length - 1) return null;
		return previewMimes[baseName.slice(dot + 1).toLowerCase()] ?? null;
	};
	const base = new URL("/", location.href);
	const session = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random().toString(36).slice(2);
	const url = (route, params) => {
		const target = new URL(route, base);
		for (const [key, value] of Object.entries(params ?? {})) if (value !== undefined && value !== null) target.searchParams.set(key, String(value));
		if (config.token) target.searchParams.set("token", config.token);
		target.searchParams.set("session", session);
		return target.toString();
	};
	// The renderer builds autorag-thumb:// and autorag-preview:// URLs in a few
	// places; a browser cannot load a custom scheme, so rewrite them anywhere
	// they appear in returned data or are constructed by the shared helpers.
	const rewriteString = (value) => {
		if (value.startsWith("autorag-thumb://")) {
			const parsed = new URL(value);
			return url(routes.thumb, {
				path: parsed.searchParams.get("path"),
				mtime: parsed.searchParams.get("mtime"),
				size: parsed.searchParams.get("size"),
			});
		}
		if (value.startsWith("autorag-preview://")) {
			const parsed = new URL(value);
			return url(routes.preview, { path: parsed.searchParams.get("path"), v: parsed.searchParams.get("v") });
		}
		return value;
	};
	const rewrite = (value) => {
		if (typeof value === "string") return rewriteString(value);
		if (Array.isArray(value)) return value.map(rewrite);
		if (value !== null && typeof value === "object") {
			const out = {};
			for (const [key, item] of Object.entries(value)) out[key] = rewrite(item);
			return out;
		}
		return value;
	};
	const listeners = new Map();
	const emit = (channel, payload) => {
		for (const listener of listeners.get(channel) ?? []) listener(rewrite(payload));
	};
	const events = () => {
		const source = new EventSource(url(routes.events));
		source.onmessage = (message) => {
			try {
				const parsed = JSON.parse(message.data);
				emit(parsed.channel, parsed.payload);
			} catch (error) {
				console.warn("remote push ignored", error);
			}
		};
		source.onerror = () => {
			for (const listener of listeners.get("__reconnect") ?? []) listener();
		};
	};
	const subscribe = (key, listener) => {
		const channel = pushChannels[key];
		if (channel === undefined) return () => {};
		let set = listeners.get(channel);
		if (set === undefined) {
			set = new Set();
			listeners.set(channel, set);
		}
		set.add(listener);
		return () => {
			listeners.get(channel)?.delete(listener);
		};
	};
	const csrfHeader = ${JSON.stringify(REMOTE_CSRF_HEADER)};
	const call = async (target, method, args) => {
		const response = await fetch(url(routes.call), {
			method: "POST",
			headers: { "content-type": "application/json", "x-remote-session": session, [csrfHeader]: "1" },
			body: JSON.stringify({ target, method, args: [...args] }),
		});
		if (response.status === 401 || response.status === 403) {
			if (typeof location.reload === "function") location.reload();
			throw new Error("remote call refused: " + response.status);
		}
		if (!response.ok) throw new Error("remote call refused: " + response.status);
		const result = await response.json();
		if (result.ok !== true) {
			const error = new Error(result.error ?? "remote call failed");
			if (typeof result.code === "string") error.code = result.code;
			throw error;
		}
		return rewrite(result.value);
	};
	// Session clipboard: the desktop's clipboard is the user's own machine, so a
	// browser session keeps its own cut/copy list and pastes through it.
	let clipboard = null;
	// Inside a desktop machine frame, the clipboard is the one of the machine the person sits at: a copy here can be
	// pasted in its own Finder or in another machine's frame, and a paste here sees what was copied there.
	const inMachineFrame = window.parent !== window;
	const clipboardAnswers = new Map();
	if (inMachineFrame) {
		window.addEventListener("message", (event) => {
			if (event.source !== window.parent || event.data?.type !== "dazzi:clipboard") return;
			const answer = clipboardAnswers.get(event.data.id);
			if (answer === undefined) return;
			clipboardAnswers.delete(event.data.id);
			answer(event.data.clipboard ?? null);
		});
	}
	const localClipboard = {
		clipboardSet: async (value) => {
			clipboard = value;
			if (inMachineFrame) window.parent.postMessage({ type: "dazzi:clipboard-set", clipboard: value }, "*");
		},
		clipboardGet: async () => {
			if (!inMachineFrame) return clipboard;
			const id = crypto.randomUUID();
			return new Promise((resolve) => {
				clipboardAnswers.set(id, resolve);
				setTimeout(() => {
					if (clipboardAnswers.delete(id)) resolve(clipboard);
				}, 1500);
				window.parent.postMessage({ type: "dazzi:clipboard-get", id }, "*");
			});
		},
		copyPathsToClipboard: async (paths) => {
			clipboard = { op: "copy", paths };
			try { await navigator.clipboard.writeText([...paths].join("\\n")); } catch (error) { console.warn("clipboard text unavailable", error); }
		},
	};
	// Native-only actions get browser meanings: a row drag downloads it, a
	// double click downloads it, Quick Look opens the preview endpoint.
	const downloadUrl = (path) => url(routes.download, { path });
	// Handing a row to the OS and opening it are both a download here: the file
	// ends up on the browser user's machine, which is what either gesture means.
	const saveLocally = (paths) => {
		for (const path of paths) {
			const anchor = document.createElement("a");
			anchor.href = downloadUrl(path);
			anchor.download = String(path).split("/").pop() ?? "download";
			document.body.append(anchor);
			anchor.click();
			anchor.remove();
		}
	};
	// Every bridge method the renderer awaits returns a promise, even when the
	// browser action itself is synchronous (a click on a generated anchor).
	const nativeFs = {
		startDrag: saveLocally,
		open: async (path) => { saveLocally([path]); },
		// presentQuickLook calls both preview.show and fs.quickLook (which
		// only records Recents on the desktop); opening the tab belongs to preview.show.
		quickLook: async () => {},
		reveal: async () => {}, 
		// Dropped browser files have no host path; the renderer uploads them here.
		uploadFiles: async (folder, files) => {
			const results = [];
			for (const file of files) {
				const response = await fetch(url(routes.upload, { folder, name: file.name }), { method: "POST", body: file, headers: { "x-remote-session": session, [csrfHeader]: "1" } });
				results.push({ name: file.name, ok: response.ok });
			}
			return results;
		},
	};
	// Quick Look is a window of its own on the desktop; here it is a one-shot
	// preview tab, so closed fires at once instead of leaving preview open
	// and spawning a new tab on every later selection or context-menu click.
	const previewClosed = new Set();
	const previewNavigate = new Set();
	// Inside the desktop's machine frame the parent shows the native Quick Look
	// window, so it reports that window closing and its arrow keys back here;
	// without them the Finder keeps believing Quick Look is open and the next
	// Space hides instead of showing.
	if (window.parent !== window) {
		window.addEventListener("message", (event) => {
			if (event.source !== window.parent) return;
			const data = event.data;
			if (data?.type === "dazzi:remote-quicklook-closed") {
				for (const listener of previewClosed) listener();
			} else if (data?.type === "dazzi:remote-quicklook-navigate" && typeof data.delta === "number") {
				for (const listener of previewNavigate) listener(data.delta);
			}
		});
	}
	// Electron reads drag areas only from the window's own page, so this frame's toolbar asks the parent to move the window.
	if (window.parent !== window) {
		const appRegionAt = (node) => {
			for (let el = node instanceof Element ? node : null; el !== null; el = el.parentElement) {
				const style = getComputedStyle(el);
				const region = String(style.getPropertyValue("-webkit-app-region") || style.webkitAppRegion || style.getPropertyValue("app-region") || "").trim();
				if (region === "drag" || region === "no-drag") return region;
			}
			return "none";
		};
		let windowDragging = false;
		const endWindowDrag = () => {
			if (!windowDragging) return;
			windowDragging = false;
			window.parent.postMessage({ type: "dazzi:window-drag-end" }, "*");
		};
		window.addEventListener("pointerdown", (event) => {
			if (event.button !== 0 || event.detail > 1 || appRegionAt(event.target) !== "drag") return;
			windowDragging = true;
			try { event.target.setPointerCapture(event.pointerId); } catch {}
			window.parent.postMessage({ type: "dazzi:window-drag-start" }, "*");
		}, true);
		window.addEventListener("pointerup", endWindowDrag, true);
		window.addEventListener("pointercancel", endWindowDrag, true);
		window.addEventListener("blur", endWindowDrag);
		window.addEventListener("dblclick", (event) => {
			if (appRegionAt(event.target) === "drag") window.parent.postMessage({ type: "dazzi:window-zoom" }, "*");
		}, true);
	}
	const preview = {
		show: async (target) => {
			const close = () => {
				queueMicrotask(() => {
					for (const listener of previewClosed) listener();
				});
			};
			if (target?.kind === "folder") {
				close();
				const error = new Error("Folders cannot be previewed in the browser");
				error.code = ${JSON.stringify(REMOTE_PREVIEW_FOLDER_CODE)};
				throw error;
			}
			if (window.parent !== window) {
				window.parent.postMessage(
					{
						type: "dazzi:remote-quicklook",
						path: target?.path ?? "",
						name: target?.name ?? "",
						...(Array.isArray(target?.anchor) ? { anchor: target.anchor } : {}),
					},
					"*",
				);
				return;
			}
			if (remotePreviewMime(target?.path ?? "") === null) {
				close();
				const error = new Error("This file format cannot be previewed in the browser");
				error.code = ${JSON.stringify(REMOTE_PREVIEW_UNSUPPORTED_CODE)};
				throw error;
			}
			window.open(url(routes.preview, { path: target.path }), "_blank", "noopener");
			close();
		},
		hide: async () => {
			if (window.parent !== window) {
				window.parent.postMessage({ type: "dazzi:remote-quicklook-hide" }, "*");
			}
		},
		prefetch: () => {},
		onClosed: (listener) => {
			previewClosed.add(listener);
			return () => {
				previewClosed.delete(listener);
			};
		},
		onNavigate: (listener) => {
			previewNavigate.add(listener);
			return () => {
				previewNavigate.delete(listener);
			};
		},
	};
	const actions = {
		capabilities: async () => (${JSON.stringify(NO_CAPABILITIES)}),
	};
	const services = {
		list: async () => [],
	};
	// Members named on* are subscriptions the page registers, so they must return
	// an unsubscribe function synchronously; everything else is a bridge call.
	const bridgeFor = (target, values) => {
		const seed = values ?? {};
		if (target === "fs") Object.assign(seed, nativeFs);
		if (target === "preview") Object.assign(seed, preview);
		if (target === "actions") Object.assign(seed, actions);
		if (target === "services") Object.assign(seed, services);
		return new Proxy(seed, {
			get: (own, name) => {
				if (typeof name !== "string") return undefined;
				if (name in own) return own[name];
				if (name.startsWith("on")) return (listener) => subscribe(target + "." + name, listener);
				return (...args) => call(target, name, args);
			},
		});
	};
	const detectClientPlatform = () => {
		const nav = typeof navigator !== "undefined" ? navigator : null;
		const raw = String((nav && nav.userAgentData && nav.userAgentData.platform) || (nav && nav.platform) || (nav && nav.userAgent) || "").toLowerCase();
		if (raw.includes("mac") || raw.includes("darwin") || raw.includes("iphone") || raw.includes("ipad")) return "darwin";
		if (raw.includes("win")) return "win32";
		if (raw.includes("linux")) return "linux";
		return config.platform;
	};
	const viewerPlatform = config.viewerPlatform || detectClientPlatform();
	const autorag = {
		version: config.version,
		platform: config.platform,
		viewerPlatform,
		dev: null,
		pathForFile: () => "",
	};
	// A browser session is the client of remote access, so its own status is true
	// and its own address is this page; starting or stopping the host server stays
	// with the desktop that owns it.
	const currentDeviceId = config.deviceId ?? null;
	const mapDevices = (list) => Array.isArray(list) ? list.map((d) => currentDeviceId && d && d.id === currentDeviceId ? Object.assign({}, d, { current: true }) : d) : [];
	const remoteStatus = async () => {
		let hostStatus = null;
		try {
			hostStatus = await call("remote", "status", []);
		} catch {
			hostStatus = null;
		}
		return {
			serving: true,
			origin: location.origin,
			baseOrigin: hostStatus?.baseOrigin ?? location.origin,
			port: Number(location.port || hostStatus?.port || 0),
			sessions: hostStatus?.sessions ?? 1,
			lanOrigins: hostStatus?.lanOrigins ?? [],
			tunnel: hostStatus?.tunnel,
			pairing: hostStatus?.pairing ?? null,
			devices: mapDevices(hostStatus?.devices ?? []),
			...(config.via ? { via: config.via } : {}),
		};
	};
	autorag.remote = {
		status: remoteStatus,
		start: remoteStatus,
		stop: remoteStatus,
		startPairing: () => call("remote", "startPairing", []),
		devices: async () => mapDevices(await call("remote", "devices", [])),
		renameDevice: (id, label) => call("remote", "renameDevice", [id, label]),
		revokeDevice: (id) => call("remote", "revokeDevice", [id]),
		revokeAllDevices: () => call("remote", "revokeAllDevices", []),
		refreshNetwork: async () => {
			await call("remote", "refreshNetwork", []).catch(() => null);
			return remoteStatus();
		},
		// Tunnel control belongs to the desktop that runs cloudflared; a browser sees its status only.
		startTunnel: remoteStatus,
		stopTunnel: remoteStatus,
		loginTunnel: remoteStatus,
		onChange: (listener) => subscribe("remote.onChange", () => { void remoteStatus().then(listener, () => {}); }),
	};
	for (const target of targets) autorag[target] = bridgeFor(target);
	autorag.fs = Object.assign(bridgeFor("fs"), localClipboard);
	// Pasting another machine's files pulls them to this one; the relay's own controls stay with this machine's desktop.
	autorag.remoteRelay = { pullPeerFiles: (refs, destDir, op) => call("remoteRelay", "pullPeerFiles", [refs, destDir, op]) };
	// Value-shaped members the renderer reads without calling (the desktop preload's).
	autorag.onboarding = bridgeFor("onboarding", { pending: false });
	// Analytics belongs to the desktop install; a browser session reports nothing.
	autorag.analytics = { track: () => {} };
	// Appearance and platform reach the stylesheets before the first paint, the
	// way the desktop preload mirrors them.
	document.documentElement.dataset.appearance = config.appearance;
	document.documentElement.dataset.platform = viewerPlatform;
	listeners.set(${JSON.stringify(APPEARANCE_CHANNELS.changed)}, new Set([(value) => {
		if (value === "light" || value === "dark") document.documentElement.dataset.appearance = value;
	}]));
	window.__autoragRemote = { routes, token: config.token, base: base.toString(), url };
	window.autoragIsRemote = true;
	window.autorag = autorag;
	events();
})();
`;
}
