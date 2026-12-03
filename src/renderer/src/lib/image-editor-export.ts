import type { ImageSaveFormat } from "../../../shared/document-editor-contract";
import {
	buildCssFilterString,
	cssFontFamily,
	effectiveDimensions,
	orientedDimensions,
	type ImageAnnotation,
	type ImageSnapshot,
} from "./image-editor-state";

function drawArrowHead(
	ctx: CanvasRenderingContext2D,
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	strokeWidth: number,
): void {
	const angle = Math.atan2(y2 - y1, x2 - x1);
	const headLen = Math.max(12, strokeWidth * 3.5);
	ctx.beginPath();
	ctx.moveTo(x2, y2);
	ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
	ctx.moveTo(x2, y2);
	ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
	ctx.stroke();
}

function drawMosaicRect(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	width: number,
	height: number,
	blockSize: number,
): void {
	const rx = Math.max(0, Math.floor(Math.min(x, x + width)));
	const ry = Math.max(0, Math.floor(Math.min(y, y + height)));
	const rw = Math.min(ctx.canvas.width - rx, Math.ceil(Math.abs(width)));
	const rh = Math.min(ctx.canvas.height - ry, Math.ceil(Math.abs(height)));
	if (rw <= 0 || rh <= 0) return;

	const step = Math.max(4, Math.round(blockSize));
	const imageData = ctx.getImageData(rx, ry, rw, rh);
	const data = imageData.data;

	for (let by = 0; by < rh; by += step) {
		for (let bx = 0; bx < rw; bx += step) {
			const bw = Math.min(step, rw - bx);
			const bh = Math.min(step, rh - by);
			let r = 0;
			let g = 0;
			let b = 0;
			let a = 0;
			let count = 0;
			for (let py = by; py < by + bh; py++) {
				for (let px = bx; px < bx + bw; px++) {
					const idx = (py * rw + px) * 4;
					r += data[idx]!;
					g += data[idx + 1]!;
					b += data[idx + 2]!;
					a += data[idx + 3]!;
					count++;
				}
			}
			if (count === 0) continue;
			const ar = Math.round(r / count);
			const ag = Math.round(g / count);
			const ab = Math.round(b / count);
			const aa = Math.round(a / count);
			for (let py = by; py < by + bh; py++) {
				for (let px = bx; px < bx + bw; px++) {
					const idx = (py * rw + px) * 4;
					data[idx] = ar;
					data[idx + 1] = ag;
					data[idx + 2] = ab;
					data[idx + 3] = aa;
				}
			}
		}
	}
	ctx.putImageData(imageData, rx, ry);
}

function renderAnnotationOnContext(ctx: CanvasRenderingContext2D, item: ImageAnnotation): void {
	ctx.save();
	switch (item.kind) {
		case "pen":
		case "highlighter": {
			if (item.points.length < 4) break;
			ctx.globalAlpha = item.opacity;
			ctx.strokeStyle = item.color;
			ctx.lineWidth = item.strokeWidth;
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			ctx.beginPath();
			ctx.moveTo(item.points[0]!, item.points[1]!);
			for (let i = 2; i < item.points.length; i += 2) {
				ctx.lineTo(item.points[i]!, item.points[i + 1]!);
			}
			ctx.stroke();
			break;
		}
		case "line":
		case "arrow": {
			const [x1, y1, x2, y2] = item.points;
			ctx.strokeStyle = item.color;
			ctx.lineWidth = item.strokeWidth;
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			ctx.beginPath();
			ctx.moveTo(x1, y1);
			ctx.lineTo(x2, y2);
			ctx.stroke();
			if (item.kind === "arrow") {
				drawArrowHead(ctx, x1, y1, x2, y2, item.strokeWidth);
			}
			break;
		}
		case "rect": {
			ctx.strokeStyle = item.color;
			ctx.lineWidth = item.strokeWidth;
			if (item.fill) {
				ctx.fillStyle = item.color;
				ctx.fillRect(item.x, item.y, item.width, item.height);
			} else {
				ctx.strokeRect(item.x, item.y, item.width, item.height);
			}
			break;
		}
		case "ellipse": {
			const cx = item.x + item.width / 2;
			const cy = item.y + item.height / 2;
			const rx = Math.abs(item.width) / 2;
			const ry = Math.abs(item.height) / 2;
			ctx.strokeStyle = item.color;
			ctx.lineWidth = item.strokeWidth;
			ctx.beginPath();
			ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
			if (item.fill) {
				ctx.fillStyle = item.color;
				ctx.fill();
			} else {
				ctx.stroke();
			}
			break;
		}
		case "text": {
			ctx.fillStyle = item.color;
			const weight = item.bold === false ? "400" : "600";
			const style = item.italic ? "italic " : "";
			ctx.font = `${style}${weight} ${item.fontSize}px ${cssFontFamily(item.fontFamily ?? "sans")}`;
			ctx.textBaseline = "top";
			const lines = item.text.split("\n");
			for (let i = 0; i < lines.length; i++) {
				ctx.fillText(lines[i]!, item.x, item.y + i * item.fontSize * 1.25);
			}
			break;
		}
		case "mosaic": {
			drawMosaicRect(ctx, item.x, item.y, item.width, item.height, item.blockSize);
			break;
		}
	}
	ctx.restore();
}

