import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { previewStreamUrl } from "../../../preview/shared/contract";
import type { DocumentEditorImagePayload, ImageSaveFormat } from "../../../shared/document-editor-contract";
import { editErrorMessage } from "../lib/edit-error";
import { exportEditedImageDataUrl } from "../lib/image-editor-export";
import {
	addAnnotationSnapshot,
	applyCropSnapshot,
	applyResizeSnapshot,
	canOverwriteDirectly,
	commitSnapshot,
	createInitialHistory,
	DEFAULT_ADJUSTMENTS,
	defaultSaveFormatForExt,
	deleteAnnotationSnapshot,
	effectiveDimensions,
	flipSnapshot,
	INITIAL_IMAGE_SNAPSHOT,
	isHistoryDirty,
	markHistorySaved,
	orientedDimensions,
	redoHistory,
	revertHistoryToInitial,
	rotateSnapshot,
	suggestedCopyPath,
	undoHistory,
	updateAdjustmentsSnapshot,
	updateAnnotationSnapshot,
	type CropRect,
	type ImageAdjustments,
	type ImageAnnotation,
	type ImageTool,
} from "../lib/image-editor-state";
import { loadLocalImageAsPngDataUrl } from "../lib/pdf-image-load";
import { ImageEditorCanvas } from "./ImageEditorCanvas";
import { ImageEditorToolbar, type CropPreset } from "./ImageEditorToolbar";

const MAIN_DECODED_EXTS = new Set(["tif", "tiff", "heic", "heif"]);
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

export interface ImageEditorStatusMeta {
	readonly width: number;
	readonly height: number;
	readonly zoomPercent: number;
	readonly dirty: boolean;
	readonly saveState: "saved" | "unsaved" | "saving" | "conflict" | "error";
}

export interface ImageDocumentEditorProps {
	readonly payload: DocumentEditorImagePayload;
	readonly onPayloadChange?: (next: DocumentEditorImagePayload) => void;
	readonly onStatusChange?: (meta: ImageEditorStatusMeta) => void;
}

async function loadSameOriginImage(src: string): Promise<{ readonly image: HTMLImageElement; readonly revoke: () => void }> {
	let objectUrl: string | null = null;
	let loadUrl = src;
	if (!src.startsWith("data:") && !src.startsWith("blob:")) {
		const response = await fetch(src);
		if (!response.ok) throw new Error(`Could not load image (${response.status}).`);
		const blob = await response.blob();
		objectUrl = URL.createObjectURL(blob);
		loadUrl = objectUrl;
	}
	try {
		const image = await new Promise<HTMLImageElement>((resolve, reject) => {
			const el = new Image();
			el.onload = () => resolve(el);
			el.onerror = () => reject(new Error("Could not load image."));
			el.src = loadUrl;
		});
		return {
			image,
			revoke: () => {
				if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
			},
		};
	} catch (error) {
		if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
		throw error;
	}
}

