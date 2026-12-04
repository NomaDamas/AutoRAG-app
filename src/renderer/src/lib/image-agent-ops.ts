import type { ImageAssetRequest, ImageAssetResult } from "../../../shared/document-editor-contract";
import { exportEditedImageDataUrl } from "./image-editor-export";
import {
	applyImageEditOperations,
	applyResizeSnapshot,
	effectiveDimensions,
	type ImageSnapshot,
} from "./image-editor-state";

export interface ImageAssetExecution {
	readonly result: ImageAssetResult;
	readonly nextSnapshot?: ImageSnapshot;
}

export function executeImageAssetRequest(
	image: HTMLImageElement,
	ext: string,
	currentSnapshot: ImageSnapshot,
	request: ImageAssetRequest,
): ImageAssetExecution {
	const w = image.naturalWidth;
	const h = image.naturalHeight;
	switch (request.kind) {
		case "inspect": {
			const dims = effectiveDimensions(w, h, currentSnapshot);
			return { result: { kind: "inspect", width: dims.width, height: dims.height, ext } };
		}
		case "renderPreview": {
			const maxDim = request.maxDim ?? 1200;
			const currentDims = effectiveDimensions(w, h, currentSnapshot);
			const scale = Math.min(1, maxDim / Math.max(1, currentDims.width, currentDims.height));
			const targetW = Math.max(1, Math.round(currentDims.width * scale));
			const targetH = Math.max(1, Math.round(currentDims.height * scale));
			const previewSnap = scale < 1 ? applyResizeSnapshot(currentSnapshot, targetW, targetH) : currentSnapshot;
			const dataUrl = exportEditedImageDataUrl(image, previewSnap, "png");
			return { result: { kind: "preview", dataUrl, width: targetW, height: targetH } };
		}
		case "applyOps": {
			const nextSnapshot = applyImageEditOperations(w, h, request.operations, currentSnapshot);
			const dims = effectiveDimensions(w, h, nextSnapshot);
			return {
				result: { kind: "applied", width: dims.width, height: dims.height },
				nextSnapshot,
			};
		}
		case "replaceImage": {
			return {
				result: { kind: "applied", width: w, height: h },
			};
		}
	}
}
