import type { ImageEditOperation, ImageSaveFormat } from "../../../shared/document-editor-contract";

export type ImageTool =
	| "select"
	| "crop"
	| "pen"
	| "highlighter"
	| "line"
	| "arrow"
	| "rect"
	| "ellipse"
	| "text"
	| "mosaic";

export type ImageRotation = 0 | 90 | 180 | 270;

export interface CropRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface ImageDimensions {
	readonly width: number;
	readonly height: number;
}

export interface ImageAdjustments {
	readonly brightness: number;
	readonly contrast: number;
	readonly saturation: number;
	readonly blur: number;
	readonly grayscale: boolean;
	readonly sepia: boolean;
}

export type ImageFontFamily = "sans" | "serif" | "mono" | "rounded";

export const IMAGE_FONT_FAMILIES: readonly ImageFontFamily[] = ["sans", "serif", "mono", "rounded"];

export function cssFontFamily(family: ImageFontFamily): string {
	switch (family) {
		case "serif":
			return 'Georgia, "Times New Roman", "AppleMyungjo", serif';
		case "mono":
			return 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
		case "rounded":
			return 'ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", sans-serif';
		case "sans":
			return '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif';
	}
}

export type ImageAnnotation =
	| {
			readonly id: string;
			readonly kind: "pen" | "highlighter";
			readonly points: readonly number[];
			readonly color: string;
			readonly strokeWidth: number;
			readonly opacity: number;
	  }
	| {
			readonly id: string;
			readonly kind: "line" | "arrow";
			readonly points: readonly [number, number, number, number];
			readonly color: string;
			readonly strokeWidth: number;
	  }
	| {
			readonly id: string;
			readonly kind: "rect" | "ellipse";
			readonly x: number;
			readonly y: number;
			readonly width: number;
			readonly height: number;
			readonly color: string;
			readonly strokeWidth: number;
			readonly fill: boolean;
	  }
	| {
			readonly id: string;
			readonly kind: "text";
			readonly x: number;
			readonly y: number;
			readonly text: string;
			readonly fontSize: number;
			readonly fontFamily?: ImageFontFamily;
			readonly bold?: boolean;
			readonly italic?: boolean;
			readonly color: string;
	  }
	| {
			readonly id: string;
			readonly kind: "mosaic";
			readonly x: number;
			readonly y: number;
			readonly width: number;
			readonly height: number;
			readonly blockSize: number;
	  };

export interface ImageSnapshot {
	readonly rotation: ImageRotation;
	readonly flipH: boolean;
	readonly flipV: boolean;
	readonly crop: CropRect | null;
	readonly resize: ImageDimensions | null;
	readonly adjustments: ImageAdjustments;
	readonly annotations: readonly ImageAnnotation[];
}

export interface ImageEditorHistory {
	readonly past: readonly ImageSnapshot[];
	readonly present: ImageSnapshot;
	readonly future: readonly ImageSnapshot[];
	readonly savedSnapshot: ImageSnapshot;
}

export const DEFAULT_ADJUSTMENTS: ImageAdjustments = {
	brightness: 0,
	contrast: 0,
	saturation: 0,
	blur: 0,
	grayscale: false,
	sepia: false,
};

export const INITIAL_IMAGE_SNAPSHOT: ImageSnapshot = {
	rotation: 0,
	flipH: false,
	flipV: false,
	crop: null,
	resize: null,
	adjustments: DEFAULT_ADJUSTMENTS,
	annotations: [],
};

const MAX_HISTORY_ENTRIES = 50;

export function createInitialHistory(): ImageEditorHistory {
	return {
		past: [],
		present: INITIAL_IMAGE_SNAPSHOT,
		future: [],
		savedSnapshot: INITIAL_IMAGE_SNAPSHOT,
	};
}

export function commitSnapshot(history: ImageEditorHistory, nextPresent: ImageSnapshot): ImageEditorHistory {
	const past = [...history.past, history.present].slice(-MAX_HISTORY_ENTRIES);
	return {
		...history,
		past,
		present: nextPresent,
		future: [],
	};
}

export function undoHistory(history: ImageEditorHistory): ImageEditorHistory {
	if (history.past.length === 0) return history;
	const previous = history.past[history.past.length - 1]!;
	return {
		...history,
		past: history.past.slice(0, -1),
		present: previous,
		future: [history.present, ...history.future].slice(0, MAX_HISTORY_ENTRIES),
	};
}

export function redoHistory(history: ImageEditorHistory): ImageEditorHistory {
	if (history.future.length === 0) return history;
	const next = history.future[0]!;
	return {
		...history,
		past: [...history.past, history.present].slice(-MAX_HISTORY_ENTRIES),
		present: next,
		future: history.future.slice(1),
	};
}

export function markHistorySaved(history: ImageEditorHistory): ImageEditorHistory {
	return {
		...history,
		savedSnapshot: history.present,
	};
}

