import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type Konva from "konva";
import { Arrow, Ellipse, Group, Image as KonvaImage, Layer, Line, Rect, Stage, Text, Transformer } from "react-konva";
import { createMosaicPatchCanvas, renderOrientedSourceCanvas } from "../lib/image-editor-export";
import {
	clampCropRect,
	cssFontFamily,
	orientedDimensions,
	type CropRect,
	type ImageAnnotation,
	type ImageFontFamily,
	type ImageSnapshot,
	type ImageTool,
} from "../lib/image-editor-state";
import type { CropPreset } from "./ImageEditorToolbar";

export interface ImageEditorCanvasProps {
	readonly image: HTMLImageElement;
	readonly snapshot: ImageSnapshot;
	readonly tool: ImageTool;
	readonly color: string;
	readonly strokeWidth: number;
	readonly fill: boolean;
	readonly textFontSize: number;
	readonly textFontFamily: ImageFontFamily;
	readonly textBold: boolean;
	readonly textItalic: boolean;
	readonly scale: number;
	readonly selectedId: string | null;
	readonly cropDraft: CropRect | null;
	readonly cropPreset: CropPreset;
	readonly onSelect: (id: string | null) => void;
	readonly onAddAnnotation: (item: ImageAnnotation) => void;
	readonly onUpdateAnnotation: (id: string, updater: (item: ImageAnnotation) => ImageAnnotation) => void;
	readonly onCropDraftChange: (crop: CropRect | null) => void;
}

function cropPresetRatio(preset: CropPreset): number | null {
	switch (preset) {
		case "1:1":
			return 1;
		case "4:3":
			return 4 / 3;
		case "16:9":
			return 16 / 9;
		case "3:2":
			return 3 / 2;
		case "free":
			return null;
	}
}

