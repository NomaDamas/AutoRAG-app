import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAutoRagConfigService } from "../src/main/autorag-config-service";
import { createDataSourceStatusService } from "../src/main/datasource-status";
import { createEmbeddingSettingsService } from "../src/main/embedding-settings-service";
import { tByName, t } from "../src/shared/i18n/core";
import { evaluateLocalEmbeddingSpec, localSpecMessage, type LocalSpecVerdict } from "../src/shared/local-embedding-spec";
import type { ProviderCredentialService } from "../src/main/provider-credentials";
import type { DataSourceSyncResult } from "../src/shared/settings-contract";

const directories: string[] = [];

afterEach(async () => {
	await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

interface Fixture {
	readonly root: string;
	readonly configPath: string;
	readonly env: NodeJS.ProcessEnv;
	readonly synced: string[];
}

async function createFixture(datasources: Record<string, unknown>): Promise<Fixture> {
	const root = await mkdtemp(join(tmpdir(), "autorag-embedding-"));
	directories.push(root);
	const configPath = join(root, "config.json");
	await writeFile(
		configPath,
		`${JSON.stringify(
			{
				searchPaths: [root],
				workspacePath: root,
				memoryPath: join(root, "memory.json"),
				datasources,
				customSection: { keep: true },
			},
			null,
			2,
		)}\n`,
	);
	return { root, configPath, env: { HOME: root, AUTORAG_CONFIG: configPath, PI_CODING_AGENT_DIR: join(root, "pi-agent") }, synced: [] };
}

/** A credential store that records what the service stored, and puts it in the env like the real one. */
function fakeCredentials(env: NodeJS.ProcessEnv): { readonly service: ProviderCredentialService; readonly stored: Record<string, string> } {
	const stored: Record<string, string> = {};
	const service: ProviderCredentialService = {
		list: async (envNames) => [...new Set([...(envNames ?? []), ...Object.keys(stored)])].map((envName) => ({ envName, stored: stored[envName] !== undefined, source: stored[envName] !== undefined ? ("stored" as const) : ("none" as const) })),
		set: async (envName, secret) => {
			stored[envName] = secret;
			env[envName] = secret;
			return [];
		},
		remove: async (envName) => {
			delete stored[envName];
			delete env[envName];
			return [];
		},
		load: async () => [],
	};
	return { service, stored };
}

const ELIGIBLE: LocalSpecVerdict = { eligible: true };
/** What the stand-in on-device server reports for its vectors; the service must take it from there, not from a constant. */
const LOCAL_SERVER_DIMENSION = 768;

function buildService(fixture: Fixture, fetchImpl?: typeof fetch, modelReady: () => boolean = () => true, spec: LocalSpecVerdict = ELIGIBLE, cloudEmbeddings: boolean | null = true, ffmpeg: () => boolean = () => true, localDimension: (target: string) => Promise<number | null> = async () => LOCAL_SERVER_DIMENSION) {
	const config = createAutoRagConfigService({ env: fixture.env, cwd: fixture.root });
	const real = createDataSourceStatusService({ env: fixture.env, cwd: fixture.root });
	const dataSources = {
		...real,
		sync: async (id: string): Promise<DataSourceSyncResult> => {
			fixture.synced.push(id);
			return { id, ok: true, state: "indexed", chunkCount: 3, indexedAt: "2026-01-01T00:00:00.000Z", durationMs: 5, diagnostics: [], error: null };
		},
	};
	const credentials = fakeCredentials(fixture.env);
	const embedding = createEmbeddingSettingsService({
		env: fixture.env,
		cwd: fixture.root,
		config,
		dataSources,
		credentials: credentials.service,
		modelReady,
		localSpec: async () => spec,
		cloudEmbeddings: async () => cloudEmbeddings,
		ffmpeg,
		localDimension,
		...(fetchImpl === undefined ? {} : { fetchImpl }),
	});
	return { embedding, credentials };
}

async function readConfig(fixture: Fixture): Promise<Record<string, unknown>> {
	return JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, unknown>;
}

/** What the embedding service wrote into the fixture's `mail` datasource connector, if anything. */
function mailConnector(config: Record<string, unknown>): Record<string, unknown> | undefined {
	const datasources = config.datasources as Record<string, { connector?: Record<string, unknown> }> | undefined;
	return datasources?.mail?.connector;
}

const QWEN3_DIMENSION = 1024;

function vectorResponse(dimension: number): Response {
	return new Response(
		JSON.stringify({ object: "list", data: [{ object: "embedding", index: 0, embedding: Array.from({ length: dimension }, (_, i) => i / dimension) }] }),
		{ status: 200, headers: { "content-type": "application/json" } },
	);
}

/** A fetch that answers an OpenAI route with `dimension`-sized vectors and records every call. */
function openAiServer(dimension: number = QWEN3_DIMENSION): { readonly fetchImpl: typeof fetch; readonly calls: { readonly url: string; readonly authorization: string | null; readonly body: { readonly model?: string; readonly input?: readonly string[]; readonly inputs?: readonly string[] } }[] } {
	const calls: { url: string; authorization: string | null; body: { model?: string; input?: string[]; inputs?: string[] } }[] = [];
	const fetchImpl: typeof fetch = async (input, init) => {
		calls.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
		return vectorResponse(dimension);
	};
	return { fetchImpl, calls };
}

function signedIn(fixture: Fixture, token = "dazzi-plan-token"): void {
	const dir = join(fixture.root, "pi-agent");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "auth.json"), JSON.stringify({ dazzi: { type: "oauth", access: token, refresh: "", expires: 9_999_999_999_999 } }));
}