export function revertHistoryToInitial(history: ImageEditorHistory): ImageEditorHistory {
	if (history.present === INITIAL_IMAGE_SNAPSHOT) return history;
	return commitSnapshot(history, INITIAL_IMAGE_SNAPSHOT);
}

export function isHistoryDirty(history: ImageEditorHistory): boolean {
	return history.present !== history.savedSnapshot;
}

export function orientedDimensions(naturalWidth: number, naturalHeight: number, rotation: ImageRotation): ImageDimensions {
	if (rotation === 90 || rotation === 270) {
		return { width: Math.max(1, Math.round(naturalHeight)), height: Math.max(1, Math.round(naturalWidth)) };
	}
	return { width: Math.max(1, Math.round(naturalWidth)), height: Math.max(1, Math.round(naturalHeight)) };
}

export function effectiveDimensions(naturalWidth: number, naturalHeight: number, snapshot: ImageSnapshot): ImageDimensions {
	if (snapshot.resize !== null) {
		return { width: Math.max(1, Math.round(snapshot.resize.width)), height: Math.max(1, Math.round(snapshot.resize.height)) };
	}
	if (snapshot.crop !== null) {
		return { width: Math.max(1, Math.round(snapshot.crop.width)), height: Math.max(1, Math.round(snapshot.crop.height)) };
	}
	return orientedDimensions(naturalWidth, naturalHeight, snapshot.rotation);
}

export function rotateSnapshot(snapshot: ImageSnapshot, delta: 90 | -90): ImageSnapshot {
	const next = (((snapshot.rotation + delta) % 360) + 360) % 360 as ImageRotation;
	return {
		...snapshot,
		rotation: next,
		crop: null,
		resize: null,
	};
}

export function flipSnapshot(snapshot: ImageSnapshot, axis: "h" | "v"): ImageSnapshot {
	return axis === "h" ? { ...snapshot, flipH: !snapshot.flipH } : { ...snapshot, flipV: !snapshot.flipV };
}

export function clampCropRect(crop: CropRect, maxWidth: number, maxHeight: number): CropRect {
	const x = Math.max(0, Math.min(Math.round(crop.x), Math.max(0, maxWidth - 4)));
	const y = Math.max(0, Math.min(Math.round(crop.y), Math.max(0, maxHeight - 4)));
	const width = Math.max(4, Math.min(Math.round(crop.width), maxWidth - x));
	const height = Math.max(4, Math.min(Math.round(crop.height), maxHeight - y));
	return { x, y, width, height };
}

export function applyCropSnapshot(snapshot: ImageSnapshot, crop: CropRect, maxWidth: number, maxHeight: number): ImageSnapshot {
	return {
		...snapshot,
		crop: clampCropRect(crop, maxWidth, maxHeight),
		resize: null,
	};
}

export function applyResizeSnapshot(snapshot: ImageSnapshot, width: number, height: number): ImageSnapshot {
	const safeW = Math.max(1, Math.min(16384, Math.round(width)));
	const safeH = Math.max(1, Math.min(16384, Math.round(height)));
	return {
		...snapshot,
		resize: { width: safeW, height: safeH },
	};
}

