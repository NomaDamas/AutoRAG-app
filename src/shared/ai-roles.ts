import { AUTORAG_PROVIDER_ID } from "./account-contract";
import { t } from "./i18n/core";

export { providerConnectRoute, withoutAutorag } from "./account-contract";

/**
 * The Jev and rerank roles are not general LLM roles: each backend serves a
 * fixed set of wire model ids. This module holds those tables and the rules
 * for adopting the AutoRAG plan as the backend, so the Settings picker and the
 * account service read one source.
 */

export type JevBackend = "dazzi" | "typesafe" | "openrouter" | "vercel-ai-gateway" | "bivia" | "openai" | "cloudflare-workers-ai";

/**
 * `jev.backend` that makes the small chat model (`jev.sllm.model`, else the question-decomposition model) the decision
 * model: the librarian never calls Jev, so no Jev provider or credential is needed. It is not a {@link JevBackend}: no
 * provider serves it and it has no Jev model ids.
 */
export const JEV_SLLM_BACKEND = "sllm";

/**
 * The vision model the librarian reads visually rich pages with when `visualParse.extractor.kind` is `vlm` and
 * names no model (the same default serves `visualParse.ocr.engine: "vlm"`). It is served by the hosted plan, so
 * it needs the Dazzi sign-in; the librarian's `DEFAULT_DAZZI_VLM_MODEL_ID` is the source of the id.
 */
export const DEFAULT_VISUAL_VLM = { provider: AUTORAG_PROVIDER_ID, id: "z-ai/glm-5.3-flash", name: "GLM 5.3 Flash" } as const;

export const DEFAULT_IMAGE_GEN_MODEL = {
	provider: AUTORAG_PROVIDER_ID,
	id: "gpt-image-2.6-sunburst",
	name: "GPT-Image-2.6 Sunburst",
} as const;

export interface RoleModel {
	readonly id: string;
	readonly label: string;
}

/** A catalog entry: `labelKey` translates at read time, `label` stays verbatim. */
interface RoleModelSpec {
	readonly id: string;
	readonly label?: string;
	readonly labelKey?: "finderState.roles.jevLatest";
}

/**
 * Jev backend a Pi provider id maps to. `jev-use` resolves typesafe /
 * openrouter / vercel-ai-gateway; the hosted plan is the `dazzi` backend. Every
 * other backend is the pi provider id (the librarian refuses the old `vercel`).
 */
const JEV_BACKEND_BY_PROVIDER: Readonly<Record<string, JevBackend>> = {
	[AUTORAG_PROVIDER_ID]: "dazzi",
	typesafe: "typesafe",
	openrouter: "openrouter",
	"vercel-ai-gateway": "vercel-ai-gateway",
	bivia: "bivia",
	openai: "openai",
	"cloudflare-workers-ai": "cloudflare-workers-ai",
};

/**
 * Decision model ids each backend accepts. The single decision model serves both
 * search/routing decisions and visual-rich page gating; Jev (`jev-1.13` /
 * `typesafe/jev-1.13`) remains the default first choice.
 */
const JEV_MODELS_BY_BACKEND: Readonly<Record<JevBackend, readonly RoleModelSpec[]>> = {
	dazzi: [
		{ id: "jev-1.13", label: "Jev 1.13" },
		{ id: "typesafe/jev-1.14", label: "Jev 1.14" },
		{ id: "openai/gpt-6-luna-decisions", label: "GPT-6 Luna Decisions" },
		{ id: "cloudflare/clef-omni", label: "Clef Omni" },
	],
	typesafe: [{ id: "jev-latest", labelKey: "finderState.roles.jevLatest" }],
	openrouter: [
		{ id: "typesafe/jev-1.13", label: "Jev 1.13" },
		{ id: "typesafe/jev-1.14", label: "Jev 1.14" },
		{ id: "openai/gpt-6-luna-decisions", label: "GPT-6 Luna Decisions" },
		{ id: "cloudflare/clef-omni", label: "Clef Omni" },
		{ id: "~typesafe/jev-latest", labelKey: "finderState.roles.jevLatest" },
	],
	"vercel-ai-gateway": [
		{ id: "typesafe-ai/jev-1.13.0", label: "Jev 1.13" },
		{ id: "typesafe-ai/jev", labelKey: "finderState.roles.jevLatest" },
	],
	bivia: [{ id: "dec-1", label: "Bivia (dec-1)" }],
	openai: [{ id: "gpt-6-luna", label: "GPT-6 Luna" }],
	"cloudflare-workers-ai": [
		{ id: "@cf/cloudflare/clef-omni", label: "Clef Omni" },
		{ id: "typesafe/jev-1.14.0", label: "Jev 1.14" },
	],
};

