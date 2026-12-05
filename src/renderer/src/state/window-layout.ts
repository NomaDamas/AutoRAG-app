/**
 * The window grid's columns: left sidebar, content, right sidebar. A hidden sidebar is a column of zero width;
 * `App` slides it there when `windowColumnsSlide` says so.
 * While Settings is open its own sidebar fills the left column, so that column stays even when the
 * Finder sidebar is hidden (the Finder sidebar's visibility is remembered for when Settings closes).
 */
export function windowColumns({ sidebarVisible, sidebarWidth, inspectorVisible, inspectorWidth, settingsOpen }: WindowColumnsInput): string {
	return `${sidebarVisible || settingsOpen ? sidebarWidth : 0}px minmax(0,1fr) ${inspectorVisible ? inspectorWidth : 0}px`;
}

/** Fallback for `--dur-sidebar` where the token cannot be read (no stylesheet, as in a unit test). */
export const DEFAULT_SIDEBAR_MS = 250;

export interface WindowColumnsInput {
	readonly sidebarVisible: boolean;
	readonly sidebarWidth: number;
	readonly inspectorVisible: boolean;
	readonly inspectorWidth: number;
	readonly settingsOpen: boolean;
}

/** Whether two inputs give the same columns for the same reason. */
export function sameWindowColumns(a: WindowColumnsInput, b: WindowColumnsInput): boolean {
	return (
		a.sidebarVisible === b.sidebarVisible &&
		a.inspectorVisible === b.inspectorVisible &&
		a.settingsOpen === b.settingsOpen &&
		a.sidebarWidth === b.sidebarWidth &&
		a.inspectorWidth === b.inspectorWidth
	);
}

/**
 * Whether the columns slide from `previous` to `next`, or change at once.
 *
 * Only showing or hiding a sidebar slides. A sidebar dragged wider must follow the pointer, and Settings opening
 * or closing swaps the whole window, so a change of either kind is drawn at once, also when a sidebar is toggled
 * in the same update.
 */
export function windowColumnsSlide(previous: WindowColumnsInput, next: WindowColumnsInput): boolean {
	const toggled = previous.sidebarVisible !== next.sidebarVisible || previous.inspectorVisible !== next.inspectorVisible;
	const other =
		previous.settingsOpen !== next.settingsOpen || previous.sidebarWidth !== next.sidebarWidth || previous.inspectorWidth !== next.inspectorWidth;
	return toggled && !other;
}

/**
 * The narrowest the content column (toolbar, tabs, the folder or chat) gets beside a docked sidebar. A sidebar that
 * would leave it narrower folds instead (`fitWindowPanels`): the window keeps its layout and only loses the room
 * of the sidebar, the way Finder and Mail do.
 */
export const CONTENT_MIN_WIDTH = 440;

/**
 * Where a sidebar is: `docked` takes its column, `overlay` lies over the content (a folded sidebar opened from its
 * show button), `folded` is out of sight because the window is too narrow for it, and `hidden` is the person's own
 * choice. Only `hidden` changes the remembered choice; a folded sidebar docks again as soon as the window is wide
 * enough.
 */
export type PanelState = "docked" | "overlay" | "folded" | "hidden";

/** The folded sidebar opened over the content, if any: one at a time. */
export type PanelOverlay = "sidebar" | "inspector" | null;

export interface PanelFitInput {
	readonly windowWidth: number;
	readonly sidebarVisible: boolean;
	readonly sidebarWidth: number;
	readonly inspectorVisible: boolean;
	readonly inspectorWidth: number;
	readonly peek: PanelOverlay;
}

/**
 * Which sidebars fit beside the content at this window width. The left sidebar wins the room: the right one folds
 * first, and folds whenever the left one alone already leaves the content at its minimum.
 */
export function fitWindowPanels({ windowWidth, sidebarVisible, sidebarWidth, inspectorVisible, inspectorWidth, peek }: PanelFitInput): {
	readonly sidebar: PanelState;
	readonly inspector: PanelState;
} {
	const sidebarFits = windowWidth - sidebarWidth >= CONTENT_MIN_WIDTH;
	const sidebar: PanelState = !sidebarVisible ? "hidden" : sidebarFits ? "docked" : peek === "sidebar" ? "overlay" : "folded";
	const leftRoom = sidebar === "docked" ? sidebarWidth : 0;
	const inspectorFits = windowWidth - leftRoom - inspectorWidth >= CONTENT_MIN_WIDTH;
	const inspector: PanelState = !inspectorVisible ? "hidden" : inspectorFits ? "docked" : peek === "inspector" ? "overlay" : "folded";
	return { sidebar, inspector };
}

/**
 * The content width (px, padding excluded) the full toolbar needs: back and forward, a readable folder title, the
 * three-button view control, Sort and Group with their chevrons, Share and the show-inspector button. Below it the
 * toolbar turns compact (`toolbarCompact`).
 */
export const TOOLBAR_FULL_WIDTH = 560;

/**
 * Whether the toolbar drops to its compact form: the view control becomes one pop-up and Sort and Group lose their
 * chevrons. `leading` is the room taken at the start by the show-sidebar button (and the traffic lights' gap on
 * macOS) while the left sidebar is not docked.
 */
export function toolbarCompact(contentWidth: number, leading: number): boolean {
	return contentWidth < TOOLBAR_FULL_WIDTH + leading;
}
