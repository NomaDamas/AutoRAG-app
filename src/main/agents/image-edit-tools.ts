import {
	generateImage,
	IMAGE_GENERATION_BACKGROUNDS,
	IMAGE_GENERATION_QUALITIES,
	resolveImageGenerationBackend,
	type GenerateImageOptions,
	type ImageGenerationConfig,
	type ImageGenerationProgressEvent,
	type ImageGenerationResult,
} from "@autorag/librarian";
import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Type } from "typebox";
import type {
	ImageAssetRequest,
	ImageAssetResult,
	ImageEditOperation,
} from "../../shared/document-editor-contract";

function jsonResult(payload: unknown): AgentToolResult<undefined> {
	return {
		content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
		details: undefined,
	};
}

export interface ImageAgentToolsInput {
	readonly targetPath: string;
	readonly cancelled: () => boolean;
	readonly supportsImage?: boolean;
	readonly renderImageAsset?: (request: ImageAssetRequest) => Promise<ImageAssetResult>;
	readonly onImageApplied?: () => void;
	readonly agentDir?: string;
	readonly env?: Record<string, string | undefined>;
	readonly scratchDir?: string;
	readonly imageGenerationConfig?: ImageGenerationConfig;
	readonly onImageGenerationProgress?: (event: ImageGenerationProgressEvent) => void;
	readonly runImageGeneration?: (options: Omit<GenerateImageOptions, "backend">) => Promise<ImageGenerationResult>;
}

const unit = (description: string) => Type.Number({ minimum: 0, maximum: 1, description });

export function createImageAgentTools(input: ImageAgentToolsInput): readonly ToolDefinition[] {
	const { targetPath, cancelled, renderImageAsset, onImageApplied } = input;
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
		const result = await render({ kind: "applyOps", path: targetPath, operations });
		if (result.kind !== "applied" && result.kind !== "rendered") {
			throw new Error("Unexpected image renderer response.");
		}
		onImageApplied?.();
		return jsonResult({
			ok: true,
			appliedToEditor: true,
			undoable: true,
			originalFilePreserved: true,
			width: result.width,
			height: result.height,
			nextStep: "Call image_render_preview to visually verify the live canvas.",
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

	const generateTool = defineTool({
		name: "image_generate",
		label: "AI Generate or Edit Image",
		description:
			"Uses the configured AI image generation model (e.g. GPT-Image-2.6) to edit the currently open image or generate a new image, optionally combining extra local reference_images. Streams progressive partial previews and replaces the live editor canvas non-destructively (original file preserved until Save).",
		parameters: Type.Object({
			prompt: Type.String({
				minLength: 1,
				description: "Detailed description of the desired edit to the current image or the new image to generate.",
			}),
			use_current_image: Type.Optional(
				Type.Boolean({
					description: "Include the currently open image canvas as the primary source image to edit (default true).",
				}),
			),
			reference_images: Type.Optional(
				Type.Array(Type.String({ description: "Optional local path to an additional PNG/JPEG/WebP reference image." })),
			),
			size: Type.Optional(
				Type.String({ description: "Output size such as 'auto', '1024x1024', '1536x1024', or '1024x1536'." }),
			),
			quality: Type.Optional(
				Type.Union(IMAGE_GENERATION_QUALITIES.map((q) => Type.Literal(q))),
			),
			background: Type.Optional(
				Type.Union(IMAGE_GENERATION_BACKGROUNDS.map((b) => Type.Literal(b))),
			),
		}),
		async execute(_toolCallId, params, signal) {
			assertActive();
			const render = requireAssetRenderer();
			const useCurrent = params.use_current_image !== false;
			const referenceDataUrls: string[] = [];
			if (useCurrent) {
				const preview = await render({ kind: "renderPreview", path: targetPath, maxDim: 2048 });
				if (preview.kind !== "preview") throw new Error("Unexpected preview result.");
				referenceDataUrls.push(preview.dataUrl);
			}
			const size = params.size ?? input.imageGenerationConfig?.size;
			const quality = params.quality ?? input.imageGenerationConfig?.quality;
			const genOptions: Omit<GenerateImageOptions, "backend"> = {
				prompt: params.prompt,
				...(params.reference_images === undefined ? {} : { referenceImages: params.reference_images }),
				referenceDataUrls,
				outputDir: input.scratchDir ?? tmpdir(),
				...(size === undefined ? {} : { size }),
				...(quality === undefined ? {} : { quality }),
				...(params.background === undefined ? {} : { background: params.background }),
				outputFormat: "png",
				...(signal === undefined ? {} : { signal }),
				...(input.onImageGenerationProgress === undefined ? {} : { onProgress: input.onImageGenerationProgress }),
			};
			const generated =
				input.runImageGeneration !== undefined
					? await input.runImageGeneration(genOptions)
					: await generateImage({
							...genOptions,
							backend: resolveImageGenerationBackend({
								...(input.imageGenerationConfig === undefined ? {} : { config: input.imageGenerationConfig }),
								...(input.env === undefined ? {} : { env: input.env }),
								...(input.agentDir === undefined ? {} : { agentDir: input.agentDir }),
							}),
						});
			assertActive();
			const dataUrl = `data:${generated.mimeType};base64,${generated.b64Json}`;
			const applied = await render({ kind: "replaceImage", path: targetPath, dataUrl });
			if (applied.kind !== "applied" && applied.kind !== "rendered") {
				throw new Error("Unexpected image renderer response.");
			}
			onImageApplied?.();
			return jsonResult({
				ok: true,
				appliedToEditor: true,
				undoable: true,
				originalFilePreserved: true,
				width: applied.width,
				height: applied.height,
				model: generated.model,
				provider: generated.provider,
				referenceCount: generated.referenceCount,
			});
		},
	});

	return [
		inspectTool,
		renderPreviewTool,
		rotateTool,
		flipTool,
		cropTool,
		resizeTool,
		adjustColorTool,
		annotateTool,
		generateTool,
	] as unknown as ToolDefinition[];
}
