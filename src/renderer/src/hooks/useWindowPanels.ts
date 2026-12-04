import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { fitWindowPanels, type PanelFitInput, type PanelOverlay, type PanelState } from "../state/window-layout";

export interface WindowPanels {
	readonly sidebar: PanelState;
	readonly inspector: PanelState;
	/** The window's width (CSS px), for the layout that depends on it. */
	readonly windowWidth: number;
	/** Show the left sidebar: docked when it fits, else over the content. */
	readonly showSidebar: () => void;
	/** Hide the left sidebar: an overlay just closes, a docked sidebar becomes hidden (the remembered choice). */
	readonly hideSidebar: () => void;
	readonly toggleSidebar: () => void;
	readonly showInspector: () => void;
	readonly hideInspector: () => void;
	readonly toggleInspector: () => void;
	/** `showInspector` or `hideInspector`, for a caller that holds a visibility setter. */
	readonly setInspectorShown: (shown: boolean) => void;
	/** Close whichever sidebar lies over the content (a navigation from it, for one). */
	readonly closeOverlay: () => void;
}

const subscribeResize = (listener: () => void): (() => void) => {
	window.addEventListener("resize", listener);
	return () => window.removeEventListener("resize", listener);
};
const windowWidthNow = (): number => window.innerWidth;

const shown = (state: PanelState): boolean => state === "docked" || state === "overlay";

/**
 * The two sidebars at the window's current width (`fitWindowPanels`). `sidebarVisible` / `inspectorVisible` stay the
 * person's choice; a sidebar the window has no room for folds, and its show button opens it over the content until
 * Escape, a press outside it, or `closeOverlay`. Widening the window docks it again and forgets the overlay.
 *
 * The press-outside check ignores the overlay itself (`[data-window-panel]`) and the show buttons
 * (`[data-action="show-sidebar"]`, `[data-action="show-inspector"]`), which toggle on their own click.
 */
export function useWindowPanels({
	sidebarVisible,
	setSidebarVisible,
	inspectorVisible,
	setInspectorVisible,
	sidebarWidth,
	inspectorWidth,
}: {
	readonly sidebarVisible: boolean;
	readonly setSidebarVisible: (visible: boolean) => void;
	readonly inspectorVisible: boolean;
	readonly setInspectorVisible: (visible: boolean) => void;
	readonly sidebarWidth: number;
	readonly inspectorWidth: number;
}): WindowPanels {
	const windowWidth = useSyncExternalStore(subscribeResize, windowWidthNow, windowWidthNow);
	const [peek, setPeek] = useState<PanelOverlay>(null);
	const input: PanelFitInput = { windowWidth, sidebarVisible, sidebarWidth, inspectorVisible, inspectorWidth, peek };
	const fit = fitWindowPanels(input);
	// The callbacks below are stable; they read the latest input here.
	const inputRef = useRef(input);
	inputRef.current = input;

	// An overlay whose sidebar docked (the window widened) or was hidden is over: forget it, so narrowing again folds.
	const overlayGone = (peek === "sidebar" && fit.sidebar !== "overlay") || (peek === "inspector" && fit.inspector !== "overlay");
	useEffect(() => {
		if (overlayGone) setPeek(null);
	}, [overlayGone]);

	useEffect(() => {
		if (peek === null) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			setPeek(null);
		};
		const onPress = (event: Event): void => {
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (target.closest(`[data-window-panel="${peek}"]`) !== null) return;
			if (target.closest('[data-action="show-sidebar"], [data-action="show-inspector"]') !== null) return;
			// A menu or dialog opened from inside the overlay is drawn outside it; pressing in it keeps the overlay.
			if (target.closest('[role="menu"], [role="dialog"], [role="listbox"]') !== null) return;
			setPeek(null);
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("pointerdown", onPress, true);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("pointerdown", onPress, true);
		};
	}, [peek]);

	const show = useCallback(
		(panel: "sidebar" | "inspector") => {
			const current = inputRef.current;
			const next = fitWindowPanels(panel === "sidebar" ? { ...current, sidebarVisible: true, peek: null } : { ...current, inspectorVisible: true, peek: null });
			if (panel === "sidebar") setSidebarVisible(true);
			else setInspectorVisible(true);
			setPeek(next[panel] === "folded" ? panel : null);
		},
		[setSidebarVisible, setInspectorVisible],
	);
	const hide = useCallback(
		(panel: "sidebar" | "inspector") => {
			const state = fitWindowPanels(inputRef.current)[panel];
			if (state === "overlay" || state === "folded") {
				setPeek(null);
				return;
			}
			if (panel === "sidebar") setSidebarVisible(false);
			else setInspectorVisible(false);
		},
		[setSidebarVisible, setInspectorVisible],
	);

	return useMemo(
		() => ({
			sidebar: fit.sidebar,
			inspector: fit.inspector,
			windowWidth,
			showSidebar: () => show("sidebar"),
			hideSidebar: () => hide("sidebar"),
			toggleSidebar: () => (shown(fitWindowPanels(inputRef.current).sidebar) ? hide("sidebar") : show("sidebar")),
			showInspector: () => show("inspector"),
			hideInspector: () => hide("inspector"),
			toggleInspector: () => (shown(fitWindowPanels(inputRef.current).inspector) ? hide("inspector") : show("inspector")),
			setInspectorShown: (visible: boolean) => (visible ? show("inspector") : hide("inspector")),
			closeOverlay: () => setPeek(null),
		}),
		[fit.sidebar, fit.inspector, windowWidth, show, hide],
	);
}
