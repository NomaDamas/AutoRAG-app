import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createParsePool, findParseWorker, type ParsePool, type ParsePoolOptions } from "../src/main/parse-isolation";

const FIXTURE = new URL("./fixtures/parse-worker-fixture.mjs", import.meta.url);
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const unreachable = async (): Promise<never> => {
	throw new Error("in-process parse must not run");
};

const pools: ParsePool[] = [];
function pool(overrides: Partial<ParsePoolOptions> = {}): ParsePool {
	const created = createParsePool({ workerUrl: FIXTURE, timeoutMs: 5000, maxHeapMb: 64, inProcess: unreachable, ...overrides });
	pools.push(created);
	return created;
}

afterEach(async () => {
	await Promise.all(pools.splice(0).map((created) => created.dispose()));
});

describe("createParsePool", () => {
	it("returns what the worker parsed", async () => {
		expect(await pool().parse(text("hello"), { ocr: false })).toEqual({ success: true, markdown: "parsed hello" });
	});

	it("kills a parse that spins, which a same-thread timer cannot interrupt, and keeps serving", async () => {
		const parsing = pool({ timeoutMs: 200 });

		await expect(parsing.parse(text("spin"), { ocr: false })).rejects.toThrow(/timed out after 200ms/u);
		expect(await parsing.parse(text("after"), { ocr: false })).toEqual({ success: true, markdown: "parsed after" });
		expect(parsing.takeFailures()).toEqual({ timedOut: 1, crashed: 0 });
	});

	it("turns an exhausted heap into a rejection and keeps serving", async () => {
		const parsing = pool();

		await expect(parsing.parse(text("oom"), { ocr: false })).rejects.toThrow();
		expect(await parsing.parse(text("after"), { ocr: false })).toEqual({ success: true, markdown: "parsed after" });
		expect(parsing.takeFailures()).toEqual({ timedOut: 0, crashed: 1 });
	});

	it("passes a parser exception on without counting it as a crash", async () => {
		const parsing = pool();

		await expect(parsing.parse(text("throw"), { ocr: false })).rejects.toThrow("kaboom");
		expect(await parsing.parse(text("after"), { ocr: false })).toEqual({ success: true, markdown: "parsed after" });
		expect(parsing.takeFailures()).toEqual({ timedOut: 0, crashed: 0 });
	});

	it("runs concurrent calls one after another", async () => {
		const parsing = pool();

		const results = await Promise.all(["a", "b", "c"].map((name) => parsing.parse(text(name), { ocr: false })));

		expect(results.map((result) => (result.success ? result.markdown : ""))).toEqual(["parsed a", "parsed b", "parsed c"]);
	});

	it("starts a fresh worker after the recycle limit", async () => {
		const parsing = pool({ recycleAfter: 2 });

		for (const name of ["a", "b", "c", "d"]) expect(await parsing.parse(text(name), { ocr: false })).toEqual({ success: true, markdown: `parsed ${name}` });
	});

	it("hands an OCR provider function to the in-process parser, which cannot cross a thread", async () => {
		const parsing = pool({ inProcess: async () => ({ success: true, markdown: "in process" }) });

		expect(await parsing.parse(text("x"), { ocr: async () => "" })).toEqual({ success: true, markdown: "in process" });
	});

	it("rejects when the worker file cannot start", async () => {
		const parsing = pool({ workerUrl: new URL("./fixtures/does-not-exist.mjs", import.meta.url) });

		await expect(parsing.parse(text("x"), { ocr: false })).rejects.toThrow();
	});

	it("does not copy the caller's buffer away", async () => {
		const bytes = text("keep");

		await pool().parse(bytes, { ocr: false });

		expect(new TextDecoder().decode(bytes)).toBe("keep");
	});
});

describe("a file the worker reads itself", () => {
	function withFile<T>(name: string, body: string, bytes: number | null, run: (path: string) => Promise<T>): Promise<T> {
		const dir = mkdtempSync(join(tmpdir(), "parse-pool-path-"));
		const path = join(dir, name);
		writeFileSync(path, body);
		if (bytes !== null) truncateSync(path, bytes);
		return run(path).finally(() => rmSync(dir, { recursive: true, force: true }));
	}

	it("sends the path, not the bytes, when the call carries a source path and no bytes", async () => {
		const outcome = await withFile("a.pdf", "hello", null, (path) => pool().parse(new Uint8Array(0), { ocr: false, sourcePath: path }));

		expect(outcome).toEqual({ success: true, markdown: "parsed path:hello" });
	});

	it("keeps sending bytes when the call has them, even if a path is given", async () => {
		const outcome = await withFile("a.pdf", "ignored", null, (path) => pool().parse(text("hello"), { ocr: false, sourcePath: path }));

		expect(outcome).toEqual({ success: true, markdown: "parsed hello" });
	});

	it("gives a large file more time than a small one, so a big legitimate parse is not killed at the base deadline", async () => {
		// 33 MiB is 1 MiB over the free allowance: a 100 ms base becomes 100 + 500 = 600 ms.
		const parsing = pool({ timeoutMs: 100, deadlineMsPerMiB: 500 });
		const failure = await withFile("spin.pdf", "spin", 33 * 1024 * 1024, (path) => parsing.parse(new Uint8Array(0), { ocr: false, sourcePath: path }).then(() => null, (error: Error) => error));

		expect(failure?.message).toMatch(/timed out after 600ms/u);
	});

	it("stretches the deadline for in-memory bytes the same way", async () => {
		const parsing = pool({ timeoutMs: 100, deadlineMsPerMiB: 500 });
		const big = new Uint8Array(33 * 1024 * 1024);
		big.set(text("spin"));

		const failure = await parsing.parse(big, { ocr: false }).then(() => null, (error: Error) => error);

		expect(failure?.message).toMatch(/timed out after 600ms/u);
	});
});

describe("the real worker", () => {
	it("parses through kordoc and reports a document it cannot read as a failure, not a crash", async () => {
		const real = findParseWorker(new URL("../src/main/parse-isolation.ts", import.meta.url).href);
		expect(real).not.toBeNull();
		const parsing = pool({ workerUrl: real as URL, maxHeapMb: 512 });

		const outcome = await parsing.parse(text("this is not a document"), { ocr: false });

		expect(outcome.success).toBe(false);
		expect(parsing.takeFailures()).toEqual({ timedOut: 0, crashed: 0 });
	});
});

describe("findParseWorker", () => {
	const worker = (path: string): boolean => path.replaceAll("\\", "/").endsWith("/out/main/parse-worker.mjs");
	const moduleUrl = (path: string): string => pathToFileURL(resolve(path)).href;

	it("finds the worker beside a module, or one directory up from a shared chunk", () => {
		expect(fileURLToPath(findParseWorker(moduleUrl("/app/out/main/parse-isolation.js"), worker) as URL)).toBe(resolve("/app/out/main/parse-worker.mjs"));
		expect(fileURLToPath(findParseWorker(moduleUrl("/app/out/main/chunks/parse-isolation-abc.js"), worker) as URL)).toBe(resolve("/app/out/main/parse-worker.mjs"));
	});

	it("reports a missing worker instead of guessing", () => {
		expect(findParseWorker(moduleUrl("/elsewhere/parse-isolation.js"), worker)).toBeNull();
	});
});