export function createMosaicPatchCanvas(
	source: HTMLCanvasElement,
	x: number,
	y: number,
	width: number,
	height: number,
	blockSize: number,
): HTMLCanvasElement | null {
	const rx = Math.max(0, Math.floor(Math.min(x, x + width)));
	const ry = Math.max(0, Math.floor(Math.min(y, y + height)));
	const rw = Math.min(source.width - rx, Math.ceil(Math.abs(width)));
	const rh = Math.min(source.height - ry, Math.ceil(Math.abs(height)));
	if (rw < 2 || rh < 2) return null;

	const step = Math.max(4, Math.round(blockSize));
	const smallW = Math.max(1, Math.ceil(rw / step));
	const smallH = Math.max(1, Math.ceil(rh / step));

	const tiny = document.createElement("canvas");
	tiny.width = smallW;
	tiny.height = smallH;
	const tinyCtx = tiny.getContext("2d");
	if (tinyCtx === null) return null;
	tinyCtx.imageSmoothingEnabled = true;
	tinyCtx.drawImage(source, rx, ry, rw, rh, 0, 0, smallW, smallH);

	const out = document.createElement("canvas");
	out.width = rw;
	out.height = rh;
	const outCtx = out.getContext("2d");
	if (outCtx === null) return null;
	outCtx.imageSmoothingEnabled = false;
	outCtx.drawImage(tiny, 0, 0, smallW, smallH, 0, 0, rw, rh);
	return out;
}

export function renderOrientedSourceCanvas(image: HTMLImageElement, snapshot: ImageSnapshot): HTMLCanvasElement {
	const oriented = orientedDimensions(image.naturalWidth, image.naturalHeight, snapshot.rotation);
	const base = document.createElement("canvas");
	base.width = oriented.width;
	base.height = oriented.height;
	const ctx = base.getContext("2d");
	if (ctx === null) throw new Error("2D canvas context unavailable.");

	ctx.save();
	ctx.filter = buildCssFilterString(snapshot.adjustments);
	ctx.translate(oriented.width / 2, oriented.height / 2);
	ctx.scale(snapshot.flipH ? -1 : 1, snapshot.flipV ? -1 : 1);
	ctx.rotate((snapshot.rotation * Math.PI) / 180);
	ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
	ctx.restore();
	return base;
}

export function exportEditedImageDataUrl(
	image: HTMLImageElement,
	snapshot: ImageSnapshot,
	format: ImageSaveFormat,
	quality = 0.92,
): string {
	const oriented = renderOrientedSourceCanvas(image, snapshot);
	const oCtx = oriented.getContext("2d");
	if (oCtx === null) throw new Error("2D canvas context unavailable.");

	for (const annotation of snapshot.annotations) {
		renderAnnotationOnContext(oCtx, annotation);
	}

	const crop = snapshot.crop ?? { x: 0, y: 0, width: oriented.width, height: oriented.height };
	const finalSize = effectiveDimensions(image.naturalWidth, image.naturalHeight, snapshot);

	const out = document.createElement("canvas");
	out.width = finalSize.width;
	out.height = finalSize.height;
	const outCtx = out.getContext("2d");
	if (outCtx === null) throw new Error("2D canvas context unavailable.");

	if (format === "jpeg") {
		outCtx.fillStyle = "#ffffff";
		outCtx.fillRect(0, 0, out.width, out.height);
	}
	outCtx.imageSmoothingEnabled = true;
	outCtx.imageSmoothingQuality = "high";
	outCtx.drawImage(oriented, crop.x, crop.y, crop.width, crop.height, 0, 0, out.width, out.height);

	const mime = format === "jpeg" ? "image/jpeg" : format === "webp" ? "image/webp" : "image/png";
	return format === "png" ? out.toDataURL(mime) : out.toDataURL(mime, quality);
}
