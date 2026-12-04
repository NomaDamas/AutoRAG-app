import type { ReactElement, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLingering } from "../hooks/useLingering";
import { useShortcutTitle } from "../hooks/useShortcutSettings";
import { cn } from "../lib/cn";
import { DEFAULT_SIDEBAR_MS, type PanelState } from "../state/window-layout";
import { InspectorToggleIcon } from "./icons";
import { iconButtonClass } from "./primitives/icon-button";

/**
 * The right sidebar: a full-height column beside the toolbar, mirroring the left
 * sidebar. Its head is a drag region as tall as the toolbar, on the window's own
 * white, with the Dazzi mark as the hide button flush left (Figma 328:3991); on
 * Windows and Linux the window's own buttons sit at its right end. The toolbar's
 * last button, the same mark, brings the column back. The column keeps its width while the window grid
 * slides it to zero, so the content never reflows mid-animation.
 *
 * `children` (the Inspector) mount only while the column is shown, or is still
 * sliding shut: a hidden inspector loads no file details.
 *
 * In a window too narrow for it the column folds (`state` "folded"), and its show button opens it over the content
 * at its own width ("overlay"), with a shadow over what it covers; `useWindowPanels` closes it again.
 */
export function InspectorColumn({
	visible,
	state = visible ? "docked" : "hidden",
	width,
	onHide,
	surface = "subtle",
	children,
}: {
	readonly visible: boolean;
	/** Where the column is (`fitWindowPanels`); "overlay" draws it over the content instead of in its grid column. */
	readonly state?: PanelState;
	readonly width: number;
	readonly onHide: () => void;
	/** "window" when the column hosts a chat on the window's own background, so the head above it is the same colour. */
	readonly surface?: "subtle" | "window";
	readonly children: ReactNode;
}): ReactElement {
	const { t } = useTranslation();
	const hideTitle = useShortcutTitle("toggleInspector", t("toolbar.hideInspector"));
	// The body stays drawn while the column slides shut, so it is not an empty column that leaves.
	const drawn = useLingering(visible, "--dur-sidebar", DEFAULT_SIDEBAR_MS);
	return (
		// `overflow-clip`, not `hidden`: a column that is still sliding open must not scroll sideways to show what gets focus inside it.
		<div
			className={cn(
				"min-w-0 min-h-0 overflow-clip",
				state === "overlay" && "absolute inset-y-0 right-0 z-40 shadow-[0_12px_40px_rgba(20,20,40,0.22)] animate-[dropIn_var(--dur-menu)_var(--ease-out)]",
			)}
			// The third column of the window grid, named so a left sidebar lying over the content (out of the flow) does not move it.
			style={state === "overlay" ? { width, gridColumn: 3, gridRow: 1 } : { gridColumn: 3, gridRow: 1 }}
			data-window-panel="inspector"
			data-panel-state={state}
			inert={!visible}
			aria-hidden={!visible}
		>
			<div className={cn("inspector-column flex h-full flex-col border-l border-border", surface === "window" ? "bg-window" : "bg-subtle")} style={{ width }}>
				<div className="inspector-head flex flex-none items-center gap-8 h-toolbar bg-window px-12 [-webkit-app-region:drag]">
					<button
						type="button"
						className={cn(iconButtonClass({ size: "size-toolbar-icon", tone: "text-ink-muted" }), "[-webkit-app-region:no-drag]")}
						title={hideTitle}
						aria-label={t("toolbar.hideInspector")}
						onClick={onHide}
					>
						<InspectorToggleIcon open />
					</button>
				</div>
				{drawn ? children : null}
			</div>
		</div>
	);
}
