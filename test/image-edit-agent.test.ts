import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { documentEditProfile } from "../src/main/agents/profiles/document-edit";
import { createImageAgentTools } from "../src/main/agents/image-edit-tools";
import { applyImageEditOperations } from "../src/renderer/src/lib/image-editor-state";
import type { ImageAssetRequest, ImageAssetResult, ImageChangedEvent } from "../src/shared/document-editor-contract";

const RED_1X1_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const TRANSPARENT_1X1_PNG_BYTES = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
	"base64",
);

const tempDirs: string[] = [];

function makeWorkDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dazzi-image-agent-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("image-edit pi agent profile and tools", () => {
	it("registers image-edit profile with all structured image tools", () => {
		const dir = makeWorkDir();
		const target = join(dir, "sample.png");
		writeFileSync(target, TRANSPARENT_1X1_PNG_BYTES);

		const profile = documentEditProfile({
			language: "ko",
			path: target,
			mode: "image",
			scratchDir: dir,
			agentDir: join(dir, "agent"),
			env: {},
		});

		expect(profile.id).toBe("image-edit");
		const names = (profile.customTools ?? []).map((t) => t.name);
		expect(names).toEqual(
			expect.arrayContaining([
				"image_inspect",
				"image_render_preview",
				"image_rotate",
				"image_flip",
				"image_crop",
				"image_resize",
				"image_adjust_color",
				"image_annotate",
			]),
		);
	});

	it("executes image_inspect and image_rotate non-destructively in editor history without overwriting original file", async () => {
		const dir = makeWorkDir();
		const target = join(dir, "photo.png");
		writeFileSync(target, TRANSPARENT_1X1_PNG_BYTES);

		const requests: ImageAssetRequest[] = [];
		let appliedCount = 0;
		const renderImageAsset = vi.fn(async (req: ImageAssetRequest): Promise<ImageAssetResult> => {
			requests.push(req);
			if (req.kind === "inspect") return { kind: "inspect", width: 400, height: 300, ext: "png" };
			if (req.kind === "renderPreview") return { kind: "preview", dataUrl: RED_1X1_PNG, width: 400, height: 300 };
			return { kind: "applied", width: 300, height: 400 };
		});

		const tools = createImageAgentTools({
			targetPath: target,
			cancelled: () => false,
			renderImageAsset,
			onImageApplied: () => {
				appliedCount += 1;
			},
		});

		const inspect = tools.find((t) => t.name === "image_inspect")!;
		const inspectRes = await (inspect.execute as (...args: unknown[]) => Promise<{ content: Array<{ text?: string }> }>)("call-1", {});
		expect(inspectRes.content[0]?.text).toContain('"width": 400');

		const rotate = tools.find((t) => t.name === "image_rotate")!;
		const rotateRes = await (rotate.execute as (...args: unknown[]) => Promise<{ content: Array<{ text?: string }> }>)("call-2", { deltaDegrees: 90 });

		expect(requests.some((r) => r.kind === "applyOps")).toBe(true);
		expect(appliedCount).toBe(1);
		expect(rotateRes.content[0]?.text).toContain('"undoable": true');
		expect(readFileSync(target).equals(TRANSPARENT_1X1_PNG_BYTES)).toBe(true);
	});

	it("maps normalized ImageEditOperations into an ImageSnapshot accurately", () => {
		const snap = applyImageEditOperations(1000, 500, [
			{ kind: "rotate", deltaDegrees: 90 },
			{ kind: "crop", left: 0.1, top: 0.2, width: 0.5, height: 0.5 },
			{ kind: "adjust", brightness: 15, contrast: 10 },
			{ kind: "addText", text: "Hello", x: 0.2, y: 0.3, fontSize: 32, fontFamily: "serif", bold: true, color: "#22c55e" },
			{ kind: "mosaic", x: 0.5, y: 0.5, width: 0.2, height: 0.2 },
		]);

		expect(snap.rotation).toBe(90);
		expect(snap.crop).toEqual({ x: 50, y: 200, width: 250, height: 500 });
		expect(snap.adjustments.brightness).toBe(15);
		expect(snap.annotations).toHaveLength(2);
		expect(snap.annotations[0]?.kind).toBe("text");
		expect(snap.annotations[1]?.kind).toBe("mosaic");
	});
});
