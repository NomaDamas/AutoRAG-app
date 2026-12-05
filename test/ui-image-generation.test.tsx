// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../src/shared/i18n";
import { i18n } from "../src/shared/i18n/core";
import { DEFAULT_IMAGE_GEN_MODEL, imageGenModelsFor } from "../src/shared/ai-roles";
import { ImageGenerationCard } from "../src/renderer/src/components/ImageGenerationCard";
import { applyTurnImageGeneration, newTurn, type InspectorChat } from "../src/renderer/src/state/inspector-chat";
import type { ProviderSummary } from "../src/shared/settings-contract";

vi.hoisted(() => {
	(globalThis as unknown as { window: Record<string, unknown> }).window ??= {};
	const w = (globalThis as unknown as { window: Record<string, unknown> }).window;
	w.autorag ??= { settings: {} };
});

import {
	imageGenConfigUpdates,
	imageGenLabel,
	imageGenOptionsFor,
	providerRoleCleanup,
	roleSelectionFor,
} from "../src/renderer/src/components/settings/roleSupport";

const ONE_PIXEL_PNG_B64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
	if (root !== null) {
		act(() => root!.unmount());
		root = null;
	}
	if (container !== null) {
		container.remove();
		container = null;
	}
});

const DAZZI_PROVIDER: ProviderSummary = {
	id: "dazzi",
	name: "Dazzi Models",
	kind: "runtime",
	authConfigured: true,
	authSource: "stored",
	authKinds: ["oauth"],
	subscription: true,
	baseUrl: "https://api.dazziapp.com/v1",
	apiKeyEnv: null,
	models: [],
};

const OPENAI_PROVIDER: ProviderSummary = {
	id: "openai",
	name: "OpenAI",
	kind: "runtime",
	authConfigured: true,
	authSource: "stored",
	authKinds: ["api_key"],
	subscription: false,
	baseUrl: "https://api.openai.com/v1",
	apiKeyEnv: "OPENAI_API_KEY",
	models: [],
};

describe("Settings image generation model role", () => {
	it("lists latest GPT-Image models for Dazzi and OpenAI", () => {
		expect(DEFAULT_IMAGE_GEN_MODEL.id).toBe("gpt-image-2.6-flare");
		expect(imageGenModelsFor("dazzi").map((m) => m.id)).toEqual([
			"gpt-image-2.6-sunburst",
			"gpt-image-2.6-flare",
			"gpt-image-2.5-sunburst",
			"gpt-image-2.5-flare",
		]);
		expect(imageGenModelsFor("openai").map((m) => m.id)).toEqual([
			"gpt-image-2.6-sunburst",
			"gpt-image-2.6-flare",
			"gpt-image-2.5-sunburst",
			"gpt-image-2.5-flare",
		]);
	});

	it("builds role options, config updates, selection, and disconnect cleanup", () => {
		const options = imageGenOptionsFor([DAZZI_PROVIDER, OPENAI_PROVIDER]);
		expect(options).toHaveLength(8);
		const picked = options.find((o) => o.provider.id === "dazzi" && o.model.id === "gpt-image-2.6-flare");
		expect(picked).toBeDefined();

		const updates = imageGenConfigUpdates(picked!.model);
		expect(updates).toEqual([
			{
				path: ["imageGeneration"],
				value: { provider: "dazzi", model: "gpt-image-2.6-flare" },
			},
		]);

		const cfg = { imageGeneration: { provider: "dazzi", model: "gpt-image-2.6-flare" } };
		expect(roleSelectionFor("imageGen", cfg, [DAZZI_PROVIDER])).toEqual({
			kind: "model",
			provider: "dazzi",
			modelId: "gpt-image-2.6-flare",
		});
		expect(imageGenLabel(cfg, i18n.t.bind(i18n))).toBe("GPT-Image-2.6 Flare");

		const cleanupOps = providerRoleCleanup(cfg, "dazzi");
		expect(cleanupOps).toContainEqual({ path: ["imageGeneration"], remove: true });
	});

	it("prefers dynamic provider.imageModels when present (OpenRouter, Codex, Google)", () => {
		const openRouter: ProviderSummary = {
			id: "openrouter",
			name: "OpenRouter",
			kind: "runtime",
			authConfigured: true,
			authSource: "environment",
			authKinds: ["api_key"],
			subscription: false,
			baseUrl: "https://openrouter.ai/api/v1",
			apiKeyEnv: "OPENROUTER_API_KEY",
			models: [],
			imageModels: [
				{
					provider: "openrouter",
					id: "bytedance-seed/seedream-5-5",
					name: "ByteDance Seed: Seedream 5.5",
					api: "openrouter-images",
					available: true,
					baseUrl: "https://openrouter.ai/api/v1",
					apiKeyEnv: "OPENROUTER_API_KEY",
				},
			],
		};
		const codex: ProviderSummary = {
			id: "openai-codex",
			name: "OpenAI Codex",
			kind: "runtime",
			authConfigured: true,
			authSource: "stored",
			authKinds: ["oauth"],
			subscription: true,
			baseUrl: "https://chatgpt.com/backend-api",
			apiKeyEnv: null,
			models: [],
		};
		const options = imageGenOptionsFor([openRouter, codex]);
		expect(options.some((o) => o.provider.id === "openrouter" && o.model.id === "bytedance-seed/seedream-5-5")).toBe(true);
		expect(options.some((o) => o.provider.id === "openai-codex" && o.model.id === "gpt-image-codex")).toBe(true);
	});
});

