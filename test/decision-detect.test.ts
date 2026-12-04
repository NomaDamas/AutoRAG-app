import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectSystemOneModels, isDecisionModelCandidate, listOpenRouterDecisionModels } from "../src/main/decision-detect";
import { createProviderAuthService, type ProviderAuthService } from "../src/main/provider-auth-service";
import type { ProviderCredentialService } from "../src/main/provider-credentials";

const BASE = "https://ws-test.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1";
const SYSTEM_ONE_OK = { model: "x", answers: { q: { type: "noul", noul: 0.9 } } };

interface Call {
	readonly url: string;
	readonly authorization: string;
	readonly body: Record<string, unknown>;
}

function systemOneFetch(answering: readonly string[], calls: Call[] = []): typeof fetch {
	return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = String(input);
		if (!url.endsWith("/systemone")) return new Response("{}", { status: 404 });
		const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
		calls.push({ url, authorization: new Headers(init?.headers).get("authorization") ?? "", body });
		return answering.includes(String(body.model))
			? new Response(JSON.stringify(SYSTEM_ONE_OK), { status: 200, headers: { "content-type": "application/json" } })
			: new Response(JSON.stringify({ error: { message: "url error" } }), { status: 400 });
	}) as typeof fetch;
}

describe("decision model candidates", () => {
	it("matches ids that look like decision models and nothing else", () => {
		for (const id of ["decision-model", "decision-model-preview", "dec-1", "typesafe/jev-1.13", "acme-systemone"]) {
			expect(isDecisionModelCandidate(id), id).toBe(true);
		}
		for (const id of ["qwen4-max", "gpt-5.5", "text-embedding-v4", "december-llm"]) {
			expect(isDecisionModelCandidate(id), id).toBe(false);
		}
	});
});

describe("detectSystemOneModels", () => {
	it("keeps only the models that answer a typed question on /systemone, asking with the server's key", async () => {
		const calls: Call[] = [];
		const found = await detectSystemOneModels({
			baseUrl: BASE,
			apiKey: "server-key",
			modelIds: ["qwen4-max", "decision-model", "decision-model-preview"],
			fetchImpl: systemOneFetch(["decision-model"], calls),
		});
		expect(found).toEqual(["decision-model"]);
		expect(calls.map((call) => call.body.model)).toEqual(["decision-model", "decision-model-preview"]);
		expect(calls[0]?.url).toBe(`${BASE}/systemone`);
		expect(calls[0]?.authorization).toBe("Bearer server-key");
		expect(calls[0]?.body.questions).toMatchObject({ q: { type: "noul" } });
	});

	it("does not trust a 200 that is not a System One answer, and survives network errors", async () => {
		const notSystemOne = (async () => new Response(JSON.stringify({ choices: [] }), { status: 200 })) as unknown as typeof fetch;
		const broken = (async () => {
			throw new Error("socket hang up");
		}) as unknown as typeof fetch;
		expect(await detectSystemOneModels({ baseUrl: BASE, modelIds: ["decision-model"], fetchImpl: notSystemOne })).toEqual([]);
		expect(await detectSystemOneModels({ baseUrl: BASE, modelIds: ["decision-model"], fetchImpl: broken })).toEqual([]);
	});

	it("asks every model of a small server, but only the decision-looking ones of a big one", async () => {
		const small = ["alpha", "beta", "gamma"];
		const smallCalls: Call[] = [];
		expect(await detectSystemOneModels({ baseUrl: BASE, modelIds: small, fetchImpl: systemOneFetch(["beta"], smallCalls) })).toEqual(["beta"]);
		expect(smallCalls).toHaveLength(3);

		const big = Array.from({ length: 30 }, (_, index) => `model-${index}`);
		const bigCalls: Call[] = [];
		expect(await detectSystemOneModels({ baseUrl: BASE, modelIds: big, fetchImpl: systemOneFetch(["model-3"], bigCalls) })).toEqual([]);
		expect(bigCalls).toHaveLength(0);
	});
});

