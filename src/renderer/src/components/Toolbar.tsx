import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactElement, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { ActionAnchor } from "../../../shared/actions-contract";
import { formatShortcutChord, resolveEffectiveShortcuts, type ShortcutId } from "../../../shared/shortcuts-contract";
import type { GroupKey } from "../state/grouping";
import type { ViewMode } from "../state/view-mode";
import { DEFAULT_SIDEBAR_MS, toolbarCompact } from "../state/window-layout";
import type { SortDirection, SortKey, SortState } from "../state/sort";
import { anchorOf } from "../lib/anchor";
import { useLingering } from "../hooks/useLingering";
import { useShortcutSettings, useShortcutTitle } from "../hooks/useShortcutSettings";
import { inputPlatform } from "../lib/shortcuts";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	ColumnsViewIcon,
	GroupIcon,
	IconsViewIcon,
	ListRowsIcon,
	PanelLeftIcon,
	InspectorToggleIcon,
	ShareIcon,
	SortIcon,
	PutBackIcon,
	EmptyTrashIcon,
} from "./icons";
import { ToolbarMenu } from "./ToolbarMenu";
import { iconButtonClass } from "./primitives/icon-button";
import { cn } from "../lib/cn";

const VIEW_OPTIONS: readonly { readonly mode: ViewMode; readonly shortcutId: ShortcutId; readonly Icon: typeof IconsViewIcon }[] = [
	{ mode: "icons", shortcutId: "viewIcons", Icon: IconsViewIcon },
	{ mode: "list", shortcutId: "viewList", Icon: ListRowsIcon },
	{ mode: "columns", shortcutId: "viewColumns", Icon: ColumnsViewIcon },
];

const NAV_BUTTON =
	"flex flex-none items-center justify-center size-toolbar-icon p-0 border-0 rounded-6 bg-transparent text-ink-body transition-[background,color] duration-(--dur-color) ease-[ease] enabled:hover:bg-hover-icon enabled:hover:text-ink disabled:text-ink-faint disabled:cursor-default";

/** The toolbar's edges follow a sidebar sliding in or out: the same time and curve as the window grid (`App`). */
const EDGE_MOTION = "duration-(--dur-sidebar) ease-(--ease-sidebar) motion-reduce:transition-none";

/** The right cluster's actions (Share, Put Back, 휴지통 비우기): the view and Sort/Group controls' muted ink, so no action outranks them. */
/** The room the lead takes while the left sidebar is not docked: the traffic lights' gap (macOS) and the show button. */
const LEAD_WITH_LIGHTS = 70 + 32 + 12;
const LEAD_WITHOUT_LIGHTS = 32 + 6;

