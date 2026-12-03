import type { ImageAssetRequest, ImageAssetResult } from "../../../shared/document-editor-contract";
import { exportEditedImageDataUrl } from "./image-editor-export";
import {
	applyImageEditOperations,
	applyResizeSnapshot,
	defaultSaveFormatForExt,
	effectiveDimensions,
	INITIAL_IMAGE_SNAPSHOT,
} from "./image-editor-state";

export function executeImageAssetRequest(
	image: HTMLImageElement,
	ext: string,
	request: ImageAssetRequest,
): ImageAssetResult {
	const w = image.naturalWidth;
	const h = image.naturalHeight;
	switch (request.kind) {
		case "inspect":
			return { kind: "inspect", width: w, height: h, ext };
		case "renderPreview": {
			const maxDim = request.maxDim ?? 1200;
			const scale = Math.min(1, maxDim / Math.max(1, w, h));
			const targetW = Math.max(1, Math.round(w * scale));
			const targetH = Math.max(1, Math.round(h * scale));
			const snap = scale < 1 ? applyResizeSnapshot(INITIAL_IMAGE_SNAPSHOT, targetW, targetH) : INITIAL_IMAGE_SNAPSHOT;
			const dataUrl = exportEditedImageDataUrl(image, snap, "png");
			return { kind: "preview", dataUrl, width: targetW, height: targetH };
		}
		case "applyOps": {
			const snap = applyImageEditOperations(w, h, request.operations);
			const format = request.format ?? defaultSaveFormatForExt(ext);
			const dataUrl = exportEditedImageDataUrl(image, snap, format, request.quality ?? 0.92);
			const dims = effectiveDimensions(w, h, snap);
			return { kind: "rendered", dataUrl, width: dims.width, height: dims.height };
		}
	}
}
