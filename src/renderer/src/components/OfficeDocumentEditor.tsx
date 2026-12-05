import { useEffect, useRef, useState, type DragEvent, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { OfficeEditorKind, OfficeHostBounds } from "../../../shared/office-editor-contract";
import { isFileTransferDrag, readDropPaths } from "../state/attachments";

export interface OfficeEditorController {
	save(): Promise<boolean>;
	reload(): Promise<void>;
}

export interface OfficeDocumentEditorProps {
	readonly filePath: string;
	readonly hidden: boolean;
	readonly renderFallback: () => ReactElement;
	readonly onController?: (controller: OfficeEditorController | null) => void;
	readonly onKindChange?: (kind: OfficeEditorKind | null) => void;
}

const availabilityCache = new WeakMap<object, Promise<boolean>>();

function checkOfficeAvailable(editorApi: NonNullable<Window["autorag"]>["documentEditor"] | undefined): Promise<boolean> {
	if (editorApi?.officeAvailable === undefined || editorApi.officeOpen === undefined) {
		return Promise.resolve(false);
	}
	const cached = availabilityCache.get(editorApi);
	if (cached !== undefined) return cached;
	const pending = editorApi.officeAvailable().catch(() => false);
	availabilityCache.set(editorApi, pending);
	return pending;
}

function measureBounds(el: HTMLElement | null): OfficeHostBounds | null {
	if (el === null) return null;
	const rect = el.getBoundingClientRect();
	if (rect.width < 2 || rect.height < 2) return null;
	return {
		x: Math.max(0, Math.round(rect.left)),
		y: Math.max(0, Math.round(rect.top)),
		width: Math.max(1, Math.round(rect.width)),
		height: Math.max(1, Math.round(rect.height)),
	};
}

function sameBounds(a: OfficeHostBounds | null, b: OfficeHostBounds | null): boolean {
	if (a === b) return true;
	if (a === null || b === null) return false;
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function readDomSuspendState(): { readonly suspended: boolean; readonly rowDrag: boolean } {
	const ds = document.documentElement.dataset;
	const rowDrag = Boolean(ds.rowDrag);
	const suspended = Boolean(ds.officeOverlaySuspend) || rowDrag;
	return { suspended, rowDrag };
}

export function OfficeDocumentEditor({
	filePath,
	hidden,
	renderFallback,
	onController,
	onKindChange,
}: OfficeDocumentEditorProps): ReactElement {
	const { t } = useTranslation();
	const editorApi = window.autorag?.documentEditor;
	const containerRef = useRef<HTMLDivElement | null>(null);
	const viewIdRef = useRef<string | null>(null);
	const lastBoundsRef = useRef<OfficeHostBounds | null>(null);
	const lastVisibleRef = useRef<boolean | null>(null);
	const [mode, setMode] = useState<"checking" | "embedded" | "fallback">("checking");
	const [domState, setDomState] = useState(() => readDomSuspendState());
	const [dropHover, setDropHover] = useState(false);

	const effectiveHidden = hidden || domState.suspended;

	useEffect(() => {
		const root = document.documentElement;
		const sync = (): void => {
			const next = readDomSuspendState();
			setDomState((cur) => (cur.suspended === next.suspended && cur.rowDrag === next.rowDrag ? cur : next));
			if (!next.rowDrag) setDropHover(false);
		};
		const observer = new MutationObserver(sync);
		observer.observe(root, { attributes: true, attributeFilter: ["data-office-overlay-suspend", "data-row-drag"] });
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		let cancelled = false;
		viewIdRef.current = null;
		lastBoundsRef.current = null;
		lastVisibleRef.current = null;

		const openEmbedded = async (): Promise<void> => {
			const available = await checkOfficeAvailable(editorApi);
			if (cancelled) return;
			if (!available || editorApi?.officeOpen === undefined) {
				setMode("fallback");
				return;
			}
			setMode("embedded");
			const bounds = measureBounds(containerRef.current) ?? { x: 0, y: 36, width: 900, height: 640 };
			const opened = await editorApi.officeOpen({ path: filePath, bounds }).catch(() => ({ ok: false as const, reason: "open_failed" }));
			if (cancelled) {
				if (opened.ok) void editorApi.officeClose?.(opened.viewId);
				return;
			}
			if (!opened.ok) {
				setMode("fallback");
				return;
			}
			viewIdRef.current = opened.viewId;
			lastBoundsRef.current = bounds;
			lastVisibleRef.current = !effectiveHidden;
			onKindChange?.(opened.kind);
			if (effectiveHidden) {
				void editorApi.officeSetVisible?.(opened.viewId, false);
			}
			onController?.({
				save: async () => {
					const id = viewIdRef.current;
					if (id === null || editorApi.officeSave === undefined) return true;
					const result = await editorApi.officeSave(id).catch(() => ({ ok: false, dirty: false }));
					return result.ok;
				},
				reload: async () => {
					const id = viewIdRef.current;
					if (id === null || editorApi.officeReload === undefined) return;
					await editorApi.officeReload(id).catch(() => false);
				},
			});
		};

		void openEmbedded();

		return () => {
			cancelled = true;
			onController?.(null);
			onKindChange?.(null);
			const id = viewIdRef.current;
			viewIdRef.current = null;
			if (id !== null) {
				void editorApi?.officeClose?.(id);
			}
		};
	}, [editorApi, filePath]);

	useEffect(() => {
		const id = viewIdRef.current;
		if (id === null || editorApi?.officeSetVisible === undefined) return;
		const bounds = measureBounds(containerRef.current);
		const shouldShow = !effectiveHidden && bounds !== null;
		if (lastVisibleRef.current !== shouldShow) {
			lastVisibleRef.current = shouldShow;
			void editorApi.officeSetVisible(id, shouldShow);
		}
		if (shouldShow && bounds !== null && !sameBounds(lastBoundsRef.current, bounds)) {
			lastBoundsRef.current = bounds;
			void editorApi.officeSetBounds?.(id, bounds);
		}
	}, [editorApi, effectiveHidden, mode]);

	useEffect(() => {
		if (mode !== "embedded") return;
		const el = containerRef.current;
		if (el === null) return;

		let rafId: number | null = null;
		const flushSync = (): void => {
			rafId = null;
			const id = viewIdRef.current;
			if (id === null) return;
			const bounds = measureBounds(el);
			const shouldShow = !effectiveHidden && bounds !== null;
			if (lastVisibleRef.current !== shouldShow) {
				lastVisibleRef.current = shouldShow;
				void editorApi?.officeSetVisible?.(id, shouldShow);
			}
			if (shouldShow && bounds !== null && !sameBounds(lastBoundsRef.current, bounds)) {
				lastBoundsRef.current = bounds;
				void editorApi?.officeSetBounds?.(id, bounds);
			}
		};

		const scheduleSync = (): void => {
			if (rafId !== null) return;
			rafId = requestAnimationFrame(flushSync);
		};

		const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleSync) : null;
		observer?.observe(el);

		const paneEl = el.closest<HTMLElement>("[data-workspace-pane]");
		const paneObserver = paneEl ? new MutationObserver(scheduleSync) : null;
		paneObserver?.observe(paneEl!, { attributes: true, attributeFilter: ["style", "class"] });
		paneEl?.addEventListener("transitionend", scheduleSync);
		window.addEventListener("resize", scheduleSync);

		return () => {
			if (rafId !== null) cancelAnimationFrame(rafId);
			observer?.disconnect();
			paneObserver?.disconnect();
			paneEl?.removeEventListener("transitionend", scheduleSync);
			window.removeEventListener("resize", scheduleSync);
		};
	}, [editorApi, effectiveHidden, mode]);

	const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
		if (!domState.rowDrag || !isFileTransferDrag(event.dataTransfer.types)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = "copy";
		if (!dropHover) setDropHover(true);
	};

	const onDragLeave = (): void => {
		if (dropHover) setDropHover(false);
	};

	const onDrop = (event: DragEvent<HTMLDivElement>): void => {
		if (!isFileTransferDrag(event.dataTransfer.types)) return;
		setDropHover(false);
		const paths = readDropPaths(event.dataTransfer, window.autorag?.pathForFile);
		const id = viewIdRef.current;
		if (paths.length === 0 || id === null || editorApi?.officeInsertFiles === undefined) return;
		event.preventDefault();
		event.stopPropagation();
		void editorApi.officeInsertFiles(id, paths);
	};

	if (mode === "fallback") {
		return renderFallback();
	}

	return (
		<div
			ref={containerRef}
			className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-window"
			data-office-editor-host={filePath}
			data-office-editor-mode={mode}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDrop={onDrop}
		>
			{domState.rowDrag ? (
				<div
					className={
						dropHover
							? "pointer-events-none flex flex-1 items-center justify-center border-2 border-dashed border-accent bg-accent-soft text-body font-medium text-accent"
							: "pointer-events-none flex flex-1 items-center justify-center border-2 border-dashed border-divider bg-subtle text-body text-ink-muted"
					}
					data-office-drop-zone="true"
				>
					{t("documentEditor.office.dropHint")}
				</div>
			) : null}
		</div>
	);
}