/** The toolbar's content-box width, as a ResizeObserver reports it; null until measured (or where none exists). */
function useContentWidth(ref: RefObject<HTMLElement | null>): number | null {
	const [width, setWidth] = useState<number | null>(null);
	useLayoutEffect(() => {
		const element = ref.current;
		if (element === null || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver((entries) => {
			const entry = entries.at(-1);
			if (entry !== undefined) setWidth(Math.round(entry.contentRect.width));
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref]);
	return width;
}

const ACTION_BUTTON =
	"flex flex-none items-center justify-center size-toolbar-icon p-0 border-0 rounded-6 bg-transparent text-ink-muted transition-[background,color] duration-(--dur-color) ease-[ease] enabled:hover:bg-hover-icon enabled:hover:text-ink disabled:text-ink-faint disabled:cursor-default";

/**
 * Toolbar (v7 handoff): back/forward, the folder title, the view segmented
 * control, the Sort and Group pop-ups (issue #47), and the top-right cluster —
 * Put Back and 휴지통 비우기 while the folder is the Trash (issue #86) and Share
 * (the OS share sheet for the focused row; hidden where the platform has none).
 * The bar spans only the content column: each sidebar hides from its own head,
 * and while one is hidden the bar's outer end carries the button that shows it
 * again. Instant search lives in the sidebar (`SidebarSearch`), so this bar
 * holds no search field.
 *
 * When the content column gets narrower than the full bar (`toolbarCompact`), the bar turns compact instead of
 * pushing its controls out of the window: the three view buttons become one pop-up, Sort and Group drop their
 * chevrons, and the folder title gives up its room first.
 */
export function Toolbar({
	title,
	canGoBack,
	canGoForward,
	onBack,
	onForward,
	viewMode,
	onViewModeChange,
	sort,
	grouping,
	onApplySort,
	onSetGrouping,
	inspectorHidden,
	onShowInspector,
	shareAvailable,
	canShare,
	onShare,
	trashActive,
	canPutBack,
	onPutBack,
	onEmptyTrash,
	sidebarHidden,
	onShowSidebar,
	fileControls = true,
}: {
	readonly title: string;
	readonly canGoBack: boolean;
	readonly canGoForward: boolean;
	readonly onBack: () => void;
	readonly onForward: () => void;
	readonly viewMode: ViewMode;
	readonly onViewModeChange: (mode: ViewMode) => void;
	/** The active sort the Sort menu stays in sync with (shared with the list column headers). */
	readonly sort: SortState | null;
	/** The active grouping criterion the Group menu shows. */
	readonly grouping: GroupKey;
	readonly onApplySort: (key: SortKey, direction: SortDirection) => void;
	readonly onSetGrouping: (key: GroupKey) => void;
	readonly inspectorHidden: boolean;
	readonly onShowInspector: () => void;
	/** The OS has a share sheet, so the Share item is shown at all. */
	readonly shareAvailable: boolean;
	/** A row is focused, so the shown Share item is enabled. */
	readonly canShare: boolean;
	/** Open the OS share sheet for the focused row, anchored to the button. */
	readonly onShare: (anchor: ActionAnchor) => void;
	/** The folder in view is the Trash, so the Trash controls are shown. */
	readonly trashActive: boolean;
	/** A trashed row is selected, so the shown Put Back is enabled. */
	readonly canPutBack: boolean;
	/** Put the selected rows back where they came from. */
	readonly onPutBack: () => void;
	/** Open the destructive confirm for emptying the Trash. */
	readonly onEmptyTrash: () => void;
	readonly sidebarHidden: boolean;
	readonly onShowSidebar: () => void;
	/** False on a tab that lists no files (자동화, AI 에이전트): the view, sort and group controls are not shown. */
	readonly fileControls?: boolean;
}): ReactElement {
	const { t } = useTranslation();
	const showSidebarTitle = useShortcutTitle("toggleSidebar", t("toolbar.showSidebar"));
	const showInspectorTitle = useShortcutTitle("toggleInspector", t("toolbar.showInspector"));
	const shortcutSettings = useShortcutSettings();
	const effectiveShortcuts = resolveEffectiveShortcuts(shortcutSettings);
	const platform = inputPlatform();
	const viewLabel = (mode: ViewMode): string => {
		switch (mode) {
			case "icons": return t("toolbar.viewIcons");
			case "list": return t("toolbar.viewList");
			case "columns": return t("toolbar.viewColumns");
		}
	};
	const [menu, setMenu] = useState<{
		readonly kind: "sort" | "group" | "view";
		readonly x: number;
		readonly y: number;
		readonly trigger: HTMLButtonElement;
	} | null>(null);

	const openMenu = (kind: "sort" | "group" | "view", event: MouseEvent<HTMLButtonElement>): void => {
		// Read the button now: React runs this updater after the handler returns (for every
		// open but the first), when the event's `currentTarget` has already been cleared.
		const trigger = event.currentTarget;
		const rect = trigger.getBoundingClientRect();
		setMenu((current) => (current?.kind === kind ? null : { kind, x: rect.left, y: rect.bottom, trigger }));
	};
	// macOS keeps room for the traffic lights before the icons; Windows has none, so they start at the left edge.
	const trafficLights = inputPlatform() !== "win32";
	// A show button stays drawn (inert) while its sidebar slides back over it, and is gone once the slide is over.
	const showSidebarDrawn = useLingering(sidebarHidden, "--dur-sidebar", DEFAULT_SIDEBAR_MS);
	const showInspectorDrawn = useLingering(inspectorHidden, "--dur-sidebar", DEFAULT_SIDEBAR_MS);
	const barRef = useRef<HTMLDivElement>(null);
	const contentWidth = useContentWidth(barRef);
	const compact = contentWidth !== null && toolbarCompact(contentWidth, sidebarHidden ? (trafficLights ? LEAD_WITH_LIGHTS : LEAD_WITHOUT_LIGHTS) : 0);
	const CurrentViewIcon = (VIEW_OPTIONS.find((option) => option.mode === viewMode) ?? VIEW_OPTIONS[1]!).Icon;
	return (
		<div ref={barRef} data-compact={compact ? "" : undefined} className={`toolbar flex flex-none items-center gap-6 h-toolbar ${sidebarHidden && !trafficLights ? "pl-10" : "pl-12"} ${inspectorHidden ? "pr-[calc(12px+var(--window-controls-gutter))]" : "pr-12"} ${EDGE_MOTION} transition-[padding] bg-linear-to-b from-window to-subtle-alt [-webkit-app-region:drag]`}>
			{/* The room a hidden left sidebar leaves the toolbar: the traffic lights' (macOS) and the show button's. It opens
			 * and closes over the time the window grid slides the sidebar's column, so the controls after it move straight
			 * from one resting place to the other. The negative margin takes back the toolbar's gap, so an empty lead adds
			 * nothing; the button's own trailing gap is the lead's padding. */}
			<div
				className={cn(
					"toolbar-lead flex flex-none self-stretch items-center justify-end overflow-hidden -mr-6 transition-[width]",
					EDGE_MOTION,
					!sidebarHidden ? "w-0" : trafficLights ? "w-[calc(70px+var(--size-toolbar-icon)+12px)]" : "w-[calc(var(--size-toolbar-icon)+6px)]",
				)}
				inert={!sidebarHidden}
				aria-hidden={!sidebarHidden}
			>
				{showSidebarDrawn ? (
					<button
						type="button"
						className={`${NAV_BUTTON} mr-6 [-webkit-app-region:no-drag]`}
						data-action="show-sidebar"
						title={showSidebarTitle}
						aria-label={t("toolbar.showSidebar")}
						onClick={onShowSidebar}
					>
						<PanelLeftIcon size={18} />
					</button>
				) : null}
			</div>
			<button
				type="button"
				className={`${NAV_BUTTON} [-webkit-app-region:no-drag]`}
				title={t("toolbar.backKey", { shortcut: formatShortcutChord(effectiveShortcuts.goBack, platform) })}
				aria-label={t("toolbar.back")}
				disabled={!canGoBack}
				onClick={onBack}
			>
				<ChevronLeftIcon size={18} />
			</button>
			<button
				type="button"
				className={`${NAV_BUTTON} [-webkit-app-region:no-drag]`}
				title={t("toolbar.forwardKey", { shortcut: formatShortcutChord(effectiveShortcuts.goForward, platform) })}
				aria-label={t("toolbar.forward")}
				disabled={!canGoForward}
				onClick={onForward}
			>
				<ChevronRightIcon size={18} />
			</button>
			<strong className="toolbar-title ml-7 min-w-0 overflow-hidden whitespace-nowrap text-ellipsis text-[14px] font-medium leading-[19px] text-ink">
				{title}
			</strong>
			<span className="toolbar-spacer flex-1" />
			{fileControls ? (
				<>
					{compact ? (
						<ToolbarControl
							label={t("toolbar.view")}
							action="view-menu"
							active={false}
							open={menu?.kind === "view"}
							icon={<CurrentViewIcon size={16} />}
							compact
							chevron
							onClick={(event) => openMenu("view", event)}
						/>
					) : <div className="seg flex flex-none items-center p-2 rounded-9 bg-subtle-alt [-webkit-app-region:no-drag]" role="group" aria-label={t("toolbar.view")}>
						{VIEW_OPTIONS.map(({ mode, shortcutId, Icon }) => (
							<button
								key={mode}
								type="button"
								className={[
									`seg__button${mode === viewMode ? " seg__button--active" : ""}`,
									"flex items-center justify-center size-toolbar-icon p-0 border-0 rounded-7 transition-[background,color] duration-(--dur-color) ease-[ease]",
									mode === viewMode ? "bg-sel-mute text-ink" : "bg-transparent text-ink-muted hover:text-ink",
								].join(" ")}
								title={t("toolbar.viewAs", { label: viewLabel(mode), shortcut: formatShortcutChord(effectiveShortcuts[shortcutId], platform) })}
								aria-label={viewLabel(mode)}
								aria-pressed={mode === viewMode}
								onClick={() => onViewModeChange(mode)}
							>
								<Icon size={18} />
							</button>
						))}
					</div>}
					<ToolbarControl
						label={t("toolbar.sort")}
						active={sort !== null}
						open={menu?.kind === "sort"}
						icon={<SortIcon size={14} />}
						compact={compact}
						onClick={(event) => openMenu("sort", event)}
					/>
					<ToolbarControl
						label={t("toolbar.group")}
						active={grouping !== "none"}
						open={menu?.kind === "group"}
						icon={<GroupIcon size={14} />}
						compact={compact}
						onClick={(event) => openMenu("group", event)}
					/>
				</>
			) : null}
			<div className="tgroup flex flex-none items-center gap-2 [-webkit-app-region:no-drag]">
				{trashActive ? (
					<>
						<button
							type="button"
							className={ACTION_BUTTON}
							title={t("toolbar.putBack")}
							aria-label={t("toolbar.putBack")}
							disabled={!canPutBack}
							onClick={onPutBack}
						>
							<PutBackIcon size={16} />
						</button>
						<button
							type="button"
							className={ACTION_BUTTON}
							title={t("toolbar.emptyTrash")}
							aria-label={t("toolbar.emptyTrash")}
							onClick={onEmptyTrash}
						>
							<EmptyTrashIcon size={16} />
						</button>
					</>
				) : null}
				{shareAvailable ? (
					<button
						type="button"
						className={ACTION_BUTTON}
						title={t("toolbar.share")}
						aria-label={t("toolbar.share")}
						disabled={!canShare}
						onClick={(event) => onShare(anchorOf(event.currentTarget))}
					>
						<ShareIcon size={16} />
					</button>
				) : null}
			</div>
			{/* The show button's room at the toolbar's end, the mirror of the lead. */}
			<div
				className={cn(
					"toolbar-trail flex flex-none self-stretch items-center justify-start overflow-hidden -ml-6 transition-[width]",
					EDGE_MOTION,
					inspectorHidden ? "w-[calc(var(--size-toolbar-icon)+6px)]" : "w-0",
				)}
				inert={!inspectorHidden}
				aria-hidden={!inspectorHidden}
			>
				{showInspectorDrawn ? (
					<button
						type="button"
						className={cn(iconButtonClass({ size: "size-toolbar-icon", tone: "text-ink-muted" }), "group ml-6 [-webkit-app-region:no-drag]")}
						data-action="show-inspector"
						title={showInspectorTitle}
						aria-label={t("toolbar.showInspector")}
						onClick={onShowInspector}
					>
						<InspectorToggleIcon open={false} />
					</button>
				) : null}
			</div>
			{menu === null || !fileControls ? null : (
				<ToolbarMenu
					kind={menu.kind}
					trigger={menu.trigger}
					anchor={{ x: menu.x, y: menu.y }}
					sort={sort}
					grouping={grouping}
					viewMode={viewMode}
					viewOptions={VIEW_OPTIONS.map(({ mode, Icon }) => ({ mode, label: viewLabel(mode), Icon }))}
					onSort={onApplySort}
					onGroup={onSetGrouping}
					onView={onViewModeChange}
					onClose={() => setMenu(null)}
				/>
			)}
		</div>
	);
}

/**
 * A toolbar pop-up button (issue #47): the control glyph plus a small chevron
 * that opens the Sort/Group menu. The active state mirrors macOS Finder — the
 * control stays highlighted while a sort or grouping is applied. A compact
 * toolbar draws it without the leading gap and (except the view pop-up) the chevron.
 */
function ToolbarControl({
	label,
	action,
	active,
	open,
	icon,
	compact = false,
	chevron = !compact,
	onClick,
}: {
	readonly label: string;
	readonly action?: string;
	readonly active: boolean;
	readonly open: boolean;
	readonly icon: ReactElement;
	readonly compact?: boolean;
	readonly chevron?: boolean;
	readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
	return (
		<button
			type="button"
			data-action={action}
			className={[
				compact ? "toolbar__control ml-2" : "toolbar__control ml-14",
				"flex flex-none items-center gap-4 h-[25px] px-6 border-0 rounded-7 transition-[background,color] duration-(--dur-color) ease-[ease] [-webkit-app-region:no-drag]",
				active || open ? "bg-sel-mute text-ink" : "bg-transparent text-ink-muted hover:bg-hover-icon hover:text-ink",
			].join(" ")}
			title={label}
			aria-label={label}
			aria-haspopup="menu"
			aria-expanded={open}
			onClick={onClick}
		>
			{icon}
			{chevron ? <ChevronRightIcon size={10} className="rotate-90" /> : null}
		</button>
	);
}
