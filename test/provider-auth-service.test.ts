import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { t } from "../src/shared/i18n/core";
import { createProviderAuthService, rankConnectionProbeModels, type ProviderAuthService } from "../src/main/provider-auth-service";
import { storeDazziGuestCredential, storeDazziPlanCredential } from "../src/main/dazzi-plan-credential";
import type { ProviderCredentialService } from "../src/main/provider-credentials";
import type { ProviderCredentialStatus } from "../src/shared/settings-contract";

const directories: string[] = [];
const services: ProviderAuthService[] = [];

afterEach(async () => {
	// The runtime keeps writing its model store/locks into the agent dir until disposed.
	await Promise.all(services.splice(0).map((service) => service.dispose()));
	await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 3 })));
});

async function createAgentDir(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "autorag-providers-"));
	directories.push(root);
	return root;
}

/** In-memory stand-in for the encrypted store that also mirrors into the process env, like the real one. */
function fakeCredentials(env: NodeJS.ProcessEnv): ProviderCredentialService {
	const entries = new Map<string, string>();
	return {
		list: async (envNames?: readonly string[]): Promise<readonly ProviderCredentialStatus[]> =>
			[...(envNames ?? entries.keys())].map((envName) => ({ envName, stored: entries.has(envName), source: entries.has(envName) ? "stored" : "none" })),
		set: async (envName, secret) => {
			entries.set(envName, secret);
			env[envName] = secret;
			return [{ envName, stored: true, source: "stored" }];
		},
		remove: async (envName) => {
			entries.delete(envName);
			delete env[envName];
			return [{ envName, stored: false, source: "none" }];
		},
		load: async () => [],
	};
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** OpenAI-compatible `/v1/models` that serves two models; everything else 404s. */
const openAiFetch = (async (input: string | URL | Request): Promise<Response> => {
	const url = String(input);
	if (url.endsWith("/v1/models")) return jsonResponse({ data: [{ id: "llama3.1" }, { id: "qwen3" }] });
	return new Response("not found", { status: 404 });
}) as unknown as typeof fetch;

/** Only Ollama `/api/tags` answers, to exercise the fallback path. */
const ollamaFetch = (async (input: string | URL | Request): Promise<Response> => {
	const url = String(input);
	if (url.endsWith("/api/tags")) return jsonResponse({ models: [{ name: "gemma3:latest" }] });
	return new Response("not found", { status: 404 });
}) as unknown as typeof fetch;

interface Fixture {
	readonly service: ProviderAuthService;
	readonly agentDir: string;
	readonly env: NodeJS.ProcessEnv;
}

async function fixture(fetchImpl: typeof fetch): Promise<Fixture> {
	const agentDir = await createAgentDir();
	const env: NodeJS.ProcessEnv = {};
	const service = createProviderAuthService({
		send: () => undefined,
		env,
		credentials: fakeCredentials(env),
		agentDir,
		fetch: fetchImpl,
	});
	services.push(service);
	return { service, agentDir, env };
}

describe("AutoRAG plan provider", () => {
	const planCatalog = (async (input: string | URL | Request): Promise<Response> => {
		const url = String(input);
		if (url.endsWith("/v1/models")) {
			return jsonResponse({
				object: "list",
				data: [
					{ id: "vendor/main", name: "Main", context_window: 200000, max_output_tokens: 32000, input_modalities: ["text"], reasoning: true, pricing: { input: 0.3, output: 1.2 } },
					{ id: "vendor/cheap", name: "Cheap", context_window: 100000, max_output_tokens: 8000, input_modalities: ["text", "image"], reasoning: false, pricing: { input: 0.1, output: 0.5 } },
				],
			});
		}
		return new Response("not found", { status: 404 });
	}) as unknown as typeof fetch;

	// The librarian's provider fetches with the global `fetch`, exactly as in the app.
	const savedFetch = globalThis.fetch;
	afterEach(() => {
		globalThis.fetch = savedFetch;
	});

	const build = async (env: NodeJS.ProcessEnv, fetchImpl: typeof fetch, agentDir?: string): Promise<{ service: ProviderAuthService; agentDir: string }> => {
		globalThis.fetch = fetchImpl;
		const dir = agentDir ?? (await createAgentDir());
		const service = createProviderAuthService({ send: () => undefined, env, credentials: fakeCredentials(env), agentDir: dir, fetch: fetchImpl });
		services.push(service);
		return { service, agentDir: dir };
	};

	it("is listed first, even before sign-in, with no models and no network call", async () => {
		let calls = 0;
		const { service } = await build({ AUTORAG_BASE_URL: "http://127.0.0.1:1" }, (async () => {
			calls += 1;
			return new Response("no", { status: 500 });
		}) as unknown as typeof fetch);

		const providers = await service.list();

		expect(providers[0]?.id).toBe("dazzi");
		expect(providers[0]?.authConfigured).toBe(false);
		expect(providers[0]?.models).toEqual([]);
		expect(calls).toBe(0);
	});

	it("lists the plan's models, first, once the catalog is synced with the account key", async () => {
		const { service, agentDir } = await build({ AUTORAG_BASE_URL: "http://plan.test" }, planCatalog);
		// The account sign-in bridges its token into `auth.json`; the librarian
		// refresh reads the plan credential only from there (2.10.2, OAuth-only).
		await storeDazziPlanCredential(agentDir, "dz_test");

		await service.syncAutoragCatalog();
		const providers = await service.list();

		expect(providers[0]).toMatchObject({ id: "dazzi", authConfigured: true });
		expect(providers[0]?.models.map((model) => model.id)).toEqual(["vendor/main", "vendor/cheap"]);
		expect(providers[0]?.models[0]?.baseUrl).toBe("http://plan.test/v1");
	});

	it("keeps the previous catalog when the server cannot be reached", async () => {
		const env = { AUTORAG_BASE_URL: "http://plan.test" };
		const first = await build(env, planCatalog);
		await storeDazziPlanCredential(first.agentDir, "dz_test");
		await first.service.syncAutoragCatalog();

		const offline = await build(env, (async () => {
			throw new TypeError("fetch failed");
		}) as unknown as typeof fetch, first.agentDir);
		await offline.service.syncAutoragCatalog();

		expect((await offline.service.list())[0]?.models.map((model) => model.id)).toEqual(["vendor/main", "vendor/cheap"]);
	});

	it("does nothing without an account key", async () => {
		const { service } = await build({ AUTORAG_BASE_URL: "http://plan.test" }, planCatalog);

		await service.syncAutoragCatalog();

		expect((await service.list())[0]?.models).toEqual([]);
	});
});

/**
 * The plan's model list is the server's: like Pi's own providers, it is read again whenever the
 * picker asks for it (bounded, throttled, and never blocking on a dead network), not only at sign-in.
 */
describe("AutoRAG plan provider: live catalog", () => {
	const savedFetch = globalThis.fetch;
	afterEach(() => {
		globalThis.fetch = savedFetch;
	});

	const entry = (id: string): Record<string, unknown> => ({
		id,
		name: id,
		context_window: 1_000_000,
		max_output_tokens: 32_000,
		input_modalities: ["text", "image"],
		reasoning: true,
		pricing: { input: 0.15, output: 0.47 },
	});

	/** A Dazzi `/v1/models` whose answer the test changes between calls. */
	function server(initial: readonly string[]) {
		const state = { ids: [...initial], calls: 0, mode: "ok" as "ok" | "down" | "hang" };
		const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			if (!String(input).endsWith("/v1/models")) return new Response("not found", { status: 404 });
			state.calls += 1;
			if (state.mode === "down") throw new TypeError("fetch failed");
			if (state.mode === "hang") {
				await new Promise<never>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")));
				});
			}
			return jsonResponse({ object: "list", data: state.ids.map(entry) });
		}) as unknown as typeof fetch;
		return { state, fetchImpl };
	}

	async function build(
		fetchImpl: typeof fetch,
		catalog: { minIntervalMs?: number; timeoutMs?: number; now?: () => number } = { minIntervalMs: 0 },
		credential: "user" | "guest" | "none" = "user",
	): Promise<{ service: ProviderAuthService; agentDir: string }> {
		globalThis.fetch = fetchImpl;
		const agentDir = await createAgentDir();
		if (credential === "user") await storeDazziPlanCredential(agentDir, "dz_test");
		if (credential === "guest") await storeDazziGuestCredential(agentDir, "dzg_test");
		const env: NodeJS.ProcessEnv = { AUTORAG_BASE_URL: "http://plan.test" };
		const service = createProviderAuthService({
			send: () => undefined,
			env,
			credentials: fakeCredentials(env),
			agentDir,
			fetch: fetchImpl,
			dazziCatalog: catalog,
		});
		services.push(service);
		return { service, agentDir };
	}

	const dazzi = async (service: ProviderAuthService) => (await service.list()).find((provider) => provider.id === "dazzi");

	it("shows a model the server added since the last sync, without signing in again", async () => {
		const plan = server(["vendor/main"]);
		const { service } = await build(plan.fetchImpl);
		await service.syncAutoragCatalog();
		expect((await dazzi(service))?.models.map((model) => model.id)).toEqual(["vendor/main"]);

		plan.state.ids = ["vendor/main", "qwen/qwen3.8-flash"];
		const listed = await dazzi(service);

		expect(listed?.models.map((model) => model.id)).toEqual(["vendor/main", "qwen/qwen3.8-flash"]);
	});

	it("lists a model the server added as available, not just present", async () => {
		const plan = server(["vendor/main"]);
		const { service } = await build(plan.fetchImpl);
		await service.syncAutoragCatalog();
		plan.state.ids = ["vendor/main", "qwen/qwen3.8-flash"];

		const added = (await dazzi(service))?.models.find((model) => model.id === "qwen/qwen3.8-flash");

		expect(added).toMatchObject({ available: true, baseUrl: "http://plan.test/v1", supportsImage: true });
	});

	it("drops a model the server no longer serves", async () => {
		const plan = server(["vendor/main", "vendor/old"]);
		const { service } = await build(plan.fetchImpl);
		await service.syncAutoragCatalog();
		plan.state.ids = ["vendor/main"];

		expect((await dazzi(service))?.models.map((model) => model.id)).toEqual(["vendor/main"]);
	});

	it("loads the catalog on the first list, with no earlier sync (a fresh start)", async () => {
		const plan = server(["vendor/main", "qwen/qwen3.8-flash"]);
		const { service } = await build(plan.fetchImpl);

		expect((await dazzi(service))?.models.map((model) => model.id)).toEqual(["vendor/main", "qwen/qwen3.8-flash"]);
	});

	it("asks the server once for listings inside the throttle window, again after it", async () => {
		const plan = server(["vendor/main"]);
		let clock = 1_000_000;
		const { service } = await build(plan.fetchImpl, { minIntervalMs: 30_000, now: () => clock });

		await dazzi(service);
		await dazzi(service);
		clock += 29_000;
		await dazzi(service);
		expect(plan.state.calls).toBe(1);

		plan.state.ids = ["vendor/main", "qwen/qwen3.8-flash"];
		clock += 2_000;
		expect((await dazzi(service))?.models.map((model) => model.id)).toEqual(["vendor/main", "qwen/qwen3.8-flash"]);
		expect(plan.state.calls).toBe(2);
	});

	it("shares one request between listings that overlap", async () => {
		const plan = server(["vendor/main"]);
		const { service } = await build(plan.fetchImpl);

		await Promise.all([service.list(), service.list(), service.list()]);

		expect(plan.state.calls).toBe(1);
	});

	it("a sign-in sync always asks, even inside the throttle window", async () => {
		const plan = server(["vendor/main"]);
		const { service } = await build(plan.fetchImpl, { minIntervalMs: 3_600_000, now: () => 5 });
		await dazzi(service);
		plan.state.ids = ["vendor/main", "qwen/qwen3.8-flash"];

		await service.syncAutoragCatalog();

		expect(plan.state.calls).toBe(2);
		expect((await dazzi(service))?.models.map((model) => model.id)).toEqual(["vendor/main", "qwen/qwen3.8-flash"]);
	});

	it("keeps the last catalog when the server is down, and still lists", async () => {
		const plan = server(["vendor/main", "vendor/cheap"]);
		const { service } = await build(plan.fetchImpl);
		await service.syncAutoragCatalog();

		plan.state.mode = "down";
		const listed = await dazzi(service);

		expect(listed?.models.map((model) => model.id)).toEqual(["vendor/main", "vendor/cheap"]);
		expect(listed?.authConfigured).toBe(true);
	});

	// On a busy machine the wait can run out before the request is even sent; Pi's runtime then never asks the
	// provider, and the list it had dropped while recomposing stayed empty.
	it("lists the last catalog when the wait runs out before the request starts", async () => {
		const plan = server(["vendor/main"]);
		const catalog: { minIntervalMs: number; timeoutMs?: number } = { minIntervalMs: 0 };
		const { service } = await build(plan.fetchImpl, catalog);
		await service.syncAutoragCatalog();

		catalog.timeoutMs = 0;
		plan.state.mode = "hang";
		const listed = await dazzi(service);

		expect(listed?.models.map((model) => model.id)).toEqual(["vendor/main"]);
	});

	it("gives up on a hung server after the timeout and lists the last catalog", async () => {
		const plan = server(["vendor/main"]);
		// The service reads these options on every call: the first sync keeps the default wait, so a busy
		// machine cannot time it out, and only the hung listing runs against the short limit.
		const catalog: { minIntervalMs: number; timeoutMs?: number } = { minIntervalMs: 0 };
		const { service } = await build(plan.fetchImpl, catalog);
		await service.syncAutoragCatalog();

		catalog.timeoutMs = 50;
		plan.state.mode = "hang";
		const started = Date.now();
		const listed = await dazzi(service);

		expect(Date.now() - started).toBeLessThan(2_000);
		expect(listed?.models.map((model) => model.id)).toEqual(["vendor/main"]);
	});

	it("never calls the server when signed out", async () => {
		const plan = server(["vendor/main"]);
		const { service } = await build(plan.fetchImpl, { minIntervalMs: 0 }, "none");

		const listed = await dazzi(service);

		expect(plan.state.calls).toBe(0);
		expect(listed?.models).toEqual([]);
	});

	it("leaves a guest key alone: a guest is not signed in", async () => {
		const plan = server(["vendor/main"]);
		const { service } = await build(plan.fetchImpl, { minIntervalMs: 0 }, "guest");

		await dazzi(service);

		expect(plan.state.calls).toBe(0);
	});
});

