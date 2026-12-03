import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { MinSyncClient } from "@autorag/librarian";
import { readRawConfigObject } from "@autorag/librarian/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAutoRagConfigService } from "../src/main/autorag-config-service";
import { configureEmbeddingDaemon, ensureEmbeddingForConfig, stopEmbeddingDaemon } from "../src/main/embedding-daemon";
import { createEmbeddingSettingsService } from "../src/main/embedding-settings-service";
import { migrateLegacyEmbedding } from "../src/main/embedding-migration";

/**
 * Live end to end, against the real EmbeddingGemma 2 server and the real MinSync binary. It is off unless asked for:
 *
 *   inl serve --model google/embeddinggemma-2 [--device cpu]        # or let the app's daemon start one
 *   AUTORAG_LIVE_EMBEDDING=1 AUTORAG_TEST_MINSYNC_BIN=/path/to/minsync npx vitest run test/embedding-dimension-live.test.ts
 *
 * `AUTORAG_LIVE_MINSYNC_DEVICE=cpu` pins MinSync's own model to the CPU, for a machine without a usable Metal compiler.
 *
 * The size of the vectors is never written in the test: it is whatever the server's `/health` says, and the
 * assertions compare the config, the index and a real query against that.
 */
const LIVE = process.env.AUTORAG_LIVE_EMBEDDING === "1" && (process.env.AUTORAG_TEST_MINSYNC_BIN ?? "") !== "";
const BINARY = process.env.AUTORAG_TEST_MINSYNC_BIN ?? "";
const MODEL = "google/embeddinggemma-2";

let root: string;
let configPath: string;
let workspace: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "autorag-dim-live-"));
	configPath = join(root, "config.json");
	workspace = join(root, "ws");
	mkdirSync(join(workspace, "files"), { recursive: true });
	writeFileSync(join(workspace, "files", "refund.md"), "Refunds are issued within 14 days of purchase when the item is unused.\n");
	writeFileSync(join(workspace, "files", "shipping.md"), "Orders ship from the Busan warehouse and arrive in two business days.\n");
});

afterEach(async () => {
	await stopEmbeddingDaemon();
	rmSync(root, { recursive: true, force: true });
});

/** What the running server says its vectors are. */
async function servedDimension(): Promise<number> {
	const serveRoot = join(homedir(), ".cache", "im-not-llm", "serve");
	for (const instance of readdirSync(serveRoot)) {
		try {
			const port = readFileSync(join(serveRoot, instance, "port"), "utf8").trim();
			const health = (await (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) })).json()) as { model_id?: string; kind?: string; dimension?: number };
			if (health.model_id === MODEL && health.kind === "dense" && typeof health.dimension === "number") return health.dimension;
		} catch {
			// a leftover instance directory: nothing answers there
		}
	}
	throw new Error("start `inl serve --model google/embeddinggemma-2` first");
}

function writeConfig(embedder: Record<string, unknown>): void {
	writeFileSync(configPath, `${JSON.stringify({ searchPaths: [root], workspacePath: root, memoryPath: join(root, "memory.json"), minSync: { embedder } }, null, 2)}\n`);
}

function embedderInConfig(): Record<string, unknown> {
	return (readRawConfigObject(configPath).minSync as { embedder: Record<string, unknown> }).embedder;
}

function client(embedder: Record<string, unknown>): MinSyncClient {
	const device = process.env.AUTORAG_LIVE_MINSYNC_DEVICE;
	if (device !== undefined && device !== "") {
		// The librarian's config rewrite keeps what it does not own, so a device written here survives it.
		execFileSync(BINARY, ["init"], { cwd: workspace, stdio: "ignore" });
		const file = join(workspace, ".minsync", "config.toml");
		writeFileSync(file, readFileSync(file, "utf8").replace("[embedder]\n", `[embedder]\ndevice = "${device}"\n`));
	}
	return new MinSyncClient({ binaryPath: BINARY, workspacePath: workspace, embedder: embedder as never, sparse: { id: "none" } });
}

describe.skipIf(!LIVE)("the vector size follows the model (live)", () => {
	it("corrects a size an older config left behind, from the running server, and then indexes and answers", async () => {
		const dimension = await servedDimension();
		// What the migration of the retired Qwen3 profile used to leave behind next to the new model's id.
		const migrated = migrateLegacyEmbedding({ minSync: { embedder: { profile: "qwen3-embedding-0.6b", dimension: 1024 } } });
		expect(migrated.raw).toEqual({ minSync: { embedder: { id: `native:${MODEL}` } } });
		writeConfig({ id: `native:${MODEL}`, dimension: dimension + 256 });

		configureEmbeddingDaemon({
			env: process.env,
			home: homedir(),
			adoptDimension: async (next) => {
				await createAutoRagConfigService({ env: { ...process.env, AUTORAG_CONFIG: configPath }, cwd: root }).patch([{ path: ["minSync", "embedder", "dimension"], value: next }]);
			},
		});
		await ensureEmbeddingForConfig(readRawConfigObject(configPath));

		expect(embedderInConfig()).toMatchObject({ id: `native:${MODEL}`, dimension });

		const minsync = client(embedderInConfig());
		const synced = await minsync.sync(true);
		expect(synced.ok, JSON.stringify(synced)).toBe(true);
		const hits = await minsync.query("How long do I have to return something?", 2, "vector");
		expect(hits[0]?.path).toContain("refund.md");
	}, 300_000);

	it("writes the size the real server reports when the on-device profile is applied", async () => {
		const dimension = await servedDimension();
		writeFileSync(configPath, `${JSON.stringify({ searchPaths: [root], workspacePath: root, memoryPath: join(root, "memory.json") }, null, 2)}\n`);
		const env = { ...process.env, AUTORAG_CONFIG: configPath };
		configureEmbeddingDaemon({ env, home: homedir() });
		const settings = createEmbeddingSettingsService({
			env,
			cwd: root,
			config: createAutoRagConfigService({ env, cwd: root }),
			dataSources: { list: async () => ({ sources: [], error: null }), setEnabled: async () => undefined, setDescription: async () => undefined, sync: async (id: string) => ({ id, ok: true }) } as never,
			credentials: { list: async () => [], set: async () => [], remove: async () => [], load: async () => [] } as never,
			modelReady: () => true,
			localSpec: async () => ({ eligible: true }),
			cloudEmbeddings: async () => false,
		});

		const result = await settings.apply({ profileId: "local" });

		expect(result, JSON.stringify(result)).toMatchObject({ ok: true, applied: true });
		expect(embedderInConfig()).toMatchObject({ id: `native:${MODEL}`, dimension });
		const minsync = client(embedderInConfig());
		expect((await minsync.sync(true)).ok).toBe(true);
		expect((await minsync.query("Where do orders ship from?", 2, "vector"))[0]?.path).toContain("shipping.md");
	}, 300_000);
});
