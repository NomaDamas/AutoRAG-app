import { useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Check, Lock, RotateCcw, Unlock } from "lucide-react";
import type { ImageSaveFormat } from "../../../shared/document-editor-contract";
import { DEFAULT_ADJUSTMENTS, type ImageAdjustments, type ImageTool } from "../lib/image-editor-state";
import { cn } from "../lib/cn";
import { RgbColorPicker } from "./RgbColorPicker";

export const SWATCH_COLORS = [
	"#ef4444",
	"#f97316",
	"#eab308",
	"#22c55e",
	"#3b82f6",
	"#8b5cf6",
	"#111827",
	"#ffffff",
] as const;

/** The tools that draw a line; each keeps its own thickness, set on the slider that opens under its button. */
export const BRUSH_TOOLS = ["pen", "highlighter", "line", "arrow", "rect", "ellipse"] as const;
export type BrushTool = (typeof BRUSH_TOOLS)[number];
export const BRUSH_WIDTH_MIN = 1;
export const BRUSH_WIDTH_MAX = 48;
export const DEFAULT_BRUSH_WIDTHS: Readonly<Record<BrushTool, number>> = {
	pen: 4,
	highlighter: 16,
	line: 4,
	arrow: 4,
	rect: 4,
	ellipse: 4,
};

export function isBrushTool(tool: ImageTool): tool is BrushTool {
	return (BRUSH_TOOLS as readonly string[]).includes(tool);
}

export interface ColorPopoverProps {
	readonly color: string;
	readonly fill: boolean;
	readonly onColorChange: (color: string) => void;
	readonly onFillChange: (fill: boolean) => void;
}

export function ColorPopover({ color, fill, onColorChange, onFillChange }: ColorPopoverProps): ReactElement {
	const { t } = useTranslation();
	return (
		<div
			className="absolute top-full left-0 z-30 mt-6 w-240 rounded-10 border border-border bg-window p-12 shadow-lg"
			data-image-popover="color"
		>
			<div className="mb-10">
				<RgbColorPicker color={color} onChange={onColorChange} />
			</div>
			<div className="mb-10 grid grid-cols-8 gap-4">
				{SWATCH_COLORS.map((hex) => {
					const selected = color.toLowerCase() === hex;
					const lightSwatch = hex === "#ffffff" || hex === "#eab308";
					return (
						<button
							key={hex}
							type="button"
							aria-label={hex}
							aria-pressed={selected}
							className="flex size-22 items-center justify-center rounded-5 border border-border transition-transform hover:scale-105"
							style={{ backgroundColor: hex }}
							onClick={() => onColorChange(hex)}
						>
							{selected ? <Check size={11} strokeWidth={2.5} className={lightSwatch ? "text-black" : "text-white"} /> : null}
						</button>
					);
				})}
			</div>
			<label className="flex cursor-pointer items-center gap-8 text-meta text-ink">
				<input
					type="checkbox"
					checked={fill}
					onChange={(e) => onFillChange(e.target.checked)}
					className="accent-accent"
				/>
				<span>{t("documentEditor.image.actions.fill")}</span>
			</label>
		</div>
	);
}

export interface BrushSizePopoverProps {
	readonly tool: BrushTool;
	readonly width: number;
	readonly color: string;
	readonly onWidthChange: (width: number) => void;
}