describe("createProviderAuthService", () => {
	it("lists runtime providers with auth kinds and OAuth subscription metadata", async () => {
		const { service } = await fixture(openAiFetch);

		const providers = await service.list();
		const openrouter = providers.find((provider) => provider.id === "openrouter");
		expect(openrouter?.kind).toBe("runtime");
		expect(openrouter?.authKinds).toContain("oauth");
		expect(openrouter?.authKinds).toContain("api_key");
		expect(typeof openrouter?.authConfigured).toBe("boolean");
		expect(providers.some((provider) => provider.subscription)).toBe(true);
	});

	it("rejects a local server that is not on this device", async () => {
		const { service } = await fixture(openAiFetch);

		const result = await service.discover({ kind: "local", label: "Remote", baseUrl: "https://api.example.com/v1" });

		expect(result.ok).toBe(false);
		expect(result.error).toBe(t("main.errors.provider.localOnly"));
	});

	it("discovers models from an OpenAI-compatible server", async () => {
		const { service } = await fixture(openAiFetch);

		const result = await service.discover({ kind: "local", label: "Local", baseUrl: "http://127.0.0.1:11434/v1" });

		expect(result).toMatchObject({ ok: true, protocol: "openai" });
		expect(result.models.map((model) => model.id)).toEqual(["llama3.1", "qwen3"]);
	});

	it("falls back to the Ollama tags endpoint", async () => {
		const { service } = await fixture(ollamaFetch);

		const result = await service.discover({ kind: "local", label: "Ollama", baseUrl: "http://127.0.0.1:11434" });

		expect(result).toMatchObject({ ok: true, protocol: "ollama" });
		expect(result.models.map((model) => model.id)).toEqual(["gemma3:latest"]);
	});

	it("persists a custom provider to models.json without the plaintext key", async () => {
		const { service, agentDir, env } = await fixture(openAiFetch);

		const providers = await service.upsert({
			kind: "custom",
			label: "My Gateway",
			baseUrl: "https://gw.example.com/v1",
			apiKey: "super-secret-key",
		});

		const custom = providers.find((provider) => provider.name === "My Gateway");
		expect(custom?.kind).toBe("custom");
		expect(custom?.apiKeyEnv).toBeTruthy();
		expect(custom?.models.map((model) => model.id)).toEqual(["llama3.1", "qwen3"]);

		const raw = JSON.parse(await readFile(join(agentDir, "models.json"), "utf8")) as {
			providers: Record<string, { apiKey?: string }>;
		};
		expect(JSON.stringify(raw)).not.toContain("super-secret-key");
		expect(raw.providers[custom?.id ?? ""]?.apiKey).toBe(`$${custom?.apiKeyEnv ?? ""}`);
		expect(env[custom?.apiKeyEnv ?? ""]).toBe("super-secret-key");
	});

	it("lists a keyless custom server as connected once its models are discovered", async () => {
		const { service } = await fixture(openAiFetch);

		const providers = await service.upsert({ kind: "local", label: "Local QA", baseUrl: "http://127.0.0.1:8765/v1" });
		const custom = providers.find((provider) => provider.name === "Local QA");

		expect(custom?.authConfigured).toBe(true);
		expect(custom?.models.every((model) => model.available)).toBe(true);
		expect(custom?.models.map((model) => model.id)).toEqual(["llama3.1", "qwen3"]);
	});

	it("removes a provider and its stored key", async () => {
		const { service, agentDir } = await fixture(openAiFetch);

		const providers = await service.upsert({ kind: "local", label: "Local", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "k" });
		const id = providers.find((provider) => provider.name === "Local")?.id ?? "";
		expect(id).not.toBe("");

		const after = await service.remove(id);

		expect(after.some((provider) => provider.id === id)).toBe(false);
		const raw = JSON.parse(await readFile(join(agentDir, "models.json"), "utf8")) as { providers: Record<string, unknown> };
		expect(raw.providers[id]).toBeUndefined();
	});

	it("rejects login for an unknown provider and responding to an unknown session", async () => {
		const { service } = await fixture(openAiFetch);

		await expect(service.start("not-a-provider", "api_key")).rejects.toThrow(/Unknown provider/);
		await expect(service.respond("missing-session", "x")).rejects.toThrow(t("main.errors.provider.loginNotWaiting"));
	});

	it("passes a local server only while it answers its model list", async () => {
		let up = true;
		const { service } = await fixture(((input: string | URL | Request) => (up ? openAiFetch(input) : Promise.reject(new Error("ECONNREFUSED")))) as unknown as typeof fetch);
		const providers = await service.upsert({ kind: "local", label: "Local", baseUrl: "http://127.0.0.1:11434/v1" });
		const id = providers.find((provider) => provider.name === "Local")?.id ?? "";

		expect(await service.test(id)).toEqual({ ok: true });
		up = false;
		expect(await service.test(id)).toEqual({ ok: false });
		expect(await service.test("not-a-provider")).toEqual({ ok: false });
	});

	it("fails a built-in provider with no credential without sending any request", async () => {
		const previous = process.env.OPENROUTER_API_KEY;
		const { service } = await fixture((async () => {
			throw new Error("no network expected");
		}) as unknown as typeof fetch);
		try {
			delete process.env.OPENROUTER_API_KEY;
			expect(await service.test("openrouter")).toEqual({ ok: false });
		} finally {
			if (previous !== undefined) process.env.OPENROUTER_API_KEY = previous;
		}
	});

	it("tries the cheapest paid models first and free or unpriced ones last", () => {
		const model = (id: string, input: number, output: number): { id: string; cost: { input: number; output: number } } => ({ id, cost: { input, output } });
		const ranked = rankConnectionProbeModels([
			model("free", 0, 0),
			model("pricey", 15, 75),
			model("nan", Number.NaN, 1),
			model("cheap", 0.05, 0.1),
			model("mid", 1, 3),
		]);

		expect(ranked.map((entry) => entry.id)).toEqual(["cheap", "mid", "pricey", "free", "nan"]);
	});
});