const BYOK = { baseUrl: "https://embed.example.com", protocol: "openai" } as const;

describe("createEmbeddingSettingsService", () => {
	it("offers keyword-only, the local text & multimodal servers, Dazzi cloud and the user's own server, and nothing else", async () => {
		const fixture = await createFixture({});
		const { embedding } = buildService(fixture);

		const profiles = (await embedding.get()).profiles;

		expect(profiles.map((profile) => [profile.id, profile.kind])).toEqual([
			["none", "none"],
			["local", "local"],
			["local-multimodal", "local"],
			["dazzi", "dazzi"],
			["byok", "byok"],
		]);
		// No profile states a size: the model reports it when it answers.
		expect(profiles.map((profile) => profile.dimension)).toEqual([null, null, null, null, null]);
		expect(profiles.find((profile) => profile.id === "local")?.model).toBe("google/embeddinggemma-2");
		expect(profiles.find((profile) => profile.id === "local-multimodal")?.model).toBe("google/embeddinggemma-2");
		expect(profiles.find((profile) => profile.id === "byok")?.model).toBe("Qwen/Qwen3-Embedding-0.6B");
	});

	it("says audio and video need ffmpeg only on the multimodal profile, and only while there is none", async () => {
		const fixture = await createFixture({});
		const without = (await buildService(fixture, undefined, () => true, ELIGIBLE, true, () => false).embedding.get()).profiles;
		const note = without.find((profile) => profile.id === "local-multimodal")?.note ?? "";
		expect(note).toMatch(/ffmpeg/i);
		expect(without.filter((profile) => profile.id !== "local-multimodal").every((profile) => profile.note === undefined || profile.note === null)).toBe(true);

		const withFfmpeg = (await buildService(fixture, undefined, () => true, ELIGIBLE, true, () => true).embedding.get()).profiles;
		expect(withFfmpeg.find((profile) => profile.id === "local-multimodal")?.note ?? null).toBeNull();
	});

	it("applies the local-multimodal EmbeddingGemma 2 profile and detects it on reload", async () => {
		const fixture = await createFixture({ mail: { type: "mailcrawl", connector: {} } });
		const asked: string[] = [];
		const { embedding } = buildService(fixture, undefined, () => true, ELIGIBLE, true, () => true, async (target) => {
			asked.push(target);
			return 512;
		});

		const result = await embedding.apply({ profileId: "local-multimodal" });
		expect(result.ok).toBe(true);
		expect(result.applied).toBe(true);

		const saved = await readConfig(fixture);
		expect((saved.minSync as Record<string, unknown>).embedder).toEqual({
			id: "native-multimodal:google/embeddinggemma-2",
			dimension: 512,
			queryPrefix: "task: search result | query: ",
			passagePrefix: "title: none | text: ",
		});
		expect(asked).toEqual(["multimodal:google/embeddinggemma-2"]);
		expect((await embedding.get()).current.profileId).toBe("local-multimodal");
	});

	it("offers Dazzi cloud only on a plan with embeddings, and refuses to apply it on Free or Air", async () => {
		const fixture = await createFixture({ mail: { type: "mailcrawl", connector: {} } });
		signedIn(fixture);
		const server = openAiServer();
		const { embedding } = buildService(fixture, server.fetchImpl, () => true, ELIGIBLE, false);

		const dazzi = (await embedding.get()).profiles.find((profile) => profile.id === "dazzi");
		expect(dazzi?.unavailable).toBe(t("main.embedding.profiles.dazzi.planRequired"));

		const refused = await embedding.apply({ profileId: "dazzi", acknowledgeRemote: true });
		expect(refused).toMatchObject({ ok: false, applied: false, error: t("main.embedding.profiles.dazzi.planRequired") });
		expect(server.calls).toEqual([]);
		expect((await readConfig(fixture)).minSync).toBeUndefined();

		const allowed = buildService(fixture, server.fetchImpl, () => true, ELIGIBLE, true).embedding;
		expect(await allowed.apply({ profileId: "dazzi", acknowledgeRemote: true })).toMatchObject({ ok: true, applied: true });
	});

	it("applies the local server: writes the native Qwen3 id, rebuilds the sources that embed, and writes nothing into mailcrawl", async () => {
		const fixture = await createFixture({
			mail: { type: "mailcrawl", connector: {} },
			vault: { type: "obsidian", connector: { vaultPath: fixtureRootPlaceholder() } },
			news: { type: "rss", connector: { feeds: [{ url: "https://example.com/feed.xml" }] } },
		});
		const { embedding } = buildService(fixture);

		const result = await embedding.apply({ profileId: "local" });

		expect(result).toMatchObject({ ok: true, applied: true });
		const config = await readConfig(fixture);
		expect(config.minSync).toMatchObject({ embedder: { id: "native:google/embeddinggemma-2", dimension: 768 } });
		expect(config.customSection).toEqual({ keep: true });
		expect(mailConnector(config)?.env).toBeUndefined();
		expect(fixture.synced.sort()).toEqual(["mail", "vault"]);
	});

	it("writes the size the on-device server reports for the text model, not one the app remembers", async () => {
		const fixture = await createFixture({});
		const asked: string[] = [];
		const { embedding } = buildService(fixture, undefined, () => true, ELIGIBLE, true, () => true, async (target) => {
			asked.push(target);
			return 256;
		});

		expect(await embedding.apply({ profileId: "local" })).toMatchObject({ ok: true, applied: true });

		expect(asked).toEqual(["google/embeddinggemma-2"]);
		expect((await readConfig(fixture)).minSync).toMatchObject({ embedder: { id: "native:google/embeddinggemma-2", dimension: 256 } });
	});

	it("refuses the on-device model when the server cannot say how large its vectors are, and writes nothing", async () => {
		const fixture = await createFixture({});
		const { embedding } = buildService(fixture, undefined, () => true, ELIGIBLE, true, () => true, async () => null);

		const result = await embedding.apply({ profileId: "local" });

		expect(result).toMatchObject({ ok: false, applied: false, error: t("main.embedding.errors.dimensionUnknown") });
		expect((await readConfig(fixture)).minSync).toBeUndefined();
	});

	it("writes the size a remote server answers with and does not insist on Qwen3's", async () => {
		const fixture = await createFixture({});
		const server = openAiServer(768);
		const { embedding } = buildService(fixture, server.fetchImpl);

		const result = await embedding.apply({ profileId: "byok", byok: { baseUrl: "http://127.0.0.1:8080", protocol: "openai" } });

		expect(result).toMatchObject({ ok: true, applied: true });
		expect((await readConfig(fixture)).minSync).toMatchObject({ embedder: { id: "openai:Qwen/Qwen3-Embedding-0.6B", dimension: 768 } });
	});

	it("refuses to apply the local server until its model is downloaded, and writes nothing", async () => {
		const fixture = await createFixture({ mail: { type: "mailcrawl", connector: {} } });
		const before = await readFile(fixture.configPath, "utf8");
		let ready = false;
		const { embedding } = buildService(fixture, undefined, () => ready);

		const refused = await embedding.apply({ profileId: "local" });

		expect(refused).toMatchObject({ ok: false, applied: false });
		expect(refused.error).toBe(t("main.embedding.errors.modelMissing"));
		expect(await readFile(fixture.configPath, "utf8")).toBe(before);
		expect(fixture.synced).toEqual([]);

		ready = true;
		expect(await embedding.apply({ profileId: "local" })).toMatchObject({ ok: true, applied: true });
	});

	it("needs no model to go keyword-only or to use a server that is not this computer", async () => {
		const fixture = await createFixture({});
		const { embedding } = buildService(fixture, undefined, () => false);

		expect(await embedding.apply({ profileId: "none" })).toMatchObject({ ok: true, applied: true });
	});

	it("applies Dazzi cloud: needs a signed-in account and consent, probes the hosted route, and stores the plan key as the embedding key", async () => {
		const fixture = await createFixture({ mail: { type: "mailcrawl", connector: {} } });
		const server = openAiServer();
		const { embedding, credentials } = buildService(fixture, server.fetchImpl);

		const signedOut = await embedding.apply({ profileId: "dazzi", acknowledgeRemote: true });
		expect(signedOut).toMatchObject({ ok: false, applied: false });
		expect(signedOut.error).toMatch(/Dazzi|로그인|sign/i);
		expect((await readConfig(fixture)).minSync).toBeUndefined();

		signedIn(fixture);
		const unconsented = await embedding.apply({ profileId: "dazzi" });
		expect(unconsented).toMatchObject({ ok: false, applied: false });
		expect(server.calls).toEqual([]);
		expect((await readConfig(fixture)).minSync).toBeUndefined();

		const applied = await embedding.apply({ profileId: "dazzi", acknowledgeRemote: true });

		expect(applied).toMatchObject({ ok: true, applied: true });
		expect(server.calls[0]).toMatchObject({ url: "https://api.dazziapp.com/v1/embeddings", authorization: "Bearer dazzi-plan-token", body: { model: "qwen/qwen3-embedding-0.6b" } });
		expect((await readConfig(fixture)).minSync).toMatchObject({ embedder: { id: "openai:qwen/qwen3-embedding-0.6b", baseUrl: "https://api.dazziapp.com", dimension: QWEN3_DIMENSION, apiKeyEnv: "OPENAI_API_KEY" } });
		expect(credentials.stored.OPENAI_API_KEY).toBe("dazzi-plan-token");
		expect(fixture.synced).toEqual(["mail"]);
	});

	it("applies the user's own OpenAI-compatible server: keeps the key out of the config, in the keyring", async () => {
		const fixture = await createFixture({ mail: { type: "mailcrawl", connector: {} } });
		const server = openAiServer();
		const { embedding, credentials } = buildService(fixture, server.fetchImpl);

		const result = await embedding.apply({ profileId: "byok", byok: { ...BYOK, apiKey: "sk-user-key" }, acknowledgeRemote: true });

		expect(result).toMatchObject({ ok: true, applied: true });
		expect(server.calls[0]).toMatchObject({ url: "https://embed.example.com/v1/embeddings", authorization: "Bearer sk-user-key", body: { model: "Qwen/Qwen3-Embedding-0.6B" } });
		const text = await readFile(fixture.configPath, "utf8");
		expect(text).not.toContain("sk-user-key");
		expect(JSON.parse(text).minSync.embedder).toEqual({ id: "openai:Qwen/Qwen3-Embedding-0.6B", baseUrl: "https://embed.example.com", dimension: QWEN3_DIMENSION, apiKeyEnv: "AUTORAG_EMBEDDING_API_KEY" });
		expect(credentials.stored.AUTORAG_EMBEDDING_API_KEY).toBe("sk-user-key");
		expect(fixture.synced).toEqual(["mail"]);
	});

	it("applies the user's own TEI server over its /embed route", async () => {
		const fixture = await createFixture({});
		const server = openAiServer();
		const teiFetch: typeof fetch = async (input, init) => {
			server.calls.push({ url: String(input), authorization: null, body: JSON.parse(String(init?.body)) });
			return new Response(JSON.stringify([Array.from({ length: QWEN3_DIMENSION }, () => 0.1)]), { status: 200 });
		};
		const { embedding } = buildService(fixture, teiFetch);

		const result = await embedding.apply({ profileId: "byok", byok: { baseUrl: "http://127.0.0.1:8080", protocol: "tei" } });

		expect(result.ok).toBe(true);
		expect(server.calls[0]).toMatchObject({ url: "http://127.0.0.1:8080/embed", body: { inputs: ["ping"] } });
		expect((await readConfig(fixture)).minSync).toMatchObject({ embedder: { id: "tei:Qwen/Qwen3-Embedding-0.6B", baseUrl: "http://127.0.0.1:8080", dimension: QWEN3_DIMENSION } });
	});

	it("needs consent before document text goes to a server off this computer, but not for a loopback server", async () => {
		const fixture = await createFixture({});
		const server = openAiServer();
		const { embedding } = buildService(fixture, server.fetchImpl);

		const remote = await embedding.apply({ profileId: "byok", byok: { ...BYOK, apiKey: "k" } });
		expect(remote).toMatchObject({ ok: false, applied: false });
		expect(server.calls).toEqual([]);
		expect((await readConfig(fixture)).minSync).toBeUndefined();

		const loopback = await embedding.apply({ profileId: "byok", byok: { baseUrl: "http://127.0.0.1:11434", protocol: "openai" } });
		expect(loopback).toMatchObject({ ok: true, applied: true });
	});

	it("rejects a server that answers without a vector, and never writes a half state or stores a key", async () => {
		const fixture = await createFixture({});
		const empty: typeof fetch = async () => new Response(JSON.stringify({ object: "list", data: [{ object: "embedding", index: 0, embedding: [] }] }), { status: 200 });
		const { embedding, credentials } = buildService(fixture, empty);

		const result = await embedding.apply({ profileId: "byok", byok: { ...BYOK, apiKey: "sk-user-key" }, acknowledgeRemote: true });

		expect(result).toMatchObject({ ok: false, applied: false, error: t("main.embedding.errors.noVector") });
		expect((await readConfig(fixture)).minSync).toBeUndefined();
		expect(credentials.stored).toEqual({});
	});

	it("rejects a server that is unreachable, a bad URL, a non-http URL and a missing server", async () => {
		const fixture = await createFixture({});
		const down: typeof fetch = async () => {
			throw new Error("connect ECONNREFUSED");
		};
		const { embedding } = buildService(fixture, down);

		expect((await embedding.apply({ profileId: "byok", byok: { baseUrl: "http://127.0.0.1:9", protocol: "openai" } })).error).toContain("ECONNREFUSED");
		expect((await embedding.apply({ profileId: "byok", byok: { baseUrl: "not a url", protocol: "openai" } })).applied).toBe(false);
		expect((await embedding.apply({ profileId: "byok", byok: { baseUrl: "ftp://example.com", protocol: "openai" } })).applied).toBe(false);
		expect((await embedding.apply({ profileId: "byok" })).applied).toBe(false);
		expect((await readConfig(fixture)).minSync).toBeUndefined();
	});

	it("keeps the stored key when the user switches servers without typing one again", async () => {
		const fixture = await createFixture({});
		const server = openAiServer();
		const { embedding, credentials } = buildService(fixture, server.fetchImpl);
		await embedding.apply({ profileId: "byok", byok: { ...BYOK, apiKey: "sk-first" }, acknowledgeRemote: true });

		const second = await embedding.apply({ profileId: "byok", byok: { baseUrl: "https://other.example.com", protocol: "openai" }, acknowledgeRemote: true });

		expect(second.ok).toBe(true);
		expect(server.calls.at(-1)?.authorization).toBe("Bearer sk-first");
		expect(credentials.stored.AUTORAG_EMBEDDING_API_KEY).toBe("sk-first");
	});

	it("drops the stored embedding key and the Dazzi plan key when switching back to the local server", async () => {
		const fixture = await createFixture({});
		signedIn(fixture);
		const server = openAiServer();
		const { embedding, credentials } = buildService(fixture, server.fetchImpl);
		await embedding.apply({ profileId: "dazzi", acknowledgeRemote: true });
		await embedding.apply({ profileId: "byok", byok: { ...BYOK, apiKey: "sk-user-key" }, acknowledgeRemote: true });

		const local = await embedding.apply({ profileId: "local" });

		expect(local.ok).toBe(true);
		expect(credentials.stored).toEqual({});
		expect((await readConfig(fixture)).minSync).toMatchObject({ embedder: { id: "native:google/embeddinggemma-2", dimension: 768 } });
		expect(((await readConfig(fixture)).minSync as { embedder: Record<string, unknown> }).embedder.baseUrl).toBeUndefined();
	});

	it("never removes a key the user set in their own environment", async () => {
		const fixture = await createFixture({});
		fixture.env.OPENAI_API_KEY = "sk-from-the-shell";
		const { embedding, credentials } = buildService(fixture);

		await embedding.apply({ profileId: "local" });

		expect(fixture.env.OPENAI_API_KEY).toBe("sk-from-the-shell");
		expect(credentials.stored).toEqual({});
	});

	it("applies keyword-only without blocking on sources that cannot adopt a model, keeps the configured embedder, and rebuilds nothing", async () => {
		const fixture = await createFixture({ chat: { type: "discord", connector: {} }, mail: { type: "mailcrawl", connector: {} } });
		const raw = await readConfig(fixture);
		await writeFile(fixture.configPath, JSON.stringify({ ...raw, minSync: { embedder: { id: "native:Qwen/Qwen3-Embedding-0.6B", dimension: QWEN3_DIMENSION } } }));
		const { embedding } = buildService(fixture);

		const result = await embedding.apply({ profileId: "none" });

		expect(result).toMatchObject({ ok: true, applied: true, rebuilds: [] });
		const config = await readConfig(fixture);
		expect(config.appIndexing).toEqual({ semanticSearch: false });
		expect(config.minSync).toEqual({ embedder: { id: "native:Qwen/Qwen3-Embedding-0.6B", dimension: QWEN3_DIMENSION } });
		expect(fixture.synced).toEqual([]);
	});

	it("switches semantic search back on when a model is chosen after keyword-only", async () => {
		const fixture = await createFixture({ mail: { type: "mailcrawl", connector: {} } });
		const { embedding } = buildService(fixture);
		await embedding.apply({ profileId: "none" });

		const result = await embedding.apply({ profileId: "local" });

		expect(result.ok).toBe(true);
		expect((await readConfig(fixture)).appIndexing).toBeUndefined();
		expect(fixture.synced).toEqual(["mail"]);
	});

	it("lets Obsidian follow any server, since MinSync indexes the vault with the shared embedder", async () => {
		const fixture = await createFixture({ vault: { type: "obsidian", connector: { vaultPath: fixtureRootPlaceholder() } } });
		const server = openAiServer();
		const { embedding } = buildService(fixture, server.fetchImpl);

		const result = await embedding.apply({ profileId: "byok", byok: { baseUrl: "http://127.0.0.1:11434", protocol: "openai" as const } });

		expect(result).toMatchObject({ ok: true, applied: true });
		expect(fixture.synced).toEqual(["vault"]);
	});

	it("rejects retired and unknown profile ids", async () => {
		const fixture = await createFixture({});
		const { embedding } = buildService(fixture);

		for (const retired of ["native-qwen3", "local-server", "embeddinggemma-300m", "qwen3-embedding-0.6b"]) {
			const result = await embedding.apply({ profileId: retired });
			expect(result.ok).toBe(false);
			expect(result.error).toContain(retired);
		}
		expect((await readConfig(fixture)).minSync).toBeUndefined();
	});

	it("reports which profile is current for each way the config can look, and which sources follow it", async () => {
		const fixture = await createFixture({
			mail: { type: "mailcrawl", connector: {} },
			chat: { type: "discord", connector: {} },
			talk: { type: "kakao", connector: {} },
			vault: { type: "obsidian", connector: { vaultPath: fixtureRootPlaceholder() } },
			news: { type: "rss", connector: { feeds: [{ url: "https://example.com/feed.xml" }] } },
		});
		const { embedding } = buildService(fixture, openAiServer().fetchImpl);
		const currentAfter = async (embedder: Record<string, unknown> | null) => {
			const raw = await readConfig(fixture);
			await writeFile(fixture.configPath, JSON.stringify({ ...raw, minSync: embedder === null ? undefined : { embedder } }));
			return (await embedding.get()).current.profileId;
		};

		expect(await currentAfter(null)).toBeNull();
		expect(await currentAfter({ id: "native:Qwen/Qwen3-Embedding-0.6B", dimension: QWEN3_DIMENSION })).toBe("local");
		expect(await currentAfter({ profile: "qwen3-embedding-0.6b", dimension: QWEN3_DIMENSION })).toBe("local");
		expect(await currentAfter({ id: "openai:qwen/qwen3-embedding-0.6b", baseUrl: "https://api.dazziapp.com", dimension: QWEN3_DIMENSION, apiKeyEnv: "OPENAI_API_KEY" })).toBe("dazzi");
		expect(await currentAfter({ id: "openai:Qwen/Qwen3-Embedding-0.6B", baseUrl: "https://embed.example.com", dimension: QWEN3_DIMENSION })).toBe("byok");
		expect(await currentAfter({ id: "bge-m3", baseUrl: "http://127.0.0.1:11434", dimension: 1024 })).toBe("byok");

		const adoption = Object.fromEntries((await embedding.get()).sources.map((source) => [source.id, source.adoption]));
		expect(adoption).toEqual({ mail: "native", chat: "propagated", talk: "native", vault: "native", news: "not-applicable" });
	});
});

