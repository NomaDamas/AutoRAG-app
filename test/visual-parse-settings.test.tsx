// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppLanguage } from "../src/shared/i18n";
import type { AutoRagConfigSnapshot, ModelCatalogEntry, ProviderSummary } from "../src/shared/settings-contract";

const bridge = vi.hoisted(() => {
	const settings = {
		providersList: vi.fn(),
		providersDetectDecision: vi.fn(),
		embeddingGet: vi.fn(),
		configPatch: vi.fn(),
		configSet: vi.fn(),
		configRemove: vi.fn(),
		configRefresh: vi.fn(),
		onProviderLoginEvent: vi.fn(() => () => undefined),
	};
	Reflect.set(globalThis, "autorag", {
		platform: "darwin",
		settings,
		onboarding: {},
		modelDownload: { get: () => new Promise(() => undefined), onChange: () => () => undefined },
	});
	return settings;
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const { AiPage } = await import("../src/renderer/src/components/settings/AiPage");
const { jevOptionsFor, providerRoleCleanup, roleSelectionFor, visualParseLabel, visualParseOcrLabel, visualParseOcrOptionsFor } = await import(
	"../src/renderer/src/components/settings/roleSupport"
);
const { jevBackendFor, jevModelsFor, ocrModelsFor } = await import("../src/shared/ai-roles");
const {
	jevConfigUpdates,
	visualParseOcrConfigUpdates,
	visualParseOcrLocalConfigUpdates,
	visualParseOcrOffConfigUpdates,
	visualParseOcrRemoteConfigUpdates,
	visualParseOffConfigUpdates,
	visualParseVlmConfigUpdates,
	visualParseVlmOffConfigUpdates,
} = await import("../src/shared/model-config");

let host: HTMLDivElement;
let root: Root;

const model = (provider: string, id: string, over: Partial<ModelCatalogEntry> = {}): ModelCatalogEntry => ({
	provider,
	id,
	name: `Name ${id}`,
	api: "openai-responses",
	available: true,
	baseUrl: null,
	apiKeyEnv: null,
	supportsImage: true,
	...over,
});

const provider = (id: string, name: string, over: Partial<ProviderSummary> = {}): ProviderSummary => ({
	id,
	name,
	baseUrl: null,
	kind: "runtime",
	authKinds: ["api_key"],
	subscription: false,
	authConfigured: true,
	authSource: "stored",
	apiKeyEnv: null,
	models: [model(id, "m1")],
	...over,
});

const snapshot = (config: AutoRagConfigSnapshot["config"]): AutoRagConfigSnapshot => ({
	configPath: "/x/config.json",
	configExists: true,
	error: null,
	config,
});

async function render(providers: readonly ProviderSummary[], config: AutoRagConfigSnapshot["config"] = {}): Promise<void> {
	bridge.providersList.mockResolvedValue(providers);
	await act(async () => {
		root.render(<AiPage snapshot={snapshot(config)} onSaved={vi.fn()} />);
	});
}

beforeEach(async () => {
	await setAppLanguage("en");
	bridge.providersList.mockReset();
	bridge.providersDetectDecision.mockReset();
	bridge.embeddingGet.mockReset();
	bridge.configPatch.mockReset();
	bridge.embeddingGet.mockRejectedValue(new Error("no embedding in this test"));
	host = document.createElement("div");
	host.className = "settings-view";
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

describe("visual parse settings integration (unified Jev decision model)", () => {
	it("exposes vision-capable decision models inside the single Jev role with Jev first as default", () => {
		expect(jevBackendFor("bivia")).toBe("bivia");
		expect(jevModelsFor("bivia").map((m) => m.id)).toEqual(["dec-1"]);
		expect(jevModelsFor("dazzi")[0]?.id).toBe("jev-1.13");
		expect(jevModelsFor("openrouter")[0]?.id).toBe("typesafe/jev-1.13");
		expect(jevModelsFor("openrouter").map((m) => m.id)).toContain("typesafe/jev-1.14");
		expect(jevModelsFor("openai").map((m) => m.id)).toContain("gpt-6-luna");
	});

	it("builds clean leaf updates for VLM, OCR, and Off while preserving sibling visualParse fields", () => {
		const vlmEntry = model("openrouter", "google/gemini-3.5-flash-lite", {
			name: "Gemini 3.5 Flash Lite",
			api: "openai-completions",
		});
		const existing = { visualParse: { enabled: true, threshold: 0.65 } };
		expect(visualParseVlmConfigUpdates(vlmEntry, existing)).toEqual([
			{
				path: ["visualParse"],
				value: {
					enabled: true,
					threshold: 0.65,
					extractor: {
						kind: "vlm",
						model: {
							provider: "openrouter",
							id: "google/gemini-3.5-flash-lite",
							name: "Gemini 3.5 Flash Lite",
							api: "openai-completions",
						},
					},
				},
			},
		]);

		expect(visualParseOcrConfigUpdates(existing)).toEqual([
			{
				path: ["visualParse"],
				value: {
					enabled: true,
					threshold: 0.65,
					ocr: { engine: "auto" },
				},
			},
		]);

		expect(visualParseOcrLocalConfigUpdates("kordoc", existing)).toEqual([
			{
				path: ["visualParse"],
				value: {
					enabled: true,
					threshold: 0.65,
					ocr: { engine: "kordoc" },
				},
			},
		]);

		expect(visualParseOcrRemoteConfigUpdates(vlmEntry, existing)).toEqual([
			{
				path: ["visualParse"],
				value: {
					enabled: true,
					threshold: 0.65,
					ocr: {
						engine: "vlm",
						model: {
							provider: "openrouter",
							id: "google/gemini-3.5-flash-lite",
							name: "Gemini 3.5 Flash Lite",
							api: "openai-completions",
						},
					},
				},
			},
		]);

		const nemotronEntry = model("nvidia", "nvidia/nemotron-parse", {
			name: "NVIDIA Nemotron Parse",
			api: "",
		});
		expect(visualParseOcrRemoteConfigUpdates(nemotronEntry, existing)).toEqual([
			{
				path: ["visualParse"],
				value: {
					enabled: true,
					threshold: 0.65,
					ocr: {
						engine: "api",
						model: {
							provider: "nvidia",
							id: "nvidia/nemotron-parse",
							name: "NVIDIA Nemotron Parse",
						},
					},
				},
			},
		]);

		expect(
			visualParseVlmOffConfigUpdates({
				visualParse: {
					enabled: true,
					extractor: { kind: "vlm", model: { provider: "openrouter", id: "m" } },
					ocr: { engine: "kordoc" },
				},
			}),
		).toEqual([{ path: ["visualParse"], value: { enabled: true, ocr: { engine: "kordoc" } } }]);
		expect(
			visualParseOcrOffConfigUpdates({
				visualParse: {
					enabled: true,
					extractor: { kind: "vlm", model: { provider: "openrouter", id: "m" } },
				},
			}),
		).toEqual([
			{
				path: ["visualParse"],
				value: {
					enabled: true,
					extractor: { kind: "vlm", model: { provider: "openrouter", id: "m" } },
					ocr: false,
				},
			},
		]);

		expect(visualParseOffConfigUpdates()).toEqual([{ path: ["visualParse"], value: false }]);
	});

	it("cleans up visualParse VLM selection when disconnecting its provider", () => {
		const config = {
			jev: { backend: "openrouter", model: "typesafe/jev-1.13" },
			visualParse: {
				enabled: true,
				extractor: { kind: "vlm", model: { provider: "openrouter", id: "google/gemini-3.5-flash-lite" } },
			},
		};
		expect(providerRoleCleanup(config, "openrouter")).toEqual([
			{ path: ["jev"], remove: true },
			{ path: ["visualParse"], value: false },
		]);
	});

	it("reads a VLM extractor that names no model as the hosted default, which the librarian uses since 2.16.2", () => {
		const vlm = { visualParse: { enabled: true, extractor: { kind: "vlm" } } };
		const dazzi = { kind: "model", provider: "dazzi", modelId: "z-ai/glm-5.3-flash" };
		const t = ((key: string) => key) as never;

		expect(roleSelectionFor("visualParse", vlm, [])).toEqual(dazzi);
		expect(visualParseLabel(vlm, t)).toBe("GLM 5.3 Flash");
		expect(roleSelectionFor("visualParseOcr", { visualParse: { enabled: true, ocr: { engine: "vlm" } } }, [])).toEqual(dazzi);
		expect(visualParseOcrLabel({ visualParse: { enabled: true, ocr: { engine: "vlm" } } }, t)).toBe("GLM 5.3 Flash");
		// OCR via "vlm" without its own model follows the extractor's model.
		const named = { visualParse: { enabled: true, extractor: { kind: "vlm", model: { provider: "openrouter", id: "m", name: "Named" } }, ocr: { engine: "vlm" } } };
		expect(roleSelectionFor("visualParseOcr", named, [])).toEqual({ kind: "model", provider: "openrouter", modelId: "m" });
		expect(visualParseOcrLabel(named, t)).toBe("Named");
		// Off stays off.
		expect(roleSelectionFor("visualParse", { visualParse: { enabled: false, extractor: { kind: "vlm" } } }, [])).toEqual({ kind: "special", value: "off" });
		expect(roleSelectionFor("visualParse", { visualParse: { enabled: true, extractor: { kind: "ocr" } } }, [])).toEqual({ kind: "special", value: "off" });
	});

	it("disconnecting the plan switches off a VLM that only worked through the hosted default", () => {
		const implicit = { visualParse: { enabled: true, extractor: { kind: "vlm" }, ocr: { engine: "vlm" } } };

		expect(providerRoleCleanup(implicit, "dazzi")).toEqual([{ path: ["visualParse"], value: { enabled: true, ocr: { engine: "auto" } } }]);
		expect(providerRoleCleanup(implicit, "openrouter")).toEqual([]);
	});

	it("renders a single unified Decision model (Jev) row and Advanced visual parsing row with Stage-2 Run now action when enabled", async () => {
		const openrouter = provider("openrouter", "OpenRouter", {
			models: [
				model("openrouter", "google/gemini-3.5-flash-lite", { supportsImage: true }),
				model("openrouter", "text-only/model", { supportsImage: false }),
			],
		});

		await render([openrouter], {});
		expect(host.textContent).toContain("Decision model (Jev)");
		expect(host.textContent).toContain("Read charts and tables");
		expect(host.textContent).toContain("Read text in scans");
		expect(host.querySelector('[data-action="run-visualParse"]')).toBeNull();

		bridge.configRefresh.mockResolvedValue({ ok: true, written: 3 });
		await render([openrouter], {
			visualParse: {
				enabled: true,
				extractor: { kind: "vlm", model: { provider: "openrouter", id: "google/gemini-3.5-flash-lite" } },
				ocr: { engine: "vlm", model: { provider: "openrouter", id: "google/gemini-3.5-flash-lite" } },
			},
		});
		expect(host.textContent).not.toContain("Visual page gate");
		const runBtn = host.querySelector<HTMLButtonElement>('[data-action="run-visualParse"]');
		expect(runBtn).not.toBeNull();
		await act(async () => {
			runBtn!.click();
		});
		expect(bridge.configRefresh).toHaveBeenCalledWith(["visual", "minsync"]);
		expect(
			roleSelectionFor(
				"visualParse",
				{ visualParse: { enabled: true, extractor: { kind: "vlm", model: { provider: "openrouter", id: "google/gemini-3.5-flash-lite" } } } },
				[openrouter],
			),
		).toEqual({ kind: "model", provider: "openrouter", modelId: "google/gemini-3.5-flash-lite" });
		expect(
			roleSelectionFor(
				"visualParseOcr",
				{ visualParse: { enabled: true, ocr: { engine: "vlm", model: { provider: "openrouter", id: "google/gemini-3.5-flash-lite" } } } },
				[openrouter],
			),
		).toEqual({ kind: "model", provider: "openrouter", modelId: "google/gemini-3.5-flash-lite" });
		expect(
			roleSelectionFor("visualParseOcr", { visualParse: { enabled: true, ocr: { engine: "kordoc" } } }, [openrouter]),
		).toEqual({ kind: "special", value: "kordoc" });
	});

	it("OCR picker excludes general chat LLMs and exposes only official OCR API models alongside always-available local engines", async () => {
		const openrouter = provider("openrouter", "OpenRouter", {
			models: [
				model("openrouter", "google/gemini-3.5-flash-lite", { supportsImage: true }),
				model("openrouter", "anthropic/claude-sonnet-5.5", { supportsImage: true }),
			],
		});
		const nvidia = provider("nvidia", "NVIDIA", {
			models: [model("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b", { supportsImage: true })],
		});
		const upstage = provider("upstage", "Upstage", { models: [] });

		expect(ocrModelsFor("openrouter")).toEqual([]);
		expect(ocrModelsFor("nvidia").map((m) => m.id)).toEqual(["nvidia/nemotron-parse"]);
		expect(ocrModelsFor("upstage").map((m) => m.id)).toEqual(["document-parse", "ocr"]);
		expect(ocrModelsFor("mistral").map((m) => m.id)).toEqual(["mistral-ocr-latest", "mistral-ocr-2512"]);
		expect(ocrModelsFor("zai").map((m) => m.id)).toEqual(["glm-ocr"]);

		// OpenRouter has no official OCR API, so only NVIDIA and Upstage appear in remote OCR options.
		const options = visualParseOcrOptionsFor([openrouter, nvidia, upstage]);
		expect(options.map((opt) => `${opt.provider.id}:${opt.model.id}`)).toEqual([
			"nvidia:nvidia/nemotron-parse",
			"upstage:document-parse",
			"upstage:ocr",
		]);

		// When only general LLM providers are connected, opening the OCR picker still shows local engines cleanly (and no general LLMs).
		await render([openrouter], {});
		const ocrTrigger = host.querySelector<HTMLButtonElement>('[data-role="visualParseOcr"]');
		expect(ocrTrigger).not.toBeNull();
		await act(async () => {
			ocrTrigger!.click();
		});
		expect(document.body.querySelector('[data-provider-trigger="openrouter"]')).toBeNull();
		expect(document.body.querySelector('[data-special-value="auto"]')).not.toBeNull();
		expect(document.body.querySelector('[data-special-value="kordoc"]')).not.toBeNull();
		expect(document.body.querySelector('[data-special-value="tesseract"]')).not.toBeNull();
		expect(document.body.querySelector('[data-special-value="off"]')).not.toBeNull();
	});
});

describe("decision model on a connected custom server", () => {
	const workspace = "https://ws-abc123.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1";
	const server = (decisionModels: readonly string[]) =>
		provider("custom-alibaba", "Alibaba", {
			kind: "custom",
			baseUrl: workspace,
			apiKeyEnv: "AUTORAG_PROVIDER_CUSTOM_ALIBABA_API_KEY",
			models: [model("custom-alibaba", "qwen4-max", { baseUrl: workspace })],
			decisionModels,
			decisionDetectable: true,
		});
	const saved = { jev: { backend: "custom-alibaba", model: "decision-model" } };

	const openJevPicker = async (): Promise<void> => {
		await act(async () => {
			(host.querySelector('.settings-trigger[data-role="jev"]') as HTMLButtonElement).click();
		});
	};

	it("offers the detected models and writes the server's id as the backend when picked", () => {
		const options = jevOptionsFor([server(["decision-model"])]);
		expect(options.map((option) => [option.provider.id, option.model.id])).toEqual([["custom-alibaba", "decision-model"]]);
		expect(jevConfigUpdates(options[0]!.model, options[0]!.provider)).toEqual([{ path: ["jev"], value: { model: "decision-model", backend: "custom-alibaba" } }]);
		expect(jevOptionsFor([server([])])).toEqual([]);
	});

	it("reads the saved decision model back as selected on that server and frees it on disconnect", () => {
		expect(roleSelectionFor("jev", saved, [server(["decision-model"])])).toEqual({ kind: "model", provider: "custom-alibaba", modelId: "decision-model" });
		expect(providerRoleCleanup(saved, server(["decision-model"]))).toEqual([{ path: ["jev"], remove: true }]);
	});

	it("keeps a Detect control inside the decision-model dropdown only", async () => {
		await render([server([])]);
		await openJevPicker();
		expect(document.querySelector('button[data-action="detect-decision"]')).not.toBeNull();
		await act(async () => {
			document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await act(async () => {
			(host.querySelector('.settings-trigger[data-role="answer"]') as HTMLButtonElement).click();
		});
		expect(document.querySelector('button[data-action="detect-decision"]')).toBeNull();
	});

	it("detects from the dropdown, then lists the detected model so it can be picked", async () => {
		bridge.providersList.mockResolvedValueOnce([server([])]).mockResolvedValue([server(["decision-model"])]);
		bridge.providersDetectDecision.mockResolvedValue({ ok: true, models: ["decision-model"], checked: 1 });
		bridge.configPatch.mockResolvedValue(snapshot(saved));
		await act(async () => {
			root.render(<AiPage snapshot={snapshot({})} onSaved={vi.fn()} />);
		});
		await openJevPicker();
		await act(async () => {
			(document.querySelector('button[data-action="detect-decision"]') as HTMLButtonElement).click();
		});
		expect(bridge.providersDetectDecision).toHaveBeenCalledWith("custom-alibaba");
		const serverRow = [...document.querySelectorAll("button.settings-menu-item")].find((button) => button.textContent?.includes("Alibaba")) as HTMLButtonElement | undefined;
		expect(serverRow).toBeDefined();
		await act(async () => {
			serverRow!.click();
		});
		const option = [...(document.querySelector('[data-provider-submenu="custom-alibaba"]')?.querySelectorAll("button") ?? [])].find((button) => button.textContent?.includes("decision-model")) as HTMLButtonElement | undefined;
		expect(option).toBeDefined();
		await act(async () => {
			option!.click();
		});
		expect(bridge.configPatch).toHaveBeenCalledWith([{ path: ["jev"], value: { model: "decision-model", backend: "custom-alibaba" } }]);
	});

	const openRouter = (decisionModels: readonly string[]) => provider("openrouter", "OpenRouter", { kind: "runtime", decisionDetectable: true, decisionModels });

	it("lists OpenRouter's built-in decision models at once, curated ones first, and keeps Jev pickable", async () => {
		await render([openRouter(["typesafe/jev-1.13", "antdigital/lingdt-decision-fast-1.0:free", "perplexity/pplx-decider-v1.3:free"])]);
		await openJevPicker();
		const row = [...document.querySelectorAll("button.settings-menu-item")].find((button) => button.textContent?.includes("OpenRouter")) as HTMLButtonElement;
		await act(async () => {
			row.click();
		});
		const ids = [...(document.querySelector('[data-provider-submenu="openrouter"]')?.querySelectorAll("button.settings-menu-item small") ?? [])].map((node) => node.textContent);
		expect(ids[0]).toBe("typesafe/jev-1.13");
		expect(ids).toContain("antdigital/lingdt-decision-fast-1.0:free");
		expect(ids).toContain("perplexity/pplx-decider-v1.3:free");
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("detects for OpenRouter from the same dropdown with no custom server connected, then picks a model that was not there before", async () => {
		bridge.providersList.mockResolvedValueOnce([openRouter(["typesafe/jev-1.13"])]).mockResolvedValue([openRouter(["typesafe/jev-1.13", "liquid/d1.3-ultra"])]);
		bridge.providersDetectDecision.mockResolvedValue({ ok: true, models: ["typesafe/jev-1.13", "liquid/d1.3-ultra"], checked: 2 });
		bridge.configPatch.mockResolvedValue(snapshot({ jev: { backend: "openrouter", model: "liquid/d1.3-ultra" } }));
		await act(async () => {
			root.render(<AiPage snapshot={snapshot({})} onSaved={vi.fn()} />);
		});
		await openJevPicker();
		await act(async () => {
			(document.querySelector('button[data-action="detect-decision"]') as HTMLButtonElement).click();
		});
		expect(bridge.providersDetectDecision).toHaveBeenCalledWith("openrouter");
		const row = [...document.querySelectorAll("button.settings-menu-item")].find((button) => button.textContent?.includes("OpenRouter")) as HTMLButtonElement;
		await act(async () => {
			row.click();
		});
		const option = [...(document.querySelector('[data-provider-submenu="openrouter"]')?.querySelectorAll("button") ?? [])].find((button) => button.textContent?.includes("liquid/d1.3-ultra")) as HTMLButtonElement | undefined;
		expect(option).toBeDefined();
		await act(async () => {
			option!.click();
		});
		expect(bridge.configPatch).toHaveBeenCalledWith([{ path: ["jev"], value: { model: "liquid/d1.3-ultra", backend: "openrouter" } }]);
	});

	it("offers no Detect control when no connected provider can be detected", async () => {
		await render([provider("anthropic", "Anthropic")]);
		await openJevPicker();
		expect(document.querySelector('button[data-action="detect-decision"]')).toBeNull();
	});

	it("shows no broken marker while the provider list is still loading, and still marks a role whose provider is not connected once it has loaded", async () => {
		let release: (providers: readonly ProviderSummary[]) => void = () => undefined;
		bridge.providersList.mockReturnValue(new Promise<readonly ProviderSummary[]>((resolve) => { release = resolve; }));
		await act(async () => {
			root.render(<AiPage snapshot={snapshot({ model: { provider: "custom-alibaba", id: "qwen4-max" } })} onSaved={vi.fn()} />);
		});
		expect(host.querySelector(".ai-role-alert")).toBeNull();
		await act(async () => {
			release([provider("anthropic", "Anthropic")]);
		});
		expect(host.querySelector(".ai-role-alert")).not.toBeNull();
	});
});
