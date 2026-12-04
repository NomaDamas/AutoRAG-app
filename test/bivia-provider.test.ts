import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutoRagConfigService } from "../src/main/autorag-config-service";
import {
	BIVIA_API_KEY_ENV,
	BIVIA_BASE_URL,
	BIVIA_DEFAULT_MODEL,
	BIVIA_PROVIDER_ID,
} from "../src/main/decision-providers";
import { resolveDecisionBackendsForConfig } from "../src/main/decision-model";
import { createProviderAuthService, type ProviderAuthService } from "../src/main/provider-auth-service";
import type { ProviderCredentialService } from "../src/main/provider-credentials";
import type { ProviderLoginEvent } from "../src/shared/settings-contract";

const NO_CREDENTIALS: ProviderCredentialService = {
	list: async () => [],
	set: async () => [],
	remove: async () => [],
	load: async () => [],
};

const savedFetch = globalThis.fetch;
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
const savedBiviaKey = process.env.BIVIA_API_KEY;
const savedA8Key = process.env.A8_API_KEY;

let root: string;
let agentDir: string;
let authService: ProviderAuthService | undefined;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "dazzi-bivia-provider-"));
	agentDir = join(root, "pi-agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	delete process.env.BIVIA_API_KEY;
	delete process.env.A8_API_KEY;
	await writeFile(
		join(root, "config.json"),
		`${JSON.stringify({ searchPaths: [root], workspacePath: root, memoryPath: join(root, "memory.json") })}\n`,
	);
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await authService?.dispose();
	authService = undefined;
	globalThis.fetch = savedFetch;
	if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
	if (savedBiviaKey === undefined) delete process.env.BIVIA_API_KEY;
	else process.env.BIVIA_API_KEY = savedBiviaKey;
	if (savedA8Key === undefined) delete process.env.A8_API_KEY;
	else process.env.A8_API_KEY = savedA8Key;
	await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

describe("Bivia decision model provider in Dazzi app", () => {
	it("exposes Bivia in providersList and recognizes BIVIA_API_KEY and A8_API_KEY", async () => {
		const env: NodeJS.ProcessEnv = { HOME: root, PI_CODING_AGENT_DIR: agentDir };
		authService = createProviderAuthService({
			send: () => undefined,
			env,
			credentials: NO_CREDENTIALS,
			agentDir,
		});

		const initial = (await authService.list()).find((p) => p.id === BIVIA_PROVIDER_ID);
		expect(initial).toBeDefined();
		expect(initial?.name).toBe("Bivia");
		expect(initial?.kind).toBe("runtime");
		expect(initial?.authKinds).toEqual(["api_key"]);
		expect(initial?.baseUrl).toBe(BIVIA_BASE_URL);
		expect(initial?.apiKeyEnv).toBe(BIVIA_API_KEY_ENV);
		expect(initial?.authConfigured).toBe(false);

		await authService.dispose();
		process.env.A8_API_KEY = "a8-env-key";
		authService = createProviderAuthService({
			send: () => undefined,
			env: process.env,
			credentials: NO_CREDENTIALS,
			agentDir,
		});
		const viaA8 = (await authService.list()).find((p) => p.id === BIVIA_PROVIDER_ID);
		expect(viaA8?.authConfigured).toBe(true);
		expect(viaA8?.authSource).toBe("environment");

		await authService.dispose();
		delete process.env.A8_API_KEY;
		process.env.BIVIA_API_KEY = "bivia-env-key";
		authService = createProviderAuthService({
			send: () => undefined,
			env: process.env,
			credentials: NO_CREDENTIALS,
			agentDir,
		});
		const viaBivia = (await authService.list()).find((p) => p.id === BIVIA_PROVIDER_ID);
		expect(viaBivia?.authConfigured).toBe(true);
		expect(viaBivia?.authSource).toBe("environment");
	});

	it("supports interactive API-key login, env bridging, test, warmEnv, and logout", async () => {
		const env: NodeJS.ProcessEnv = { HOME: root, PI_CODING_AGENT_DIR: agentDir };
		const events: ProviderLoginEvent[] = [];
		let promptResolve: (() => void) | undefined;
		let doneResolve: (() => void) | undefined;
		const promptReady = new Promise<void>((resolve) => {
			promptResolve = resolve;
		});
		const doneReady = new Promise<void>((resolve) => {
			doneResolve = resolve;
		});

		authService = createProviderAuthService({
			send: (event) => {
				events.push(event);
				if (event.type === "prompt") promptResolve?.();
				if (event.type === "done" || event.type === "error") doneResolve?.();
			},
			env,
			credentials: NO_CREDENTIALS,
			agentDir,
		});

		const { sessionId } = await authService.start(BIVIA_PROVIDER_ID, "api_key");
		await promptReady;
		await authService.respond(sessionId, "bivia-stored-secret");
		await doneReady;

		expect(events.some((e) => e.type === "done" && e.sessionId === sessionId)).toBe(true);
		expect(env[BIVIA_API_KEY_ENV]).toBe("bivia-stored-secret");

		const connected = (await authService.list()).find((p) => p.id === BIVIA_PROVIDER_ID);
		expect(connected?.authConfigured).toBe(true);
		expect(connected?.authSource).toBe("stored");
		expect(await authService.test(BIVIA_PROVIDER_ID)).toEqual({ ok: true });

		await authService.dispose();
		expect(env[BIVIA_API_KEY_ENV]).toBeUndefined();

		authService = createProviderAuthService({
			send: () => undefined,
			env: process.env,
			credentials: NO_CREDENTIALS,
			agentDir,
		});
		await authService.warmEnv();
		expect(process.env[BIVIA_API_KEY_ENV]).toBe("bivia-stored-secret");

		await authService.logout(BIVIA_PROVIDER_ID);
		expect(process.env[BIVIA_API_KEY_ENV]).toBeUndefined();
		const disconnected = (await authService.list()).find((p) => p.id === BIVIA_PROVIDER_ID);
		expect(disconnected?.authConfigured).toBe(false);
		expect(await authService.test(BIVIA_PROVIDER_ID)).toEqual({ ok: false });
	});

	it("includes Bivia in modelsCatalog with BIVIA_API_KEY", async () => {
		process.env.BIVIA_API_KEY = "bivia-catalog-key";
		const configService = createAutoRagConfigService({
			env: { HOME: root, AUTORAG_CONFIG: join(root, "config.json"), BIVIA_API_KEY: "bivia-catalog-key" },
			cwd: root,
		});
		const catalog = await configService.modelsCatalog();
		expect(catalog.error).toBeNull();
		const bivia = catalog.providers.find((provider) => provider.id === BIVIA_PROVIDER_ID);
		expect(bivia).toBeDefined();
		expect(bivia?.name).toBe("Bivia");
		expect(bivia?.apiKeyEnv).toBe(BIVIA_API_KEY_ENV);
		expect(bivia?.authConfigured).toBe(true);
	});

	it("resolves and calls Bivia as a decision backend (explicit and env auto-detected)", async () => {
		let capturedUrl = "";
		let capturedAuth = "";
		let capturedBody: Record<string, unknown> | undefined;
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			capturedUrl = String(input);
			const headers = new Headers(init?.headers);
			capturedAuth = headers.get("authorization") ?? "";
			capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			return new Response(
				JSON.stringify({
					model: BIVIA_DEFAULT_MODEL,
					answers: {
						relevant: { type: "noul", noul: 0.91 },
					},
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const env: NodeJS.ProcessEnv = {
			HOME: root,
			PI_CODING_AGENT_DIR: agentDir,
			BIVIA_API_KEY: "bivia-judge-key",
		};
		const config = {
			searchPaths: [root],
			workspacePath: root,
			memoryPath: join(root, "memory.json"),
			jev: { backend: BIVIA_PROVIDER_ID, model: BIVIA_DEFAULT_MODEL, fallback: false },
		};

		const explicit = await resolveDecisionBackendsForConfig(config as never, env, root);
		expect(explicit.primary?.name).toBe(BIVIA_PROVIDER_ID);

		const response = await explicit.primary!.judge({
			state: "Quarterly revenue report",
			questions: [{ id: "relevant", type: "noul", question: "Is this about revenue?" }],
		});
		expect(capturedUrl).toBe(`${BIVIA_BASE_URL}/systemone`);
		expect(capturedAuth).toBe("Bearer bivia-judge-key");
		expect(capturedBody?.model).toBe(BIVIA_DEFAULT_MODEL);
		expect(response.answers[0]?.answer).toBeCloseTo(0.91, 2);

		for (const key of [
			"OPENROUTER_API_KEY",
			"OPENAI_API_KEY",
			"TYPESAFE_API_KEY",
			"AI_GATEWAY_API_KEY",
			"CLOUDFLARE_API_KEY",
			"CLOUDFLARE_API_TOKEN",
			"OPENCODE_API_KEY",
			"BIVIA_API_KEY",
		]) {
			vi.stubEnv(key, "");
		}
		vi.stubEnv("A8_API_KEY", "a8-auto-key");
		const autoDetected = await resolveDecisionBackendsForConfig(
			{
				searchPaths: [root],
				workspacePath: root,
				memoryPath: join(root, "memory.json"),
				jev: { fallback: false },
			} as never,
			{ HOME: root, PI_CODING_AGENT_DIR: agentDir, A8_API_KEY: "a8-auto-key" },
			root,
		);
		expect(autoDetected.primary?.name).toBe(BIVIA_PROVIDER_ID);
	});

	it("calls Alibaba's decision-model on the workspace gateway named by ALIBABA_BASE_URL", async () => {
		const workspaceUrl = "https://ws-test.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1";
		let capturedUrl = "";
		let capturedAuth = "";
		let capturedModel: unknown;
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			capturedUrl = String(input);
			capturedAuth = new Headers(init?.headers).get("authorization") ?? "";
			capturedModel = (JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>).model;
			return new Response(
				JSON.stringify({ model: "decision-model", answers: { relevant: { type: "noul", noul: 0.96 } } }),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const resolved = await resolveDecisionBackendsForConfig(
			{
				searchPaths: [root],
				workspacePath: root,
				memoryPath: join(root, "memory.json"),
				jev: { backend: "alibaba-decision", fallback: false },
			} as never,
			{ HOME: root, PI_CODING_AGENT_DIR: agentDir, ALIBABA_API_KEY: "ali-key", ALIBABA_BASE_URL: workspaceUrl },
			root,
		);
		expect(resolved.primary?.name).toBe("alibaba-decision");
		const response = await resolved.primary!.judge({
			state: "I want my money back.",
			questions: [{ id: "relevant", type: "noul", question: "Is the user asking for a refund?" }],
		});
		expect(capturedUrl).toBe(`${workspaceUrl}/systemone`);
		expect(capturedAuth).toBe("Bearer ali-key");
		expect(capturedModel).toBe("decision-model");
		expect(response.answers[0]?.answer).toBeCloseTo(0.96, 2);
	});


	it("asks decision-model on a connected custom server named as the backend, with that server's endpoint and key", async () => {
		const serverUrl = "https://ws-gw.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1";
		await mkdir(agentDir, { recursive: true });
		await writeFile(
			join(agentDir, "models.json"),
			JSON.stringify({
				providers: {
					"custom-alibaba": { name: "Alibaba", baseUrl: serverUrl, api: "openai-completions", apiKey: "$QA_CUSTOM_ALIBABA_KEY", models: [{ id: "qwen4-max" }, { id: "decision-model" }] },
				},
			}),
		);
		vi.stubEnv("QA_CUSTOM_ALIBABA_KEY", "server-key");
		vi.stubEnv("ALIBABA_API_KEY", "");
		vi.stubEnv("DASHSCOPE_API_KEY", "");
		vi.stubEnv("ALIBABA_BASE_URL", "");
		let capturedUrl = "";
		let capturedAuth = "";
		let capturedModel: unknown;
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			capturedUrl = String(input);
			capturedAuth = new Headers(init?.headers).get("authorization") ?? "";
			capturedModel = (JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>).model;
			return new Response(JSON.stringify({ model: "decision-model", answers: { relevant: { type: "noul", noul: 0.9 } } }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}) as typeof fetch;

		const resolved = await resolveDecisionBackendsForConfig(
			{
				searchPaths: [root],
				workspacePath: root,
				memoryPath: join(root, "memory.json"),
				jev: { backend: "custom-alibaba", model: "decision-model", fallback: false },
			} as never,
			{ HOME: root, PI_CODING_AGENT_DIR: agentDir, QA_CUSTOM_ALIBABA_KEY: "server-key" },
			root,
		);
		expect(resolved.primary?.name).toBe("custom-alibaba");
		expect(resolved.appOwned).toBe(true);
		const response = await resolved.primary!.judge({
			state: "I want my money back.",
			questions: [{ id: "relevant", type: "noul", question: "Is the user asking for a refund?" }],
		});
		expect(capturedUrl).toBe(`${serverUrl}/systemone`);
		expect(capturedAuth).toBe("Bearer server-key");
		expect(capturedModel).toBe("decision-model");
		expect(response.answers[0]?.answer).toBeCloseTo(0.9, 2);
	});
});