/** Rerank model ids each provider serves (rerank is not a general LLM role). The
 * AutoRAG plan serves one reranker: `qwen/qwen3-reranker-8b` (the free NVIDIA
 * reranker left the server's allow-list, so it can no longer be named). */
const RERANK_MODELS_BY_PROVIDER: Readonly<Record<string, readonly RoleModelSpec[]>> = {
	[AUTORAG_PROVIDER_ID]: [{ id: "qwen/qwen3-reranker-8b", label: "Qwen3 Reranker 8B" }],
	openrouter: [
		{ id: "voyageai/rerank-3-lite", label: "Voyage Rerank 3 Lite" },
		{ id: "voyageai/rerank-3", label: "Voyage Rerank 3" },
		{ id: "cohere/rerank-v3.5", label: "Cohere Rerank 3.5" },
		{ id: "cohere/rerank-4-fast", label: "Cohere Rerank 4 Fast" },
	],
};

/**
 * Dedicated official remote OCR / document-parsing model ids each provider serves.
 *
 * Unlike general chat LLMs (which belong in the VLM role), the OCR picker only
 * lists purpose-built OCR / document-parsing API models for connected providers,
 * alongside the always-available local engines (PP-OCRv5 / Tesseract).
 */
const OCR_MODELS_BY_PROVIDER: Readonly<Record<string, readonly RoleModelSpec[]>> = {
	mistral: [
		{ id: "mistral-ocr-latest", label: "Mistral OCR (latest)" },
		{ id: "mistral-ocr-2512", label: "Mistral OCR 3 (2512)" },
	],
	nvidia: [{ id: "nvidia/nemotron-parse", label: "NVIDIA Nemotron Parse" }],
	upstage: [
		{ id: "document-parse", label: "Upstage Document Parse" },
		{ id: "ocr", label: "Upstage Document OCR" },
	],
	zai: [{ id: "glm-ocr", label: "GLM-OCR (Z.AI)" }],
};

const IMAGE_GEN_MODELS_BY_PROVIDER: Readonly<Record<string, readonly RoleModelSpec[]>> = {
	[AUTORAG_PROVIDER_ID]: [
		{ id: "gpt-image-2.6-sunburst", label: "GPT-Image-2.6 Sunburst" },
		{ id: "gpt-image-2.6-flare", label: "GPT-Image-2.6 Flare" },
		{ id: "gpt-image-2.5-sunburst", label: "GPT-Image-2.5 Sunburst" },
		{ id: "gpt-image-2.5-flare", label: "GPT-Image-2.5 Flare" },
	],
	openrouter: [
		{ id: "openai/gpt-image-2.6-sunburst", label: "OpenAI: GPT Image 2.6 Sunburst" },
		{ id: "openai/gpt-image-2.6-flare", label: "OpenAI: GPT Image 2.6 Flare" },
		{ id: "google/gemini-nano-banana-2.1", label: "Google: Nano Banana 2.1" },
		{ id: "black-forest-labs/flux-3-1-image", label: "Black Forest Labs: FLUX 3.1 Image" },
		{ id: "bytedance-seed/seedream-5-5", label: "ByteDance Seed: Seedream 5.5" },
	],
	"openai-codex": [
		{ id: "gpt-image-codex", label: "ChatGPT / Codex Image Generation" },
	],
	openai: [
		{ id: "gpt-image-2.6-sunburst", label: "GPT-Image-2.6 Sunburst" },
		{ id: "gpt-image-2.6-flare", label: "GPT-Image-2.6 Flare" },
		{ id: "gpt-image-2.5-sunburst", label: "GPT-Image-2.5 Sunburst" },
		{ id: "gpt-image-2.5-flare", label: "GPT-Image-2.5 Flare" },
	],
	google: [
		{ id: "gemini-2.5-flash-image", label: "Gemini 2.5 Flash Image" },
		{ id: "gemini-3-pro-image-preview", label: "Gemini 3 Pro Image" },
	],
};