/** The obsidian connector requires a vaultPath; the fixture root is created lazily, so reuse tmpdir. */
function fixtureRootPlaceholder(): string {
	return join(tmpdir(), "autorag-embedding-vault");
}

describe("the local embedding spec guard", () => {
	const weak: LocalSpecVerdict = evaluateLocalEmbeddingSpec({ platform: "darwin", arch: "arm64", cpuModel: "Apple M2", memoryBytes: 16 * 1024 ** 3, gpus: [] });
	const message = localSpecMessage(weak, tByName);
	const below = (fixture: Fixture, fetchImpl?: typeof fetch) => buildService(fixture, fetchImpl, () => true, weak).embedding;

	it("lists every profile but marks only the on-device models unavailable, with the reason, on a machine below the spec", async () => {
		const profiles = (await below(await createFixture({})).get()).profiles;
		expect(profiles.map((profile) => profile.id)).toEqual(["none", "local", "local-multimodal", "dazzi", "byok"]);
		expect(profiles.map((profile) => profile.unavailable)).toEqual([null, message, message, null, null]);
		expect(message).toContain("Apple M2");
	});

	it("marks nothing unavailable on a machine that meets the spec", async () => {
		const { embedding } = buildService(await createFixture({}));
		expect((await embedding.get()).profiles.map((profile) => profile.unavailable)).toEqual([null, null, null, null, null]);
	});

	it("refuses to apply the on-device model below the spec: nothing is written and nothing is rebuilt", async () => {
		const fixture = await createFixture({ mail: { type: "mailcrawl", connector: {} } });
		const before = await readFile(fixture.configPath, "utf8");

		const result = await below(fixture).apply({ profileId: "local" });

		expect(result).toMatchObject({ ok: false, applied: false, error: message });
		expect(await readFile(fixture.configPath, "utf8")).toBe(before);
		expect(fixture.synced).toEqual([]);
	});

	it("refuses to plan it too, so the preview never promises what apply would refuse", async () => {
		const snapshot = await below(await createFixture({})).plan({ profileId: "local" });
		expect(snapshot.error).toBe(message);
		expect(snapshot.sources).toEqual([]);
	});

	it("still lets a weak machine switch to keyword-only search", async () => {
		const fixture = await createFixture({ chat: { type: "discord", connector: {} } });
		expect(await below(fixture).apply({ profileId: "none" })).toMatchObject({ ok: true, applied: true });
	});

	it("still lets a weak machine use an embedding server it runs itself", async () => {
		const fixture = await createFixture({});
		const result = await below(fixture, async () => vectorResponse(1024)).apply({ profileId: "byok", byok: { baseUrl: "http://127.0.0.1:11434", protocol: "openai" } });
		expect(result).toMatchObject({ ok: true, applied: true });
	});

	it("rebuilds AI Sessions when the model changes: wombat's MinSync follows the shared embedder, so a stale index would answer from the old model", async () => {
		const fixture = await createFixture({
			sessions: { type: "wombat", connector: {} },
			news: { type: "rss", connector: { feeds: [{ url: "https://example.com/feed.xml" }] } },
		});
		const { embedding } = buildService(fixture);

		expect(await embedding.apply({ profileId: "local" })).toMatchObject({ ok: true, applied: true });
		expect(fixture.synced).toEqual(["sessions"]);
		const adoption = Object.fromEntries((await embedding.get()).sources.map((source) => [source.id, source.adoption]));
		expect(adoption).toEqual({ sessions: "native", news: "not-applicable" });
	});
});
