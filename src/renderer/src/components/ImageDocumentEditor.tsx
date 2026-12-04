import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { previewStreamUrl } from "../../../preview/shared/contract";
import type { DocumentEditorImagePayload, ImageSaveFormat } from "../../../shared/document-editor-contract";
import { editErrorMessage } from "../lib/edit-error";
import { executeImageAssetRequest } from "../lib/image-agent-ops";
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
	type ImageFontFamily,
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
		const response = await fetch(src, { cache: "no-store" });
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
	const [textFontSize, setTextFontSize] = useState(28);
	const [textFontFamily, setTextFontFamily] = useState<ImageFontFamily>("sans");
	const [textBold, setTextBold] = useState(true);
	const [textItalic, setTextItalic] = useState(false);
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
	const loadedPathRef = useRef<string | null>(null);
	const revokeRef = useRef<(() => void) | null>(null);
	const selfSavedMtimeRef = useRef<number | null>(null);
	const snapshotRef = useRef(history.present);
	snapshotRef.current = history.present;

	useEffect(() => {
		setMtimeMs(payload.mtimeMs);
	}, [payload.mtimeMs]);

	useEffect(() => {
		const unsubAsset = editorApi.onImageAssetRequest?.((id, request) => {
			if (request.path !== payload.path) return;
			if (imageEl === null) {
				void editorApi.imageAssetReply(id, { ok: false, error: "Image is still loading." });
				return;
			}
			if (request.kind === "replaceImage") {
				const img = new Image();
				img.onload = () => {
					setImageEl(img);
					const nextSnap = INITIAL_IMAGE_SNAPSHOT;
					snapshotRef.current = nextSnap;
					setHistory((h) => commitSnapshot(h, nextSnap));
					setSelectedId(null);
					setCropDraft(null);
					setNotice(null);
					void editorApi.imageAssetReply(id, {
						ok: true,
						result: { kind: "applied", width: img.naturalWidth, height: img.naturalHeight },
					});
				};
				img.onerror = () => {
					void editorApi.imageAssetReply(id, { ok: false, error: "Failed to load generated image." });
				};
				img.src = request.dataUrl;
				return;
			}
			try {
				const executed = executeImageAssetRequest(imageEl, payload.ext, snapshotRef.current, request);
				if (executed.nextSnapshot !== undefined) {
					const nextSnap = executed.nextSnapshot;
					snapshotRef.current = nextSnap;
					setHistory((h) => commitSnapshot(h, nextSnap));
					setSelectedId(null);
					setCropDraft(null);
					setNotice(null);
				}
				void editorApi.imageAssetReply(id, { ok: true, result: executed.result });
			} catch (error: unknown) {
				void editorApi.imageAssetReply(id, { ok: false, error: editErrorMessage(error) });
			}
		});
		const unsubChanged = editorApi.onImageChanged?.((ev) => {
			if (ev.path !== payload.path) return;
			setMtimeMs(ev.mtimeMs);
			onPayloadChange?.({
				...payload,
				size: ev.size,
				modifiedAt: ev.modifiedAt,
				mtimeMs: ev.mtimeMs,
			});
			setReloadNonce((n) => n + 1);
		});
		return () => {
			unsubAsset?.();
			unsubChanged?.();
		};
	}, [editorApi, imageEl, payload, onPayloadChange]);

	useEffect(() => {
		if (loadedPathRef.current === payload.path && selfSavedMtimeRef.current === payload.mtimeMs && reloadNonce === 0) {
			return;
		}
		let cancelled = false;
		setLoadError(null);
		if (loadedPathRef.current !== payload.path) {
			loadedPathRef.current = payload.path;
			setImageEl(null);
		}
		(async () => {
			try {
				let src: string;
				if (MAIN_DECODED_EXTS.has(payload.ext.toLowerCase())) {
					const decoded = await loadLocalImageAsPngDataUrl(payload.path, 4096);
					src = decoded.dataUrl;
				} else {
					const base = previewStreamUrl(payload.path, { modifiedAt: payload.modifiedAt, size: payload.size });
					const sep = base.includes("?") ? "&" : "?";
					src = `${base}${sep}v=${payload.mtimeMs}-${reloadNonce}`;
				}
				const loaded = await loadSameOriginImage(src);
				if (cancelled) {
					loaded.revoke();
					return;
				}
				revokeRef.current?.();
				revokeRef.current = loaded.revoke;
				setImageEl(loaded.image);
				setHistory(createInitialHistory());
				setSelectedId(null);
				setCropDraft(null);
				setSaveState("saved");
				setSaveError(null);
			} catch (error: unknown) {
				if (!cancelled) setLoadError(editErrorMessage(error));
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [payload.path, payload.ext, payload.mtimeMs, payload.size, reloadNonce]);

	useEffect(
		() => () => {
			revokeRef.current?.();
			revokeRef.current = null;
		},
		[],
	);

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
					saveAsCopy: true,
					format: defaultFormat,
					dataUrl,
					expectedMtimeMs: mtimeMs,
					force,
				});
				if (!result.ok) {
					setSaveState("conflict");
					return;
				}
				const savedName = result.path.split(/[\\/]/).at(-1) ?? result.path;
				setHistory((h) => markHistorySaved(h));
				setSaveState("saved");
				setNotice(t("documentEditor.image.saveAs.savedCopy", { name: savedName }));
			} catch (error: unknown) {
				setSaveState("error");
				setSaveError(editErrorMessage(error));
			}
		},
		[imageEl, saveState, snapshot, defaultFormat, editorApi, payload.path, mtimeMs, t],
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

	const selectedAnnotation = useMemo(
		() => (selectedId === null ? null : (snapshot.annotations.find((item) => item.id === selectedId) ?? null)),
		[selectedId, snapshot.annotations],
	);

	useEffect(() => {
		if (selectedAnnotation?.kind === "text") {
			setTextFontSize(selectedAnnotation.fontSize);
			setTextFontFamily(selectedAnnotation.fontFamily ?? "sans");
			setTextBold(selectedAnnotation.bold !== false);
			setTextItalic(selectedAnnotation.italic === true);
			setColor(selectedAnnotation.color);
		}
	}, [selectedAnnotation]);

	const handleColorChange = useCallback(
		(nextColor: string) => {
			setColor(nextColor);
			if (selectedAnnotation !== null && selectedAnnotation.kind !== "mosaic") {
				commit(updateAnnotationSnapshot(snapshot, selectedAnnotation.id, (prev) => (prev.kind === "mosaic" ? prev : { ...prev, color: nextColor })));
			}
		},
		[selectedAnnotation, commit, snapshot],
	);

	const handleTextFontSizeChange = useCallback(
		(nextSize: number) => {
			setTextFontSize(nextSize);
			if (selectedAnnotation?.kind === "text") {
				commit(updateAnnotationSnapshot(snapshot, selectedAnnotation.id, (prev) => (prev.kind === "text" ? { ...prev, fontSize: nextSize } : prev)));
			}
		},
		[selectedAnnotation, commit, snapshot],
	);

	const handleTextFontFamilyChange = useCallback(
		(nextFamily: ImageFontFamily) => {
			setTextFontFamily(nextFamily);
			if (selectedAnnotation?.kind === "text") {
				commit(
					updateAnnotationSnapshot(snapshot, selectedAnnotation.id, (prev) => (prev.kind === "text" ? { ...prev, fontFamily: nextFamily } : prev)),
				);
			}
		},
		[selectedAnnotation, commit, snapshot],
	);

	const handleTextBoldChange = useCallback(
		(nextBold: boolean) => {
			setTextBold(nextBold);
			if (selectedAnnotation?.kind === "text") {
				commit(updateAnnotationSnapshot(snapshot, selectedAnnotation.id, (prev) => (prev.kind === "text" ? { ...prev, bold: nextBold } : prev)));
			}
		},
		[selectedAnnotation, commit, snapshot],
	);

	const handleTextItalicChange = useCallback(
		(nextItalic: boolean) => {
			setTextItalic(nextItalic);
			if (selectedAnnotation?.kind === "text") {
				commit(updateAnnotationSnapshot(snapshot, selectedAnnotation.id, (prev) => (prev.kind === "text" ? { ...prev, italic: nextItalic } : prev)));
			}
		},
		[selectedAnnotation, commit, snapshot],
	);

	const handleCropPresetChange = useCallback(
		(nextPreset: CropPreset) => {
			setCropPreset(nextPreset);
			if (nextPreset === "free") return;
			const [rw, rh] = nextPreset.split(":").map(Number);
			if (!rw || !rh) return;
			const targetRatio = rw / rh;
			const maxW = oriented.width;
			const maxH = oriented.height;
			let w = maxW * 0.8;
			let h = w / targetRatio;
			if (h > maxH * 0.8) {
				h = maxH * 0.8;
				w = h * targetRatio;
			}
			setCropDraft({
				x: Math.round((maxW - w) / 2),
				y: Math.round((maxH - h) / 2),
				width: Math.round(w),
				height: Math.round(h),
			});
		},
		[oriented.width, oriented.height],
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
				textFontSize={textFontSize}
				textFontFamily={textFontFamily}
				textBold={textBold}
				textItalic={textItalic}
				showTextControls={tool === "text" || selectedAnnotation?.kind === "text"}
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
					if (next !== "crop") {
						setCropDraft(null);
					}
				}}
				onColorChange={handleColorChange}
				onStrokeWidthChange={setStrokeWidth}
				onFillChange={setFill}
				onTextFontSizeChange={handleTextFontSizeChange}
				onTextFontFamilyChange={handleTextFontFamilyChange}
				onTextBoldChange={handleTextBoldChange}
				onTextItalicChange={handleTextItalicChange}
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
				onCropPresetChange={handleCropPresetChange}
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
						textFontSize={textFontSize}
						textFontFamily={textFontFamily}
						textBold={textBold}
						textItalic={textItalic}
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
