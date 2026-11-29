import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAutoRagConfigService } from "../src/main/autorag-config-service";
import { storeDazziPlanCredential } from "../src/main/dazzi-plan-credential";

/**
 * `models:catalog` lists the hosted plan's models next to every other provider's. Like the Settings
 * picker, it asks the server for the plan's list instead of trusting the snapshot from sign-in.
 */

const savedFetch = globalThis.fetch;
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
let root: string;
let agentDir: string;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "models-catalog-live-"));
	agentDir = join(root, "pi-agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	await writeFile(join(root, "config.json"), `${JSON.stringify({ searchPaths: [root], workspacePath: root, memoryPath: join(root, "memory.json") })}\n`);
});

afterEach(async () => {
	globalThis.fetch = savedFetch;
	if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
	await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

function planServer(ids: readonly string[]): { calls: () => number } {
	let calls = 0;
	globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
		if (!String(input).endsWith("/v1/models")) return new Response("not found", { status: 404 });
		calls += 1;
		return new Response(
			JSON.stringify({
				object: "list",
				data: ids.map((id) => ({
					id,
					name: id,
					context_window: 1_000_000,
					max_output_tokens: 32_000,
					input_modalities: ["text", "image"],
					reasoning: true,
					pricing: { input: 0.15, output: 0.47 },
				})),
			}),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	}) as typeof fetch;
	return { calls: () => calls };
}

function service() {
	return createAutoRagConfigService({
		env: { HOME: root, AUTORAG_CONFIG: join(root, "config.json"), AUTORAG_BASE_URL: "http://plan.test" },
		cwd: root,
	});
}

describe("models:catalog and the hosted plan", () => {
	it("lists the models the server serves now, not only the snapshot from sign-in", async () => {
		await storeDazziPlanCredential(agentDir, "dz_test");
		planServer(["vendor/main", "qwen/qwen3.8-flash"]);

		const catalog = await service().modelsCatalog();

		expect(catalog.error).toBeNull();
		const dazzi = catalog.providers.find((provider) => provider.id === "dazzi");
		expect(dazzi?.models.map((model) => model.id)).toEqual(["vendor/main", "qwen/qwen3.8-flash"]);
		expect(dazzi?.models.every((model) => model.available)).toBe(true);
	});

	it("makes no plan request when signed out", async () => {
		const plan = planServer(["vendor/main"]);

		const catalog = await service().modelsCatalog();

		expect(plan.calls()).toBe(0);
		expect(catalog.providers.find((provider) => provider.id === "dazzi")?.models ?? []).toEqual([]);
	});
});
