import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { Type } from "typebox";
import type {
	ImageAssetRequest,
	ImageAssetResult,
	ImageChangedEvent,
	ImageEditOperation,
	ImageSaveFormat,
} from "../../shared/document-editor-contract";
import { saveEditedImage } from "../image-editor-io";

function jsonResult(payload: unknown): AgentToolResult<undefined> {
	return {
		content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
		details: undefined,
	};
}

function defaultFormatFor(filePath: string): ImageSaveFormat {
	const ext = extname(filePath).slice(1).toLowerCase();
	if (ext === "jpg" || ext === "jpeg" || ext === "jfif") return "jpeg";
	if (ext === "webp") return "webp";
	return "png";
}

export interface ImageAgentToolsInput {
	readonly targetPath: string;
	readonly cancelled: () => boolean;
	readonly supportsImage?: boolean;
	readonly renderImageAsset?: (request: ImageAssetRequest) => Promise<ImageAssetResult>;
	readonly onImageChanged?: (event: ImageChangedEvent) => void;
}

const unit = (description: string) => Type.Number({ minimum: 0, maximum: 1, description });

export function createImageAgentTools(input: ImageAgentToolsInput): readonly ToolDefinition[] {
	const { targetPath, cancelled, renderImageAsset, onImageChanged } = input;
	const supportsImage = input.supportsImage ?? true;

	const assertActive = (): void => {
		if (cancelled()) throw new Error("The image edit was cancelled.");
	};

	const requireAssetRenderer = (): ((request: ImageAssetRequest) => Promise<ImageAssetResult>) => {
		if (renderImageAsset === undefined) {
			throw new Error("Image editor renderer bridge is not available in this session.");
		}
		return renderImageAsset;
	};

	const applyAndSave = async (operations: readonly ImageEditOperation[]): Promise<AgentToolResult<undefined>> => {
		assertActive();
		const render = requireAssetRenderer();
		const format = defaultFormatFor(targetPath);
		const result = await render({ kind: "applyOps", path: targetPath, operations, format, quality: 0.92 });
		if (result.kind !== "rendered") throw new Error("Unexpected image renderer response.");
		const saved = await saveEditedImage({ path: targetPath, dataUrl: result.dataUrl, force: true });
		if (!saved.ok) throw new Error("Could not save edited image.");
		onImageChanged?.({
			path: saved.path,
			size: saved.size,
			modifiedAt: saved.modifiedAt,
			mtimeMs: saved.mtimeMs,
			source: "ai",
		});
		return jsonResult({
			ok: true,
			width: result.width,
			height: result.height,
			sizeBytes: saved.size,
			nextStep: "Call image_render_preview to visually verify the edited image.",
		});
	};

	const inspectTool = defineTool({
		name: "image_inspect",
		label: "Inspect image",
		description: "Returns the target image's pixel dimensions, format, and file size.",
		parameters: Type.Object({}),
		async execute() {
			assertActive();
			const info = await stat(targetPath);
			const render = requireAssetRenderer();
			const inspected = await render({ kind: "inspect", path: targetPath });
			if (inspected.kind !== "inspect") throw new Error("Unexpected inspect result.");
			return jsonResult({
				path: targetPath,
				width: inspected.width,
				height: inspected.height,
				ext: inspected.ext,
				sizeBytes: info.size,
			});
		},
	});

	const renderPreviewTool = defineTool({
		name: "image_render_preview",
		label: "Render image preview",
		description: "Renders the current image on disk into visual context so you can inspect layout and verify edits.",
		parameters: Type.Object({
			maxDim: Type.Optional(Type.Integer({ minimum: 256, maximum: 2048, description: "Max preview dimension in px (default 1200)." })),
		}),
		async execute(_toolCallId, params) {
			assertActive();
			const render = requireAssetRenderer();
			const preview = await render({
				kind: "renderPreview",
				path: targetPath,
				...(params.maxDim === undefined ? {} : { maxDim: params.maxDim }),
			});
			if (preview.kind !== "preview") throw new Error("Unexpected preview result.");
			const base64 = preview.dataUrl.slice(preview.dataUrl.indexOf(",") + 1);
			const content: AgentToolResult<undefined>["content"] = [
				{ type: "text", text: JSON.stringify({ width: preview.width, height: preview.height }) },
			];
			if (supportsImage) {
				content.push({ type: "image", data: base64, mimeType: "image/png" });
			}
			return { content, details: undefined };
		},
	});

	const rotateTool = defineTool({
		name: "image_rotate",
		label: "Rotate image",
		description: "Rotates the image clockwise (90 or 180) or counter-clockwise (-90) and saves.",
		parameters: Type.Object({
			deltaDegrees: Type.Union([Type.Literal(90), Type.Literal(-90), Type.Literal(180)]),
		}),
		async execute(_toolCallId, params) {
			return applyAndSave([{ kind: "rotate", deltaDegrees: params.deltaDegrees }]);
		},
	});

	const flipTool = defineTool({
		name: "image_flip",
		label: "Flip image",
		description: "Flips the image horizontally ('h') or vertically ('v') and saves.",
		parameters: Type.Object({
			axis: Type.Union([Type.Literal("h"), Type.Literal("v")]),
		}),
		async execute(_toolCallId, params) {
			return applyAndSave([{ kind: "flip", axis: params.axis }]);
		},
	});

	const cropTool = defineTool({
		name: "image_crop",
		label: "Crop image",
		description: "Crops the image using normalized 0..1 coordinates from top-left.",
		parameters: Type.Object({
			left: unit("Left edge fraction 0..1"),
			top: unit("Top edge fraction 0..1"),
			width: unit("Width fraction 0..1"),
			height: unit("Height fraction 0..1"),
		}),
		async execute(_toolCallId, params) {
			return applyAndSave([{ kind: "crop", left: params.left, top: params.top, width: params.width, height: params.height }]);
		},
	});

	const resizeTool = defineTool({
		name: "image_resize",
		label: "Resize image",
		description: "Resizes the image to exact pixel dimensions (width x height).",
		parameters: Type.Object({
			width: Type.Integer({ minimum: 1, maximum: 16384 }),
			height: Type.Integer({ minimum: 1, maximum: 16384 }),
		}),
		async execute(_toolCallId, params) {
			return applyAndSave([{ kind: "resize", width: params.width, height: params.height }]);
		},
	});

	const adjustColorTool = defineTool({
		name: "image_adjust_color",
		label: "Adjust image color",
		description: "Adjusts brightness (-100..100), contrast (-100..100), saturation (-100..100), blur (0..20), grayscale, or sepia.",
		parameters: Type.Object({
			brightness: Type.Optional(Type.Number({ minimum: -100, maximum: 100 })),
			contrast: Type.Optional(Type.Number({ minimum: -100, maximum: 100 })),
			saturation: Type.Optional(Type.Number({ minimum: -100, maximum: 100 })),
			blur: Type.Optional(Type.Number({ minimum: 0, maximum: 20 })),
			grayscale: Type.Optional(Type.Boolean()),
			sepia: Type.Optional(Type.Boolean()),
		}),
		async execute(_toolCallId, params) {
			return applyAndSave([
				{
					kind: "adjust",
					...(params.brightness === undefined ? {} : { brightness: params.brightness }),
					...(params.contrast === undefined ? {} : { contrast: params.contrast }),
					...(params.saturation === undefined ? {} : { saturation: params.saturation }),
					...(params.blur === undefined ? {} : { blur: params.blur }),
					...(params.grayscale === undefined ? {} : { grayscale: params.grayscale }),
					...(params.sepia === undefined ? {} : { sepia: params.sepia }),
				},
			]);
		},
	});

	const annotateTool = defineTool({
		name: "image_annotate",
		label: "Annotate image",
		description:
			"Draws shapes (rect, ellipse, line, arrow), places styled text, or applies pixelated mosaic redaction using normalized 0..1 coordinates.",
		parameters: Type.Object({
			operations: Type.Array(
				Type.Union([
					Type.Object({
						kind: Type.Literal("drawShape"),
						shape: Type.Union([Type.Literal("rect"), Type.Literal("ellipse"), Type.Literal("line"), Type.Literal("arrow")]),
						x1: unit("Start X (0..1)"),
						y1: unit("Start Y (0..1)"),
						x2: unit("End X (0..1)"),
						y2: unit("End Y (0..1)"),
						color: Type.String({ description: "Hex color like #ef4444" }),
						strokeWidth: Type.Optional(Type.Number({ minimum: 1, maximum: 40 })),
						fill: Type.Optional(Type.Boolean()),
					}),
					Type.Object({
						kind: Type.Literal("addText"),
						text: Type.String({ minLength: 1, maxLength: 500 }),
						x: unit("Top-left X (0..1)"),
						y: unit("Top-left Y (0..1)"),
						fontSize: Type.Optional(Type.Number({ minimum: 10, maximum: 160 })),
						fontFamily: Type.Optional(Type.Union([Type.Literal("sans"), Type.Literal("serif"), Type.Literal("mono"), Type.Literal("rounded")])),
						color: Type.Optional(Type.String()),
						bold: Type.Optional(Type.Boolean()),
						italic: Type.Optional(Type.Boolean()),
					}),
					Type.Object({
						kind: Type.Literal("mosaic"),
						x: unit("Left X (0..1)"),
						y: unit("Top Y (0..1)"),
						width: unit("Width (0..1)"),
						height: unit("Height (0..1)"),
						blockSize: Type.Optional(Type.Number({ minimum: 4, maximum: 64 })),
					}),
				]),
				{ minItems: 1, maxItems: 30 },
			),
		}),
		async execute(_toolCallId, params) {
			return applyAndSave(params.operations);
		},
	});

	return [inspectTool, renderPreviewTool, rotateTool, flipTool, cropTool, resizeTool, adjustColorTool, annotateTool] as unknown as ToolDefinition[];
}