/** The thickness of one drawing tool: a slider, the value, and a dot drawn at that size in the current color. */
export function BrushSizePopover({ tool, width, color, onWidthChange }: BrushSizePopoverProps): ReactElement {
	const { t } = useTranslation();
	const dot = Math.min(width, 28);
	return (
		<div className="w-232 rounded-10 border border-border bg-window p-12 shadow-lg" data-image-popover="brush-size">
			<div className="mb-8 flex items-center justify-between text-meta">
				<span className="font-medium text-ink">{t(`documentEditor.image.tools.${tool}`)}</span>
				<span className="tabular-nums text-ink-muted">{t("documentEditor.image.brush.value", { size: width })}</span>
			</div>
			<div className="flex items-center gap-10">
				<input
					type="range"
					min={BRUSH_WIDTH_MIN}
					max={BRUSH_WIDTH_MAX}
					step={1}
					value={width}
					aria-label={t("documentEditor.image.brush.size")}
					className="min-w-0 flex-1 accent-accent"
					onChange={(event) => onWidthChange(Number(event.target.value))}
				/>
				<span className="flex size-32 flex-none items-center justify-center rounded-6 border border-divider bg-window" aria-hidden="true">
					<span
						className="rounded-full"
						style={{ width: dot, height: dot, backgroundColor: color, opacity: tool === "highlighter" ? 0.38 : 1 }}
					/>
				</span>
			</div>
		</div>
	);
}

export interface AdjustPopoverProps {
	readonly adjustments: ImageAdjustments;
	readonly onChange: (patch: Partial<ImageAdjustments>) => void;
	readonly onReset: () => void;
}

export function AdjustColorPopover({ adjustments, onChange, onReset }: AdjustPopoverProps): ReactElement {
	const { t } = useTranslation();
	const sliders: ReadonlyArray<{
		readonly key: "brightness" | "contrast" | "saturation" | "blur";
		readonly label: string;
		readonly min: number;
		readonly max: number;
		readonly value: number;
	}> = [
		{ key: "brightness", label: t("documentEditor.image.adjust.brightness"), min: -100, max: 100, value: adjustments.brightness },
		{ key: "contrast", label: t("documentEditor.image.adjust.contrast"), min: -100, max: 100, value: adjustments.contrast },
		{ key: "saturation", label: t("documentEditor.image.adjust.saturation"), min: -100, max: 100, value: adjustments.saturation },
		{ key: "blur", label: t("documentEditor.image.adjust.blur"), min: 0, max: 20, value: adjustments.blur },
	];
	const isDefault =
		adjustments.brightness === DEFAULT_ADJUSTMENTS.brightness &&
		adjustments.contrast === DEFAULT_ADJUSTMENTS.contrast &&
		adjustments.saturation === DEFAULT_ADJUSTMENTS.saturation &&
		adjustments.blur === DEFAULT_ADJUSTMENTS.blur &&
		adjustments.grayscale === DEFAULT_ADJUSTMENTS.grayscale &&
		adjustments.sepia === DEFAULT_ADJUSTMENTS.sepia;

	return (
		<div
			className="absolute top-full right-0 z-30 mt-6 w-260 rounded-10 border border-border bg-window p-12 shadow-lg"
			data-image-popover="adjust"
		>
			<div className="mb-10 flex items-center justify-between">
				<span className="text-meta font-semibold text-ink">{t("documentEditor.image.adjust.title")}</span>
				<button
					type="button"
					disabled={isDefault}
					onClick={onReset}
					className="inline-flex h-24 items-center gap-4 rounded-6 border-0 bg-transparent px-6 text-badge text-ink-muted hover:bg-hover hover:text-ink disabled:opacity-40"
				>
					<RotateCcw size={12} />
					{t("documentEditor.image.adjust.reset")}
				</button>
			</div>
			<div className="flex flex-col gap-8">
				{sliders.map((slider) => (
					<label key={slider.key} className="flex flex-col gap-3">
						<div className="flex items-center justify-between text-badge">
							<span className="text-ink-body">{slider.label}</span>
							<span className="font-mono tabular-nums text-ink-muted">{slider.value}</span>
						</div>
						<input
							type="range"
							min={slider.min}
							max={slider.max}
							value={slider.value}
							data-adjust-slider={slider.key}
							onChange={(e) => onChange({ [slider.key]: Number(e.target.value) })}
							className="w-full accent-accent"
						/>
					</label>
				))}
			</div>
			<div className="mt-10 flex items-center gap-6 border-t border-divider pt-10">
				<button
					type="button"
					aria-pressed={adjustments.grayscale}
					onClick={() => onChange({ grayscale: !adjustments.grayscale })}
					className={cn(
						"h-26 flex-1 rounded-6 border text-badge font-medium transition-colors",
						adjustments.grayscale
							? "border-accent bg-accent-soft text-accent"
							: "border-border bg-transparent text-ink-body hover:bg-hover",
					)}
				>
					{t("documentEditor.image.adjust.grayscale")}
				</button>
				<button
					type="button"
					aria-pressed={adjustments.sepia}
					onClick={() => onChange({ sepia: !adjustments.sepia })}
					className={cn(
						"h-26 flex-1 rounded-6 border text-badge font-medium transition-colors",
						adjustments.sepia
							? "border-accent bg-accent-soft text-accent"
							: "border-border bg-transparent text-ink-body hover:bg-hover",
					)}
				>
					{t("documentEditor.image.adjust.sepia")}
				</button>
			</div>
		</div>
	);
}

