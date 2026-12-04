import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { findParseWorker } from "../src/main/parse-isolation";
import { pinWorkerAddons } from "../src/main/addon-pin";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
	delete (globalThis as { __addonPinProbe?: string[] }).__addonPinProbe;
});

function write(path: string, body: string): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, body);
}

/** A package whose entry records that it was executed, standing in for a native add-on. */
function fakeCanvas(dir: string): void {
	write(join(dir, "package.json"), JSON.stringify({ name: "@napi-rs/canvas", main: "index.js" }));
	write(join(dir, "index.js"), '(globalThis.__addonPinProbe ??= []).push(__filename);\nmodule.exports = {};\n');
}

function fakeSharp(dir: string): void {
	write(join(dir, "package.json"), JSON.stringify({ name: "sharp", main: "lib/index.js" }));
	write(join(dir, "lib", "index.js"), '(globalThis.__addonPinProbe ??= []).push(__filename);\nmodule.exports = {};\n');
}

function fakeKordoc(dir: string): void {
	write(join(dir, "package.json"), JSON.stringify({ name: "kordoc", type: "module", exports: { ".": { import: "./dist/index.js", require: "./dist/index.cjs" } } }));
	write(join(dir, "dist", "index.cjs"), "module.exports = {};\n");
}

function fakePdfjs(dir: string): void {
	write(join(dir, "package.json"), JSON.stringify({ name: "pdfjs-dist", main: "build/pdf.mjs" }));
}

function scaffold(): { root: string; worker: URL } {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "addon-pin-")));
	roots.push(root);
	write(join(root, "out", "main", "parse-worker.mjs"), "");
	return { root, worker: pathToFileURL(join(root, "out", "main", "parse-worker.mjs")) };
}

const probe = (): string[] => (globalThis as { __addonPinProbe?: string[] }).__addonPinProbe ?? [];

describe("pinWorkerAddons", () => {
	it("loads the canvas add-on that kordoc's own pdf.js would load, the nested copy first", () => {
		const { root, worker } = scaffold();
		const kordoc = join(root, "node_modules", "kordoc");
		fakeKordoc(kordoc);
		fakePdfjs(join(kordoc, "node_modules", "pdfjs-dist"));
		fakeCanvas(join(kordoc, "node_modules", "pdfjs-dist", "node_modules", "@napi-rs", "canvas"));
		fakeCanvas(join(root, "node_modules", "@napi-rs", "canvas"));

		const pinned = pinWorkerAddons(worker);

		expect(pinned).toHaveLength(1);
		expect(pinned[0]).toContain(join("pdfjs-dist", "node_modules", "@napi-rs", "canvas"));
		expect(probe()).toEqual(pinned);
	});

	it("follows a hoisted layout, where pdfjs-dist and the canvas sit beside kordoc", () => {
		const { root, worker } = scaffold();
		fakeKordoc(join(root, "node_modules", "kordoc"));
		fakePdfjs(join(root, "node_modules", "pdfjs-dist"));
		fakeCanvas(join(root, "node_modules", "@napi-rs", "canvas"));

		const pinned = pinWorkerAddons(worker);

		expect(pinned).toEqual([join(root, "node_modules", "@napi-rs", "canvas", "index.js")]);
	});

	it("pins nothing, and does not throw, when kordoc, pdf.js or the canvas is absent", () => {
		const bare = scaffold();
		expect(pinWorkerAddons(bare.worker)).toEqual([]);

		const noPdfjs = scaffold();
		fakeKordoc(join(noPdfjs.root, "node_modules", "kordoc"));
		expect(pinWorkerAddons(noPdfjs.worker)).toEqual([]);

		const noCanvas = scaffold();
		fakeKordoc(join(noCanvas.root, "node_modules", "kordoc"));
		fakePdfjs(join(noCanvas.root, "node_modules", "pdfjs-dist"));
		expect(pinWorkerAddons(noCanvas.worker)).toEqual([]);
		expect(probe()).toEqual([]);
	});

	it("pins nothing when the canvas add-on fails to load, such as a platform with no prebuilt binary", () => {
		const { root, worker } = scaffold();
		fakeKordoc(join(root, "node_modules", "kordoc"));
		fakePdfjs(join(root, "node_modules", "pdfjs-dist"));
		const canvas = join(root, "node_modules", "@napi-rs", "canvas");
		write(join(canvas, "package.json"), JSON.stringify({ name: "@napi-rs/canvas", main: "index.js" }));
		write(join(canvas, "index.js"), 'throw new Error("no prebuilt binary");\n');

		expect(pinWorkerAddons(worker)).toEqual([]);
	});

	it("pins sharp alongside canvas (nested copy first) and pins each independently when the other fails or is absent", () => {
		const { root, worker } = scaffold();
		const kordoc = join(root, "node_modules", "kordoc");
		fakeKordoc(kordoc);
		fakePdfjs(join(kordoc, "node_modules", "pdfjs-dist"));
		fakeCanvas(join(kordoc, "node_modules", "pdfjs-dist", "node_modules", "@napi-rs", "canvas"));
		fakeSharp(join(kordoc, "node_modules", "sharp"));
		fakeSharp(join(root, "node_modules", "sharp"));

		const pinned = pinWorkerAddons(worker);

		expect(pinned).toHaveLength(2);
		expect(pinned[0]).toContain(join("pdfjs-dist", "node_modules", "@napi-rs", "canvas"));
		expect(pinned[1]).toContain(join("kordoc", "node_modules", "sharp", "lib", "index.js"));
		expect(probe()).toEqual(pinned);

		const sharpOnly = scaffold();
		fakeKordoc(join(sharpOnly.root, "node_modules", "kordoc"));
		fakeSharp(join(sharpOnly.root, "node_modules", "sharp"));

		const sharpPinned = pinWorkerAddons(sharpOnly.worker);
		expect(sharpPinned).toEqual([join(sharpOnly.root, "node_modules", "sharp", "lib", "index.js")]);
	});

	it("resolves the real install, so a kordoc or pdf.js upgrade that moves the canvas is noticed", () => {
		const real = findParseWorker(new URL("../src/main/parse-isolation.ts", import.meta.url).href);
		expect(real).not.toBeNull();

		const pinned = pinWorkerAddons(real as URL);

		expect(pinned.length).toBeGreaterThanOrEqual(1);
		expect(pinned.some((p) => p.replaceAll("\\", "/").endsWith("@napi-rs/canvas/index.js"))).toBe(true);
	});
});
