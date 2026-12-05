/**
 * Platform-aware keyboard-shortcut labels.
 *
 * The bindings accept Command on macOS and Control elsewhere (`state/keymap.ts`
 * resolves `meta || ctrl`), so hints and `title` attributes must follow the same
 * rule: `⌘F` on macOS, `Ctrl+F` on Windows/Linux. The host platform comes from
 * the preload bridge (`window.autorag.platform`); tests and fixtures render with
 * the macOS default.
 */

/** The host `process.platform` from the preload bridge; macOS when it is absent. */
export function hostPlatform(): string {
	const host: unknown = globalThis;
	if (typeof host !== "object" || host === null || !("autorag" in host)) return "darwin";
	const bridge = host.autorag;
	if (typeof bridge !== "object" || bridge === null || !("platform" in bridge)) return "darwin";
	const platform = bridge.platform;
	return typeof platform === "string" && platform.length > 0 ? platform : "darwin";
}

/**
 * The OS of the keyboard the person is actually typing on.
 * Local sessions return `hostPlatform()`. Remote sessions return `window.autorag.viewerPlatform`
 * so a Mac controlling a Windows host still uses ⌘C/⌘V/⌘F instead of Ctrl.
 */
export function inputPlatform(): string {
	const host: unknown = globalThis;
	if (typeof host === "object" && host !== null && "autorag" in host) {
		const bridge = host.autorag;
		if (typeof bridge === "object" && bridge !== null && "viewerPlatform" in bridge) {
			const viewer = bridge.viewerPlatform;
			if (typeof viewer === "string" && viewer.length > 0) return viewer;
		}
		// A remote page served by a host that predates `viewerPlatform` still runs on the viewer's own keyboard.
		if ("autoragIsRemote" in host && host.autoragIsRemote === true) {
			const detected = navigatorPlatform();
			if (detected !== null) return detected;
		}
	}
	return hostPlatform();
}

function navigatorPlatform(): string | null {
	if (typeof navigator === "undefined") return null;
	const agentData: unknown = Reflect.get(navigator, "userAgentData");
	const hinted = typeof agentData === "object" && agentData !== null ? Reflect.get(agentData, "platform") : undefined;
	const raw = `${typeof hinted === "string" ? hinted : ""} ${navigator.platform} ${navigator.userAgent}`.toLowerCase();
	if (raw.includes("mac") || raw.includes("iphone") || raw.includes("ipad")) return "darwin";
	if (raw.includes("win")) return "win32";
	if (raw.includes("linux")) return "linux";
	return null;
}

export interface ShortcutSpec {
	/** The key, spelled for display (`F`, `,`, `1`, `Enter`, …). */
	readonly key: string;
	readonly shift?: boolean;
	readonly alt?: boolean;
	/** Include the primary modifier (⌘ / Ctrl). Default true; false for Alt-only chords. */
	readonly primary?: boolean;
}

/**
 * A shortcut hint: `⌘⇧H` on macOS, `Ctrl+Shift+H` elsewhere. Alt-only chords
 * omit the primary modifier on both platforms (`⌥Enter` / `Alt+Enter`).
 */
export function formatShortcut(spec: ShortcutSpec, platform: string = inputPlatform()): string {
	const primary = spec.primary !== false;
	if (platform === "darwin") {
		return `${primary ? "⌘" : ""}${spec.alt === true ? "⌥" : ""}${spec.shift === true ? "⇧" : ""}${spec.key}`;
	}
	return [
		primary ? "Ctrl" : null,
		spec.alt === true ? "Alt" : null,
		spec.shift === true ? "Shift" : null,
		spec.key,
	]
		.filter((part): part is string => part !== null)
		.join("+");
}

/** The delete key's label: `⌫` on macOS, `Del` elsewhere. */
export function deleteKeyLabel(platform: string = inputPlatform()): string {
	return platform === "darwin" ? "⌫" : "Del";
}

/** The open key's label: `↩` on macOS, `Enter` elsewhere. */
export function enterKeyLabel(platform: string = inputPlatform()): string {
	return platform === "darwin" ? "↩" : "Enter";
}
