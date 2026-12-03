import type { BrowserWindowConstructorOptions, TitleBarOverlayOptions } from "electron";
import type { AppAppearance } from "../shared/settings-contract";

/**
 * The Finder window draws its own toolbar, so the native title strip is removed on every OS:
 *  - macOS keeps `hiddenInset`: the traffic lights float over the sidebar header / toolbar, moved down onto the
 *    centre line of that bar's icons (`TRAFFIC_LIGHTS`).
 *  - Windows and Linux use `hidden` plus a window-controls overlay: only minimize / maximize / close remain, drawn
 *    over the top-right corner of the page, with no title text. The in-window `File Edit View Window` menu bar
 *    goes too (`hasInWindowMenuBar`): nothing in this app is reachable only through it.
 */

/** What the page's own top bar is: the overlay's height must match it so the buttons sit centered in the bar. */
export type WindowPhase = "finder";

/** `--size-toolbar` (tokens.css). */
const TOP_BAR_HEIGHT: Readonly<Record<WindowPhase, number>> = { finder: 52 };

const SYMBOL_COLOR: Readonly<Record<AppAppearance, string>> = {
	light: "#1D1D1F",
	dark: "#F5F5F7",
};

/**
 * Where the macOS traffic lights sit in the window, so they share a centre line with the icons of the 52px bar
 * they float over (the sidebar head's hide button, the toolbar's Back). `hiddenInset` alone puts them where a
 * standard title bar would have them, 8pt higher than those icons. `y` is the lights' top edge: 7pt (half a
 * light, measured on macOS 27) above the bar's centre at 26pt. `x` is where `hiddenInset` puts them.
 */
const TRAFFIC_LIGHTS = { x: 12, y: 19 } as const;

/** Transparent: the page's own bar shows behind the three buttons; only their symbols are tinted. */
export function windowControlsOverlay(appearance: AppAppearance, phase: WindowPhase): TitleBarOverlayOptions {
	return { color: "#00000000", symbolColor: SYMBOL_COLOR[appearance], height: TOP_BAR_HEIGHT[phase] };
}

/** Title-bar related `BrowserWindow` options for the host OS. */
export function mainWindowChrome(
	platform: NodeJS.Platform,
	appearance: AppAppearance,
	phase: WindowPhase,
): Pick<BrowserWindowConstructorOptions, "titleBarStyle" | "titleBarOverlay" | "trafficLightPosition"> {
	if (platform === "darwin") return { titleBarStyle: "hiddenInset", trafficLightPosition: TRAFFIC_LIGHTS };
	return { titleBarStyle: "hidden", titleBarOverlay: windowControlsOverlay(appearance, phase) };
}

/** Whether the window draws its own controls and menu bar (Windows and Linux); macOS has the global menu bar. */
export function hasInWindowMenuBar(platform: NodeJS.Platform): boolean {
	return platform !== "darwin";
}