function nextAnnotationId(): string {
	return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

const ALL_ANCHORS = [
	"top-left",
	"top-center",
	"top-right",
	"middle-right",
	"middle-left",
	"bottom-left",
	"bottom-center",
	"bottom-right",
];

function LiveMosaicNode({
	item,
	baseCanvas,
	draggable,
	selected,
	refCb,
	onClick,
	onCommitRect,
}: {
	readonly item: Extract<ImageAnnotation, { readonly kind: "mosaic" }>;
	readonly baseCanvas: HTMLCanvasElement;
	readonly draggable: boolean;
	readonly selected: boolean;
	readonly refCb: (node: Konva.Node | null) => void;
	readonly onClick: () => void;
	readonly onCommitRect: (x: number, y: number, width: number, height: number) => void;
}): ReactElement {
	const nx = item.width >= 0 ? item.x : item.x + item.width;
	const ny = item.height >= 0 ? item.y : item.y + item.height;
	const nw = Math.max(4, Math.abs(item.width));
	const nh = Math.max(4, Math.abs(item.height));

	const patchCanvas = useMemo(
		() => createMosaicPatchCanvas(baseCanvas, nx, ny, nw, nh, item.blockSize),
		[baseCanvas, nx, ny, nw, nh, item.blockSize],
	);

	if (patchCanvas === null) {
		return <Rect ref={refCb} x={nx} y={ny} width={nw} height={nh} fill="rgba(100,116,139,0.5)" />;
	}

	return (
		<KonvaImage
			ref={refCb}
			image={patchCanvas}
			x={nx}
			y={ny}
			width={nw}
			height={nh}
			imageSmoothingEnabled={false}
			stroke={selected ? "#3b82f6" : undefined}
			strokeWidth={selected ? 2 : 0}
			draggable={draggable}
			onClick={onClick}
			onDragEnd={(e) => {
				onCommitRect(e.target.x(), e.target.y(), nw, nh);
			}}
			onTransformEnd={(e) => {
				const node = e.target;
				const nextW = Math.max(8, node.width() * node.scaleX());
				const nextH = Math.max(8, node.height() * node.scaleY());
				node.scaleX(1);
				node.scaleY(1);
				onCommitRect(node.x(), node.y(), nextW, nextH);
			}}
		/>
	);
}

export function ImageEditorCanvas({
	image,
	snapshot,
	tool,
	color,
	strokeWidth,
	fill,
	textFontSize,
	textFontFamily,
	textBold,
	textItalic,
	scale,
	selectedId,
	cropDraft,
	cropPreset,
	onSelect,
	onAddAnnotation,
	onUpdateAnnotation,
	onCropDraftChange,
}: ImageEditorCanvasProps): ReactElement {
	const { t } = useTranslation();
	const trRef = useRef<Konva.Transformer | null>(null);
	const cropTrRef = useRef<Konva.Transformer | null>(null);
	const cropRectRef = useRef<Konva.Rect | null>(null);
	const nodeMapRef = useRef<Map<string, Konva.Node>>(new Map());
	const [draftAnnotation, setDraftAnnotation] = useState<ImageAnnotation | null>(null);
	const [cropOrigin, setCropOrigin] = useState<{ readonly x: number; readonly y: number } | null>(null);
	const [liveCrop, setLiveCrop] = useState<CropRect | null>(null);
	const [textEntry, setTextEntry] = useState<{ readonly x: number; readonly y: number; readonly value: string } | null>(null);

	const oriented = useMemo(
		() => orientedDimensions(image.naturalWidth, image.naturalHeight, snapshot.rotation),
		[image.naturalWidth, image.naturalHeight, snapshot.rotation],
	);

	const baseCanvas = useMemo(
		() => renderOrientedSourceCanvas(image, snapshot),
		[image, snapshot.rotation, snapshot.flipH, snapshot.flipV, snapshot.adjustments],
	);

	const activeCrop = snapshot.crop;
	const viewX = tool === "crop" || activeCrop === null ? 0 : activeCrop.x;
	const viewY = tool === "crop" || activeCrop === null ? 0 : activeCrop.y;
	const viewW = tool === "crop" || activeCrop === null ? oriented.width : activeCrop.width;
	const viewH = tool === "crop" || activeCrop === null ? oriented.height : activeCrop.height;

	const stageWidth = Math.max(1, Math.round(viewW * scale));
	const stageHeight = Math.max(1, Math.round(viewH * scale));

	const displayedCrop = liveCrop ?? cropDraft;

	useEffect(() => {
		if (tool !== "crop") {
			setLiveCrop(null);
			setCropOrigin(null);
		}
	}, [tool]);

	useEffect(() => {
		const tr = trRef.current;
		if (tr === null) return;
		if (tool !== "select" || selectedId === null) {
			tr.nodes([]);
			tr.getLayer()?.batchDraw();
			return;
		}
		const node = nodeMapRef.current.get(selectedId);
		tr.nodes(node !== undefined ? [node] : []);
		tr.getLayer()?.batchDraw();
	}, [selectedId, tool, snapshot.annotations]);

	useEffect(() => {
		const ctr = cropTrRef.current;
		if (ctr === null) return;
		if (tool === "crop" && cropDraft !== null && cropOrigin === null && cropRectRef.current !== null) {
			ctr.nodes([cropRectRef.current]);
		} else {
			ctr.nodes([]);
		}
		ctr.getLayer()?.batchDraw();
	}, [tool, cropDraft, cropOrigin]);

	const stagePointerInImage = (stage: Konva.Stage): { readonly x: number; readonly y: number } | null => {
		const pos = stage.getPointerPosition();
		if (pos === null) return null;
		return {
			x: pos.x / scale + viewX,
			y: pos.y / scale + viewY,
		};
	};

	const commitTextEntry = (): void => {
		if (textEntry === null) return;
		const trimmed = textEntry.value.trim();
		if (trimmed.length > 0) {
			const id = nextAnnotationId();
			onAddAnnotation({
				id,
				kind: "text",
				x: textEntry.x,
				y: textEntry.y,
				text: trimmed,
				fontSize: textFontSize,
				fontFamily: textFontFamily,
				bold: textBold,
				italic: textItalic,
				color,
			});
		}
		setTextEntry(null);
	};

	const handlePointerDown = (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>): void => {
		const stage = event.target.getStage();
		if (stage === null) return;
		const pt = stagePointerInImage(stage);
		if (pt === null) return;

		if (tool === "select") {
			if (event.target === stage || event.target.name() === "base-image") {
				onSelect(null);
			}
			return;
		}

		onSelect(null);

		if (tool === "crop") {
			if (event.target.name() === "crop-box" || event.target.getParent()?.className === "Transformer") {
				return;
			}
			setCropOrigin(pt);
			setLiveCrop({ x: pt.x, y: pt.y, width: 4, height: 4 });
			return;
		}

		if (tool === "text") {
			return;
		}

		const id = nextAnnotationId();
		switch (tool) {
			case "pen":
				setDraftAnnotation({ id, kind: "pen", points: [pt.x, pt.y, pt.x, pt.y], color, strokeWidth, opacity: 1 });
				break;
			case "highlighter":
				setDraftAnnotation({
					id,
					kind: "highlighter",
					points: [pt.x, pt.y, pt.x, pt.y],
					color,
					strokeWidth: Math.max(14, strokeWidth * 3),
					opacity: 0.38,
				});
				break;
			case "line":
				setDraftAnnotation({ id, kind: "line", points: [pt.x, pt.y, pt.x, pt.y], color, strokeWidth });
				break;
			case "arrow":
				setDraftAnnotation({ id, kind: "arrow", points: [pt.x, pt.y, pt.x, pt.y], color, strokeWidth });
				break;
			case "rect":
				setDraftAnnotation({ id, kind: "rect", x: pt.x, y: pt.y, width: 1, height: 1, color, strokeWidth, fill });
				break;
			case "ellipse":
				setDraftAnnotation({ id, kind: "ellipse", x: pt.x, y: pt.y, width: 1, height: 1, color, strokeWidth, fill });
				break;
			case "mosaic":
				setDraftAnnotation({
					id,
					kind: "mosaic",
					x: pt.x,
					y: pt.y,
					width: 1,
					height: 1,
					blockSize: Math.max(10, Math.round(oriented.width * 0.02)),
				});
				break;
		}
	};

	const handlePointerMove = (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>): void => {
		const stage = event.target.getStage();
		if (stage === null) return;
		const pt = stagePointerInImage(stage);
		if (pt === null) return;

		if (tool === "crop" && cropOrigin !== null) {
			let dx = pt.x - cropOrigin.x;
			let dy = pt.y - cropOrigin.y;
			const ratio = cropPresetRatio(cropPreset);
			if (ratio !== null) {
				const absW = Math.abs(dx);
				const absH = Math.abs(dy);
				if (absW / ratio >= absH) {
					dy = (absW / ratio) * (dy < 0 ? -1 : 1);
				} else {
					dx = absH * ratio * (dx < 0 ? -1 : 1);
				}
			}
			const x = dx >= 0 ? cropOrigin.x : cropOrigin.x + dx;
			const y = dy >= 0 ? cropOrigin.y : cropOrigin.y + dy;
			setLiveCrop(clampCropRect({ x, y, width: Math.abs(dx), height: Math.abs(dy) }, oriented.width, oriented.height));
			return;
		}

		if (draftAnnotation === null) return;
		setDraftAnnotation((current) => {
			if (current === null) return null;
			switch (current.kind) {
				case "pen":
				case "highlighter":
					return { ...current, points: [...current.points, pt.x, pt.y] };
				case "line":
				case "arrow":
					return { ...current, points: [current.points[0], current.points[1], pt.x, pt.y] };
				case "rect":
				case "ellipse":
				case "mosaic":
					return { ...current, width: pt.x - current.x, height: pt.y - current.y };
				case "text":
					return current;
			}
		});
	};

	const handlePointerUp = (): void => {
		if (cropOrigin !== null) {
			setCropOrigin(null);
			if (liveCrop !== null && liveCrop.width >= 8 && liveCrop.height >= 8) {
				onCropDraftChange(liveCrop);
			}
			setLiveCrop(null);
			return;
		}
		if (draftAnnotation === null) return;
		const finished = draftAnnotation;
		setDraftAnnotation(null);
		if (finished.kind === "rect" || finished.kind === "ellipse" || finished.kind === "mosaic") {
			const normX = finished.width >= 0 ? finished.x : finished.x + finished.width;
			const normY = finished.height >= 0 ? finished.y : finished.y + finished.height;
			const normW = Math.abs(finished.width);
			const normH = Math.abs(finished.height);
			if (normW < 4 && normH < 4) return;
			onAddAnnotation({ ...finished, x: normX, y: normY, width: normW, height: normH });
			return;
		}
		onAddAnnotation(finished);
	};

	const handleStageClick = (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>): void => {
		if (tool !== "text") return;
		const stage = event.target.getStage();
		if (stage === null) return;
		const pt = stagePointerInImage(stage);
		if (pt === null) return;
		setTextEntry({ x: pt.x, y: pt.y, value: "" });
	};

	const allAnnotations = draftAnnotation !== null ? [...snapshot.annotations, draftAnnotation] : snapshot.annotations;

	const renderAnnotation = (item: ImageAnnotation): ReactElement => {
		const isDraggable = tool === "select";
		const refCb = (node: Konva.Node | null): void => {
			if (node !== null) nodeMapRef.current.set(item.id, node);
			else nodeMapRef.current.delete(item.id);
		};
		const commonProps = {
			ref: refCb,
			draggable: isDraggable,
			onClick: () => {
				if (tool === "select") onSelect(item.id);
			},
		};

		switch (item.kind) {
			case "pen":
			case "highlighter":
				return (
					<Line
						key={item.id}
						{...commonProps}
						points={[...item.points]}
						stroke={item.color}
						strokeWidth={item.strokeWidth}
						opacity={item.opacity}
						lineCap="round"
						lineJoin="round"
						tension={0.3}
						onDragEnd={(e) => {
							const dx = e.target.x();
							const dy = e.target.y();
							e.target.position({ x: 0, y: 0 });
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "pen" || prev.kind === "highlighter"
									? { ...prev, points: prev.points.map((v, idx) => (idx % 2 === 0 ? v + dx : v + dy)) }
									: prev,
							);
						}}
					/>
				);
			case "line":
				return (
					<Line
						key={item.id}
						{...commonProps}
						points={[...item.points]}
						stroke={item.color}
						strokeWidth={item.strokeWidth}
						lineCap="round"
						hitStrokeWidth={Math.max(12, item.strokeWidth * 2)}
						onDragEnd={(e) => {
							const dx = e.target.x();
							const dy = e.target.y();
							e.target.position({ x: 0, y: 0 });
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "line"
									? { ...prev, points: [prev.points[0] + dx, prev.points[1] + dy, prev.points[2] + dx, prev.points[3] + dy] }
									: prev,
							);
						}}
					/>
				);
			case "arrow":
				return (
					<Arrow
						key={item.id}
						{...commonProps}
						points={[...item.points]}
						stroke={item.color}
						fill={item.color}
						strokeWidth={item.strokeWidth}
						pointerLength={Math.max(12, item.strokeWidth * 3)}
						pointerWidth={Math.max(10, item.strokeWidth * 2.5)}
						lineCap="round"
						hitStrokeWidth={Math.max(12, item.strokeWidth * 2)}
						onDragEnd={(e) => {
							const dx = e.target.x();
							const dy = e.target.y();
							e.target.position({ x: 0, y: 0 });
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "arrow"
									? { ...prev, points: [prev.points[0] + dx, prev.points[1] + dy, prev.points[2] + dx, prev.points[3] + dy] }
									: prev,
							);
						}}
					/>
				);
			case "rect":
				return (
					<Rect
						key={item.id}
						{...commonProps}
						x={item.width >= 0 ? item.x : item.x + item.width}
						y={item.height >= 0 ? item.y : item.y + item.height}
						width={Math.abs(item.width)}
						height={Math.abs(item.height)}
						stroke={item.color}
						strokeWidth={item.strokeWidth}
						{...(item.fill ? { fill: item.color } : {})}
						onDragEnd={(e) => {
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "rect" ? { ...prev, x: e.target.x(), y: e.target.y() } : prev,
							);
						}}
						onTransformEnd={(e) => {
							const node = e.target;
							const nextW = Math.max(4, node.width() * node.scaleX());
							const nextH = Math.max(4, node.height() * node.scaleY());
							node.scaleX(1);
							node.scaleY(1);
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "rect" ? { ...prev, x: node.x(), y: node.y(), width: nextW, height: nextH } : prev,
							);
						}}
					/>
				);
			case "ellipse": {
				const rx = Math.abs(item.width) / 2;
				const ry = Math.abs(item.height) / 2;
				const cx = item.x + item.width / 2;
				const cy = item.y + item.height / 2;
				return (
					<Ellipse
						key={item.id}
						{...commonProps}
						x={cx}
						y={cy}
						radiusX={Math.max(1, rx)}
						radiusY={Math.max(1, ry)}
						stroke={item.color}
						strokeWidth={item.strokeWidth}
						{...(item.fill ? { fill: item.color } : {})}
						onDragEnd={(e) => {
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "ellipse"
									? { ...prev, x: e.target.x() - Math.abs(prev.width) / 2, y: e.target.y() - Math.abs(prev.height) / 2 }
									: prev,
							);
						}}
						onTransformEnd={(e) => {
							const node = e.target as Konva.Ellipse;
							const nextW = Math.max(4, node.radiusX() * 2 * node.scaleX());
							const nextH = Math.max(4, node.radiusY() * 2 * node.scaleY());
							node.scaleX(1);
							node.scaleY(1);
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "ellipse"
									? { ...prev, x: node.x() - nextW / 2, y: node.y() - nextH / 2, width: nextW, height: nextH }
									: prev,
							);
						}}
					/>
				);
			}
			case "text": {
				const weight = item.bold === false ? "normal" : "bold";
				const styleStr = item.italic ? (weight === "bold" ? "italic bold" : "italic") : weight;
				return (
					<Text
						key={item.id}
						{...commonProps}
						x={item.x}
						y={item.y}
						text={item.text}
						fontSize={item.fontSize}
						fontFamily={cssFontFamily(item.fontFamily ?? "sans")}
						fontStyle={styleStr}
						fill={item.color}
						onDragEnd={(e) => {
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "text" ? { ...prev, x: e.target.x(), y: e.target.y() } : prev,
							);
						}}
						onTransformEnd={(e) => {
							const node = e.target;
							const nextSize = Math.max(10, Math.min(160, Math.round(item.fontSize * Math.max(node.scaleX(), node.scaleY()))));
							node.scaleX(1);
							node.scaleY(1);
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "text" ? { ...prev, x: node.x(), y: node.y(), fontSize: nextSize } : prev,
							);
						}}
					/>
				);
			}
			case "mosaic":
				return (
					<LiveMosaicNode
						key={item.id}
						item={item}
						baseCanvas={baseCanvas}
						draggable={isDraggable}
						selected={selectedId === item.id}
						refCb={refCb}
						onClick={() => {
							if (tool === "select") onSelect(item.id);
						}}
						onCommitRect={(x, y, width, height) => {
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "mosaic" ? { ...prev, x, y, width, height } : prev,
							);
						}}
					/>
				);
		}
	};

	return (
		<div
			className="relative inline-block shadow-md"
			style={{
				width: stageWidth,
				height: stageHeight,
				backgroundImage:
					"linear-gradient(45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.14) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.14) 75%)",
				backgroundSize: "16px 16px",
				backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
				cursor: tool === "select" ? "default" : tool === "text" ? "text" : "crosshair",
			}}
			data-image-stage="true"
		>
			<Stage
				width={stageWidth}
				height={stageHeight}
				onClick={handleStageClick}
				onTap={handleStageClick}
				onMouseDown={handlePointerDown}
				onMouseMove={handlePointerMove}
				onMouseUp={handlePointerUp}
				onTouchStart={handlePointerDown}
				onTouchMove={handlePointerMove}
				onTouchEnd={handlePointerUp}
			>
				<Layer>
					<Group scaleX={scale} scaleY={scale} x={-viewX * scale} y={-viewY * scale}>
						<KonvaImage name="base-image" image={baseCanvas} width={oriented.width} height={oriented.height} />
						{allAnnotations.map(renderAnnotation)}

						{tool === "crop" && displayedCrop !== null ? (
							<>
								<Rect x={0} y={0} width={oriented.width} height={displayedCrop.y} fill="rgba(0,0,0,0.45)" listening={false} />
								<Rect
									x={0}
									y={displayedCrop.y + displayedCrop.height}
									width={oriented.width}
									height={Math.max(0, oriented.height - (displayedCrop.y + displayedCrop.height))}
									fill="rgba(0,0,0,0.45)"
									listening={false}
								/>
								<Rect x={0} y={displayedCrop.y} width={displayedCrop.x} height={displayedCrop.height} fill="rgba(0,0,0,0.45)" listening={false} />
								<Rect
									x={displayedCrop.x + displayedCrop.width}
									y={displayedCrop.y}
									width={Math.max(0, oriented.width - (displayedCrop.x + displayedCrop.width))}
									height={displayedCrop.height}
									fill="rgba(0,0,0,0.45)"
									listening={false}
								/>
								<Rect
									ref={cropRectRef}
									name="crop-box"
									x={displayedCrop.x}
									y={displayedCrop.y}
									width={displayedCrop.width}
									height={displayedCrop.height}
									stroke="#ffffff"
									strokeWidth={2 / scale}
									fill="rgba(255,255,255,0.02)"
									draggable={cropOrigin === null}
									dragBoundFunc={(pos) => {
										const maxX = Math.max(0, (oriented.width - displayedCrop.width) * scale);
										const maxY = Math.max(0, (oriented.height - displayedCrop.height) * scale);
										return {
											x: Math.max(0, Math.min(pos.x, maxX)),
											y: Math.max(0, Math.min(pos.y, maxY)),
										};
									}}
									onDragEnd={(e) => {
										const next = clampCropRect(
											{ x: e.target.x(), y: e.target.y(), width: displayedCrop.width, height: displayedCrop.height },
											oriented.width,
											oriented.height,
										);
										onCropDraftChange(next);
									}}
									onTransformEnd={(e) => {
										const node = e.target;
										const nextW = Math.max(8, node.width() * node.scaleX());
										const nextH = Math.max(8, node.height() * node.scaleY());
										node.scaleX(1);
										node.scaleY(1);
										const next = clampCropRect(
											{ x: node.x(), y: node.y(), width: nextW, height: nextH },
											oriented.width,
											oriented.height,
										);
										onCropDraftChange(next);
									}}
								/>
							</>
						) : null}
					</Group>
					<Transformer ref={trRef} rotateEnabled={false} enabledAnchors={ALL_ANCHORS} />
					<Transformer
						ref={cropTrRef}
						rotateEnabled={false}
						keepRatio={cropPreset !== "free"}
						enabledAnchors={ALL_ANCHORS}
						anchorSize={9}
						anchorCornerRadius={2}
						anchorFill="#ffffff"
						anchorStroke="#3b82f6"
						borderStroke="#3b82f6"
						boundBoxFunc={(oldBox, newBox) => {
							if (newBox.width < 12 || newBox.height < 12) return oldBox;
							if (newBox.x < 0 || newBox.y < 0 || newBox.x + newBox.width > stageWidth + 1 || newBox.y + newBox.height > stageHeight + 1) {
								return oldBox;
							}
							return newBox;
						}}
					/>
				</Layer>
			</Stage>

			{tool === "crop" && displayedCrop !== null ? (
				<div
					data-crop-dimensions-pill="true"
					className="pointer-events-none absolute z-20 -translate-x-1/2 rounded-full bg-black/75 px-10 py-3 font-mono text-badge font-medium whitespace-nowrap text-white shadow-sm"
					style={{
						left: Math.round((displayedCrop.x + displayedCrop.width / 2 - viewX) * scale),
						top: Math.min(stageHeight + 8, Math.round((displayedCrop.y + displayedCrop.height - viewY) * scale) + 8),
					}}
				>
					{Math.round(displayedCrop.width)} × {Math.round(displayedCrop.height)} px
				</div>
			) : null}

			{textEntry !== null ? (
				<input
					type="text"
					autoFocus
					value={textEntry.value}
					placeholder={t("documentEditor.image.text.placeholder")}
					data-image-text-input="true"
					style={{
						left: Math.max(4, Math.round((textEntry.x - viewX) * scale)),
						top: Math.max(4, Math.round((textEntry.y - viewY) * scale)),
						color,
						fontFamily: cssFontFamily(textFontFamily),
						fontSize: Math.max(12, Math.round(textFontSize * scale)),
						fontWeight: textBold ? 600 : 400,
						fontStyle: textItalic ? "italic" : "normal",
					}}
					className="absolute z-20 min-w-140 rounded-6 border border-accent bg-window/95 px-8 py-4 shadow-md outline-none"
					onChange={(e) => setTextEntry((cur) => (cur === null ? null : { ...cur, value: e.target.value }))}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							commitTextEntry();
						} else if (e.key === "Escape") {
							e.preventDefault();
							setTextEntry(null);
						}
					}}
					onBlur={commitTextEntry}
				/>
			) : null}
		</div>
	);
}