describe("provider service decision detection", () => {
	const directories: string[] = [];
	const services: ProviderAuthService[] = [];

	afterEach(async () => {
		await Promise.all(services.splice(0).map((service) => service.dispose()));
		await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 3 })));
	});

	function credentials(env: NodeJS.ProcessEnv): ProviderCredentialService {
		const entries = new Map<string, string>();
		return {
			list: async (names) => [...(names ?? entries.keys())].map((envName) => ({ envName, stored: entries.has(envName), source: entries.has(envName) ? "stored" : "none" })),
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

	it("detects on a saved server, shows the result on its summary, and forgets it when the server is removed", async () => {
		const agentDir = await mkdtemp(join(tmpdir(), "autorag-decision-detect-"));
		directories.push(agentDir);
		const env: NodeJS.ProcessEnv = {};
		const calls: Call[] = [];
		const answering = systemOneFetch(["decision-model"], calls);
		const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			if (String(input).endsWith("/models")) {
				return new Response(JSON.stringify({ data: [{ id: "qwen4-max" }, { id: "decision-model" }] }), { status: 200 });
			}
			return answering(input, init);
		}) as typeof fetch;
		const service = createProviderAuthService({ send: () => undefined, env, credentials: credentials(env), agentDir, fetch: fetchImpl });
		services.push(service);

		await service.upsert({ kind: "custom", label: "Alibaba", baseUrl: BASE, apiKey: "saved-key" });
		const id = (await service.list()).find((provider) => provider.name === "Alibaba")?.id ?? "";
		expect((await service.list()).find((provider) => provider.id === id)?.decisionModels ?? []).toEqual([]);

		expect(await service.detectDecision(id)).toEqual({ ok: true, models: ["decision-model"], checked: 1 });
		expect(calls[0]?.authorization).toBe("Bearer saved-key");
		expect((await service.list()).find((provider) => provider.id === id)?.decisionModels).toEqual(["decision-model"]);

		await service.remove(id);
		expect(await readFile(join(agentDir, "decision-models.json"), "utf8")).not.toContain(id);
	});

	it("lists OpenRouter's decision models from its own capability filter and shows pi's built-in ones before any detection", async () => {
		const agentDir = await mkdtemp(join(tmpdir(), "autorag-decision-openrouter-"));
		directories.push(agentDir);
		const env: NodeJS.ProcessEnv = {};
		const urls: string[] = [];
		const fetchImpl = (async (input: string | URL | Request): Promise<Response> => {
			urls.push(String(input));
			if (String(input) !== "https://openrouter.ai/api/v1/models?output_modalities=decisions") return new Response("{}", { status: 404 });
			return new Response(
				JSON.stringify({
					data: [
						{ id: "typesafe/jev-1.13", architecture: { output_modalities: ["decisions"] } },
						{ id: "liquid/d1.3-ultra", architecture: { output_modalities: ["decisions"] } },
						{ id: "some/chat-model", architecture: { output_modalities: ["text"] } },
					],
				}),
				{ status: 200 },
			);
		}) as typeof fetch;
		const service = createProviderAuthService({ send: () => undefined, env, credentials: credentials(env), agentDir, fetch: fetchImpl });
		services.push(service);

		const before = (await service.list()).find((provider) => provider.id === "openrouter");
		expect(before?.decisionDetectable).toBe(true);
		expect(before?.decisionModels?.length ?? 0).toBeGreaterThan(30);
		expect(before?.decisionModels).toContain("typesafe/jev-1.13");
		expect(before?.decisionModels).not.toContain("liquid/d1.3-ultra");

		expect(await service.detectDecision("openrouter")).toEqual({ ok: true, models: ["typesafe/jev-1.13", "liquid/d1.3-ultra"], checked: 2 });
		expect(urls).toEqual(["https://openrouter.ai/api/v1/models?output_modalities=decisions"]);
		const after = (await service.list()).find((provider) => provider.id === "openrouter");
		expect(after?.decisionModels).toContain("liquid/d1.3-ultra");
		expect(after?.decisionModels).toContain("typesafe/jev-1.13");
		expect(new Set(after?.decisionModels).size).toBe(after?.decisionModels?.length);

		expect((await service.list()).find((provider) => provider.id === "anthropic")?.decisionDetectable).toBeUndefined();
		expect(await service.detectDecision("anthropic")).toEqual({ ok: false, models: [], checked: 0 });
	});
});

describe("listOpenRouterDecisionModels", () => {
	it("sends the capability filter with the key and keeps only entries that output decisions", async () => {
		let seen: { url: string; authorization: string } | undefined;
		const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			seen = { url: String(input), authorization: new Headers(init?.headers).get("authorization") ?? "" };
			return new Response(JSON.stringify({ data: [{ id: "a/decider", architecture: { output_modalities: ["decisions"] } }, { id: "b/chat", architecture: { output_modalities: ["text"] } }, { id: "c/unknown" }] }), { status: 200 });
		}) as typeof fetch;
		expect(await listOpenRouterDecisionModels({ baseUrl: "https://openrouter.ai/api/v1/", apiKey: "or-key", fetchImpl })).toEqual(["a/decider"]);
		expect(seen).toEqual({ url: "https://openrouter.ai/api/v1/models?output_modalities=decisions", authorization: "Bearer or-key" });
	});

	it("returns nothing on a failed or malformed answer instead of throwing", async () => {
		const failed = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
		const broken = (async () => {
			throw new Error("offline");
		}) as unknown as typeof fetch;
		expect(await listOpenRouterDecisionModels({ baseUrl: "https://openrouter.ai/api/v1", fetchImpl: failed })).toEqual([]);
		expect(await listOpenRouterDecisionModels({ baseUrl: "https://openrouter.ai/api/v1", fetchImpl: broken })).toEqual([]);
	});
});
