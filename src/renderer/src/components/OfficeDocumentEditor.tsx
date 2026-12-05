import { useEffect, useRef, useState, type ReactElement } from "react";
import type { OfficeEditorKind, OfficeHostBounds } from "../../../shared/office-editor-contract";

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

export function OfficeDocumentEditor({
	filePath,
	hidden,
	renderFallback,
	onController,
	onKindChange,
}: OfficeDocumentEditorProps): ReactElement {
	const editorApi = window.autorag?.documentEditor;
	const containerRef = useRef<HTMLDivElement | null>(null);
	const viewIdRef = useRef<string | null>(null);
	const lastBoundsRef = useRef<OfficeHostBounds | null>(null);
	const lastVisibleRef = useRef<boolean | null>(null);
	const [mode, setMode] = useState<"checking" | "embedded" | "fallback">("checking");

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
			lastVisibleRef.current = !hidden;
			onKindChange?.(opened.kind);
			if (hidden) {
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
		const shouldShow = !hidden && bounds !== null;
		if (lastVisibleRef.current !== shouldShow) {
			lastVisibleRef.current = shouldShow;
			void editorApi.officeSetVisible(id, shouldShow);
		}
		if (shouldShow && bounds !== null && !sameBounds(lastBoundsRef.current, bounds)) {
			lastBoundsRef.current = bounds;
			void editorApi.officeSetBounds?.(id, bounds);
		}
	}, [editorApi, hidden, mode]);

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
			const shouldShow = !hidden && bounds !== null;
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
		window.addEventListener("resize", scheduleSync);
		return () => {
			if (rafId !== null) cancelAnimationFrame(rafId);
			observer?.disconnect();
			window.removeEventListener("resize", scheduleSync);
		};
	}, [editorApi, hidden, mode]);

	if (mode === "fallback") {
		return renderFallback();
	}

	return (
		<div
			ref={containerRef}
			className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-window"
			data-office-editor-host={filePath}
			data-office-editor-mode={mode}
		/>
	);
}
