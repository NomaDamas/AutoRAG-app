// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FirstRun, type FirstRunHost } from "../src/renderer/src/first-run/FirstRun";
import { setAppLanguage } from "../src/shared/i18n";
import { modelConfigUpdates } from "../src/shared/model-config";
import type { SetupStatus } from "../src/shared/onboarding-contract";
import type { ModelCatalogEntry, ProviderSummary } from "../src/shared/settings-contract";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const idle: SetupStatus = {
	stage: "idle",
	progress: 0,
	remainingMinutes: null,
	totalFiles: 0,
	processedFiles: 0,
	recentFile: null,
	excludedFolders: 0,
	demo: null,
	error: null,
	startedAt: null,
	finishedAt: null,
};

const host = { arrange: vi.fn(), focusAi: vi.fn(), typeDraft: vi.fn(), resetAi: vi.fn(), setCovered: vi.fn() } as unknown as FirstRunHost;

const model = (id: string): ModelCatalogEntry => ({ provider: "local-ollama", id, name: id, api: "openai-completions", available: true, baseUrl: "http://localhost:11434/v1", apiKeyEnv: null });
const local: ProviderSummary = {
	id: "local-ollama",
	name: "내 컴퓨터 서버",
	baseUrl: "http://localhost:11434/v1",
	kind: "local",
	authKinds: [],
	subscription: false,
	authConfigured: true,
	authSource: "none",
	apiKeyEnv: null,
	models: [model("qwen3:8b"), model("llama3.1:8b")],
};

let container: HTMLDivElement;
let root: Root;
let settings: { providersList: ReturnType<typeof vi.fn>; providersUpsert: ReturnType<typeof vi.fn>; configPatch: ReturnType<typeof vi.fn> };

const screen = (): string | null => container.querySelector(".fr-root")?.getAttribute("data-screen") ?? null;
const click = async (selector: string): Promise<void> => {
	const target = container.querySelector<HTMLElement>(selector);
	if (target === null) throw new Error(`no ${selector} on the ${screen()} screen`);
	await act(async () => {
		target.click();
	});
};

beforeEach(async () => {
	await setAppLanguage("ko");
	settings = {
		providersList: vi.fn(async () => []),
		providersUpsert: vi.fn(async () => [local]),
		configPatch: vi.fn(async () => ({})),
	};
	Reflect.set(globalThis, "autorag", {
		platform: "darwin",
		onboarding: {
			load: vi.fn(async () => ({ pending: true })),
			status: vi.fn(async () => idle),
			folders: vi.fn(async () => [{ path: "/Users/me/Desktop", kind: "desktop", selected: true }]),
			start: vi.fn(async () => ({ ...idle, stage: "scanning" })),
			onProgress: vi.fn(() => () => undefined),
		},
		settings,
	});
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	await act(async () => {
		root.render(<FirstRun host={host} onDone={() => undefined} />);
	});
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
	Reflect.deleteProperty(globalThis, "autorag");
	vi.restoreAllMocks();
});

describe("where answers are made, before the folders", () => {
	it("opens on the AI choice with the cloud chosen, and the cloud goes straight to the folders", async () => {
		expect(screen()).toBe("ai");
		// The screens before the ready one sit on the intro's light.
		expect(container.querySelector(".fr-stage--lit > canvas.fr-stage-light")).not.toBeNull();
		expect(container.querySelector('.fr-ai-tile[data-choice="cloud"]')?.getAttribute("aria-checked")).toBe("true");
		await click('[data-action="ai-continue"]');
		expect(screen()).toBe("folders");
		expect(settings.providersUpsert).not.toHaveBeenCalled();
	});

	it("connects a local server, writes the picked model as the answer model, then asks for the folders", async () => {
		await click('.fr-ai-tile[data-choice="local"]');
		await click('[data-action="ai-continue"]');
		expect(screen()).toBe("server");

		await click('[data-action="server-connect"]');
		expect(settings.providersUpsert).toHaveBeenCalledWith({ kind: "local", label: "내 컴퓨터 서버", baseUrl: "http://localhost:11434" });
		expect(screen()).toBe("model");
		expect([...container.querySelectorAll(".fr-row--model")].map((row) => row.textContent)).toEqual(["qwen3:8b", "llama3.1:8b"]);

		await click('button.fr-row--model:nth-of-type(2)');
		await click('[data-action="model-done"]');
		expect(settings.configPatch).toHaveBeenCalledWith(modelConfigUpdates(model("llama3.1:8b")));
		expect(screen()).toBe("folders");

		// Back from the folders returns to the model, and back again to the server form as it was left.
		await click('[data-action="first-run-back"]');
		expect(screen()).toBe("model");
		await click('[data-action="first-run-back"]');
		expect(screen()).toBe("server");
		expect(container.querySelector<HTMLInputElement>(".fr-server .fr-row:nth-of-type(2) input")?.value).toBe("http://localhost:11434");
	});

	it("keeps the server form and says why when the server cannot be reached", async () => {
		settings.providersUpsert.mockRejectedValueOnce(new Error("서버에 연결할 수 없습니다."));
		await click('.fr-ai-tile[data-choice="local"]');
		await click('[data-action="ai-continue"]');
		await click('[data-action="server-connect"]');
		expect(screen()).toBe("server");
		expect(container.querySelector('.fr-server [role="alert"]')?.textContent).toContain("서버에 연결할 수 없습니다.");
	});

	it("lets the person connect later and still read the folders", async () => {
		await click('.fr-ai-tile[data-choice="local"]');
		await click('[data-action="ai-continue"]');
		await click('[data-action="server-later"]');
		expect(screen()).toBe("folders");
		expect(settings.providersUpsert).not.toHaveBeenCalled();
	});
});