export interface ResizePopoverProps {
	readonly currentWidth: number;
	readonly currentHeight: number;
	readonly onApply: (width: number, height: number) => void;
	readonly onClose: () => void;
}

export function ResizePopover({ currentWidth, currentHeight, onApply, onClose }: ResizePopoverProps): ReactElement {
	const { t } = useTranslation();
	const [width, setWidth] = useState(currentWidth);
	const [height, setHeight] = useState(currentHeight);
	const [lockAspect, setLockAspect] = useState(true);
	const aspect = currentHeight > 0 ? currentWidth / currentHeight : 1;

	useEffect(() => {
		setWidth(currentWidth);
		setHeight(currentHeight);
	}, [currentWidth, currentHeight]);

	const handleWidthChange = (raw: string): void => {
		const nextW = Math.max(1, Math.min(16384, Number.parseInt(raw, 10) || 1));
		setWidth(nextW);
		if (lockAspect) setHeight(Math.max(1, Math.round(nextW / aspect)));
	};

	const handleHeightChange = (raw: string): void => {
		const nextH = Math.max(1, Math.min(16384, Number.parseInt(raw, 10) || 1));
		setHeight(nextH);
		if (lockAspect) setWidth(Math.max(1, Math.round(nextH * aspect)));
	};

	const applyScale = (factor: number): void => {
		setWidth(Math.max(1, Math.round(currentWidth * factor)));
		setHeight(Math.max(1, Math.round(currentHeight * factor)));
	};

	return (
		<div
			className="absolute top-full right-0 z-30 mt-6 w-250 rounded-10 border border-border bg-window p-12 shadow-lg"
			data-image-popover="resize"
		>
			<div className="mb-10 flex items-center justify-between">
				<span className="text-meta font-semibold text-ink">{t("documentEditor.image.resize.title")}</span>
				<button
					type="button"
					aria-pressed={lockAspect}
					aria-label={t("documentEditor.image.resize.lockAspect")}
					title={t("documentEditor.image.resize.lockAspect")}
					onClick={() => setLockAspect((v) => !v)}
					className={cn(
						"flex size-24 items-center justify-center rounded-6 border-0",
						lockAspect ? "bg-accent-soft text-accent" : "bg-transparent text-ink-muted hover:bg-hover",
					)}
				>
					{lockAspect ? <Lock size={13} /> : <Unlock size={13} />}
				</button>
			</div>
			<div className="mb-8 grid grid-cols-2 gap-8">
				<label className="flex flex-col gap-3 text-badge text-ink-muted">
					<span>{t("documentEditor.image.resize.width")}</span>
					<input
						type="number"
						min={1}
						max={16384}
						value={width}
						onChange={(e) => handleWidthChange(e.target.value)}
						className="h-28 rounded-6 border border-border bg-input px-8 font-mono text-meta text-ink outline-none focus:border-accent"
					/>
				</label>
				<label className="flex flex-col gap-3 text-badge text-ink-muted">
					<span>{t("documentEditor.image.resize.height")}</span>
					<input
						type="number"
						min={1}
						max={16384}
						value={height}
						onChange={(e) => handleHeightChange(e.target.value)}
						className="h-28 rounded-6 border border-border bg-input px-8 font-mono text-meta text-ink outline-none focus:border-accent"
					/>
				</label>
			</div>
			<div className="mb-10 flex items-center gap-4">
				{[0.5, 0.75, 1, 2].map((factor) => (
					<button
						key={factor}
						type="button"
						onClick={() => applyScale(factor)}
						className="h-24 flex-1 rounded-5 border border-border bg-transparent text-badge text-ink-body hover:bg-hover"
					>
						{Math.round(factor * 100)}%
					</button>
				))}
			</div>
			<div className="flex items-center justify-end gap-6">
				<button
					type="button"
					onClick={onClose}
					className="h-26 rounded-6 border border-border bg-transparent px-10 text-meta text-ink-body hover:bg-hover"
				>
					{t("documentEditor.image.crop.cancel")}
				</button>
				<button
					type="button"
					onClick={() => {
						onApply(width, height);
						onClose();
					}}
					className="h-26 rounded-6 border-0 bg-accent px-12 text-meta font-medium text-on-accent hover:bg-accent-hover"
				>
					{t("documentEditor.image.resize.apply")}
				</button>
			</div>
		</div>
	);
}

