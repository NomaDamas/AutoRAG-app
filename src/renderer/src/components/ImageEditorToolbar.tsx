import { useEffect, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import {
	ArrowUpRight,
	Bold,
	Check,
	Circle,
	Crop,
	Download,
	FlipHorizontal2,
	FlipVertical2,
	Grid3X3,
	Highlighter,
	Italic,
	Loader2,
	Minus,
	MousePointer2,
	PenLine,
	Redo2,
	RefreshCcw,
	RotateCcw,
	RotateCw,
	Save,
	Scaling,
	SlidersHorizontal,
	Square,
	Trash2,
	Type,
	Undo2,
	ZoomIn,
	ZoomOut,
} from "lucide-react";
import type { ImageSaveFormat } from "../../../shared/document-editor-contract";
import {
	IMAGE_FONT_FAMILIES,
	type CropRect,
	type ImageAdjustments,
	type ImageFontFamily,
	type ImageTool,
} from "../lib/image-editor-state";
import { cn } from "../lib/cn";
import { AdjustColorPopover, BrushSizePopover, ColorPopover, isBrushTool, ResizePopover, SaveAsPopover } from "./ImageEditorPopovers";

export type CropPreset = "free" | "1:1" | "4:3" | "16:9" | "3:2";
export const CROP_PRESETS: readonly CropPreset[] = ["free", "1:1", "4:3", "16:9", "3:2"];

const TEXT_SIZE_PRESETS = [14, 18, 24, 32, 48, 64, 96] as const;

type OpenPopover = "color" | "adjust" | "resize" | "saveAs" | "brush" | null;

export interface ImageEditorToolbarProps {
	readonly tool: ImageTool;
	readonly color: string;
	readonly strokeWidth: number;
	readonly fill: boolean;
	readonly textFontSize: number;
	readonly textFontFamily: ImageFontFamily;
	readonly textBold: boolean;
	readonly textItalic: boolean;
	readonly showTextControls: boolean;
	readonly adjustments: ImageAdjustments;
	readonly currentWidth: number;
	readonly currentHeight: number;
	readonly canUndo: boolean;
	readonly canRedo: boolean;
	readonly canRevert: boolean;
	readonly dirty: boolean;
	readonly saving: boolean;
	readonly hasSelection: boolean;
	readonly zoomPercent: number;
	readonly defaultSaveFormat: ImageSaveFormat;
	readonly readOnlyOriginal: boolean;
	readonly cropDraft: CropRect | null;
	readonly cropPreset: CropPreset;
	readonly onToolChange: (tool: ImageTool) => void;
	readonly onColorChange: (color: string) => void;
	readonly onStrokeWidthChange: (width: number) => void;
	readonly onFillChange: (fill: boolean) => void;
	readonly onTextFontSizeChange: (size: number) => void;
	readonly onTextFontFamilyChange: (family: ImageFontFamily) => void;
	readonly onTextBoldChange: (bold: boolean) => void;
	readonly onTextItalicChange: (italic: boolean) => void;
	readonly onRotate: (delta: 90 | -90) => void;
	readonly onFlip: (axis: "h" | "v") => void;
	readonly onResize: (width: number, height: number) => void;
	readonly onAdjustChange: (patch: Partial<ImageAdjustments>) => void;
	readonly onAdjustReset: () => void;
	readonly onDeleteSelected: () => void;
	readonly onUndo: () => void;
	readonly onRedo: () => void;
	readonly onRevert: () => void;
	readonly onZoomIn: () => void;
	readonly onZoomOut: () => void;
	readonly onZoomFit: () => void;
	readonly onSave: () => void;
	readonly onExportAs: (format: ImageSaveFormat, quality: number) => void;
	readonly onCropPresetChange: (preset: CropPreset) => void;
	readonly onCropApply: () => void;
	readonly onCropCancel: () => void;
}

const TOOL_BUTTONS: ReadonlyArray<{ readonly id: ImageTool; readonly icon: typeof MousePointer2 }> = [
	{ id: "select", icon: MousePointer2 },
	{ id: "crop", icon: Crop },
	{ id: "pen", icon: PenLine },
	{ id: "highlighter", icon: Highlighter },
	{ id: "line", icon: Minus },
	{ id: "arrow", icon: ArrowUpRight },
	{ id: "rect", icon: Square },
	{ id: "ellipse", icon: Circle },
	{ id: "text", icon: Type },
	{ id: "mosaic", icon: Grid3X3 },
];

export function ImageEditorToolbar(props: ImageEditorToolbarProps): ReactElement {
	const { t } = useTranslation();
	const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
	const togglePopover = (target: Exclude<OpenPopover, null>): void => {
		setOpenPopover((current) => (current === target ? null : target));
	};
	/** Where the brush-size slider opens: under the drawing tool's button, measured when it is clicked. */
	const [brushLeft, setBrushLeft] = useState(12);
	const brushRef = useRef<HTMLDivElement | null>(null);
	// The slider closes on a press anywhere else (the canvas included), so it never covers what is being drawn.
	useEffect(() => {
		if (openPopover !== "brush") return;
		const close = (event: PointerEvent): void => {
			const target = event.target as Node | null;
			if (target !== null && brushRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest("[data-image-tool]") !== null) return;
			setOpenPopover(null);
		};
		document.addEventListener("pointerdown", close, true);
		return () => document.removeEventListener("pointerdown", close, true);
	}, [openPopover]);

	const btnClass =
		"flex size-26 flex-none shrink-0 items-center justify-center rounded-6 border-0 bg-transparent text-ink/80 transition-colors hover:bg-hover hover:text-ink disabled:opacity-35";

	return (
		<div className="relative flex flex-none flex-col border-b border-divider bg-chrome">
			<div
				className="flex h-38 items-center gap-1 overflow-x-auto px-8"
				role="toolbar"
				aria-label={t("documentEditor.image.sidebarTitle")}
				data-image-toolbar="true"
			>
				<div className="flex items-center gap-1">
					{TOOL_BUTTONS.map(({ id, icon: Icon }) => (
						<button
							key={id}
							type="button"
							data-image-tool={id}
							aria-pressed={props.tool === id}
							aria-label={t(`documentEditor.image.tools.${id}`)}
							title={t(`documentEditor.image.tools.${id}`)}
							onClick={(event) => {
								// A drawing tool opens its thickness slider; clicking it again while open closes the slider.
								if (isBrushTool(id)) {
									const button = event.currentTarget;
									const row = button.closest<HTMLElement>("[data-image-toolbar]");
									setBrushLeft(Math.max(8, button.offsetLeft - (row?.scrollLeft ?? 0) - 8));
									setOpenPopover(props.tool === id && openPopover === "brush" ? null : "brush");
								} else {
									setOpenPopover(null);
								}
								props.onToolChange(id);
							}}
							className={cn(btnClass, props.tool === id && "bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent")}
						>
							<Icon size={15} strokeWidth={1.7} />
						</button>
					))}
				</div>

				<span className="mx-2 h-16 w-px flex-none bg-divider" aria-hidden="true" />

				<div className="flex items-center gap-1">
					<button
						type="button"
						data-image-action="color"
						aria-expanded={openPopover === "color"}
						aria-label={t("documentEditor.image.actions.color")}
						title={t("documentEditor.image.actions.color")}
						onClick={() => togglePopover("color")}
						className={cn(btnClass, openPopover === "color" && "bg-hover text-ink")}
					>
						<span
							className="size-14 rounded-full border border-border shadow-xs"
							style={{ backgroundColor: props.color }}
						/>
					</button>

					{props.hasSelection ? (
						<button
							type="button"
							data-image-action="delete-selected"
							aria-label={t("documentEditor.image.actions.deleteSelected")}
							title={t("documentEditor.image.actions.deleteSelected")}
							onClick={props.onDeleteSelected}
							className={cn(btnClass, "text-error hover:bg-error-soft hover:text-error")}
						>
							<Trash2 size={15} strokeWidth={1.7} />
						</button>
					) : null}
				</div>

				<span className="mx-2 h-16 w-px flex-none bg-divider" aria-hidden="true" />

				<div className="relative flex items-center gap-1">
					<button
						type="button"
						data-image-action="rotate-left"
						aria-label={t("documentEditor.image.actions.rotateLeft")}
						title={t("documentEditor.image.actions.rotateLeft")}
						onClick={() => props.onRotate(-90)}
						className={btnClass}
					>
						<RotateCcw size={15} strokeWidth={1.7} />
					</button>
					<button
						type="button"
						data-image-action="rotate-right"
						aria-label={t("documentEditor.image.actions.rotateRight")}
						title={t("documentEditor.image.actions.rotateRight")}
						onClick={() => props.onRotate(90)}
						className={btnClass}
					>
						<RotateCw size={15} strokeWidth={1.7} />
					</button>
					<button
						type="button"
						data-image-action="flip-h"
						aria-label={t("documentEditor.image.actions.flipH")}
						title={t("documentEditor.image.actions.flipH")}
						onClick={() => props.onFlip("h")}
						className={btnClass}
					>
						<FlipHorizontal2 size={15} strokeWidth={1.7} />
					</button>
					<button
						type="button"
						data-image-action="flip-v"
						aria-label={t("documentEditor.image.actions.flipV")}
						title={t("documentEditor.image.actions.flipV")}
						onClick={() => props.onFlip("v")}
						className={btnClass}
					>
						<FlipVertical2 size={15} strokeWidth={1.7} />
					</button>

					<button
						type="button"
						data-image-action="resize"
						aria-expanded={openPopover === "resize"}
						aria-label={t("documentEditor.image.actions.resize")}
						title={t("documentEditor.image.actions.resize")}
						onClick={() => togglePopover("resize")}
						className={cn(btnClass, openPopover === "resize" && "bg-accent-soft text-accent")}
					>
						<Scaling size={14} strokeWidth={1.7} />
					</button>

					<button
						type="button"
						data-image-action="adjust"
						aria-expanded={openPopover === "adjust"}
						aria-label={t("documentEditor.image.actions.adjust")}
						title={t("documentEditor.image.actions.adjust")}
						onClick={() => togglePopover("adjust")}
						className={cn(btnClass, openPopover === "adjust" && "bg-accent-soft text-accent")}
					>
						<SlidersHorizontal size={14} strokeWidth={1.7} />
					</button>
				</div>

				<span className="mx-2 h-16 w-px flex-none bg-divider" aria-hidden="true" />

				<div className="flex items-center gap-1">
					<button
						type="button"
						data-image-action="undo"
						disabled={!props.canUndo}
						aria-label={t("documentEditor.toolbar.undo")}
						title={t("documentEditor.toolbar.undo")}
						onClick={props.onUndo}
						className={btnClass}
					>
						<Undo2 size={15} strokeWidth={1.7} />
					</button>
					<button
						type="button"
						data-image-action="redo"
						disabled={!props.canRedo}
						aria-label={t("documentEditor.toolbar.redo")}
						title={t("documentEditor.toolbar.redo")}
						onClick={props.onRedo}
						className={btnClass}
					>
						<Redo2 size={15} strokeWidth={1.7} />
					</button>
					<button
						type="button"
						data-image-action="revert"
						disabled={!props.canRevert}
						aria-label={t("documentEditor.image.actions.revert")}
						title={t("documentEditor.image.actions.revert")}
						onClick={props.onRevert}
						className={btnClass}
					>
						<RefreshCcw size={14} strokeWidth={1.7} />
					</button>
				</div>

				<div className="min-w-8 flex-1" />

				<div className="flex flex-none shrink-0 items-center gap-1">
					<button
						type="button"
						data-image-action="zoom-out"
						aria-label={t("documentEditor.image.actions.zoomOut")}
						title={t("documentEditor.image.actions.zoomOut")}
						onClick={props.onZoomOut}
						className={btnClass}
					>
						<ZoomOut size={14} strokeWidth={1.7} />
					</button>
					<button
						type="button"
						data-image-action="zoom-fit"
						title={t("documentEditor.image.actions.zoomFit")}
						onClick={props.onZoomFit}
						className="h-26 min-w-44 flex-none shrink-0 whitespace-nowrap rounded-6 border-0 bg-transparent px-4 font-mono text-badge tabular-nums text-ink-body hover:bg-hover hover:text-ink"
					>
						{props.zoomPercent}%
					</button>
					<button
						type="button"
						data-image-action="zoom-in"
						aria-label={t("documentEditor.image.actions.zoomIn")}
						title={t("documentEditor.image.actions.zoomIn")}
						onClick={props.onZoomIn}
						className={btnClass}
					>
						<ZoomIn size={14} strokeWidth={1.7} />
					</button>
				</div>

				<span className="mx-2 h-16 w-px flex-none bg-divider" aria-hidden="true" />

				<div className="flex flex-none shrink-0 items-center gap-3">
					<button
						type="button"
						data-image-action="save-as"
						aria-expanded={openPopover === "saveAs"}
						aria-label={t("documentEditor.image.actions.saveAs")}
						title={t("documentEditor.image.actions.saveAs")}
						onClick={() => togglePopover("saveAs")}
						className={btnClass}
					>
						<Download size={14} strokeWidth={1.7} />
					</button>

					<button
						type="button"
						data-image-action="save"
						disabled={props.saving || (!props.dirty && !props.readOnlyOriginal)}
						onClick={() => {
							if (props.readOnlyOriginal) {
								togglePopover("saveAs");
							} else {
								props.onSave();
							}
						}}
						className={cn(
							"inline-flex h-26 flex-none shrink-0 items-center gap-4 whitespace-nowrap rounded-6 border-0 px-10 text-meta font-medium transition-colors disabled:opacity-40",
							props.dirty
								? "bg-accent text-on-accent hover:bg-accent-hover"
								: "bg-subtle text-ink hover:bg-hover",
						)}
					>
						{props.saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} strokeWidth={1.7} />}
						<span>{t("documentEditor.image.actions.save")}</span>
					</button>
				</div>
			</div>

			{openPopover === "color" ? (
				<div className="absolute top-38 left-12 z-30">
					<ColorPopover color={props.color} fill={props.fill} onColorChange={props.onColorChange} onFillChange={props.onFillChange} />
				</div>
			) : null}
			{openPopover === "brush" && isBrushTool(props.tool) ? (
				<div ref={brushRef} className="absolute top-38 z-30 mt-6" style={{ left: brushLeft }}>
					<BrushSizePopover tool={props.tool} width={props.strokeWidth} color={props.color} onWidthChange={props.onStrokeWidthChange} />
				</div>
			) : null}
			{openPopover === "resize" ? (
				<div className="absolute top-38 right-160 z-30">
					<ResizePopover
						currentWidth={props.currentWidth}
						currentHeight={props.currentHeight}
						onApply={props.onResize}
						onClose={() => setOpenPopover(null)}
					/>
				</div>
			) : null}
			{openPopover === "adjust" ? (
				<div className="absolute top-38 right-120 z-30">
					<AdjustColorPopover
						adjustments={props.adjustments}
						onChange={props.onAdjustChange}
						onReset={props.onAdjustReset}
					/>
				</div>
			) : null}
			{openPopover === "saveAs" ? (
				<div className="absolute top-38 right-12 z-30">
					<SaveAsPopover
						defaultFormat={props.defaultSaveFormat}
						readOnlyOriginal={props.readOnlyOriginal}
						onExport={props.onExportAs}
						onClose={() => setOpenPopover(null)}
					/>
				</div>
			) : null}

			{props.showTextControls && props.tool !== "crop" ? (
				<div
					className="flex h-34 items-center gap-8 border-t border-divider bg-subtle px-12"
					data-image-text-bar="true"
				>
					<select
						aria-label={t("documentEditor.image.text.font")}
						value={props.textFontFamily}
						onChange={(e) => props.onTextFontFamilyChange(e.target.value as ImageFontFamily)}
						className="h-24 rounded-5 border border-border bg-window px-6 text-badge text-ink outline-none focus:border-accent"
					>
						{IMAGE_FONT_FAMILIES.map((family) => (
							<option key={family} value={family}>
								{t(`documentEditor.image.text.fonts.${family}`)}
							</option>
						))}
					</select>

					<div className="flex items-center gap-4">
						<select
							aria-label={t("documentEditor.image.text.size")}
							value={TEXT_SIZE_PRESETS.includes(props.textFontSize as (typeof TEXT_SIZE_PRESETS)[number]) ? props.textFontSize : ""}
							onChange={(e) => {
								const next = Number.parseInt(e.target.value, 10);
								if (Number.isFinite(next)) props.onTextFontSizeChange(next);
							}}
							className="h-24 rounded-5 border border-border bg-window px-6 font-mono text-badge text-ink outline-none focus:border-accent"
						>
							{!TEXT_SIZE_PRESETS.includes(props.textFontSize as (typeof TEXT_SIZE_PRESETS)[number]) ? (
								<option value="">{props.textFontSize}px</option>
							) : null}
							{TEXT_SIZE_PRESETS.map((sz) => (
								<option key={sz} value={sz}>
									{sz}px
								</option>
							))}
						</select>
						<input
							type="number"
							min={10}
							max={160}
							value={props.textFontSize}
							aria-label={t("documentEditor.image.text.size")}
							data-image-text-size="true"
							onChange={(e) => {
								const next = Math.max(10, Math.min(160, Number.parseInt(e.target.value, 10) || 18));
								props.onTextFontSizeChange(next);
							}}
							className="h-24 w-52 rounded-5 border border-border bg-window px-6 font-mono text-badge text-ink outline-none focus:border-accent"
						/>
					</div>

					<button
						type="button"
						aria-pressed={props.textBold}
						aria-label={t("documentEditor.toolbar.bold")}
						title={t("documentEditor.toolbar.bold")}
						onClick={() => props.onTextBoldChange(!props.textBold)}
						className={cn(
							"flex size-24 items-center justify-center rounded-5 border",
							props.textBold
								? "border-accent bg-accent-soft text-accent"
								: "border-border bg-window text-ink-body hover:bg-hover",
						)}
					>
						<Bold size={13} />
					</button>
					<button
						type="button"
						aria-pressed={props.textItalic}
						aria-label={t("documentEditor.toolbar.italic")}
						title={t("documentEditor.toolbar.italic")}
						onClick={() => props.onTextItalicChange(!props.textItalic)}
						className={cn(
							"flex size-24 items-center justify-center rounded-5 border",
							props.textItalic
								? "border-accent bg-accent-soft text-accent"
								: "border-border bg-window text-ink-body hover:bg-hover",
						)}
					>
						<Italic size={13} />
					</button>

					<button
						type="button"
						onClick={() => togglePopover("color")}
						className="inline-flex h-24 items-center gap-6 rounded-5 border border-border bg-window px-8 text-badge text-ink hover:bg-hover"
					>
						<span className="size-12 rounded-full border border-border" style={{ backgroundColor: props.color }} />
						<span className="font-mono uppercase">{props.color}</span>
					</button>
				</div>
			) : null}

			{props.tool === "crop" ? (
				<div
					className="flex h-36 items-center gap-8 border-t border-divider bg-subtle px-12"
					data-image-crop-bar="true"
				>
					<div className="flex items-center gap-4">
						{CROP_PRESETS.map((preset) => (
							<button
								key={preset}
								type="button"
								aria-pressed={props.cropPreset === preset}
								onClick={() => props.onCropPresetChange(preset)}
								className={cn(
									"h-24 rounded-5 border px-8 text-badge font-medium",
									props.cropPreset === preset
										? "border-accent bg-accent-soft text-accent"
										: "border-border bg-window text-ink-body hover:bg-hover",
								)}
							>
								{preset === "free" ? t("documentEditor.image.crop.free") : preset}
							</button>
						))}
					</div>
					{props.cropDraft === null ? (
						<span className="text-badge text-ink-muted">{t("documentEditor.image.crop.hint")}</span>
					) : null}
					<div className="flex-1" />
					<button
						type="button"
						data-image-action="crop-cancel"
						onClick={props.onCropCancel}
						className="h-26 rounded-6 border border-border bg-window px-10 text-meta text-ink-body hover:bg-hover"
					>
						{t("documentEditor.image.crop.cancel")}
					</button>
					<button
						type="button"
						data-image-action="crop-apply"
						disabled={props.cropDraft === null}
						onClick={props.onCropApply}
						className="inline-flex h-26 items-center gap-4 rounded-6 border-0 bg-accent px-12 text-meta font-medium text-on-accent hover:bg-accent-hover disabled:opacity-40"
					>
						<Check size={13} />
						{t("documentEditor.image.crop.apply")}
					</button>
				</div>
			) : null}
		</div>
	);
}
