import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import {
	configureEmbeddingDaemon,
	createEmbeddingDaemon,
	DEFAULT_LOCAL_EMBEDDING_MODEL,
	embeddingDaemonStatus,
	embeddingServeStateRoots,
	ensureEmbeddingForConfig,
	followConfig,
	staleEmbedderDimension,
	localEmbeddingModel,
	localEmbeddingServer,
	localModelMissing,
	minSyncServeStateRoot,
	restartEmbeddingDaemon,
	stopEmbeddingDaemon,
} from "../src/main/embedding-daemon";
import { inlModelCacheRoot, inlServeStateRoot } from "../src/main/inl-paths";

describe("localEmbeddingModel", () => {
	it("is the default Qwen3 model when nothing is configured", () => {
		expect(localEmbeddingModel({})).toBe(DEFAULT_LOCAL_EMBEDDING_MODEL);
	});

	it("follows a native id and ignores the retired profile field", () => {
		expect(localEmbeddingModel({ minSync: { embedder: { id: "native:Org/Other-Model", dimension: 8 } } })).toBe("Org/Other-Model");
		expect(localEmbeddingModel({ minSync: { embedder: { profile: "qwen3-embedding-0.6b", dimension: 1024 } } })).toBe(DEFAULT_LOCAL_EMBEDDING_MODEL);
	});

	it("is null for any endpoint, remote or loopback, because that server is not ours to run", () => {
		expect(localEmbeddingModel({ minSync: { embedder: { id: "openai:text-embedding-3-small" } } })).toBeNull();
		expect(localEmbeddingModel({ minSync: { embedder: { id: "nomic-embed-text", baseUrl: "http://127.0.0.1:11434" } } })).toBeNull();
		expect(localEmbeddingModel({ minSync: { embedder: { id: "tei:bge", baseUrl: "http://10.0.0.5:8080" } } })).toBeNull();
	});

	it("is null in keyword-only mode", () => {
		expect(localEmbeddingModel({ appIndexing: { semanticSearch: false } })).toBeNull();
	});
});

const FAKE_DAEMON = `#!/usr/bin/env node
// A stand-in for \`inl serve\` / \`minsync serve\`: publishes the same state files and answers GET /health.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
if (args[0] !== "serve") process.exit(64);
if (process.env.FAKE_DAEMON_FAIL || process.env.FAKE_MINSYNC_FAIL) { console.error("model files are missing"); process.exit(3); }
fs.appendFileSync(process.env.FAKE_DAEMON_LOG ?? process.env.FAKE_MINSYNC_LOG, JSON.stringify(args) + "\\n");
if (process.env.FAKE_ENV_LOG) fs.appendFileSync(process.env.FAKE_ENV_LOG, (process.env.INL_FFMPEG ?? "") + "\\n");
const modalities = flag("--modalities")?.split(",");
const model = flag("--model") ?? (flag("--embedder") ?? "native:Qwen/Qwen3-Embedding-0.6B").slice("native:".length);
const kind = process.env.FAKE_DAEMON_KIND ?? "dense";
const dimension = Number(process.env.FAKE_DAEMON_DIMENSION ?? 1024);
const instance = model.replace("/", "-") + "-" + kind + "-test";
const stateSubdir = process.env.FAKE_MINSYNC_STATE_SUBDIR ?? "im-not-llm";
const dir = path.join(process.env.HOME, ".cache", stateSubdir, "serve", instance);
const version = process.env.FAKE_DAEMON_VERSION ?? process.env.FAKE_MINSYNC_VERSION ?? "0.3.4";
const portFlag = flag("--port");
const listenPort = portFlag ? Number(portFlag) : 0;
const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ status: "ok", kind, model_id: model, dimension, instance, pid: process.pid, version, ...(modalities ? { modalities } : {}) }));
  } else { res.statusCode = 404; res.end(); }
});
const cleanup = () => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on("SIGTERM", cleanup);
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "host"), "127.0.0.1");
fs.writeFileSync(path.join(dir, "pid"), String(process.pid));
server.listen(listenPort, "127.0.0.1", () => {
  fs.writeFileSync(path.join(dir, "port"), String(server.address().port));
});
`;

