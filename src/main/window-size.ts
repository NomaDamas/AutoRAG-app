import type { WindowPhase } from "./window-chrome";

export interface WindowWorkArea {
	readonly width: number;
	readonly height: number;
}

export interface AppWindowSize {
	readonly width: number;
	readonly height: number;
	readonly minWidth: number;
	readonly minHeight: number;
	readonly center?: true;
}

/**
 * The Finder opens at a size that leaves the desktop around it on a 13-inch laptop, and shrinks like Finder does:
 * down to 640×420, where the renderer folds the sidebars and compacts the toolbar (`state/window-layout.ts`) so the
 * content keeps its own minimum width.
 */
const WINDOW_SIZES: Readonly<Record<WindowPhase, AppWindowSize>> = {
	finder: { width: 1200, height: 780, minWidth: 640, minHeight: 420 },
};

/** Keep both the default and minimum window inside the display work area. */
export function appWindowSize(workArea: WindowWorkArea, phase: WindowPhase): AppWindowSize {
	const preferred = WINDOW_SIZES[phase];
	return {
		...preferred,
		width: Math.min(preferred.width, workArea.width),
		height: Math.min(preferred.height, workArea.height),
		minWidth: Math.min(preferred.minWidth, workArea.width),
		minHeight: Math.min(preferred.minHeight, workArea.height),
	};
}