export function ImageDocumentEditor({ payload, onPayloadChange, onStatusChange }: ImageDocumentEditorProps): ReactElement {
	const { t } = useTranslation();
	const editorApi = window.autorag.documentEditor;
	const viewportRef = useRef<HTMLDivElement | null>(null);

	const [imageEl, setImageEl] = useState<HTMLImageElement | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [history, setHistory] = useState(() => createInitialHistory());
	const [tool, setTool] = useState<ImageTool>("select");
	const [color, setColor] = useState("#ef4444");
	const [strokeWidth, setStrokeWidth] = useState(4);
	const [fill, setFill] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [cropDraft, setCropDraft] = useState<CropRect | null>(null);
	const [cropPreset, setCropPreset] = useState<CropPreset>("free");
	const [zoomOverride, setZoomOverride] = useState<number | null>(null);
	const [viewportSize, setViewportSize] = useState({ width: 900, height: 600 });
	const [saveState, setSaveState] = useState<"saved" | "unsaved" | "saving" | "conflict" | "error">("saved");
	const [saveError, setSaveError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [mtimeMs, setMtimeMs] = useState(payload.mtimeMs);
	const [reloadNonce, setReloadNonce] = useState(0);

	useEffect(() => {
		setMtimeMs(payload.mtimeMs);
	}, [payload.mtimeMs]);

	useEffect(() => {
		let cancelled = false;
		let revokeUrl: (() => void) | null = null;
		setLoadError(null);
		setImageEl(null);
		(async () => {
			try {
				let src: string;
				if (MAIN_DECODED_EXTS.has(payload.ext.toLowerCase())) {
					const decoded = await loadLocalImageAsPngDataUrl(payload.path, 4096);
					src = decoded.dataUrl;
				} else {
					const base = previewStreamUrl(payload.path);
					const sep = base.includes("?") ? "&" : "?";
					src = `${base}${sep}v=${payload.mtimeMs}-${reloadNonce}`;
				}
				const loaded = await loadSameOriginImage(src);
				if (cancelled) {
					loaded.revoke();
					return;
				}
				revokeUrl = loaded.revoke;
				setImageEl(loaded.image);
				setHistory(createInitialHistory());
				setSelectedId(null);
				setCropDraft(null);
				setZoomOverride(null);
				setSaveState("saved");
				setSaveError(null);
			} catch (error: unknown) {
				if (!cancelled) setLoadError(editErrorMessage(error));
			}
		})();
		return () => {
			cancelled = true;
			revokeUrl?.();
		};
	}, [payload.path, payload.ext, reloadNonce]);

	useEffect(() => {
		const el = viewportRef.current;
		if (el === null) return;
		const measure = (): void => {
			const rect = el.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) {
				setViewportSize({ width: rect.width, height: rect.height });
			}
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	const snapshot = history.present;
	const dirty = isHistoryDirty(history);
	const naturalW = imageEl?.naturalWidth ?? 1;
	const naturalH = imageEl?.naturalHeight ?? 1;
	const oriented = useMemo(() => orientedDimensions(naturalW, naturalH, snapshot.rotation), [naturalW, naturalH, snapshot.rotation]);
	const dims = useMemo(() => effectiveDimensions(naturalW, naturalH, snapshot), [naturalW, naturalH, snapshot]);

	const fitScale = useMemo(() => {
		const availW = Math.max(120, viewportSize.width - 48);
		const availH = Math.max(120, viewportSize.height - 48);
		const viewW = tool === "crop" || snapshot.crop === null ? oriented.width : snapshot.crop.width;
		const viewH = tool === "crop" || snapshot.crop === null ? oriented.height : snapshot.crop.height;
		return Math.min(1, availW / Math.max(1, viewW), availH / Math.max(1, viewH));
	}, [viewportSize.width, viewportSize.height, oriented.width, oriented.height, snapshot.crop, tool]);

	const scale = zoomOverride ?? fitScale;
	const zoomPercent = Math.max(1, Math.round(scale * 100));
	const readOnlyOriginal = !canOverwriteDirectly(payload.ext);
	const defaultFormat = defaultSaveFormatForExt(payload.ext);

	useEffect(() => {
		if (saveState === "saving" || saveState === "conflict" || saveState === "error") return;
		setSaveState(dirty ? "unsaved" : "saved");
	}, [dirty, saveState]);

	useEffect(() => {
		if (imageEl === null) return;
		onStatusChange?.({
			width: dims.width,
			height: dims.height,
			zoomPercent,
			dirty,
			saveState,
		});
	}, [imageEl, dims.width, dims.height, zoomPercent, dirty, saveState, onStatusChange]);

	const commit = useCallback((next: typeof snapshot) => {
		setHistory((h) => commitSnapshot(h, next));
		setNotice(null);
	}, []);

	const handleUndo = useCallback(() => {
		setHistory((h) => undoHistory(h));
		setSelectedId(null);
	}, []);

	const handleRedo = useCallback(() => {
		setHistory((h) => redoHistory(h));
		setSelectedId(null);
	}, []);

	const handleRevert = useCallback(() => {
		setHistory((h) => revertHistoryToInitial(h));
		setSelectedId(null);
		setCropDraft(null);
	}, []);

	const handleSave = useCallback(
		async (force = false): Promise<void> => {
			if (imageEl === null || saveState === "saving") return;
			setSaveState("saving");
			setSaveError(null);
			setNotice(null);
			try {
				const dataUrl = exportEditedImageDataUrl(imageEl, snapshot, defaultFormat, 0.92);
				const result = await editorApi.imageSave({
					path: payload.path,
					dataUrl,
					expectedMtimeMs: mtimeMs,
					force,
				});
				if (!result.ok) {
					setSaveState("conflict");
					return;
				}
				setMtimeMs(result.mtimeMs);
				setHistory((h) => markHistorySaved(h));
				setSaveState("saved");
				onPayloadChange?.({
					...payload,
					size: result.size,
					modifiedAt: result.modifiedAt,
					mtimeMs: result.mtimeMs,
				});
			} catch (error: unknown) {
				setSaveState("error");
				setSaveError(editErrorMessage(error));
			}
		},
		[imageEl, saveState, snapshot, defaultFormat, editorApi, payload, mtimeMs, onPayloadChange],
	);

	const handleExportAs = useCallback(
		async (format: ImageSaveFormat, quality: number): Promise<void> => {
			if (imageEl === null || saveState === "saving") return;
			const defaultPath = suggestedCopyPath(payload.path, format);
			const chosen = await editorApi.imagePickSavePath({ defaultPath, format });
			const outputPath = chosen ?? defaultPath;
			setSaveState("saving");
			setSaveError(null);
			try {
				const dataUrl = exportEditedImageDataUrl(imageEl, snapshot, format, quality);
				const result = await editorApi.imageSave({
					path: payload.path,
					outputPath,
					dataUrl,
				});
				if (result.ok) {
					const savedName = result.path.split(/[\\/]/).at(-1) ?? result.path;
					setNotice(t("documentEditor.image.saveAs.savedCopy", { name: savedName }));
					setSaveState(dirty ? "unsaved" : "saved");
				}
			} catch (error: unknown) {
				setSaveState("error");
				setSaveError(editErrorMessage(error));
			}
		},
		[imageEl, saveState, payload.path, editorApi, snapshot, t, dirty],
	);

	const handleKeyDown = useCallback(
		(event: KeyboardEvent<HTMLDivElement>) => {
			const target = event.target as HTMLElement | null;
			const inInput = target !== null && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");
			if ((event.metaKey || event.ctrlKey) && !event.altKey) {
				const key = event.key.toLowerCase();
				if (key === "s") {
					event.preventDefault();
					event.stopPropagation();
					if (!readOnlyOriginal) void handleSave(false);
					return;
				}
				if (key === "z" && !inInput) {
					event.preventDefault();
					event.stopPropagation();
					if (event.shiftKey) handleRedo();
					else handleUndo();
					return;
				}
			}
			if (!inInput && (event.key === "Backspace" || event.key === "Delete") && selectedId !== null) {
				event.preventDefault();
				commit(deleteAnnotationSnapshot(snapshot, selectedId));
				setSelectedId(null);
				return;
			}
			if (event.key === "Escape") {
				if (tool === "crop") {
					setCropDraft(null);
					setTool("select");
				} else {
					setSelectedId(null);
				}
			}
		},
		[readOnlyOriginal, handleSave, handleRedo, handleUndo, selectedId, commit, snapshot, tool],
	);

	const stepZoom = (direction: 1 | -1): void => {
		if (direction > 0) {
			const next = ZOOM_STEPS.find((z) => z > scale + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
			setZoomOverride(next);
		} else {
			const next = [...ZOOM_STEPS].reverse().find((z) => z < scale - 0.01) ?? ZOOM_STEPS[0]!;
			setZoomOverride(next);
		}
	};

	const handleAddAnnotation = useCallback(
		(item: ImageAnnotation) => {
			commit(addAnnotationSnapshot(snapshot, item));
		},
		[commit, snapshot],
	);

	const handleUpdateAnnotation = useCallback(
		(id: string, updater: (item: ImageAnnotation) => ImageAnnotation) => {
			commit(updateAnnotationSnapshot(snapshot, id, updater));
		},
		[commit, snapshot],
	);

	return (
		<div
			className="flex min-h-0 flex-1 flex-col bg-window text-ink outline-none"
			tabIndex={0}
			data-image-editor={payload.path}
			onKeyDown={handleKeyDown}
		>
			<ImageEditorToolbar
				tool={tool}
				color={color}
				strokeWidth={strokeWidth}
				fill={fill}
				adjustments={snapshot.adjustments}
				currentWidth={dims.width}
				currentHeight={dims.height}
				canUndo={history.past.length > 0}
				canRedo={history.future.length > 0}
				canRevert={snapshot !== INITIAL_IMAGE_SNAPSHOT}
				dirty={dirty}
				saving={saveState === "saving"}
				hasSelection={selectedId !== null}
				zoomPercent={zoomPercent}
				defaultSaveFormat={defaultFormat}
				readOnlyOriginal={readOnlyOriginal}
				cropDraft={cropDraft}
				cropPreset={cropPreset}
				onToolChange={(next) => {
					setTool(next);
					if (next !== "select") setSelectedId(null);
					if (next === "crop") {
						setCropDraft({ x: 0, y: 0, width: oriented.width, height: oriented.height });
					} else {
						setCropDraft(null);
					}
				}}
				onColorChange={setColor}
				onStrokeWidthChange={setStrokeWidth}
				onFillChange={setFill}
				onRotate={(delta) => {
					commit(rotateSnapshot(snapshot, delta));
					setCropDraft(null);
				}}
				onFlip={(axis) => commit(flipSnapshot(snapshot, axis))}
				onResize={(w, h) => commit(applyResizeSnapshot(snapshot, w, h))}
				onAdjustChange={(patch: Partial<ImageAdjustments>) => commit(updateAdjustmentsSnapshot(snapshot, patch))}
				onAdjustReset={() => commit(updateAdjustmentsSnapshot(snapshot, DEFAULT_ADJUSTMENTS))}
				onDeleteSelected={() => {
					if (selectedId === null) return;
					commit(deleteAnnotationSnapshot(snapshot, selectedId));
					setSelectedId(null);
				}}
				onUndo={handleUndo}
				onRedo={handleRedo}
				onRevert={handleRevert}
				onZoomIn={() => stepZoom(1)}
				onZoomOut={() => stepZoom(-1)}
				onZoomFit={() => setZoomOverride(null)}
				onSave={() => void handleSave(false)}
				onExportAs={(format, quality) => void handleExportAs(format, quality)}
				onCropPresetChange={setCropPreset}
				onCropApply={() => {
					if (cropDraft === null) return;
					commit(applyCropSnapshot(snapshot, cropDraft, oriented.width, oriented.height));
					setCropDraft(null);
					setTool("select");
				}}
				onCropCancel={() => {
					setCropDraft(null);
					setTool("select");
				}}
			/>

			{saveState === "conflict" ? (
				<div
					className="flex flex-none items-center justify-between gap-8 border-b border-divider bg-error-soft px-14 py-6 text-meta text-error"
					role="alert"
				>
					<span>{t("documentEditor.conflict")}</span>
					<div className="flex items-center gap-6">
						<button
							type="button"
							className="h-24 rounded-6 border border-border bg-window px-10 text-meta font-medium text-ink"
							onClick={() => setReloadNonce((n) => n + 1)}
						>
							{t("documentEditor.reload")}
						</button>
						<button
							type="button"
							className="h-24 rounded-6 border-0 bg-error px-10 text-meta font-medium text-white"
							onClick={() => void handleSave(true)}
						>
							{t("documentEditor.overwrite")}
						</button>
					</div>
				</div>
			) : null}

			{saveError !== null ? (
				<div className="flex flex-none items-center border-b border-divider bg-error-soft px-14 py-6 text-meta text-error" role="alert">
					<span>{saveError}</span>
				</div>
			) : null}

			{notice !== null ? (
				<div className="flex flex-none items-center justify-between border-b border-divider bg-accent-soft px-14 py-6 text-meta text-accent" role="status">
					<span>{notice}</span>
					<button
						type="button"
						className="border-0 bg-transparent text-badge font-medium text-accent hover:underline"
						onClick={() => setNotice(null)}
					>
						{t("common.close")}
					</button>
				</div>
			) : null}

			<div
				ref={viewportRef}
				className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-subtle p-24"
				data-image-viewport="true"
			>
				{loadError !== null ? (
					<div className="flex flex-col items-center gap-10 text-center">
						<p className="text-body text-error">{t("documentEditor.loadFailed", { message: loadError })}</p>
						<button
							type="button"
							className="h-28 rounded-6 border border-border bg-window px-12 text-meta font-medium text-ink hover:bg-hover"
							onClick={() => setReloadNonce((n) => n + 1)}
						>
							{t("documentEditor.reload")}
						</button>
					</div>
				) : imageEl === null ? (
					<div className="flex items-center gap-8 text-body text-ink-muted">
						<Loader2 size={16} className="animate-spin" />
						<span>{t("documentEditor.loading")}</span>
					</div>
				) : (
					<ImageEditorCanvas
						image={imageEl}
						snapshot={snapshot}
						tool={tool}
						color={color}
						strokeWidth={strokeWidth}
						fill={fill}
						scale={scale}
						selectedId={selectedId}
						cropDraft={cropDraft}
						cropPreset={cropPreset}
						onSelect={setSelectedId}
						onAddAnnotation={handleAddAnnotation}
						onUpdateAnnotation={handleUpdateAnnotation}
						onCropDraftChange={setCropDraft}
					/>
				)}
			</div>
		</div>
	);
}