export interface SaveAsPopoverProps {
	readonly defaultFormat: ImageSaveFormat;
	readonly readOnlyOriginal: boolean;
	readonly onExport: (format: ImageSaveFormat, quality: number) => void;
	readonly onClose: () => void;
}

export function SaveAsPopover({ defaultFormat, readOnlyOriginal, onExport, onClose }: SaveAsPopoverProps): ReactElement {
	const { t } = useTranslation();
	const [format, setFormat] = useState<ImageSaveFormat>(defaultFormat);
	const [quality, setQuality] = useState(92);

	return (
		<div
			className="absolute top-full right-0 z-30 mt-6 w-250 rounded-10 border border-border bg-window p-12 shadow-lg"
			data-image-popover="saveAs"
		>
			<div className="mb-8 text-meta font-semibold text-ink">{t("documentEditor.image.saveAs.title")}</div>
			{readOnlyOriginal ? (
				<p className="mb-8 text-badge leading-[1.4] text-ink-muted">{t("documentEditor.image.saveAs.readOnlyHint")}</p>
			) : null}
			<div className="mb-10 flex items-center gap-4">
				{(["png", "jpeg", "webp"] as const).map((fmt) => (
					<button
						key={fmt}
						type="button"
						aria-pressed={format === fmt}
						onClick={() => setFormat(fmt)}
						className={cn(
							"h-26 flex-1 rounded-6 border text-badge font-medium uppercase",
							format === fmt
								? "border-accent bg-accent-soft text-accent"
								: "border-border bg-transparent text-ink-body hover:bg-hover",
						)}
					>
						{fmt === "jpeg" ? "JPG" : fmt}
					</button>
				))}
			</div>
			{format !== "png" ? (
				<label className="mb-10 flex flex-col gap-3">
					<div className="flex items-center justify-between text-badge">
						<span className="text-ink-body">{t("documentEditor.image.saveAs.quality")}</span>
						<span className="font-mono tabular-nums text-ink-muted">{quality}%</span>
					</div>
					<input
						type="range"
						min={40}
						max={100}
						value={quality}
						onChange={(e) => setQuality(Number(e.target.value))}
						className="w-full accent-accent"
					/>
				</label>
			) : null}
			<div className="flex items-center justify-end gap-6">
				<button
					type="button"
					onClick={onClose}
					className="h-26 rounded-6 border border-border bg-transparent px-10 text-meta text-ink-body hover:bg-hover"
				>
					{t("documentEditor.image.crop.cancel")}
				</button>
				<button
					type="button"
					onClick={() => {
						onExport(format, quality / 100);
						onClose();
					}}
					className="h-26 rounded-6 border-0 bg-accent px-12 text-meta font-medium text-on-accent hover:bg-accent-hover"
				>
					{t("documentEditor.image.saveAs.export")}
				</button>
			</div>
		</div>
	);
}
