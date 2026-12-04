import { describe, expect, it, vi } from "vitest";
import { createImageAgentTools } from "../src/main/agents/image-edit-tools";
import type { ImageAssetRequest, ImageAssetResult } from "../src/shared/document-editor-contract";

const ONE_PIXEL_PNG_B64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("Image edit agent image_generate tool", () => {
	it("edits the open image using current canvas preview + optional reference images and replaces canvas undoably", async () => {
		const requests: ImageAssetRequest[] = [];
		const progressStages: string[] = [];
		const renderImageAsset = vi.fn(async (req: ImageAssetRequest): Promise<ImageAssetResult> => {
			requests.push(req);
			if (req.kind === "renderPreview") {
				return { kind: "preview", dataUrl: `data:image/png;base64,${ONE_PIXEL_PNG_B64}`, width: 512, height: 512 };
			}
			if (req.kind === "replaceImage") {
				return { kind: "applied", width: 1024, height: 1024 };
			}
			return { kind: "inspect", width: 512, height: 512, ext: "png" };
		});
		const onImageApplied = vi.fn();

		const tools = createImageAgentTools({
			targetPath: "/tmp/photo.png",
			cancelled: () => false,
			renderImageAsset,
			onImageApplied,
			onImageGenerationProgress: (ev) => progressStages.push(ev.stage),
			runImageGeneration: async (opts) => {
				expect(opts.referenceDataUrls).toEqual([`data:image/png;base64,${ONE_PIXEL_PNG_B64}`]);
				opts.onProgress?.({
					generationId: "ed1",
					stage: "starting",
					prompt: opts.prompt,
					model: "gpt-image-2.6-sunburst",
					provider: "dazzi",
					totalPartials: 3,
				});
				opts.onProgress?.({
					generationId: "ed1",
					stage: "partial",
					prompt: opts.prompt,
					model: "gpt-image-2.6-sunburst",
					provider: "dazzi",
					partialIndex: 0,
					totalPartials: 3,
					previewDataUrl: `data:image/png;base64,${ONE_PIXEL_PNG_B64}`,
				});
				opts.onProgress?.({
					generationId: "ed1",
					stage: "completed",
					prompt: opts.prompt,
					model: "gpt-image-2.6-sunburst",
					provider: "dazzi",
					totalPartials: 3,
					previewDataUrl: `data:image/png;base64,${ONE_PIXEL_PNG_B64}`,
					outputPath: "/tmp/scratch.png",
				});
				return {
					generationId: "ed1",
					outputPath: "/tmp/scratch.png",
					b64Json: ONE_PIXEL_PNG_B64,
					mimeType: "image/png",
					outputFormat: "png",
					model: "gpt-image-2.6-sunburst",
					provider: "dazzi",
					referenceCount: 1,
					bytes: 68,
				};
			},
		});

		const genTool = tools.find((t) => t.name === "image_generate");
		expect(genTool).toBeDefined();
		const res = await genTool!.execute(
			"tc-1",
			{ prompt: "Make the sky sunset gold" },
			undefined,
			undefined,
			{} as never,
		);
		expect(requests.map((r) => r.kind)).toEqual(["renderPreview", "replaceImage"]);
		expect(onImageApplied).toHaveBeenCalledTimes(1);
		expect(progressStages).toEqual(["starting", "partial", "completed"]);
		const text = res.content[0]?.type === "text" ? res.content[0].text : "";
		expect(JSON.parse(text)).toMatchObject({
			ok: true,
			appliedToEditor: true,
			undoable: true,
			model: "gpt-image-2.6-sunburst",
		});
	});
});
