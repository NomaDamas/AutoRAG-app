import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type Konva from "konva";
import { Arrow, Ellipse, Group, Image as KonvaImage, Layer, Line, Rect, Stage, Text, Transformer } from "react-konva";
import { renderOrientedSourceCanvas } from "../lib/image-editor-export";
import {
	clampCropRect,
	orientedDimensions,
	type CropRect,
	type ImageAnnotation,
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

export function ImageEditorCanvas({
	image,
	snapshot,
	tool,
	color,
	strokeWidth,
	fill,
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
	const nodeMapRef = useRef<Map<string, Konva.Node>>(new Map());
	const [draftAnnotation, setDraftAnnotation] = useState<ImageAnnotation | null>(null);
	const [cropOrigin, setCropOrigin] = useState<{ readonly x: number; readonly y: number } | null>(null);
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
			onAddAnnotation({
				id: nextAnnotationId(),
				kind: "text",
				x: textEntry.x,
				y: textEntry.y,
				text: trimmed,
				fontSize: Math.max(18, Math.round(Math.min(oriented.width, oriented.height) * 0.045)),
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
			setCropOrigin(pt);
			onCropDraftChange({ x: pt.x, y: pt.y, width: 4, height: 4 });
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
				setDraftAnnotation({ id, kind: "mosaic", x: pt.x, y: pt.y, width: 1, height: 1, blockSize: Math.max(10, Math.round(oriented.width * 0.015)) });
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
			onCropDraftChange(clampCropRect({ x, y, width: Math.abs(dx), height: Math.abs(dy) }, oriented.width, oriented.height));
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
					/>
				);
			}
			case "text":
				return (
					<Text
						key={item.id}
						{...commonProps}
						x={item.x}
						y={item.y}
						text={item.text}
						fontSize={item.fontSize}
						fontStyle="600"
						fill={item.color}
						onDragEnd={(e) => {
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "text" ? { ...prev, x: e.target.x(), y: e.target.y() } : prev,
							);
						}}
					/>
				);
			case "mosaic":
				return (
					<Rect
						key={item.id}
						{...commonProps}
						x={item.width >= 0 ? item.x : item.x + item.width}
						y={item.height >= 0 ? item.y : item.y + item.height}
						width={Math.abs(item.width)}
						height={Math.abs(item.height)}
						fill="rgba(30, 41, 59, 0.72)"
						stroke="#94a3b8"
						strokeWidth={2}
						dash={[6, 4]}
						onDragEnd={(e) => {
							onUpdateAnnotation(item.id, (prev) =>
								prev.kind === "mosaic" ? { ...prev, x: e.target.x(), y: e.target.y() } : prev,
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
						{tool === "crop" && cropDraft !== null ? (
							<Rect
								x={cropDraft.x}
								y={cropDraft.y}
								width={cropDraft.width}
								height={cropDraft.height}
								stroke="#3b82f6"
								strokeWidth={2 / scale}
								dash={[6 / scale, 4 / scale]}
								fill="rgba(59, 130, 246, 0.14)"
								listening={false}
							/>
						) : null}
					</Group>
					<Transformer ref={trRef} rotateEnabled={false} />
				</Layer>
			</Stage>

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
					}}
					className="absolute z-20 min-w-140 rounded-6 border border-accent bg-window/95 px-8 py-4 text-body font-semibold shadow-md outline-none"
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