/** The directory holding a `node` the fake's `#!/usr/bin/env node` shebang can resolve, so PATH needs no other dir. */
const NODE_DIR = ((): string => {
	for (const entry of (process.env.PATH ?? "").split(delimiter)) {
		if (entry.length > 0 && existsSync(join(entry, "node"))) return entry;
	}
	return process.execPath.slice(0, process.execPath.lastIndexOf("/"));
})();

interface Fixture {
	readonly home: string;
	readonly ownerFile: string;
	readonly log: string;
	readonly bin: string;
	readonly env: NodeJS.ProcessEnv;
}

const directories: string[] = [];
const spawned: number[] = [];

afterEach(async () => {
	for (const pid of spawned.splice(0)) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// already gone
		}
	}
	await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function createFixture(options: { inl?: boolean } = {}): Promise<Fixture> {
	const root = await mkdtemp(join(tmpdir(), "autorag-daemon-"));
	directories.push(root);
	const bin = join(root, "bin");
	await mkdir(bin);
	for (const name of options.inl === true ? ["minsync", "inl"] : ["minsync"]) {
		const binary = join(bin, name);
		await writeFile(binary, FAKE_DAEMON);
		await chmod(binary, 0o755);
	}
	const home = join(root, "home");
	await mkdir(home);
	const log = join(root, "starts.log");
	await writeFile(log, "");
	return {
		home,
		bin,
		ownerFile: join(root, "embedding-daemon.json"),
		log,
		env: { PATH: [bin, NODE_DIR].join(delimiter), HOME: home, FAKE_DAEMON_LOG: log },
	};
}