function clampAdjustment(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

export function updateAdjustmentsSnapshot(snapshot: ImageSnapshot, patch: Partial<ImageAdjustments>): ImageSnapshot {
	const next: ImageAdjustments = {
		brightness: clampAdjustment(patch.brightness ?? snapshot.adjustments.brightness, -100, 100),
		contrast: clampAdjustment(patch.contrast ?? snapshot.adjustments.contrast, -100, 100),
		saturation: clampAdjustment(patch.saturation ?? snapshot.adjustments.saturation, -100, 100),
		blur: clampAdjustment(patch.blur ?? snapshot.adjustments.blur, 0, 20),
		grayscale: patch.grayscale ?? snapshot.adjustments.grayscale,
		sepia: patch.sepia ?? snapshot.adjustments.sepia,
	};
	return { ...snapshot, adjustments: next };
}

export function addAnnotationSnapshot(snapshot: ImageSnapshot, annotation: ImageAnnotation): ImageSnapshot {
	return {
		...snapshot,
		annotations: [...snapshot.annotations, annotation],
	};
}

export function updateAnnotationSnapshot(
	snapshot: ImageSnapshot,
	id: string,
	updater: (item: ImageAnnotation) => ImageAnnotation,
): ImageSnapshot {
	return {
		...snapshot,
		annotations: snapshot.annotations.map((item) => (item.id === id ? updater(item) : item)),
	};
}

export function deleteAnnotationSnapshot(snapshot: ImageSnapshot, id: string): ImageSnapshot {
	return {
		...snapshot,
		annotations: snapshot.annotations.filter((item) => item.id !== id),
	};
}

export function defaultSaveFormatForExt(ext: string): ImageSaveFormat {
	const lower = ext.toLowerCase().replace(/^\./, "");
	if (lower === "jpg" || lower === "jpeg" || lower === "jfif") return "jpeg";
	if (lower === "webp") return "webp";
	return "png";
}

export function canOverwriteDirectly(ext: string): boolean {
	const lower = ext.toLowerCase().replace(/^\./, "");
	return lower === "png" || lower === "jpg" || lower === "jpeg" || lower === "jfif" || lower === "webp";
}

export function suggestedCopyPath(filePath: string, format: ImageSaveFormat): string {
	const targetExt = format === "jpeg" ? "jpg" : format;
	const dot = filePath.lastIndexOf(".");
	const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
	const stem = dot > slash ? filePath.slice(0, dot) : filePath;
	return `${stem}-edited.${targetExt}`;
}

export function buildCssFilterString(adjustments: ImageAdjustments): string {
	const parts: string[] = [];
	if (adjustments.brightness !== 0) parts.push(`brightness(${(100 + adjustments.brightness).toFixed(0)}%)`);
	if (adjustments.contrast !== 0) parts.push(`contrast(${(100 + adjustments.contrast).toFixed(0)}%)`);
	if (adjustments.saturation !== 0) parts.push(`saturate(${(100 + adjustments.saturation).toFixed(0)}%)`);
	if (adjustments.blur > 0) parts.push(`blur(${adjustments.blur.toFixed(1)}px)`);
	if (adjustments.grayscale) parts.push("grayscale(100%)");
	if (adjustments.sepia) parts.push("sepia(100%)");
	return parts.length === 0 ? "none" : parts.join(" ");
}

export function applyImageEditOperations(
	naturalWidth: number,
	naturalHeight: number,
	operations: readonly ImageEditOperation[],
	baseSnapshot: ImageSnapshot = INITIAL_IMAGE_SNAPSHOT,
): ImageSnapshot {
	let snap: ImageSnapshot = baseSnapshot;
	const nonce = Date.now().toString(36);
	for (let idx = 0; idx < operations.length; idx++) {
		const op = operations[idx]!;
		const oriented = orientedDimensions(naturalWidth, naturalHeight, snap.rotation);
		switch (op.kind) {
			case "rotate":
				snap = op.deltaDegrees === 180 ? rotateSnapshot(rotateSnapshot(snap, 90), 90) : rotateSnapshot(snap, op.deltaDegrees);
				break;
			case "flip":
				snap = flipSnapshot(snap, op.axis);
				break;
			case "crop":
				snap = applyCropSnapshot(
					snap,
					{
						x: op.left * oriented.width,
						y: op.top * oriented.height,
						width: op.width * oriented.width,
						height: op.height * oriented.height,
					},
					oriented.width,
					oriented.height,
				);
				break;
			case "resize":
				snap = applyResizeSnapshot(snap, op.width, op.height);
				break;
			case "adjust":
				snap = updateAdjustmentsSnapshot(snap, op);
				break;
			case "drawShape": {
				const x1 = op.x1 * oriented.width;
				const y1 = op.y1 * oriented.height;
				const x2 = op.x2 * oriented.width;
				const y2 = op.y2 * oriented.height;
				const strokeWidth = op.strokeWidth ?? Math.max(3, Math.round(Math.min(oriented.width, oriented.height) * 0.006));
				if (op.shape === "line" || op.shape === "arrow") {
					snap = addAnnotationSnapshot(snap, {
						id: `ai-${nonce}-${idx}`,
						kind: op.shape,
						points: [x1, y1, x2, y2],
						color: op.color,
						strokeWidth,
					});
				} else {
					snap = addAnnotationSnapshot(snap, {
						id: `ai-${nonce}-${idx}`,
						kind: op.shape,
						x: Math.min(x1, x2),
						y: Math.min(y1, y2),
						width: Math.abs(x2 - x1),
						height: Math.abs(y2 - y1),
						color: op.color,
						strokeWidth,
						fill: op.fill === true,
					});
				}
				break;
			}
			case "addText":
				snap = addAnnotationSnapshot(snap, {
					id: `ai-${nonce}-${idx}`,
					kind: "text",
					x: op.x * oriented.width,
					y: op.y * oriented.height,
					text: op.text,
					fontSize: op.fontSize ?? Math.max(20, Math.round(Math.min(oriented.width, oriented.height) * 0.045)),
					...(op.fontFamily === undefined ? {} : { fontFamily: op.fontFamily }),
					...(op.bold === undefined ? {} : { bold: op.bold }),
					...(op.italic === undefined ? {} : { italic: op.italic }),
					color: op.color ?? "#ef4444",
				});
				break;
			case "mosaic":
				snap = addAnnotationSnapshot(snap, {
					id: `ai-${nonce}-${idx}`,
					kind: "mosaic",
					x: op.x * oriented.width,
					y: op.y * oriented.height,
					width: op.width * oriented.width,
					height: op.height * oriented.height,
					blockSize: op.blockSize ?? Math.max(10, Math.round(oriented.width * 0.02)),
				});
				break;
		}
	}
	return snap;
}
