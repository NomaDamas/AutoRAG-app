import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * Keeps the native add-on kordoc's pdf.js loads from being unloaded while the app runs.
 *
 * `@napi-rs/canvas` (skia) starts threads of its own, a tokio runtime, the first
 * time a worker uses it. Tearing a parse worker down (`terminate()`, which the
 * pool does on every timeout, recycle and idle period) closes that worker's
 * Node environment, and the last environment to close unloads the library. The
 * runtime's threads are not stopped with it: one wakes from its wait, returns
 * into code that is no longer mapped, and takes the whole process down with an
 * access violation (0xc0000005 in `skia.win32-x64-msvc.node_unloaded`).
 *
 * Measured on Windows with the real parse worker: Electron 45 crashed 3 of 3
 * runs of 40 spawn-parse-terminate cycles, Node 24 crashed 1 of 3; with the
 * add-on also loaded on the host thread, whose environment never closes,
 * neither crashed in 6 runs. The library stays mapped, so a thread that wakes
 * late runs real code.
 *
 * It resolves the add-on the way pdf.js does: kordoc's own copy of pdf.js, and
 * from there the canvas, which may be nested under it or hoisted.
 */
export function pinWorkerAddons(workerUrl: URL): readonly string[] {
	try {
		const fromWorker = createRequire(fileURLToPath(workerUrl));
		const kordoc = fromWorker.resolve("kordoc");
		const pdfjs = createRequire(kordoc).resolve("pdfjs-dist/package.json");
		const canvasRequire = createRequire(pdfjs);
		const canvas = canvasRequire.resolve("@napi-rs/canvas");
		canvasRequire(canvas);
		return [canvas];
	} catch {
		// No add-on to pin, or it cannot load on this platform: pdf.js then runs without it, as before.
		return [];
	}
}