export function imageGenModelsFor(providerId: string): readonly RoleModel[] {
	const specs = IMAGE_GEN_MODELS_BY_PROVIDER[providerId];
	if (specs === undefined) return [];
	return specs.map(({ id, label, labelKey }) => ({
		id,
		label: labelKey === undefined ? (label ?? id) : t(labelKey),
	}));
}

export function imageGenModelLabel(providerId: string, modelId: string): string {
	const found = imageGenModelsFor(providerId).find((m) => m.id === modelId);
	return found?.label ?? modelId;
}

export function ocrModelsFor(providerId: string): readonly RoleModel[] {
	const specs = OCR_MODELS_BY_PROVIDER[providerId];
	if (specs === undefined) return [];
	return specs.map(({ id, label, labelKey }) => ({
		id,
		label: labelKey === undefined ? (label ?? id) : t(labelKey),
	}));
}

export function isOfficialOcrModel(providerId: string, modelId: string): boolean {
	return (OCR_MODELS_BY_PROVIDER[providerId] ?? []).some((spec) => spec.id === modelId);
}

export function jevBackendFor(providerId: string): JevBackend | undefined {
	return JEV_BACKEND_BY_PROVIDER[providerId];
}

export function jevModelsFor(providerId: string): readonly RoleModel[] {
	const backend = JEV_BACKEND_BY_PROVIDER[providerId];
	if (backend === undefined) return [];
	return JEV_MODELS_BY_BACKEND[backend].map(({ id, label, labelKey }) => ({
		id,
		label: labelKey === undefined ? (label ?? id) : t(labelKey),
	}));
}

export function rerankModelsFor(providerId: string): readonly RoleModel[] {
	const specs = RERANK_MODELS_BY_PROVIDER[providerId];
	if (specs === undefined) return [];
	return specs.map(({ id, label, labelKey }) => ({
		id,
		label: labelKey === undefined ? (label ?? id) : t(labelKey),
	}));
}

/**
 * What the librarian writes into a fresh config for these roles
 * (`writeDefaultConfig`: `jev: {backend: "openrouter"}` and the OpenRouter
 * rerank block). A block that matches one exactly was never chosen by the
 * user, so it counts as unset; any difference is a deliberate choice.
 */
const UNTOUCHED_DEFAULTS: Readonly<Record<"backend" | "provider", Readonly<Record<string, string | number>>>> = {
	backend: { backend: "openrouter" },
	provider: { provider: "openrouter", model: "voyageai/rerank-3-lite", apiKeyEnv: "OPENROUTER_API_KEY", topN: 25 },
};

/** Keys an AutoRAG role block may carry and still be ours to refresh (anything else is the user's tuning). */
const REFRESHABLE_KEYS: Readonly<Record<"backend" | "provider", readonly string[]>> = {
	backend: ["backend", "model"],
	provider: ["provider", "model", "enabled"],
};

/**
 * Classify a role block: `unset` for `undefined`, `{}` or the librarian's
 * untouched default; `dazzi` for an AutoRAG block that is on and carries
 * only the plan and a model; otherwise `other`: an explicit `false`, another
 * backend/provider, a malformed value, or an AutoRAG block the user switched
 * off (`enabled: false`) or tuned (`topN`, `baseUrl`, `confidenceThreshold`...).
 */
