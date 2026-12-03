import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createParsePool, findParseWorker, resolveParsePoolLimits, type ParsePool, type ParsePoolOptions } from "../src/main/parse-isolation";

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

	it("pins the worker's native add-ons once, however many workers come and go", async () => {
		let pinned = 0;
		const parsing = pool({ recycleAfter: 2, pinAddons: () => (pinned += 1, []) });

		for (const name of ["a", "b", "c", "d", "e"]) await parsing.parse(text(name), { ocr: false });

		expect(pinned).toBe(1);
	});

	it("parses on when pinning throws", async () => {
		const parsing = pool({
			pinAddons: () => {
				throw new Error("no add-on");
			},
		});

		expect(await parsing.parse(text("x"), { ocr: false })).toEqual({ success: true, markdown: "parsed x" });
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

describe("the real worker", () => {
	it("parses through kordoc and reports a document it cannot read as a failure, not a crash", async () => {
		const real = findParseWorker(new URL("../src/main/parse-isolation.ts", import.meta.url).href);
		expect(real).not.toBeNull();
		const parsing = pool({ workerUrl: real as URL, maxHeapMb: 512 });

		const outcome = await parsing.parse(text("this is not a document"), { ocr: false });

		expect(outcome.success).toBe(false);
		expect(parsing.takeFailures()).toEqual({ timedOut: 0, crashed: 0 });
	});

	it("runs the real parse worker on kordoc >= 4.25.37 and extracts PDF text", async () => {
		const entry = createRequire(import.meta.url).resolve("kordoc");
		const manifest = JSON.parse(readFileSync(join(dirname(dirname(entry)), "package.json"), "utf8")) as { version: string };
		const [major = 0, minor = 0, patch = 0] = manifest.version.split(".").map(Number);
		expect(major > 4 || (major === 4 && (minor > 25 || (minor === 25 && patch >= 37))), `expected kordoc >= 4.25.37, got ${manifest.version}`).toBe(true);

		const real = findParseWorker(new URL("../src/main/parse-isolation.ts", import.meta.url).href);
		expect(real).not.toBeNull();
		const parsing = pool({ workerUrl: real as URL, maxHeapMb: 512 });
		const minimalPdf = text(
			"%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>endobj\n4 0 obj<< /Length 55 >>stream\nBT /F1 12 Tf 20 100 Td (Dazzi kordoc 4.25 marker) Tj ET\nendstream\nendobj\n5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj\nxref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000241 00000 n \n0000000346 00000 n \ntrailer<< /Size 6 /Root 1 0 R >>\nstartxref\n416\n%%EOF\n",
		);

		const outcome = await parsing.parse(minimalPdf, { ocr: false });
		expect(outcome.success).toBe(true);
		if (outcome.success) {
			expect(outcome.markdown).toContain("Dazzi kordoc 4.25 marker");
		}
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

describe("resolveParsePoolLimits", () => {
	const GIB = 1024 ** 3;

	it.each([
		[4 * GIB, { maxHeapMb: 512, recycleAfter: 100 }],
		[8 * GIB, { maxHeapMb: 512, recycleAfter: 100 }],
		[12 * GIB, { maxHeapMb: 1024, recycleAfter: 200 }],
		[16 * GIB, { maxHeapMb: 1024, recycleAfter: 200 }],
		[32 * GIB, { maxHeapMb: 2048, recycleAfter: 500 }],
	])("sizes the pool for %d bytes of host RAM", (totalMemoryBytes, expected) => {
		expect(resolveParsePoolLimits(totalMemoryBytes)).toEqual(expected);
	});
});