async function starts(fixture: Fixture): Promise<string[][]> {
	return (await readFile(fixture.log, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as string[]);
}

function build(fixture: Fixture, extra: { ownerFile?: boolean; readyTimeoutMs?: number; ffmpeg?: string } = {}) {
	return createEmbeddingDaemon({
		env: fixture.env,
		home: fixture.home,
		...(extra.ownerFile === false ? {} : { ownerFile: fixture.ownerFile }),
		readyTimeoutMs: extra.readyTimeoutMs ?? 15_000,
		...(extra.ffmpeg === undefined ? {} : { ffmpeg: extra.ffmpeg }),
	});
}

/** A loopback server answering any path with the same `/health` body, as `inl serve` would. */
async function serveHealth(health: Record<string, unknown>): Promise<{ readonly port: number; close: () => Promise<void> }> {
	const server = createServer((_request, response) => {
		response.setHeader("content-type", "application/json");
		response.end(JSON.stringify(health));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as AddressInfo).port;
	return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** The state files a running daemon publishes for a probe to find, under the shared inl serve root. */
function publishState(home: string, instance: string, port: number): void {
	const directory = join(home, ".cache", "im-not-llm", "serve", instance);
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, "host"), "127.0.0.1");
	writeFileSync(join(directory, "port"), String(port));
}

describe.skipIf(process.platform === "win32")("createEmbeddingDaemon", () => {
	it("starts `minsync serve` for the model, waits until it answers, and stops it on request", async () => {
		const fixture = await createFixture();
		const daemon = build(fixture);

		const result = await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);

		expect(result).toMatchObject({ state: "running", started: true, dimension: 1024 });
		if (result.state === "running") spawned.push(result.pid);
		expect(await starts(fixture)).toEqual([["serve", "--format", "json", "--quiet", "--idle-timeout", "0", "--embedder", `native:${DEFAULT_LOCAL_EMBEDDING_MODEL}`]]);
		const root = inlServeStateRoot({ home: fixture.home, platform: process.platform, env: fixture.env });
		expect(existsSync(root)).toBe(true);

		await daemon.stop();

		expect(existsSync(join(root, "Qwen-Qwen3-Embedding-0.6B-dense-test"))).toBe(false);
		expect(await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL)).toMatchObject({ state: "running", started: true });
		await daemon.stop();
	});

	it("adopts a daemon that is already serving and never stops what it did not start", async () => {
		const fixture = await createFixture();
		const first = build(fixture, { ownerFile: false });
		const started = await first.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		if (started.state === "running") spawned.push(started.pid);
		const second = build(fixture, { ownerFile: false });

		const adopted = await second.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		await second.stop();

		expect(adopted).toMatchObject({ state: "running", started: false });
		expect(await starts(fixture)).toHaveLength(1);
		expect(await build(fixture, { ownerFile: false }).ensure(DEFAULT_LOCAL_EMBEDDING_MODEL)).toMatchObject({ state: "running", started: false });
		await first.stop();
	});

	it("starts one server for concurrent callers", async () => {
		const fixture = await createFixture();
		const daemon = build(fixture);

		const results = await Promise.all([daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL), daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL), daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL)]);

		expect(await starts(fixture)).toHaveLength(1);
		expect(results.every((result) => result.state === "running")).toBe(true);
		await daemon.stop();
	});

	it("takes back its own server after the app crashed, but not a server somebody else runs", async () => {
		const fixture = await createFixture();
		const crashed = build(fixture);
		const started = await crashed.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		if (started.state === "running") spawned.push(started.pid);
		const root = inlServeStateRoot({ home: fixture.home, platform: process.platform, env: fixture.env });

		// The next launch has no memory of the child, only the owner file the crashed run left.
		const next = build(fixture);
		expect(await next.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL)).toMatchObject({ state: "running", started: false });
		await next.stop();
		expect(existsSync(join(root, "Qwen-Qwen3-Embedding-0.6B-dense-test"))).toBe(false);

		const foreign = build(fixture, { ownerFile: false });
		const theirs = await foreign.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		if (theirs.state === "running") spawned.push(theirs.pid);
		const bystander = build(fixture);
		await bystander.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		await bystander.stop();
		expect(await build(fixture, { ownerFile: false }).ensure(DEFAULT_LOCAL_EMBEDDING_MODEL)).toMatchObject({ state: "running", started: false });
		await foreign.stop();
	});

	it("reports a server that exits before it is ready, with what it printed, and does not throw", async () => {
		const fixture = await createFixture();
		const daemon = build(fixture);
		fixture.env.FAKE_DAEMON_FAIL = "1";

		const result = await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);

		expect(result).toMatchObject({ state: "unavailable" });
		expect(result.state === "unavailable" ? result.reason : "").toContain("model files are missing");
		delete fixture.env.FAKE_DAEMON_FAIL;
		expect(await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL)).toMatchObject({ state: "running", started: true });
		await daemon.stop();
	});

	it("reports a missing minsync binary instead of throwing", async () => {
		const fixture = await createFixture();
		const daemon = createEmbeddingDaemon({ env: { PATH: join(fixture.home, "empty"), HOME: fixture.home }, home: fixture.home });

		const result = await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);

		expect(result).toMatchObject({ state: "unavailable" });
	});

	it("gives up when the server never answers and leaves no process behind", async () => {
		const fixture = await createFixture();
		const silent = join(fixture.home, "..", "bin", "minsync");
		await writeFile(silent, "#!/usr/bin/env node\nprocess.on('SIGTERM',()=>process.exit(0));require('node:net').createServer().listen(0);\n");
		const daemon = build(fixture, { readyTimeoutMs: 600 });

		const result = await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);

		expect(result.state).toBe("unavailable");
		expect(result.state === "unavailable" ? result.reason : "").toMatch(/not ready/);
	});

	it("stop with nothing running is a no-op", async () => {
		const fixture = await createFixture();
		await expect(build(fixture).stop()).resolves.toBeUndefined();
	});
});

