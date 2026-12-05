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

function measureBounds(el: HTMLElement | null): OfficeHostBounds | null {
	if (el === null) return null;
	const rect = el.getBoundingClientRect();
	if (rect.width < 2 || rect.height < 2) return null;
	return {
		x: Math.max(0, rect.left),
		y: Math.max(0, rect.top),
		width: rect.width,
		height: rect.height,
	};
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
	const [mode, setMode] = useState<"checking" | "embedded" | "fallback">("checking");

	useEffect(() => {
		let cancelled = false;
		viewIdRef.current = null;

		const openEmbedded = async (): Promise<void> => {
			if (editorApi?.officeAvailable === undefined || editorApi.officeOpen === undefined) {
				if (!cancelled) setMode("fallback");
				return;
			}
			const available = await editorApi.officeAvailable().catch(() => false);
			if (cancelled) return;
			if (!available) {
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
		void editorApi.officeSetVisible(id, shouldShow);
		if (shouldShow && bounds !== null) {
			void editorApi.officeSetBounds?.(id, bounds);
		}
	}, [editorApi, hidden, mode]);

	useEffect(() => {
		if (mode !== "embedded") return;
		const el = containerRef.current;
		if (el === null) return;

		const sync = (): void => {
			const id = viewIdRef.current;
			if (id === null) return;
			const bounds = measureBounds(el);
			if (bounds === null || hidden) {
				void editorApi?.officeSetVisible?.(id, false);
				return;
			}
			void editorApi?.officeSetBounds?.(id, bounds);
			void editorApi?.officeSetVisible?.(id, true);
		};

		const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
		observer?.observe(el);
		window.addEventListener("resize", sync);
		return () => {
			observer?.disconnect();
			window.removeEventListener("resize", sync);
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
