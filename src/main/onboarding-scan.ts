import type { Dir } from "node:fs";
import { opendir, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import type { ParserRegistry } from "@autorag/librarian";
import type { FolderScan } from "../shared/onboarding-contract";
import { DEFAULT_CODE_FOLDER_NAMES } from "../shared/settings-contract";
import { loadDazziNativeCore } from "./dazzi-native-core";

/**
 * The folder pre-scan behind the folders step. It walks each candidate the same
 * way the parsed refresh will (skipping code/dependency dirs, unsupported
 * extensions, and oversize sources) so the "N개 · X GB · 약 M분" the user sees
 * before committing matches what the first index actually processes.
 *
 * The walk is asynchronous and cancellable — a home folder can hold hundreds of
 * thousands of entries, and it must never block the Electron main thread that
 * every IPC and window event shares.
 */

/**
 * Directories the walk never descends into. The first block duplicates the
 * librarian's parsed-refresh skip set (it is not a public export); the rest are
 * the app's own code/dependency dirs, so the count never includes node_modules
 * or build output the index will exclude anyway.
 */
export const SCAN_SKIP_DIR_NAMES: Readonly<Record<string, true>> = {
	".autorag": true,
	".git": true,
	".jikji": true,
	".cache": true,
	".venv": true,
	"__pycache__": true,
	node_modules: true,
	dist: true,
	build: true,
	target: true,
	".Trash": true,
	".Spotlight-V100": true,
	".DocumentRevisions-V100": true,
	".fseventsd": true,
	CacheStorage: true,
	"Service Worker": true,
	"Code Cache": true,
	GPUCache: true,
	GrShaderCache: true,
	ShaderCache: true,
	...Object.fromEntries(DEFAULT_CODE_FOLDER_NAMES.map((name) => [name, true as const])),
};

/** Supported extensions (lower-case, with the leading dot) from a parser registry. */
export function supportedExtensionsFromRegistry(registry: ParserRegistry): Set<string> {
	const extensions = new Set<string>();
	for (const parser of registry.list()) {
		for (const extension of parser.extensions) extensions.add(extension.toLowerCase());
	}
	return extensions;
}

export interface FolderScanOptions {
	/** Lower-case extensions with the leading dot; a file with none is not corpus. */
	readonly supportedExtensions: ReadonlySet<string>;
	readonly skipDirNames?: Readonly<Record<string, true>>;
	/** Sources larger than this are not parsed by the refresh either. */
	readonly maxSourceBytes: number;
	/** Per-extension caps (lower-case, with the dot) that replace `maxSourceBytes` for that format, such as the librarian's larger PDF cap. */
	readonly maxBytesByExtension?: Readonly<Record<string, number>>;
	/** Bound the walk so a giant tree cannot run unbounded. */
	readonly maxEntries?: number;
	/** How often running totals are pushed to the renderer. */
	readonly throttleMs?: number;
	/** Absolute paths of macOS/Windows cloud placeholders; excluded from `files`. */
	readonly datalessPaths?: ReadonlySet<string>;
	readonly now?: () => number;
}

const DEFAULT_MAX_ENTRIES = 200_000;

/** The per-extension caps with lower-case keys, or null when there are none (so the native call stays as it was). */
export function normalizedCaps(caps: Readonly<Record<string, number>> | undefined): Record<string, number> | null {
	if (caps === undefined) return null;
	const entries = Object.entries(caps).map(([extension, limit]) => [extension.toLowerCase(), limit] as const);
	return entries.length === 0 ? null : Object.fromEntries(entries);
}

/** Walk one folder and report supported, size-capped file totals. */
export async function scanFolder(
	root: string,
	options: FolderScanOptions,
	emit: (scan: FolderScan) => void,
	signal: AbortSignal,
): Promise<FolderScan> {
	const skip = options.skipDirNames ?? SCAN_SKIP_DIR_NAMES;
	const throttleMs = options.throttleMs ?? 150;
	const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
	const now = options.now ?? Date.now;
	const dataless = options.datalessPaths;
	let files = 0;
	let bytes = 0;
	let onlineOnly = 0;
	let scanned = 0;
	let lastEmit = 0;
	let error: string | null = null;

	const snapshot = (done: boolean): FolderScan => ({ path: root, files, bytes, onlineOnly, done, error });
	const emitThrottled = (): void => {
		const at = now();
		if (at - lastEmit < throttleMs) return;
		lastEmit = at;
		emit(snapshot(false));
	};

	const caps = normalizedCaps(options.maxBytesByExtension);
	const native = !signal.aborted ? loadDazziNativeCore() : null;
	// A native addon that predates per-extension caps would ignore them and miscount, so it is skipped then.
	if (native !== null && (caps === null || native.SUPPORTS_EXTENSION_LIMITS === true)) {
		const control = new native.WalkControl();
		const onAbort = (): void => control.cancel();
		signal.addEventListener("abort", onAbort, { once: true });
		// Poll the worker's atomic counters at `throttleMs` so the folders step still streams running totals on giant trees.
		const poller =
			throttleMs > 0
				? setInterval(() => {
						const live = control.snapshot();
						if (live.files !== files || live.bytes !== bytes || live.onlineOnly !== onlineOnly) {
							files = live.files;
							bytes = live.bytes;
							onlineOnly = live.onlineOnly;
							emit(snapshot(false));
						}
					}, throttleMs)
				: null;
		try {
			const result = await native.scanFolderNative(
				root,
				[...options.supportedExtensions],
				Object.keys(skip).map((name) => name.toLowerCase()),
				options.maxSourceBytes,
				maxEntries,
				dataless === undefined ? null : [...dataless],
				control,
				caps,
			);
			files = result.files;
			bytes = result.bytes;
			onlineOnly = result.onlineOnly;
			const final = snapshot(true);
			emit(final);
			return final;
		} catch (caught) {
			console.warn(`[dazzi-core] scanFolderNative failed for ${root}, falling back to JS:`, caught instanceof Error ? caught.message : caught);
			// Reset partial counters and fall through to emergency JS walk below.
			files = 0;
			bytes = 0;
			onlineOnly = 0;
		} finally {
			if (poller !== null) clearInterval(poller);
			signal.removeEventListener("abort", onAbort);
		}
	}

	const queue: string[] = [root];
	try {
		for (let head = 0; head < queue.length; head += 1) {
			if (signal.aborted) break;
			const dir = queue[head] as string;
			let handle: Dir;
			try {
				handle = await opendir(dir);
			} catch {
				continue;
			}
			for await (const entry of handle) {
				if (signal.aborted || scanned >= maxEntries) break;
				scanned += 1;
				const full = join(dir, entry.name);
				if (entry.isDirectory()) {
					// Matches the refresh, which excludes every dot-folder (app-indexing).
					if (entry.name.startsWith(".") || skip[entry.name.toLowerCase()] === true) continue;
					queue.push(full);
					continue;
				}
				if (!entry.isFile()) continue;
				const extension = extname(entry.name).toLowerCase();
				if (!options.supportedExtensions.has(extension)) continue;
				let size: number;
				try {
					size = (await stat(full)).size;
				} catch {
					continue;
				}
				if (size > (caps?.[extension] ?? options.maxSourceBytes)) continue;
				if (dataless?.has(full) === true) onlineOnly += 1;
				else {
					files += 1;
					bytes += size;
				}
				emitThrottled();
			}
		}
	} catch (caught) {
		error = caught instanceof Error ? caught.message : String(caught);
	}
	if (signal.aborted) error = error ?? null;
	const final = snapshot(true);
	emit(final);
	return final;
}

export interface FolderScanCoordinatorDeps {
	readonly options: FolderScanOptions;
	/** macOS: absolute dataless-placeholder paths under a root (one batched `find`). */
	readonly listDatalessPaths?: (root: string) => Promise<ReadonlySet<string>>;
	readonly emit: (scan: FolderScan) => void;
}

export interface FolderScanCoordinator {
	/**
	 * Start (or re-emit) a scan per path; resolves once every requested scan has
	 * finished, so the first run can wait for the file total it feeds. Totals
	 * stream through `emit` while it walks.
	 */
	start(paths: readonly string[]): Promise<void>;
	/** Re-emit a cached scan already finished; nothing when it never ran. */
	cached(path: string): FolderScan | undefined;
	/** Sum of the given folders' finished scans, for the indexing ETA denominator. */
	totalFiles(paths: readonly string[]): number;
	cancelAll(): void;
	dispose(): void;
}

export function createFolderScanCoordinator(deps: FolderScanCoordinatorDeps): FolderScanCoordinator {
	const results = new Map<string, FolderScan>();
	const running = new Map<string, AbortController>();
	/** One promise per path with a scan in flight, so a second `start` waits for the first rather than racing it. */
	const pending = new Map<string, Promise<void>>();

	async function run(path: string, controller: AbortController): Promise<void> {
		try {
			const datalessPaths = deps.listDatalessPaths === undefined ? undefined : await deps.listDatalessPaths(path);
			await scanFolder(
				path,
				datalessPaths === undefined ? deps.options : { ...deps.options, datalessPaths },
				(scan) => {
					if (scan.done) results.set(path, scan);
					deps.emit(scan);
				},
				controller.signal,
			);
		} catch (error) {
			console.error(`[onboarding] folder scan failed for ${path}:`, error);
		} finally {
			running.delete(path);
			pending.delete(path);
		}
	}

	return {
		start: async (paths) => {
			const waits: Promise<void>[] = [];
			for (const path of paths) {
				const cached = results.get(path);
				if (cached !== undefined) {
					deps.emit(cached);
					continue;
				}
				const inFlight = pending.get(path);
				if (inFlight !== undefined) {
					waits.push(inFlight);
					continue;
				}
				const controller = new AbortController();
				running.set(path, controller);
				const promise = run(path, controller);
				pending.set(path, promise);
				waits.push(promise);
			}
			await Promise.all(waits);
		},
		cached: (path) => results.get(path),
		totalFiles: (paths) => {
			let total = 0;
			for (const path of paths) total += results.get(path)?.files ?? 0;
			return total;
		},
		cancelAll: () => {
			for (const controller of running.values()) controller.abort();
			running.clear();
			pending.clear();
		},
		dispose: () => {
			for (const controller of running.values()) controller.abort();
			running.clear();
			pending.clear();
			results.clear();
		},
	};
}
