import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAutoRagConfigService } from "../src/main/autorag-config-service";
import { createProviderAuthService, type ProviderAuthService } from "../src/main/provider-auth-service";
import type { ProviderCredentialService } from "../src/main/provider-credentials";

const NO_CREDENTIALS: ProviderCredentialService = {
	list: async () => [],
	set: async () => [],
	remove: async () => [],
	load: async () => [],
};

const savedFetch = globalThis.fetch;
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
const savedOpenRouterKey = process.env.OPENROUTER_API_KEY;
const savedUpstageKey = process.env.UPSTAGE_API_KEY;

let root: string;
let agentDir: string;
let authService: ProviderAuthService | undefined;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "dazzi-openrouter-upstage-"));
	agentDir = join(root, "pi-agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	delete process.env.OPENROUTER_API_KEY;
	delete process.env.UPSTAGE_API_KEY;
	await writeFile(
		join(root, "config.json"),
		`${JSON.stringify({ searchPaths: [root], workspacePath: root, memoryPath: join(root, "memory.json") })}\n`,
	);
});

afterEach(async () => {
	await authService?.dispose();
	authService = undefined;
	globalThis.fetch = savedFetch;
	if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
	if (savedOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
	else process.env.OPENROUTER_API_KEY = savedOpenRouterKey;
	if (savedUpstageKey === undefined) delete process.env.UPSTAGE_API_KEY;
	else process.env.UPSTAGE_API_KEY = savedUpstageKey;
	await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

describe("Dazzi app OpenRouter dynamic models and Upstage official provider", () => {
	it("loads new OpenRouter models from /models in providersList when OpenRouter is connected", async () => {
		process.env.OPENROUTER_API_KEY = "sk-or-test-key";
		globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
			const url = String(input);
			if (url.endsWith("/api/v1/models")) {
				return new Response(
					JSON.stringify({
						data: [
							{
								id: "upstage/solar-mini-4-5-dazzi-live",
								name: "Upstage: Solar Mini 4.5 (Dazzi Live)",
								context_length: 524_288,
								top_provider: { context_length: 524_288, max_completion_tokens: 131_072 },
								architecture: { input_modalities: ["text"], output_modalities: ["text"] },
								pricing: { prompt: "0.00000001", completion: "0.00000004" },
								supported_parameters: ["reasoning", "tools"],
							},
						],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return new Response("not found", { status: 404 });
		}) as typeof fetch;

		authService = createProviderAuthService({
			send: () => undefined,
			env: process.env,
			credentials: NO_CREDENTIALS,
			agentDir,
		});
		const providers = await authService.list();
		const openrouter = providers.find((provider) => provider.id === "openrouter");
		expect(openrouter?.authConfigured).toBe(true);
		const model = openrouter?.models.find((m) => m.id === "upstage/solar-mini-4-5-dazzi-live");
		expect(model).toBeDefined();
		expect(model?.name).toBe("Upstage: Solar Mini 4.5 (Dazzi Live)");
	});

	it("loads new OpenRouter models from /models in modelsCatalog when OpenRouter is connected", async () => {
		process.env.OPENROUTER_API_KEY = "sk-or-test-key";
		globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
			const url = String(input);
			if (url.endsWith("/api/v1/models")) {
				return new Response(
					JSON.stringify({
						data: [
							{
								id: "upstage/solar-mini-4-5-catalog-live",
								name: "Upstage: Solar Mini 4.5 (Catalog Live)",
								context_length: 524_288,
								top_provider: { context_length: 524_288, max_completion_tokens: 131_072 },
								architecture: { input_modalities: ["text"], output_modalities: ["text"] },
								pricing: { prompt: "0.00000001", completion: "0.00000004" },
								supported_parameters: ["reasoning", "tools"],
							},
						],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return new Response("not found", { status: 404 });
		}) as typeof fetch;

		const configService = createAutoRagConfigService({
			env: { HOME: root, AUTORAG_CONFIG: join(root, "config.json"), OPENROUTER_API_KEY: "sk-or-test-key" },
			cwd: root,
		});
		const catalog = await configService.modelsCatalog();
		expect(catalog.error).toBeNull();
		const openrouter = catalog.providers.find((provider) => provider.id === "openrouter");
		expect(openrouter?.models.some((m) => m.id === "upstage/solar-mini-4-5-catalog-live")).toBe(true);
	});

	it("exposes Upstage as a first-class runtime provider with official Solar chat models and UPSTAGE_API_KEY", async () => {
		process.env.UPSTAGE_API_KEY = "up_test_dazzi_key";
		authService = createProviderAuthService({
			send: () => undefined,
			env: process.env,
			credentials: NO_CREDENTIALS,
			agentDir,
		});
		const providers = await authService.list();
		const upstage = providers.find((provider) => provider.id === "upstage");
		expect(upstage).toBeDefined();
		expect(upstage?.name).toBe("Upstage");
		expect(upstage?.kind).toBe("runtime");
		expect(upstage?.authConfigured).toBe(true);
		expect(upstage?.apiKeyEnv).toBe("UPSTAGE_API_KEY");
		expect(upstage?.baseUrl).toBe("https://api.upstage.ai/v1");
		const ids = upstage?.models.map((m) => m.id) ?? [];
		expect(ids).toContain("solar-pro-4");
		expect(ids).toContain("solar-mini-4");
		expect(ids).toContain("solar-mini-4-5-preview");
	});
});