function roleOwner(value: unknown, key: "backend" | "provider"): "unset" | "dazzi" | "other" {
	if (value === undefined) return "unset";
	if (typeof value !== "object" || value === null || Array.isArray(value)) return "other";
	const entries = Object.entries(value);
	if (entries.length === 0) return "unset";
	if (entries.some(([name, named]) => name === key && named === AUTORAG_PROVIDER_ID)) {
		const refreshable = entries.every(([name, named]) => REFRESHABLE_KEYS[key].includes(name) && (name !== "enabled" || named === true));
		return refreshable ? "dazzi" : "other";
	}
	const untouched = Object.entries(UNTOUCHED_DEFAULTS[key]);
	return entries.length === untouched.length && untouched.every(([name, expected]) => entries.some(([entryName, entryValue]) => entryName === name && entryValue === expected)) ? "unset" : "other";
}

/**
 * Per role: may signing in point it at the AutoRAG plan? Only when the config
 * names nothing for it, or it already names AutoRAG without anything to keep.
 */
export function shouldAdoptManagedRoles(config: { readonly jev?: unknown; readonly rerank?: unknown }): { readonly jev: boolean; readonly rerank: boolean } {
	return {
		jev: roleOwner(config.jev, "backend") !== "other",
		rerank: roleOwner(config.rerank, "provider") !== "other",
	};
}

/** The decomposition model the librarian writes into a fresh config. */
const UNTOUCHED_DECOMPOSITION_ID = "qwen/qwen3.7-flash";

/**
 * Question decomposition: adoptable when absent, `{}`, already an AutoRAG
 * model, or the librarian's untouched default. A deliberate OpenRouter pick,
 * `false` ("decompose with the answer model") and anything else stay.
 */
export function shouldAdoptManagedDecomposition(value: unknown): boolean {
	if (value === undefined) return true;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const entries = Object.entries(value);
	if (entries.length === 0) return true;
	const [only] = entries;
	if (entries.length !== 1 || only === undefined || only[0] !== "model") return false;
	const model = only[1];
	if (typeof model !== "object" || model === null || Array.isArray(model)) return false;
	const fields = Object.entries(model);
	if (fields.some(([name, named]) => name === "provider" && named === AUTORAG_PROVIDER_ID)) return true;
	return fields.length === 2 && fields.every(([name, named]) => (name === "provider" && named === "openrouter") || (name === "id" && named === UNTOUCHED_DECOMPOSITION_ID));
}

export interface ManagedRoleUpdates {
	readonly jev?: { readonly backend: "dazzi"; readonly model: string };
	readonly rerank?: { readonly enabled: true; readonly provider: "dazzi"; readonly model: string };
}

/**
 * The config blocks to write for the roles that may be adopted. A model the
 * existing AutoRAG block names is kept while the server still lists it;
 * otherwise the server's first model is used.
 */
export function managedRoleUpdates(
	adopt: { readonly jev: boolean; readonly rerank: boolean },
	jevModels: readonly { readonly id: string }[],
	rerankModels: readonly { readonly id: string }[],
	current: { readonly jev?: unknown; readonly rerank?: unknown } = {},
): ManagedRoleUpdates {
	const jevModel = pickModel(jevModels, current.jev);
	const rerankModel = pickModel(rerankModels, current.rerank);
	return {
		...(adopt.jev && jevModel !== undefined ? { jev: { backend: "dazzi" as const, model: jevModel } } : {}),
		...(adopt.rerank && rerankModel !== undefined ? { rerank: { enabled: true as const, provider: "dazzi" as const, model: rerankModel } } : {}),
	};
}

function pickModel(models: readonly { readonly id: string }[], block: unknown): string | undefined {
	const named = typeof block === "object" && block !== null && "model" in block ? block.model : undefined;
	return models.find((model) => model.id === named)?.id ?? models[0]?.id;
}