describe.skipIf(process.platform === "win32")("the shared inl daemon", () => {
	it("prefers `inl serve` when an inl executable is on PATH", async () => {
		const fixture = await createFixture({ inl: true });
		const daemon = build(fixture);

		const result = await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);

		expect(result).toMatchObject({ state: "running", started: true, dimension: 1024 });
		if (result.state === "running") spawned.push(result.pid);
		expect(await starts(fixture)).toEqual([["serve", "--idle-timeout", "0", "--model", DEFAULT_LOCAL_EMBEDDING_MODEL]]);
		await daemon.stop();
	});

	describe("the multimodal server's towers", () => {
		const MULTIMODAL = "multimodal:google/embeddinggemma-2";
		const multimodalFixture = async () => {
			const fixture = await createFixture({ inl: true });
			return { ...fixture, env: { ...fixture.env, FAKE_DAEMON_KIND: "multimodal", FAKE_DAEMON_DIMENSION: "768", FAKE_ENV_LOG: `${fixture.log}.env` } };
		};
		const envLog = async (fixture: Fixture): Promise<string[]> =>
			(await readFile(`${fixture.log}.env`, "utf8").catch(() => "")).split("\n").filter((line, index, all) => index < all.length - 1 || line.length > 0);

		it("serves text and images only while there is no ffmpeg", async () => {
			const fixture = await multimodalFixture();
			const daemon = build(fixture);
			const result = await daemon.ensure(MULTIMODAL);
			if (result.state === "running") spawned.push(result.pid);
			expect(await starts(fixture)).toEqual([["serve", "--multimodal", "--modalities", "text,image", "--idle-timeout", "0", "--model", "google/embeddinggemma-2"]]);
			expect(await envLog(fixture)).toEqual([""]);
			await daemon.stop();
		});

		it("serves audio and video too, and tells the server where ffmpeg is, once there is one", async () => {
			const fixture = await multimodalFixture();
			const daemon = build(fixture, { ffmpeg: "/opt/homebrew/bin/ffmpeg" });
			const result = await daemon.ensure(MULTIMODAL);
			if (result.state === "running") spawned.push(result.pid);
			expect(await starts(fixture)).toEqual([["serve", "--multimodal", "--modalities", "text,image,video,audio", "--idle-timeout", "0", "--model", "google/embeddinggemma-2"]]);
			expect(await envLog(fixture)).toEqual(["/opt/homebrew/bin/ffmpeg"]);
			await daemon.stop();
		});

		it("restarts its own server when ffmpeg shows up after the server started without audio and video", async () => {
			const fixture = await multimodalFixture();
			const before = build(fixture);
			const first = await before.ensure(MULTIMODAL);
			if (first.state === "running") spawned.push(first.pid);
			// The same app, a later run: it owns that server (owner file) and now has ffmpeg.
			const after = build(fixture, { ffmpeg: "/opt/homebrew/bin/ffmpeg" });
			const second = await after.ensure(MULTIMODAL);
			if (second.state === "running") spawned.push(second.pid);
			expect(second).toMatchObject({ state: "running", started: true });
			expect((await starts(fixture)).map((args) => args[args.indexOf("--modalities") + 1])).toEqual(["text,image", "text,image,video,audio"]);
			await after.stop();
		});

		it("uses a server somebody else started even when it lacks the towers, and never restarts it", async () => {
			const fixture = await multimodalFixture();
			const theirs = build(fixture, { ownerFile: false });
			const first = await theirs.ensure(MULTIMODAL);
			if (first.state === "running") spawned.push(first.pid);
			const mine = build(fixture, { ownerFile: false, ffmpeg: "/opt/homebrew/bin/ffmpeg" });
			const adopted = await mine.ensure(MULTIMODAL);
			expect(adopted).toMatchObject({ state: "running", started: false, pid: first.state === "running" ? first.pid : -1 });
			expect(await starts(fixture)).toHaveLength(1);
			await theirs.stop();
		});

		it("leaves the dense model's server alone: no modalities, no ffmpeg", async () => {
			const fixture = await createFixture({ inl: true });
			const daemon = build(fixture, { ffmpeg: "/opt/homebrew/bin/ffmpeg" });
			const result = await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
			if (result.state === "running") spawned.push(result.pid);
			expect(await starts(fixture)).toEqual([["serve", "--idle-timeout", "0", "--model", DEFAULT_LOCAL_EMBEDDING_MODEL]]);
			await daemon.stop();
		});
	});

	it("falls back to the bundled `minsync serve` when no inl executable is on PATH", async () => {
		const fixture = await createFixture();
		const daemon = build(fixture);

		const result = await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);

		expect(result).toMatchObject({ state: "running", started: true });
		if (result.state === "running") spawned.push(result.pid);
		expect(await starts(fixture)).toEqual([["serve", "--format", "json", "--quiet", "--idle-timeout", "0", "--embedder", `native:${DEFAULT_LOCAL_EMBEDDING_MODEL}`]]);
		await daemon.stop();
	});

	it("adopts a daemon it did not start, matching on health rather than the instance name, and leaves it running", async () => {
		const fixture = await createFixture();
		const dense = await serveHealth({ status: "ok", kind: "dense", model_id: DEFAULT_LOCAL_EMBEDDING_MODEL, dimension: 1024, pid: process.pid });
		publishState(fixture.home, "a-name-that-encodes-nothing-a-consumer-knows", dense.port);

		const adopted = await createEmbeddingDaemon({ env: fixture.env, home: fixture.home }).ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		await createEmbeddingDaemon({ env: fixture.env, home: fixture.home }).stop();

		expect(adopted).toMatchObject({ state: "running", started: false, dimension: 1024 });
		await dense.close();
	});

	it("never matches a daemon of another kind or model, but takes a health body without a kind as dense", async () => {
		const probeOnly = async (health: Record<string, unknown>) => {
			const fixture = await createFixture();
			const server = await serveHealth(health);
			publishState(fixture.home, "instance-does-not-matter", server.port);
			const state = await createEmbeddingDaemon({ env: fixture.env, home: fixture.home, modelPresent: () => false }).ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
			await server.close();
			return state;
		};

		expect(await probeOnly({ status: "ok", kind: "sparse", model_id: DEFAULT_LOCAL_EMBEDDING_MODEL, dimension: 8, pid: process.pid })).toMatchObject({ state: "unavailable" });
		expect(await probeOnly({ status: "ok", kind: "multimodal", model_id: DEFAULT_LOCAL_EMBEDDING_MODEL, dimension: 768, pid: process.pid })).toMatchObject({ state: "unavailable" });
		expect(await probeOnly({ status: "ok", kind: "late", model_id: DEFAULT_LOCAL_EMBEDDING_MODEL, dimension: 128, pid: process.pid })).toMatchObject({ state: "unavailable" });
		expect(await probeOnly({ status: "ok", kind: "dense", model_id: "Org/Other-Model", dimension: 1024, pid: process.pid })).toMatchObject({ state: "unavailable" });
		expect(await probeOnly({ status: "ok", model_id: DEFAULT_LOCAL_EMBEDDING_MODEL, dimension: 1024, pid: process.pid })).toMatchObject({ state: "running", started: false, dimension: 1024 });
	});
});

