/**
 * Moving the window by hand. Electron takes `-webkit-app-region: drag` only from the window's own page, so the toolbar
 * of a remote machine's screen (an iframe filling the window) cannot move it; that frame reports a press on its drag
 * area instead, and the main process moves the window with the pointer until it is let go.
 */
export const WINDOW_DRAG_CHANNELS = {
	start: "windowDrag:start",
	end: "windowDrag:end",
	zoom: "windowDrag:zoom",
} as const;

export interface WindowDragBridge {
	/** The pointer went down on a drag area: the window follows it from here. */
	start(): void;
	/** The pointer was let go. */
	end(): void;
	/** A double click on a drag area: zoom (maximize) or restore, as the title bar does. */
	zoom(): void;
}
