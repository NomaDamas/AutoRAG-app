import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * Keeps native add-ons loaded by kordoc's parse worker (`@napi-rs/canvas` via
 * pdf.js and `sharp` / libvips) from being unloaded while the app runs.
 *
 * Both `@napi-rs/canvas` (skia / tokio runtime) and `sharp` (libvips threadpool)
 * start native threads the first time a worker uses them. Tearing a parse worker
 * down (`terminate()`, which the pool does on every timeout, recycle and idle
 * period) closes that worker's Node environment, and the last environment to
 * close unloads the library. The native threads are not stopped with it: one
 * wakes from its wait, returns into code that is no longer mapped, and takes the
 * whole process down with an access violation (0xc0000005 in `*.node_unloaded`).
 *
 * Measured on Windows with the real parse worker: Electron 45 crashed 3 of 3
 * runs of 40 spawn-parse-terminate cycles without pinning, and crashed at 524 s
 * into a 42.45 GB HippoCamp corpus when sharp was not pinned alongside canvas.
 * With each add-on also loaded on the host thread, whose environment never
 * closes, the library stays mapped so late-waking threads run real code.
 */
export function pinWorkerAddons(workerUrl: URL): readonly string[] {
	let kordoc: string;
	try {
		const fromWorker = createRequire(fileURLToPath(workerUrl));
		kordoc = fromWorker.resolve("kordoc");
	} catch {
		return [];
	}

	const fromKordoc = createRequire(kordoc);
	const pinned: string[] = [];

	try {
		const pdfjs = fromKordoc.resolve("pdfjs-dist/package.json");
		const canvasRequire = createRequire(pdfjs);
		const canvas = canvasRequire.resolve("@napi-rs/canvas");
		canvasRequire(canvas);
		pinned.push(canvas);
	} catch {
		// No canvas add-on to pin, or it cannot load on this platform.
	}

	try {
		const sharp = fromKordoc.resolve("sharp");
		fromKordoc(sharp);
		pinned.push(sharp);
	} catch {
		// No sharp add-on to pin, or it cannot load on this platform.
	}

	return pinned;
}
