import type { Dirent } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { CliConfig } from "@autorag/librarian/core";
import type { IndexingMode, IndexingTier } from "../shared/local-embedding-spec";
import { DEFAULT_CODE_FOLDER_NAMES, isJsonObject } from "../shared/settings-contract";
import { findFfmpeg } from "./ffmpeg";
import { embedderKind, learnedBatchSize } from "./embedding-batch";
import { DEFAULT_FILE_TIMEOUT_MS, kordocDefaultParse, withFileTimeout } from "./file-timeout";
import { readCurrentIndexingTier } from "./hardware-probe";
import { sharedParsePool } from "./parse-isolation";
import { withIndexingPoliciesApplied } from "./indexing-policy";
import { launchTiedToParent } from "./tied-launch";
import { withSemanticPolicyApplied } from "./semantic-policy";

/**
 * App-owned indexing policy: automatically omit code/dependency directories
 * (node_modules, .git, build output, virtualenvs, caches) and every dot-folder
 * from each retrieval method the app triggers. Dot-folders are always omitted,
 * with no setting; the code-folder opt-out and folder list live in the user
 * config so they survive across surfaces, and the librarian itself never sees
 * these keys. The librarian only skips a short built-in list of directory names
 * and matches excluded paths by exact directory, so the app finds the
 * directories itself and hands them over as `excludePaths`.
 */

export interface AppIndexingSettings {
	readonly excludeCodeFolders: boolean;
	readonly codeFolderNames: readonly string[];
	/** Per-file parse budget; a file over it is skipped. */
	readonly fileTimeoutMs: number;
	/**
	 * Off means keyword-only: nothing is embedded and no semantic or hybrid method
	 * answers (see `semantic-policy`). Anything but an explicit `false` keeps it on.
	 */
	readonly semanticSearch: boolean;
	/**
	 * Which local MinSync indexing tier to run: `"auto"` (default: probes host RAM, CPU cores,
	 * and GPU/Apple Silicon), `"bm25-only"`, `"sparse+bm25"`, or `"full"`.
	 */
	readonly indexingMode: IndexingMode;
}

const VALID_INDEXING_MODES: ReadonlySet<string> = new Set(["auto", "bm25-only", "sparse+bm25", "full"]);

/** Read `appIndexing` from a raw config object, applying defaults. */
export function readAppIndexing(raw: Record<string, unknown>): AppIndexingSettings {
	const block = isJsonObject(raw.appIndexing) ? raw.appIndexing : {};
	const excludeCodeFolders = typeof block.excludeCodeFolders === "boolean" ? block.excludeCodeFolders : true;
	const names =
		Array.isArray(block.codeFolderNames) && block.codeFolderNames.every((name) => typeof name === "string" && name.length > 0)
			? (block.codeFolderNames as string[])
			: [...DEFAULT_CODE_FOLDER_NAMES];
	const fileTimeoutMs =
		typeof block.fileTimeoutMs === "number" && Number.isInteger(block.fileTimeoutMs) && block.fileTimeoutMs > 0
			? block.fileTimeoutMs
			: DEFAULT_FILE_TIMEOUT_MS;
	const semanticSearch = block.semanticSearch !== false;
	const indexingMode: IndexingMode =
		typeof block.indexingMode === "string" && VALID_INDEXING_MODES.has(block.indexingMode)
			? (block.indexingMode as IndexingMode)
			: "auto";
	return { excludeCodeFolders, codeFolderNames: names, fileTimeoutMs, semanticSearch, indexingMode };
}

/**
 * Runaway guards for the discovery walk, not tuning knobs. The librarian's own
 * refresh walks every file with no limit, so an exclusion list built from a
 * truncated walk silently lets everything past the cut through: a 20k-entry cap
 * found 87 of the 284 dot-folders under one real Downloads folder.
 */
const MAX_SCANNED_ENTRIES = 2_000_000;
const MAX_DEPTH = 64;

/** How long a finished walk is reused by callers that are not a refresh (every search and index badge asks). */
const DISCOVERY_TTL_MS = 5 * 60_000;

/**
 * Collect directories to exclude; never follows symlinks and guards cycles.
 * Asynchronous: the walk reads every directory entry, which must never block the
 * Electron main thread (every IPC and window event shares it).
 */
