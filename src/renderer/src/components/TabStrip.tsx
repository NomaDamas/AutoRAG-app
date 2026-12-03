import { type ComponentPropsWithoutRef, type DragEvent, type MouseEvent, type ReactElement, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../lib/cn";
import { useFormattedShortcut } from "../hooks/useShortcutSettings";
import { parseDuration } from "../state/disclosure-motion";
import { closeHeadStart, DEFAULT_TAB_MS, liveSegments, mergeStrip, type StripSegment, withoutClosed } from "../state/tab-strip-motion";
import { ChatNewIcon, SparklesIcon, TabCloseIcon, TabPlusIcon } from "./icons";
import { StatusDot } from "./primitives/StatusDot";

export interface TabView {
	readonly id: number;
	readonly title: string;
	readonly active: boolean;
	readonly flash: boolean;
	/** The tab shows the AI Search chat: a drop on it attaches instead of moving files. */
	readonly aiSearch: boolean;
	/** The tab shows the 자동화 list: it leads with the bolt, as the AI Search tab leads with its sparkles. */
	readonly automations?: boolean;
	/** The tab hosts the in-app Document Editor for a file. */
	readonly documentEditor?: boolean;
}

const TAB_GRADIENT = "bg-[linear-gradient(var(--tab-grad-from),var(--tab-grad-to))]";
const TAB_GRADIENT_HOVER = "hover:bg-[linear-gradient(var(--tab-grad-hover-from),var(--tab-grad-hover-to))]";

/** The layout every segment shares: a closing tab starts from exactly the box it had as a tab. */
const SEGMENT_BOX = "relative flex flex-1 min-w-0 items-center justify-center px-24 text-meta font-normal leading-[18px] select-none";

/** How long after the close motion should have ended the strip stops waiting for its `animationend`. */
const CLOSE_GRACE_MS = 100;

/** `prefers-reduced-motion: reduce` is read when a tab closes, so the OS setting applies live. */
function reducedMotion(): boolean {
	return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * One tab's segment of the strip. A tab created after the strip's first paint grows in once (`tabOpen`);
 * that choice is fixed at mount, so a re-render cannot cut the motion short or start it again.
 *
 * `closing` turns the same element into the picture of a tab that has left (`tabClose`): it shrinks away and
 * then reports `onClosed`, by `animationend` or, where that never comes (a strip that is not displayed), by a
 * timer read from `--dur-tab`. A tab closed while it is still opening turns around where it is (`closeHeadStart`).
 */
function TabSegment({
	segmentId,
	enter,
	closing = false,
	onClosed,
	className,
	...rest
}: ComponentPropsWithoutRef<"div"> & {
	readonly segmentId: number;
	readonly enter: boolean;
	readonly closing?: boolean;
	readonly onClosed?: (id: number) => void;
}): ReactElement {
	const [entering] = useState(enter);
	const elementRef = useRef<HTMLDivElement>(null);
	const openedAtRef = useRef<number | null>(null);
	useLayoutEffect(() => {
		if (entering) openedAtRef.current = performance.now();
	}, [entering]);
	useLayoutEffect(() => {
		const element = elementRef.current;
		if (!closing || element === null) return;
		const duration = parseDuration(getComputedStyle(element).getPropertyValue("--dur-tab")) ?? DEFAULT_TAB_MS;
		const skipped = closeHeadStart(openedAtRef.current === null ? null : performance.now() - openedAtRef.current, duration);
		if (skipped > 0) element.style.animationDelay = `${-skipped}ms`;
		const timer = window.setTimeout(() => onClosed?.(segmentId), duration - skipped + CLOSE_GRACE_MS);
		return () => {
			window.clearTimeout(timer);
			element.style.animationDelay = "";
		};
	}, [closing, onClosed, segmentId]);
	const motion = closing ? " animate-tab-close" : entering ? " animate-tab-open" : "";
	return (
		<div
			{...rest}
			ref={elementRef}
			className={`${className ?? ""}${motion}`}
			onAnimationEnd={(event) => {
				if (closing && event.target === event.currentTarget) onClosed?.(segmentId);
			}}
		/>
	);
}

/**
 * Tab strip (v7 handoff, proto:.tabs/.tab): a 25px #D4D4D8 bar of equal-width
 * Safari-style segments with hairline dividers; the active tab is #ECECEE and
 * the close button fades in on hover. A flash dot marks the reveal target.
 *
 * Every tab is draggable: the workspace drop layer decides whether it lands in
 * another strip, merges into a pane, or splits one (state/workspace.ts).
 *
 * A tab that joins a strip already on screen (a new tab, one dropped in from
 * another pane) grows in from zero width while the others make room, as in
 * Finder; the tabs a strip starts with are simply there. A tab that leaves
 * (closed, or dragged to another pane) shrinks away the same way: the strip
 * keeps drawing it as a closing segment (`state/tab-strip-motion.ts`), which
 * is no tab any more: it has no `.tab` class or `data-tab-id` for the drop
 * layer to find and nothing to click, focus or read aloud. Reduced motion
 * keeps no closing segment, so the tab is gone at once.
 */
export function TabStrip({
	tabs,
	canClose,
	onSelect,
	onClose,
	onNewTab,
	dropTabId,
	onTabDragOver,
	onTabDragLeave,
	onTabDrop,
	focusMark = false,
	draggingTabId = null,
	onTabDragStart,
	onTabDragEnd,
}: {
	readonly tabs: readonly TabView[];
	readonly canClose: boolean;
	readonly onSelect: (id: number) => void;
	readonly onClose: (id: number) => void;
	readonly onNewTab: () => void;
	/** The tab under an in-app row drag, highlighted as the drop target. */
	readonly dropTabId: number | null;
	readonly onTabDragOver: (id: number, event: DragEvent<HTMLDivElement>) => void;
	readonly onTabDragLeave: (id: number) => void;
	readonly onTabDrop: (id: number, event: DragEvent<HTMLDivElement>) => void;
	/** Split panes: this strip's pane has focus, so its active tab carries the accent bar. */
	readonly focusMark?: boolean;
	/** The tab being dragged to another place: it dims until dropped. */
	readonly draggingTabId?: number | null;
	readonly onTabDragStart?: (id: number, event: DragEvent<HTMLDivElement>) => void;
	readonly onTabDragEnd?: () => void;
}): ReactElement {
	const closeTabShortcut = useFormattedShortcut("closeTab");
	const newTabShortcut = useFormattedShortcut("newTab");
	const { t } = useTranslation();
	const mountedRef = useRef(false);
	useEffect(() => {
		mountedRef.current = true;
	}, []);
	// The closing segments are derived in the render that drops the tab, so the tab never blinks out and back.
	const [strip, setStrip] = useState<{ readonly tabs: readonly TabView[]; readonly segments: readonly StripSegment<TabView>[] }>(() => ({
		tabs,
		segments: liveSegments(tabs),
	}));
	let segments = strip.segments;
	if (strip.tabs !== tabs) {
		segments = reducedMotion() ? liveSegments(tabs) : mergeStrip(strip.segments, tabs);
		setStrip({ tabs, segments });
	}
	const dropClosed = useCallback((id: number): void => {
		setStrip((current) => ({ tabs: current.tabs, segments: withoutClosed(current.segments, id) }));
	}, []);
	const firstTabId = tabs[0]?.id;
	return (
		<div className="tabs flex h-24 flex-none items-stretch overflow-hidden border-y border-divider bg-tabstrip [-webkit-app-region:drag]">
			{segments.map(({ tab, closing }, index) =>
				closing ? (
					<TabSegment
						key={tab.id}
						segmentId={tab.id}
						enter={mountedRef.current}
						closing
						onClosed={dropClosed}
						inert
						aria-hidden="true"
						data-tab-closing=""
						className={cn(SEGMENT_BOX, "pointer-events-none text-tab-text", TAB_GRADIENT, index > 0 ? "border-l border-tabstrip-line" : "")}
					>
						<span className="flex min-w-0 flex-[0_1_auto] items-center gap-4 overflow-hidden whitespace-nowrap">
							{tab.aiSearch || tab.automations === true ? <SparklesIcon size={11} className="flex-none text-accent" /> : tab.documentEditor ? <ChatNewIcon size={11} className="flex-none text-accent" /> : null}
							<span className="min-w-0 truncate">{tab.title}</span>
						</span>
					</TabSegment>
				) : (
					<TabSegment
						key={tab.id}
						segmentId={tab.id}
						enter={mountedRef.current}
						data-tab-id={tab.id}
						data-ai-search={tab.aiSearch ? "true" : undefined}
						data-document-editor-tab={tab.documentEditor ? "true" : undefined}
						draggable={onTabDragStart !== undefined}
						className={[
							`tab group/tab${tab.active ? " tab--active" : ""}`,
							`${SEGMENT_BOX} cursor-pointer [-webkit-app-region:no-drag]`,
							tab.id !== firstTabId ? "border-l border-tabstrip-line" : "",
							tab.active ? "bg-tab-active text-ink" : cn(TAB_GRADIENT, TAB_GRADIENT_HOVER, "text-tab-text"),
							dropTabId === tab.id ? "shadow-[inset_0_0_0_1.5px_var(--accent)]" : "",
							focusMark && tab.active ? "tab--focused shadow-[inset_0_-2px_0_var(--accent)]" : "",
							draggingTabId === tab.id ? "opacity-40" : "",
						].join(" ")}
						onClick={() => onSelect(tab.id)}
						onDragStart={(event) => onTabDragStart?.(tab.id, event)}
						onDragEnd={() => onTabDragEnd?.()}
						onDragOver={(event) => onTabDragOver(tab.id, event)}
						onDragLeave={(event) => {
							if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
							onTabDragLeave(tab.id);
						}}
						onDrop={(event) => onTabDrop(tab.id, event)}
					>
						{tab.flash ? (
							<span className="absolute left-6 top-1/2 -mt-3 flex" aria-hidden="true">
								<StatusDot token="--accent" />
							</span>
						) : null}
						<button
							type="button"
							className="tab__title flex min-w-0 flex-[0_1_auto] items-center gap-4 overflow-hidden whitespace-nowrap p-0 border-0 rounded-none bg-transparent text-inherit appearance-none text-center cursor-pointer"
							onClick={(event: MouseEvent<HTMLButtonElement>) => {
								event.stopPropagation();
								onSelect(tab.id);
							}}
						>
							{/* The 자동화 side is the AI 에이전트 tab too: one mark for both. */}
							{tab.aiSearch || tab.automations === true ? <SparklesIcon size={11} className="flex-none text-accent" /> : tab.documentEditor ? <ChatNewIcon size={11} className="flex-none text-accent" /> : null}
							<span className="min-w-0 truncate">{tab.title}</span>
						</button>
						{canClose ? (
							<button
								type="button"
								className="tab__close absolute left-5 top-1/2 mt-[-7.5px] flex flex-none items-center justify-center size-15 p-0 border-0 rounded-3 bg-transparent text-ink-muted opacity-0 transition-[background,opacity] duration-(--dur-color) ease-[ease] group-hover/tab:opacity-100 hover:bg-hover-strong hover:text-ink"
								title={t("tabs.close", { shortcut: closeTabShortcut, defaultValue: `Close tab ${closeTabShortcut}` })}
								aria-label={t("tabs.close", { shortcut: closeTabShortcut, defaultValue: `Close tab ${closeTabShortcut}` })}
								onClick={(event: MouseEvent<HTMLButtonElement>) => {
									event.stopPropagation();
									onClose(tab.id);
								}}
							>
								<TabCloseIcon />
							</button>
						) : null}
					</TabSegment>
				),
			)}
			<button
				type="button"
				className={cn(
					// Figma 328:4454 / 416:12223: the + sits on its own fill (the active tab's in light, the strip's in dark),
					// set off from the last tab by the same rule the tabs use.
					"tabs__new flex flex-none w-28 items-center justify-center border-0 border-l border-tabstrip-line bg-tab-new text-tab-text hover:text-ink [-webkit-app-region:no-drag]",
				)}
				title={t("tabs.new", { shortcut: newTabShortcut, defaultValue: `New tab ${newTabShortcut}` })}
				aria-label={t("tabs.new", { shortcut: newTabShortcut, defaultValue: `New tab ${newTabShortcut}` })}
				onClick={onNewTab}
			>
				<TabPlusIcon />
			</button>
		</div>
	);
}