describe.skipIf(process.platform === "win32")("followConfig", () => {
	it("starts the server the config wants and stops the one it started when the config no longer wants a local model", async () => {
		const fixture = await createFixture();
		const daemon = build(fixture);

		const started = await followConfig(daemon, {});
		if (started?.state === "running") spawned.push(started.pid);
		expect(started).toMatchObject({ state: "running", started: true });

		expect(await followConfig(daemon, { minSync: { embedder: { id: "openai:text-embedding-3-small" } } })).toBeUndefined();
		// The first server is gone: a fresh daemon has to start its own, and this one stops it.
		const fresh = build(fixture);
		expect(await fresh.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL)).toMatchObject({ state: "running", started: true });
		await fresh.stop();
	});

	it("does not start anything for keyword-only search", async () => {
		const fixture = await createFixture();

		expect(await followConfig(build(fixture), { appIndexing: { semanticSearch: false } })).toBeUndefined();
		expect(await starts(fixture)).toEqual([]);
	});
});

describe.skipIf(process.platform === "win32")("the process-wide hook", () => {
	it("manages nothing until configured, then starts on demand and stops on quit", async () => {
		const fixture = await createFixture();
		await ensureEmbeddingForConfig({});
		expect(await starts(fixture)).toEqual([]);

		configureEmbeddingDaemon({ env: fixture.env, home: fixture.home, ownerFile: fixture.ownerFile, readyTimeoutMs: 15_000 });
		await ensureEmbeddingForConfig({});
		await ensureEmbeddingForConfig({});
		expect(await starts(fixture)).toHaveLength(1);

		await stopEmbeddingDaemon();
		const root = inlServeStateRoot({ home: fixture.home, platform: process.platform, env: fixture.env });
		expect(existsSync(join(root, "Qwen-Qwen3-Embedding-0.6B-dense-test"))).toBe(false);
	});

	it("never starts the server while the model is not downloaded, so minsync does not fetch 1.2 GB by itself", async () => {
		const fixture = await createFixture();
		let present = false;
		const daemon = createEmbeddingDaemon({ env: fixture.env, home: fixture.home, ownerFile: fixture.ownerFile, readyTimeoutMs: 15_000, modelPresent: () => present });

		const blocked = await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(blocked).toMatchObject({ state: "unavailable" });
		expect(await starts(fixture)).toEqual([]);

		present = true;
		const started = await daemon.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		if (started.state === "running") spawned.push(started.pid);
		expect(started).toMatchObject({ state: "running", started: true });
		expect(await starts(fixture)).toHaveLength(1);
		await daemon.stop();
	});

	it("still answers with a server that is already running when the model check says missing", async () => {
		const fixture = await createFixture();
		const first = await build(fixture).ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		if (first.state === "running") spawned.push(first.pid);

		const gated = createEmbeddingDaemon({ env: fixture.env, home: fixture.home, readyTimeoutMs: 15_000, modelPresent: () => false });

		expect(await gated.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL)).toMatchObject({ state: "running", started: false });
	});

	it("reports a missing download only when this process manages the server and the config wants the local model", async () => {
		const fixture = await createFixture();
		expect(localModelMissing({})).toBe(false);

		configureEmbeddingDaemon({ env: fixture.env, home: fixture.home, modelPresent: () => false });
		expect(localModelMissing({})).toBe(true);
		expect(localModelMissing({ appIndexing: { semanticSearch: false } })).toBe(false);
		expect(localModelMissing({ minSync: { embedder: { id: "openai:text-embedding-3-small" } } })).toBe(false);

		configureEmbeddingDaemon({ env: fixture.env, home: fixture.home, modelPresent: () => true });
		expect(localModelMissing({})).toBe(false);
	});

	it("does not throw when the server cannot start", async () => {
		const fixture = await createFixture();
		fixture.env.FAKE_DAEMON_FAIL = "1";
		configureEmbeddingDaemon({ env: fixture.env, home: fixture.home, readyTimeoutMs: 5_000 });

		await expect(ensureEmbeddingForConfig({})).resolves.toBeUndefined();
	});
});