async function discoverExcludedDirectories(root: string, names: ReadonlySet<string>, result: Set<string>): Promise<void> {
	const queue: Array<{ readonly dir: string; readonly depth: number }> = [{ dir: root, depth: 0 }];
	const visitedRealPaths = new Set<string>();
	let scanned = 0;
	for (let head = 0; head < queue.length && scanned < MAX_SCANNED_ENTRIES; head += 1) {
		const current = queue[head];
		if (current === undefined) break;
		let entries: Dirent[];
		try {
			entries = await readdir(current.dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (scanned >= MAX_SCANNED_ENTRIES) break;
			scanned += 1;
			if (!entry.isDirectory()) continue;
			const child = join(current.dir, entry.name);
			if (names.has(entry.name.toLowerCase()) || entry.name.startsWith(".")) {
				result.add(child);
				continue;
			}
			if (current.depth >= MAX_DEPTH) continue;
			let real: string;
			try {
				real = await realpath(child);
			} catch {
				continue;
			}
			if (visitedRealPaths.has(real)) continue;
			visitedRealPaths.add(real);
			queue.push({ dir: child, depth: current.depth + 1 });
		}
	}
}

const discoveryCache = new Map<string, { readonly at: number; readonly found: Promise<readonly string[]> }>();

/** Drop every remembered walk (tests, and anything that changed the folder tree on purpose). */
export function clearDiscoveryCache(): void {
	discoveryCache.clear();
}

/**
 * Directories to exclude under `roots`. A refresh walks fresh; every other
 * caller reuses a recent walk of the same roots and rules, and concurrent
 * callers share the one walk in flight.
 */
function discoverExcluded(roots: readonly string[], names: ReadonlySet<string>, fresh: boolean): Promise<readonly string[]> {
	const key = JSON.stringify([[...roots].sort(), [...names].sort()]);
	const cached = discoveryCache.get(key);
	if (!fresh && cached !== undefined && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.found;
	const found = (async (): Promise<readonly string[]> => {
		const result = new Set<string>();
		for (const root of roots) await discoverExcludedDirectories(root, names, result);
		return [...result];
	})();
	discoveryCache.set(key, { at: Date.now(), found });
	found.catch(() => {
		if (discoveryCache.get(key)?.found === found) discoveryCache.delete(key);
	});
	return found;
}

/** Where automatic exclusions can and cannot be forwarded. */
export interface AppIndexingCapabilities {
	readonly parsed: boolean;
	readonly minsync: boolean;
	/** Jikji already skips dot-folders by default (verified: it only descends into them with `--include-hidden`). */
	readonly jikji: boolean;
	/** Everything stores only `.autorag` excludes; arbitrary folders are not forwarded. */
	readonly everything: boolean;
	/** FSearch stores only `.autorag` excludes; arbitrary folders are not forwarded. */
	readonly fsearch: boolean;
}

export const APP_INDEXING_CAPABILITIES: AppIndexingCapabilities = {
	parsed: true,
	minsync: true,
	jikji: true,
	everything: false,
	fsearch: false,
};

export interface ApplyAppIndexingOptions {
	/** Walk the search paths again instead of reusing a recent walk. Refreshes pass true. */
	readonly fresh?: boolean;
	/** Config file path; when given, the embedding batch size a past refresh learned is applied. */
	readonly configPath?: string;
	/** Optional pre-resolved indexing tier override (primarily for tests). */
	readonly indexingTier?: IndexingTier;
	/** The `ffmpeg` audio and video search needs, if the machine has one (default: look for it). Tests inject it. */
	readonly ffmpeg?: () => string | undefined;
	/** Defaults to process.platform. Tests inject it. */
	readonly platform?: NodeJS.Platform;
}

/**
 * Resolve the config the app actually runs with: parsed/MinSync get absolute
 * `excludePaths`, Jikji gets `--exclude` globs, and the features the app never
 * runs (OCR, Jikji's media index) are pinned off, see `indexing-policy`.
 * Existing exclusion values are kept, so adding this feature never drops a
 * user's earlier exclusions.
 */
export async function applyAppIndexing(
	input: CliConfig,
	raw: Record<string, unknown>,
	options: ApplyAppIndexingOptions = {},
): Promise<CliConfig> {
	const { configPath } = options;
	const settings = readAppIndexing(raw);
	const tier: IndexingTier =
		options.indexingTier ??
		(settings.indexingMode === "auto" ? (await readCurrentIndexingTier()).tier : settings.indexingMode);
	const config = withSemanticPolicyApplied(withIndexingPoliciesApplied(input), settings.semanticSearch, tier);
	const excluded = new Set<string>(config.excludePaths ?? []);
	// AutoRAG's own state directories are product output, never corpus.
	for (const root of [...config.searchPaths, config.workspacePath]) excluded.add(join(root, ".autorag"));
	const names = settings.excludeCodeFolders ? settings.codeFolderNames.map((name) => name.toLowerCase()) : [];
	const found = await discoverExcluded(config.searchPaths, new Set(names), options.fresh === true);
	for (const dir of found) excluded.add(dir);
	const excludePaths = [...excluded];

	let jikji = config.jikji;
	if (settings.excludeCodeFolders && jikji !== false && jikji !== undefined) {
		const globs = settings.codeFolderNames.map((name) => `**/${name}/**`);
		const existing = Array.isArray(jikji.exclude) ? jikji.exclude.filter((value): value is string => typeof value === "string") : [];
		jikji = { ...jikji, exclude: [...new Set([...existing, ...globs])] };
	}
	// Every parse of a local file carries the per-file budget: a file that hangs is killed and skipped, not waited on.
	const kordoc = isJsonObject(config.parserOptions?.kordoc) ? config.parserOptions.kordoc : {};
	// A hard kill needs the parse to run on a thread: only a caller-supplied parse (a function, never from the JSON config) stays in-process.
	const inProcess = withFileTimeout(typeof kordoc.parse === "function" ? (kordoc.parse as typeof kordocDefaultParse) : kordocDefaultParse, settings.fileTimeoutMs);
	const parse = typeof kordoc.parse === "function" ? inProcess : sharedParsePool(settings.fileTimeoutMs, inProcess).parse;
	// Include standalone images in the parser registry (and therefore Finder index badges + Index Map) whenever
	// multimodal embeddings (`native-multimodal:*`) or opt-in Stage-2 visual parsing is enabled, unless explicitly opted out.
	const embedderId = config.minSync?.embedder?.id;
	const multimodalEmbedder = typeof embedderId === "string" && embedderId.startsWith("native-multimodal:");
	const visualParseRaw = raw.visualParse;
	const visualParseEnabled =
		isJsonObject(visualParseRaw) && visualParseRaw.enabled !== false && (visualParseRaw.extractor !== undefined || visualParseRaw.ocr !== undefined);
	const autoIncludeImages =
		(config.parserOptions as Record<string, unknown> | undefined)?.images === undefined && (multimodalEmbedder || visualParseEnabled);
	// Standalone audio and video are indexed as time windows only with the multimodal embedder, which the machine is
	// judged able to run (the settings page offers it only then), and with an ffmpeg to cut them.
	const autoIncludeMedia =
		(config.parserOptions as Record<string, unknown> | undefined)?.media === undefined &&
		multimodalEmbedder &&
		(options.ffmpeg ?? (() => findFfmpeg({ env: process.env, platform: process.platform })))() !== undefined;
	const parserOptions = {
		...config.parserOptions,
		...(autoIncludeImages ? { images: true } : {}),
		...(autoIncludeMedia ? { media: true } : {}),
		kordoc: { ...kordoc, parse },
	};
	// Every refresh on Windows starts the workspace's Everything instance. The librarian launches it detached so it keeps
	// watching between CLI calls; in the app it would outlive every quit and pin the workspace folder, so the app's
	// process owns it. Like kordoc's parse above, the launcher is a function only a host can put in the config.
	const everything =
		(options.platform ?? process.platform) === "win32" && config.everything !== false
			? { ...config.everything, launch: launchTiedToParent }
			: config.everything;
	const base = { ...config, excludePaths, parserOptions, ...(everything === undefined ? {} : { everything }) };
	const withExcludes = jikji === undefined ? base : { ...base, jikji };
	return configPath === undefined ? withExcludes : withLearnedEmbeddingBatch(withExcludes, configPath);
}

/**
 * A refresh that once timed out on the embedding gateway learned a smaller batch
 * for this embedder kind (see `embedding-batch`); every later run starts there.
 */
function withLearnedEmbeddingBatch(config: CliConfig, configPath: string): CliConfig {
	const embedder = config.minSync?.embedder;
	const learned = learnedBatchSize(configPath, embedderKind(embedder));
	if (learned === null) return config;
	return { ...config, minSync: { ...config.minSync, embedder: { ...embedder, batchSize: learned } } };
}
