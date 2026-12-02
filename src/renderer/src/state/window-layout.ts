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