describe.skipIf(process.platform === "win32")("localEmbeddingServer", () => {
	it("answers unavailable in a process that manages nothing, and starts the server once it does", async () => {
		const fixture = await createFixture();
		configureEmbeddingDaemon({ env: fixture.env, home: fixture.home, ownerFile: fixture.ownerFile, readyTimeoutMs: 15_000 });
		await stopEmbeddingDaemon();

		const started = await localEmbeddingServer(DEFAULT_LOCAL_EMBEDDING_MODEL);

		expect(started).toMatchObject({ state: "running", dimension: 1024 });
		await stopEmbeddingDaemon();
	});
});

describe.skipIf(process.platform === "win32")("shared discovery, health version, and safe restart", () => {
	it("adopts a daemon publishing under ~/.cache/im-not-llm/serve and reports its version and instance", async () => {
		const fixture = await createFixture();
		fixture.env.FAKE_MINSYNC_STATE_SUBDIR = "im-not-llm";
		fixture.env.FAKE_MINSYNC_VERSION = "0.3.1";
		const first = build(fixture);
		const started = await first.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(started).toMatchObject({ state: "running", version: "0.3.1", instance: "google-embeddinggemma-2-dense-test", owned: true });
		if (started.state === "running") spawned.push(started.pid);

		const roots = embeddingServeStateRoots({ home: fixture.home, platform: process.platform, env: fixture.env });
		expect(roots[0]).toBe(inlServeStateRoot({ home: fixture.home, platform: process.platform, env: fixture.env }));
		expect(existsSync(join(roots[0]!, "google-embeddinggemma-2-dense-test"))).toBe(true);

		// A second app instance adopts it via the shared discovery dir without spawning another server.
		const second = build(fixture);
		const probed = await second.status(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(probed).toMatchObject({ state: "running", version: "0.3.1", owned: true });
		const adopted = await second.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(adopted).toMatchObject({ state: "running", started: false, version: "0.3.1" });
		expect(await starts(fixture)).toHaveLength(1);
		await second.stop();
	});

	it("restarts an app-owned outdated daemon onto the newer binary on the same port", async () => {
		const fixture = await createFixture();
		fixture.env.FAKE_MINSYNC_STATE_SUBDIR = "im-not-llm";
		fixture.env.FAKE_MINSYNC_VERSION = "0.3.1";
		const oldLaunch = build(fixture);
		const oldState = await oldLaunch.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(oldState.state).toBe("running");
		if (oldState.state !== "running") return;
		spawned.push(oldState.pid);

		// Simulate app update: new launch with newer binary version sees old daemon via owner file.
		fixture.env.FAKE_MINSYNC_VERSION = "0.3.4";
		const updatedLaunch = build(fixture);
		const before = await updatedLaunch.status(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(before).toMatchObject({ state: "running", version: "0.3.1", owned: true, port: oldState.port });

		const restarted = await updatedLaunch.restart(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(restarted.ok).toBe(true);
		if (!restarted.ok || restarted.state.state !== "running") return;
		spawned.push(restarted.state.pid);
		expect(restarted.state.version).toBe("0.3.4");
		expect(restarted.state.port).toBe(oldState.port);
		expect(restarted.state.pid).not.toBe(oldState.pid);
		await updatedLaunch.stop();
	});

	it("never kills or restarts a user-started daemon it does not own", async () => {
		const fixture = await createFixture();
		fixture.env.FAKE_MINSYNC_STATE_SUBDIR = "im-not-llm";
		fixture.env.FAKE_MINSYNC_VERSION = "0.3.1";
		// Started outside Dazzi (no shared ownerFile).
		const external = build(fixture, { ownerFile: false });
		const theirs = await external.ensure(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(theirs.state).toBe("running");
		if (theirs.state !== "running") return;
		spawned.push(theirs.pid);

		const appDaemon = build(fixture);
		const status = await appDaemon.status(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(status).toMatchObject({ state: "running", version: "0.3.1", owned: false, pid: theirs.pid });

		const refused = await appDaemon.restart(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(refused).toMatchObject({ ok: false, reason: "not-owned" });

		// The user's daemon is still alive on the exact same pid and port.
		expect(await appDaemon.status(DEFAULT_LOCAL_EMBEDDING_MODEL)).toMatchObject({ state: "running", pid: theirs.pid, port: theirs.port });
		await external.stop();
	});

	it("exposes process-wide status and restart helpers", async () => {
		const fixture = await createFixture();
		fixture.env.FAKE_MINSYNC_STATE_SUBDIR = "im-not-llm";
		fixture.env.FAKE_MINSYNC_VERSION = "0.3.1";
		configureEmbeddingDaemon({ env: fixture.env, home: fixture.home, ownerFile: fixture.ownerFile, readyTimeoutMs: 15_000 });
		await stopEmbeddingDaemon();
		const started = await localEmbeddingServer(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(started.state).toBe("running");
		if (started.state === "running") spawned.push(started.pid);
		expect(await embeddingDaemonStatus(DEFAULT_LOCAL_EMBEDDING_MODEL)).toMatchObject({ state: "running", version: "0.3.1", owned: true });

		fixture.env.FAKE_MINSYNC_VERSION = "0.3.4";
		const res = await restartEmbeddingDaemon(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(res.ok).toBe(true);
		if (res.ok && res.state.state === "running") {
			spawned.push(res.state.pid);
			expect(res.state.version).toBe("0.3.4");
		}
		await stopEmbeddingDaemon();
	});

	it("returns null from localEmbeddingModel for non-full hardware tiers so GPU-less machines never require or start a dense CPU daemon", () => {
		expect(localEmbeddingModel({}, "bm25-only")).toBeNull();
		expect(localEmbeddingModel({}, "sparse+bm25")).toBeNull();
		expect(localEmbeddingModel({ minSync: { embedder: { id: "auto" } } }, "sparse+bm25")).toBeNull();
		expect(localEmbeddingModel({ appIndexing: { indexingMode: "bm25-only" } })).toBeNull();
		expect(localEmbeddingModel({ appIndexing: { indexingMode: "sparse+bm25" } })).toBeNull();
		expect(localEmbeddingModel({ appIndexing: { indexingMode: "full" } }, "bm25-only")).toBe(DEFAULT_LOCAL_EMBEDDING_MODEL);
		expect(localEmbeddingModel({}, "full")).toBe(DEFAULT_LOCAL_EMBEDDING_MODEL);
	});
});

describe("staleEmbedderDimension", () => {
	const native = (embedder: Record<string, unknown>) => ({ minSync: { embedder } });

	it("is the size the server reports when the config names another one or none", () => {
		expect(staleEmbedderDimension(native({ id: "native:google/embeddinggemma-2", dimension: 1024 }), 768)).toBe(768);
		expect(staleEmbedderDimension(native({ id: "native-multimodal:google/embeddinggemma-2" }), 768)).toBe(768);
		expect(staleEmbedderDimension(native({ id: "native:google/embeddinggemma-2", dimension: "768" }), 768)).toBe(768);
	});

	it("is null when the config already holds the size the server reports", () => {
		expect(staleEmbedderDimension(native({ id: "native:google/embeddinggemma-2", dimension: 768 }), 768)).toBeNull();
	});

	it("is null for anything that is not the local model: an endpoint, keyword-only mode, or no embedder written at all", () => {
		expect(staleEmbedderDimension(native({ id: "openai:text-embedding-3-small", baseUrl: "https://api.example.com", dimension: 1536 }), 768)).toBeNull();
		expect(staleEmbedderDimension(native({ id: "none", dimension: 1 }), 768)).toBeNull();
		expect(staleEmbedderDimension({}, 768)).toBeNull();
		expect(staleEmbedderDimension({ appIndexing: { semanticSearch: false }, ...native({ id: "native:google/embeddinggemma-2", dimension: 1024 }) }, 768)).toBeNull();
	});
});

describe.skipIf(process.platform === "win32")("the served size reaches the config", () => {
	it("hands the size the running server reports to the process that owns the config", async () => {
		const fixture = await createFixture();
		const adopted: number[] = [];
		configureEmbeddingDaemon({ env: fixture.env, home: fixture.home, ownerFile: fixture.ownerFile, readyTimeoutMs: 15_000, adoptDimension: (dimension) => void adopted.push(dimension) });

		// The fake server reports 1024; the config says 768.
		await ensureEmbeddingForConfig({ minSync: { embedder: { id: `native:${DEFAULT_LOCAL_EMBEDDING_MODEL}`, dimension: 768 } } });
		expect(adopted).toEqual([1024]);

		// Once the config agrees there is nothing left to write.
		await ensureEmbeddingForConfig({ minSync: { embedder: { id: `native:${DEFAULT_LOCAL_EMBEDDING_MODEL}`, dimension: 1024 } } });
		expect(adopted).toEqual([1024]);
		await stopEmbeddingDaemon();
	});

	it("keeps going when the owner of the config fails to write", async () => {
		const fixture = await createFixture();
		configureEmbeddingDaemon({
			env: fixture.env,
			home: fixture.home,
			ownerFile: fixture.ownerFile,
			readyTimeoutMs: 15_000,
			adoptDimension: () => {
				throw new Error("config is locked");
			},
		});

		await expect(ensureEmbeddingForConfig({ minSync: { embedder: { id: `native:${DEFAULT_LOCAL_EMBEDDING_MODEL}`, dimension: 768 } } })).resolves.toBeUndefined();
		await stopEmbeddingDaemon();
	});
});