describe("ImageGenerationCard progressive diffusion loading", () => {
	it("transitions progressive blur from starting -> partial -> completed", () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		act(() => {
			root!.render(
				<ImageGenerationCard
					generation={{
						generationId: "g1",
						stage: "starting",
						prompt: "A red fox in snow",
						model: "gpt-image-2.6-sunburst",
						totalPartials: 3,
					}}
				/>,
			);
		});
		expect(container!.querySelector("[data-testid='image-gen-card']")?.getAttribute("data-stage")).toBe("starting");

		act(() => {
			root!.render(
				<ImageGenerationCard
					generation={{
						generationId: "g1",
						stage: "partial",
						prompt: "A red fox in snow",
						model: "gpt-image-2.6-sunburst",
						partialIndex: 0,
						totalPartials: 3,
						previewDataUrl: `data:image/png;base64,${ONE_PIXEL_PNG_B64}`,
					}}
				/>,
			);
		});
		const img0 = container!.querySelector("[data-testid='image-gen-preview']") as HTMLImageElement | null;
		expect(img0).not.toBeNull();
		expect(img0!.style.filter).toContain("blur(");
		expect(img0!.style.filter).not.toBe("blur(0px)");

		act(() => {
			root!.render(
				<ImageGenerationCard
					generation={{
						generationId: "g1",
						stage: "completed",
						prompt: "A red fox in snow",
						model: "gpt-image-2.6-sunburst",
						totalPartials: 3,
						previewDataUrl: `data:image/png;base64,${ONE_PIXEL_PNG_B64}`,
						outputPath: "/tmp/fox.png",
					}}
				/>,
			);
		});
		const imgFinal = container!.querySelector("[data-testid='image-gen-preview']") as HTMLImageElement | null;
		expect(imgFinal!.style.filter).toBe("blur(0px)");
		expect(container!.querySelector("[data-testid='image-gen-card']")?.getAttribute("data-stage")).toBe("completed");
		expect(container!.textContent).not.toContain("gpt-image-2.6-sunburst");
		expect(container!.querySelector("[data-action='copy-image']")).not.toBeNull();
		expect(container!.querySelector("[data-action='reveal-image']")?.textContent).toContain("fox.png");

		act(() => {
			root!.render(
				<ImageGenerationCard
					generation={{
						generationId: "g2",
						stage: "error",
						prompt: "A red fox in snow",
						model: "black-forest-labs/flux-3-image",
						totalPartials: 3,
						error: "does not support: quality",
					}}
				/>,
			);
		});
		expect(container!.querySelector("[data-testid='image-gen-card']")).toBeNull();
	});

	it("uses native fs.copyImageToClipboard and fs.reveal when copy and reveal actions are clicked", async () => {
		const copyImageToClipboard = vi.fn(async () => true);
		const reveal = vi.fn(async () => {});
		(window as unknown as { autorag?: { fs?: Record<string, unknown> } }).autorag = {
			fs: { copyImageToClipboard, reveal },
		};
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		act(() => {
			root!.render(
				<ImageGenerationCard
					generation={{
						generationId: "g3",
						stage: "completed",
						prompt: "A skunk dancing",
						model: "gpt-image-2.6-flare",
						totalPartials: 3,
						previewDataUrl: "data:image/png;base64,iVBORw0KGgo=",
						outputPath: "/tmp/skunk.png",
					}}
				/>,
			);
		});

		const copyBtn = container.querySelector<HTMLButtonElement>("[data-action='copy-image']");
		const revealBtn = container.querySelector<HTMLButtonElement>("[data-action='reveal-image']");
		expect(copyBtn).not.toBeNull();
		expect(revealBtn).not.toBeNull();

		await act(async () => {
			copyBtn!.click();
		});
		expect(copyImageToClipboard).toHaveBeenCalledWith({
			path: "/tmp/skunk.png",
			dataUrl: "data:image/png;base64,iVBORw0KGgo=",
		});

		act(() => {
			revealBtn!.click();
		});
		expect(reveal).toHaveBeenCalledWith("/tmp/skunk.png");
	});

	it("tracks live image generation updates in right-sidebar InspectorChat state and hides errored retries", () => {
		let chat: InspectorChat = {
			chatId: "chat-1",
			updatedAt: 1,
			turns: [newTurn("draw a cat", [], 1)],
		};
		chat = applyTurnImageGeneration(chat, {
			generationId: "img-1",
			stage: "starting",
			prompt: "draw a cat",
			model: "gpt-image-2.6-flare",
			totalPartials: 3,
		});
		expect(chat.turns[0]!.imageGenerations).toHaveLength(1);
		expect(chat.turns[0]!.imageGenerations![0]!.stage).toBe("starting");

		chat = applyTurnImageGeneration(chat, {
			generationId: "img-1",
			stage: "error",
			prompt: "draw a cat",
			model: "gpt-image-2.6-flare",
			totalPartials: 3,
			error: "bad param",
		});
		expect(chat.turns[0]!.imageGenerations).toHaveLength(0);

		chat = applyTurnImageGeneration(chat, {
			generationId: "img-2",
			stage: "completed",
			prompt: "draw a cat",
			model: "gpt-image-2.6-flare",
			totalPartials: 3,
			outputPath: "/tmp/cat.png",
		});
		expect(chat.turns[0]!.imageGenerations).toHaveLength(1);
		expect(chat.turns[0]!.imageGenerations![0]!.outputPath).toBe("/tmp/cat.png");
	});
});
