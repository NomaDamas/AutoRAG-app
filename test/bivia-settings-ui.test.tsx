// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppLanguage } from "../src/shared/i18n";
import type { AutoRagConfigSnapshot, ProviderLoginEvent, ProviderSummary } from "../src/shared/settings-contract";

const bridge = vi.hoisted(() => {
	let listener: ((event: ProviderLoginEvent) => void) | null = null;
	const settings = {
		providersList: vi.fn(),
		embeddingGet: vi.fn(),
		configPatch: vi.fn(),
		configSet: vi.fn(),
		configRemove: vi.fn(),
		configRefresh: vi.fn(),
		providerLoginStart: vi.fn(),
		providerLoginRespond: vi.fn(),
		providerLoginCancel: vi.fn(),
		providerLogout: vi.fn(),
		providersTest: vi.fn(),
		onProviderLoginEvent: vi.fn((cb: (event: ProviderLoginEvent) => void) => {
			listener = cb;
			return () => {
				if (listener === cb) listener = null;
			};
		}),
		emitLoginEvent: (event: ProviderLoginEvent) => listener?.(event),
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

let host: HTMLDivElement;
let root: Root;

const biviaProviderSummary = (authConfigured: boolean): ProviderSummary => ({
	id: "bivia",
	name: "Bivia",
	baseUrl: "https://api.articul8.ai/bivia/v1",
	kind: "runtime",
	authKinds: ["api_key"],
	subscription: false,
	authConfigured,
	authSource: authConfigured ? "stored" : "none",
	apiKeyEnv: "BIVIA_API_KEY",
	models: [],
});

const makeSnapshot = (config: AutoRagConfigSnapshot["config"]): AutoRagConfigSnapshot => ({
	configPath: "/x/config.json",
	configExists: true,
	error: null,
	config,
});

beforeEach(async () => {
	await setAppLanguage("en");
	bridge.providersList.mockReset();
	bridge.embeddingGet.mockReset();
	bridge.configPatch.mockReset();
	bridge.providerLoginStart.mockReset();
	bridge.providerLoginRespond.mockReset();
	bridge.providerLogout.mockReset();
	bridge.providersTest.mockReset();
	bridge.embeddingGet.mockResolvedValue({
		current: { profileId: "local", embedder: { id: "native:qwen3-embedding-0.6b" } },
		profiles: [],
	});
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(async () => {
	await act(async () => {
		root.unmount();
	});
	host.remove();
});

describe("Settings -> AI Models Bivia UI flow", () => {
	it("connects Bivia via API-key modal, tests connection, selects dec-1 as decision model, and disconnects cleanly", async () => {
		let connected = false;
		let currentConfig: AutoRagConfigSnapshot["config"] = { jev: { backend: "sllm" } };
		const onSaved = vi.fn((next: AutoRagConfigSnapshot) => {
			currentConfig = next.config;
		});

		bridge.providersList.mockImplementation(async () => [biviaProviderSummary(connected)]);
		bridge.providerLoginStart.mockImplementation(async () => {
			queueMicrotask(() => {
				bridge.emitLoginEvent({
					type: "prompt",
					sessionId: "sess-bivia",
					prompt: { type: "secret", message: "Bivia API key" },
				});
			});
			return { sessionId: "sess-bivia" };
		});
		bridge.providerLoginRespond.mockImplementation(async () => {
			connected = true;
			bridge.emitLoginEvent({ type: "done", sessionId: "sess-bivia" });
		});
		bridge.providersTest.mockResolvedValue({ ok: true });
		bridge.providerLogout.mockImplementation(async () => {
			connected = false;
		});
		bridge.configPatch.mockImplementation(async (ops: readonly { path: readonly string[]; value?: unknown; remove?: boolean }[]) => {
			const next = { ...currentConfig };
			for (const op of ops) {
				if (op.path.length === 1 && op.path[0] === "jev") {
					if (op.remove) delete next.jev;
					else next.jev = op.value as never;
				}
			}
			return makeSnapshot(next);
		});

		const renderPage = async () => {
			await act(async () => {
				root.render(<AiPage snapshot={makeSnapshot(currentConfig)} onSaved={onSaved} />);
			});
		};

		await renderPage();

		const addBtn = host.querySelector("button.ai-service-add") as HTMLButtonElement;
		expect(addBtn).not.toBeNull();
		await act(async () => {
			addBtn.click();
		});

		const biviaConnectItem = [...document.querySelectorAll("button.settings-menu-item")].find((btn) =>
			[...btn.querySelectorAll("span")].some((span) => span.textContent === "Bivia"),
		) as HTMLButtonElement | undefined;
		expect(biviaConnectItem).toBeDefined();

		await act(async () => {
			biviaConnectItem!.click();
			await Promise.resolve();
			await Promise.resolve();
		});

		const input = document.querySelector(".settings-modal input[type='password']") as HTMLInputElement | null;
		expect(input).not.toBeNull();
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
			setter.call(input, "bivia-ui-secret");
			input!.dispatchEvent(new Event("input", { bubbles: true }));
		});

		const submitBtn = document.querySelector(".settings-modal button.settings-btn-primary") as HTMLButtonElement;
		expect(submitBtn.disabled).toBe(false);
		await act(async () => {
			submitBtn.click();
		});

		expect(bridge.providerLoginStart).toHaveBeenCalledWith("bivia", "api_key");
		expect(bridge.providerLoginRespond).toHaveBeenCalledWith("sess-bivia", "bivia-ui-secret");

		const biviaRow = [...host.querySelectorAll(".ai-service-row")].find(
			(row) => row.querySelector(".ai-service-name")?.textContent === "Bivia",
		);
		expect(biviaRow).toBeDefined();

		const jevTrigger = host.querySelector('.settings-trigger[data-role="jev"]') as HTMLButtonElement;
		await act(async () => {
			jevTrigger.click();
		});

		const biviaProviderRow = [...document.querySelectorAll("button.settings-menu-item")].find((btn) =>
			btn.textContent?.includes("Bivia"),
		) as HTMLButtonElement | undefined;
		expect(biviaProviderRow).toBeDefined();
		await act(async () => {
			biviaProviderRow!.click();
		});

		const submenu = document.querySelector('[data-provider-submenu="bivia"]');
		expect(submenu).not.toBeNull();
		const biviaOption = [...submenu!.querySelectorAll("button")].find((btn) =>
			btn.textContent?.includes("Bivia (dec-1)"),
		) as HTMLButtonElement | undefined;
		expect(biviaOption).toBeDefined();

		await act(async () => {
			biviaOption!.click();
		});

		expect(bridge.configPatch).toHaveBeenCalledWith([{ path: ["jev"], value: { model: "dec-1", backend: "bivia" } }]);
		await renderPage();
		expect(host.querySelector('.settings-trigger[data-role="jev"]')?.textContent).toContain("dec-1");
		expect(host.querySelector('.settings-trigger[data-role="jev"]')?.classList.contains("is-broken")).toBe(false);

		const moreBtn = host.querySelector(".ai-service-row button.ai-service-more") as HTMLButtonElement;
		await act(async () => {
			moreBtn.click();
		});
		const disconnectItem = [...document.querySelectorAll("button.settings-menu-item")].find((btn) =>
			/Disconnect|연결 해제/u.test(btn.textContent ?? ""),
		) as HTMLButtonElement | undefined;
		expect(disconnectItem).toBeDefined();
		await act(async () => {
			disconnectItem!.click();
		});
		const confirmBtn = document.querySelector(".settings-alert button.is-danger-solid") as HTMLButtonElement;
		await act(async () => {
			confirmBtn.click();
		});

		expect(bridge.configPatch).toHaveBeenLastCalledWith([{ path: ["jev"], remove: true }]);
		expect(bridge.providerLogout).toHaveBeenCalledWith("bivia");
	});
});
