/**
 * Everything the filesystem worker answers, composed once per worker process:
 * folder listings, live watches and the change hub, Finder metadata, places,
 * the file-name index, AutoRAG index badges, and the dupey version families.
 *
 * Electron-only work stays in the main process and is reached through `host`:
 * thumbnails (`nativeImage`), the Trash / open / reveal (`shell`), and the
 * clipboard. Nothing here imports `electron`, so the module also runs under
 * plain Node (unit tests).
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { autoragConfigPath } from "../main/autorag-home";
import { isRefreshLockHeld } from "../main/refresh-lock";
import { schedulePaths } from "../main/refresh-paths";
import { Worker } from "node:worker_threads";
import type { FsClipboard, FsEnrichmentTarget, FsSearchOptions, FsTagChange, FsVersionHistoryMemberInput } from "../shared/fs-contract";
import { CONTENT_SEARCH_MAX_HITS, type ContentSearchResult } from "../shared/content-search-contract";
import { SOURCE_SEARCH_MAX_HITS } from "../shared/source-search-contract";
import type { FsWorkerConfig, FsWorkerOp } from "../shared/fs-worker-contract";
import { setAppLanguage, t } from "../shared/i18n/core";
import { isAppLanguage } from "../shared/language-contract";
import { FS_WORKER_PUSH, type WorkerHandler } from "../shared/fs-worker-protocol";
import { DUPEY_LAYER_ID, type LiveMessage } from "../shared/live-contract";
import { isNewFileFormatId } from "../shared/new-file-contract";
import { createChangeHub, type ChangeHub } from "../main/change-hub";
import { createDupeyLayer } from "../main/dupey-layer";
import type { ContentSearch } from "../main/content-search";
import type { SourceSearch } from "../main/source-search";
import type { IconProvider } from "../main/file-icon";
import { createFileNameSearch, type FileNameSearchBackend } from "../main/file-name-search";
import { buildFsEntry } from "../main/fs-entry";
import { createFsService, type FsOsClipboard, type FsShell } from "../main/fs-service";
import { createFsWatchService } from "../main/fs-watch-service";
import { createPlaces, type Places } from "../main/places";
import { createRecentsStore } from "../main/recents-store";
import { createTrashStore } from "../main/trash-store";
import { createVersionFamilyService, DEFAULT_SCAN_INTERVAL_MINUTES, type VersionFamilyService } from "../main/version-family-service";
import type { IndexStatusService } from "../main/index-status";
import { createFileVersionFamilyStore } from "../main/version-family-store";
import type { WatchBackend } from "../main/watch-backend";
import { lookupDefaultApp } from "../preview/node/default-app";
import { createLibrarianClient, type LibrarianClient } from "./librarian-client";
import { reportError } from "../main/error-report-core";
import type { LibrarianThread, LibrarianThreadData } from "./librarian-contract";
import { adaptWorker } from "./thread-port";

/** The Electron-only operations the worker asks the main process for. */
export interface FsWorkerHost {
	readonly shell: FsShell;
	readonly clipboard: FsOsClipboard;
	readonly icons: IconProvider;
}

export interface FsWorkerServiceDeps {
	readonly config: FsWorkerConfig;
	/**
	 * Starts the thread that holds everything needing `@autorag/librarian`. Defaults to the real thread, started on the first
	 * call that needs it; tests that never reach the librarian leave it out.
	 */
	readonly librarianThread?: () => LibrarianThread;
	readonly host: FsWorkerHost;
	/** Sends one push to every renderer client. */
	readonly broadcast: (name: string, payload: unknown) => void;
	/** Defaults to `@parcel/watcher`, loaded on the first watch; tests inject a fake. */
	readonly watchBackend?: WatchBackend;
	/** Defaults to the platform file-name index in the librarian thread; tests inject a stub. */
	readonly fileNameSearch?: FileNameSearchBackend;
	/** Defaults to the local document index in the librarian thread; tests inject a stub. */
	readonly contentSearch?: ContentSearch;
	/** Defaults to the datasource search in the librarian thread; tests inject a stub. */
	readonly sourceSearch?: SourceSearch;
	/** Defaults to the AutoRAG index status in the librarian thread; tests inject a stub. */
	readonly indexStatus?: IndexStatusService;
	/** Defaults to the OS places; tests inject a fixture. */
	readonly places?: Places;
	/** Defaults to the real dupey scanner; tests inject a stub. */
	readonly versionFamilies?: (deps: { readonly onChanged: () => void; readonly intervalMinutes: () => number }) => VersionFamilyService;
}

export interface FsWorkerService {
	readonly handlers: Readonly<Record<Exclude<FsWorkerOp, "diagnostics">, WorkerHandler>>;
	/** Release every native watch and stop the timers; resolves once the watcher has unsubscribed. */
	dispose(): Promise<void>;
	/** QA only: ingest an overflow batch for `dir`, as if the watcher had lost its events. */
	readonly qaOverflow: WorkerHandler;
	/**
	 * QA only: hold the named enrichment ops (`enrichEntries`,
	 * `finderMetadata`) for targets under `prefix`, so a lane can read a
	 * listing's heap without those passes racing it. Returns how many requests
	 * already wait.
	 */
	readonly qaHoldEnrichment: WorkerHandler;
	/** QA only: answer the held ops (all of them when none is named); returns how many were waiting. */
	readonly qaReleaseEnrichment: WorkerHandler;
}

function stringArg(args: readonly unknown[], index: number, label: string): string {
	const value = args[index];
	if (typeof value !== "string") throw new TypeError(`${label} must be a string`);
	return value;
}

function numberArg(args: readonly unknown[], index: number, label: string): number {
	const value = args[index];
	if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
	return value;
}

function stringsArg(args: readonly unknown[], index: number, label: string): readonly string[] {
	const value = args[index];
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new TypeError(`${label} must be an array of strings`);
	return value;
}

function isEnrichmentTarget(value: unknown): value is FsEnrichmentTarget {
	return (
		typeof value === "object" &&
		value !== null &&
		"path" in value &&
		typeof value.path === "string" &&
		"kind" in value &&
		(value.kind === "file" || value.kind === "folder") &&
		"ext" in value &&
		typeof value.ext === "string" &&
		"mtimeMs" in value &&
		typeof value.mtimeMs === "number" &&
		Number.isFinite(value.mtimeMs)
	);
}

function targetsArg(args: readonly unknown[]): readonly FsEnrichmentTarget[] {
	const value = args[0];
	if (!Array.isArray(value) || !value.every(isEnrichmentTarget)) throw new TypeError("targets must be enrichment targets");
	return value;
}

function searchOptionsArg(value: unknown): FsSearchOptions | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value === "object" && "scope" in value && typeof value.scope === "string") return { scope: value.scope };
	return {};
}

function clipboardArg(value: unknown): FsClipboard {
	if (
		typeof value === "object" &&
		value !== null &&
		"op" in value &&
		(value.op === "copy" || value.op === "cut") &&
		"paths" in value &&
		Array.isArray(value.paths) &&
		value.paths.every((path) => typeof path === "string")
	) {
		return { op: value.op, paths: value.paths };
	}
	throw new TypeError("clipboard must be { op, paths }");
}

function tagChangeArg(value: unknown): FsTagChange {
	if (
		typeof value === "object" &&
		value !== null &&
		"add" in value &&
		Array.isArray(value.add) &&
		value.add.every((name) => typeof name === "string") &&
		"remove" in value &&
		Array.isArray(value.remove) &&
		value.remove.every((name) => typeof name === "string")
	) {
		return { add: value.add, remove: value.remove };
	}
	throw new TypeError("tag change must be { add, remove }");
}

export function createFsWorkerService(deps: FsWorkerServiceDeps): FsWorkerService {
	const { config, host } = deps;
	const spawnThread = deps.librarianThread ?? (() => spawnLibrarianThread(config.userDataDir));
	const librarianDeps = {
		spawn: spawnThread,
		locations: () => fsService.locations(),
		onIndexRefreshed: (error: string | null) => deps.broadcast(FS_WORKER_PUSH.indexRefreshed, error),
		onReport: (report: Parameters<typeof reportError>[0]) => reportError(report),
	};
	// Everything that needs `@autorag/librarian` runs in a thread of its own: loading it takes ~2 s of event loop.
	// Content and datasource searches get a second lazy thread so synchronous AutoRAGLite / SQLite sidecar work can
	// never stall file-name search, index badges, or dupey scans.
	const librarian: LibrarianClient = createLibrarianClient(librarianDeps);
	// Content/datasource search runs in its own thread so synchronous queries never stall Finder badges;
	// reap it after 60 s of inactivity so low-RAM machines do not keep two ~150 MB librarian heaps forever.
	const searchLibrarian: LibrarianClient = createLibrarianClient({ ...librarianDeps, idleTimeoutMs: 60_000 });
	const places =
		deps.places ??
		createPlaces({
			...(config.homeDir === undefined ? {} : { homeDir: config.homeDir }),
			...(process.platform === "win32" && config.knownFolders !== undefined ? { knownFolders: config.knownFolders } : {}),
		});
	// On macOS/Linux `fsearch-cli` needs nothing from `@autorag/librarian`, so running it straight in the worker avoids
	// both the librarian cold-load at startup and any thread hop; Windows Everything stays on `librarian`.
	const directFileNameSearch =
		deps.fileNameSearch === undefined && process.platform !== "win32"
			? createFileNameSearch({ userDataDir: config.userDataDir, locations: () => fsService.locations() })
			: undefined;
	const fileNameSearch = deps.fileNameSearch ?? directFileNameSearch ?? librarian.fileNameSearch;
	const contentSearch = deps.contentSearch ?? searchLibrarian.contentSearch;
	const sourceSearch = deps.sourceSearch ?? searchLibrarian.sourceSearch;
	async function searchContent(query: string, limit: number, signal: AbortSignal): Promise<ContentSearchResult> {
		const outcome = await contentSearch.search(query, limit, signal);
		const rows = await Promise.all(
			outcome.hits.map(async ({ path, ...hit }) => {
				try {
					return { ...hit, entry: await buildFsEntry(path) };
				} catch {
					return null;
				}
			}),
		);
		return { state: outcome.state, hits: rows.filter((row) => row !== null) };
	}
	const fsService = createFsService({
		shell: host.shell,
		clipboard: host.clipboard,
		icons: host.icons,
		places,
		fileNameSearch,
		recents: createRecentsStore({ directory: join(config.userDataDir, "recents") }),
		trashStore: createTrashStore({ directory: join(config.userDataDir, "trash") }),
		...(config.homeDir === undefined ? {} : { homeDir: config.homeDir }),
		...(config.qaRoot === undefined ? {} : { qaRoot: config.qaRoot }),
	});
	let scanIntervalMinutes = DEFAULT_SCAN_INTERVAL_MINUTES;
	let hub: ChangeHub | null = null;
	const familyDeps = { onChanged: () => hub?.publish(DUPEY_LAYER_ID), intervalMinutes: () => scanIntervalMinutes };
	const versionFamilies =
		deps.versionFamilies?.(familyDeps) ??
		createVersionFamilyService({
			...familyDeps,
			scanDuplicates: (dir) => librarian.scanDuplicates(dir),
			indexingActive: () => isRefreshLockHeld(schedulePaths(autoragConfigPath(process.env, config.homeDir ?? homedir())).lock),
			locations: () => fsService.locations(),
			store: createFileVersionFamilyStore(join(config.userDataDir, "dupey-cache")),
			buildEntry: buildFsEntry,
		});
	const liveHub = createChangeHub({ send: (message: LiveMessage) => deps.broadcast(FS_WORKER_PUSH.live, message) });
	hub = liveHub;
	liveHub.register(createDupeyLayer(versionFamilies));
	const watch = createFsWatchService({
		backend: deps.watchBackend ?? lazyParcelBackend(),
		onBatch: (batch) => liveHub.ingest(batch),
	});
	const indexStatus: IndexStatusService = deps.indexStatus ?? librarian.indexStatus;
	// A volume mounting or a cloud account connecting re-renders the sidebar.
	const stopPlacesWatch = places.watch(() => deps.broadcast(FS_WORKER_PUSH.locationsChanged, null));
	void versionFamilies.start();
	// Warm the file-name index daemon (fsearch watch / Everything) so the first
	// search never pays the database cold-load. It is deliberately left running
	// across quits: restarting a watch over a whole-machine index re-scans every
	// monitored folder, which is exactly the cost this keep-alive avoids.
	void fileNameSearch.ensureDaemon();

	/**
	 * QA lanes only: the enrichment ops a lane is holding, the path prefix they
	 * are held for, and the requests already waiting. A held op that has not
	 * been released simply never answers (the lane quits first), which is how
	 * the 10k-file lane keeps the Finder metadata pass from spawning helpers
	 * for minutes.
	 */
	let heldPrefix: string | null = null;
	const heldOps = new Set<string>();
	const heldReleases: Array<{ readonly op: string; readonly release: () => void }> = [];
	const holdWhileTesting = (op: string, run: WorkerHandler): WorkerHandler => async (args, signal) => {
		if (heldPrefix !== null && heldOps.has(op)) {
			const prefix = heldPrefix;
			const targets = targetsArg(args);
			if (targets.some((target) => target.path.startsWith(prefix))) {
				await new Promise<void>((release) => heldReleases.push({ op, release }));
			}
		}
		return run(args, signal);
	};

	const handlers: Record<Exclude<FsWorkerOp, "diagnostics" | "qaOverflow">, WorkerHandler> = {
		listDir: (args, signal) => fsService.listDir(stringArg(args, 0, "path"), signal),
		readEntries: (args) => fsService.readEntries(stringArg(args, 0, "dir"), stringsArg(args, 1, "paths")),
		enrichEntries: holdWhileTesting("enrichEntries", (args) => fsService.enrichEntries(targetsArg(args), args[1] === true)),
		finderMetadata: holdWhileTesting("finderMetadata", (args) => fsService.finderMetadata(targetsArg(args))),
		stat: (args) => fsService.stat(stringArg(args, 0, "path")),
		details: (args) => fsService.details(stringArg(args, 0, "path")),
		previewIcon: (args) => fsService.previewIcon(stringArg(args, 0, "path"), numberArg(args, 1, "mtimeMs")),
		exists: (args) => fsService.exists(stringArg(args, 0, "path")),
		search: (args, signal) => fsService.search(stringArg(args, 0, "query"), searchOptionsArg(args[1]), signal),
		contentSearch: (args, signal) =>
			searchContent(stringArg(args, 0, "query"), typeof args[1] === "number" && Number.isInteger(args[1]) && args[1] > 0 ? Math.min(args[1], CONTENT_SEARCH_MAX_HITS) : CONTENT_SEARCH_MAX_HITS, signal),
		searchDatasources: () => sourceSearch.datasources(),
		sourceSearch: (args, signal) =>
			sourceSearch.search(
				stringArg(args, 0, "datasourceId"),
				stringArg(args, 1, "query"),
				typeof args[2] === "number" && Number.isInteger(args[2]) && args[2] > 0 ? Math.min(args[2], SOURCE_SEARCH_MAX_HITS) : SOURCE_SEARCH_MAX_HITS,
				signal,
			),
		uploadFile: (args) => {
			const data = args[2];
			if (!(data instanceof Uint8Array)) throw new TypeError("uploadFile expects bytes");
			return fsService.uploadFile(stringArg(args, 0, "directory"), stringArg(args, 1, "name"), data);
		},
		readFile: (args) => fsService.readFileBytes(stringArg(args, 0, "path")),
		locations: () => fsService.locations(),
		tags: () => fsService.tags(),
		setTags: (args) => fsService.setTags(stringsArg(args, 0, "paths"), tagChangeArg(args[1])),
		ejectLocation: (args) => fsService.ejectLocation(stringArg(args, 0, "path")),
		copy: (args) => fsService.copy(stringsArg(args, 0, "paths"), stringArg(args, 1, "destDir")),
		move: (args) => fsService.move(stringsArg(args, 0, "paths"), stringArg(args, 1, "destDir")),
		duplicate: (args) => fsService.duplicate(stringsArg(args, 0, "paths")),
		rename: (args) => fsService.rename(stringArg(args, 0, "path"), stringArg(args, 1, "newName")),
		createFolder: (args) => fsService.createFolder(stringArg(args, 0, "directory")),
		createFile: (args) => {
			const format = args[1];
			if (typeof format !== "string" || !isNewFileFormatId(format)) throw new Error(t("main.worker.unknownFormat", { format: String(format) }));
			return fsService.createFile(stringArg(args, 0, "directory"), format);
		},
		createEvidenceFolder: (args) =>
			fsService.createEvidenceFolder(
				stringsArg(args, 0, "paths"),
				typeof args[1] === "string" ? args[1] : undefined,
			),
		removeEvidenceFolder: (args) => fsService.removeEvidenceFolder(stringArg(args, 0, "folderPath")),
		trash: async (args) => {
			const result = await fsService.trash(stringsArg(args, 0, "paths"));
			if (result.ok.length > 0) {
				// A deleted duplicate must leave the version-family snapshot at once.
				// The move to the Trash already happened; a stale snapshot must not
				// turn into a failed delete for the caller.
				await versionFamilies.removePaths(result.ok).catch((error: unknown) => console.error("trash follow-up failed", error));
			}
			return result;
		},
		restoreFromTrash: (args) => fsService.restoreFromTrash(stringsArg(args, 0, "paths")),
		emptyTrash: () => fsService.emptyTrash(),
		reveal: (args) => fsService.reveal(stringArg(args, 0, "path")),
		quickLook: (args) => fsService.quickLook(stringArg(args, 0, "path")),
		open: (args) => fsService.open(stringArg(args, 0, "path")),
		openUrl: (args) => {
			if (typeof args[0] !== "string") throw new Error(t("main.worker.invalidUrl"));
			return fsService.openUrl(args[0]);
		},
		clipboardSet: (args) => fsService.clipboardSet(clipboardArg(args[0])),
		clipboardGet: () => fsService.clipboardGet(),
		undo: () => fsService.undo(),
		redo: () => fsService.redo(),
		recordCreated: (args) => {
			const operation = args[1];
			if (operation !== "extract" && operation !== "compress") throw new TypeError("operation must be extract or compress");
			return fsService.recordCreated(stringArg(args, 0, "path"), operation);
		},
		copyPathsToClipboard: (args) => fsService.copyPathsToClipboard(stringsArg(args, 0, "paths")),
		versionFamilies: () => versionFamilies.result(),
		refreshVersionFamilies: () => versionFamilies.refresh(),
		linkDerivedVersion: (args) => versionFamilies.linkDerivedVersion(stringArg(args, 0, "sourcePath"), stringArg(args, 1, "derivedPath")),
		versionHistory: (args) => {
			if (!Array.isArray(args[0])) throw new TypeError("members must be an array");
			return librarian.versionHistory(args[0] as readonly FsVersionHistoryMemberInput[]);
		},
		setScanInterval: (args) => {
			if (typeof args[0] !== "number" || !Number.isFinite(args[0])) throw new TypeError("interval must be a number of minutes");
			scanIntervalMinutes = args[0];
			versionFamilies.reschedule();
		},
		setLanguage: async (args) => {
			if (!isAppLanguage(args[0])) throw new TypeError("language must be ko, en, ja, or zh");
			await setAppLanguage(args[0]);
			// Chosen only once a thread exists; a thread started later is told on its first call.
			await Promise.all([librarian.setLanguage(args[0]), searchLibrarian.setLanguage(args[0])]);
		},
		indexStatus: (args) => indexStatus.indexStatus(stringsArg(args, 0, "paths")),
		setIndexExcluded: (args) => {
			if (typeof args[1] !== "boolean") throw new TypeError("excluded must be a boolean");
			return indexStatus.setIndexExcluded(stringArg(args, 0, "path"), args[1]);
		},
		indexMap: () => indexStatus.indexMap(),
		setWatchSet: (args) => watch.setWatchSet(stringsArg(args, 0, "dirs")),
		layers: () => {
			if (process.env.AUTORAG_FS_WATCH_DIAG === "1") console.info("[live] layers requested");
			return liveHub.resync();
		},
		defaultApp: (args) => lookupDefaultApp(stringArg(args, 0, "path")),
	};

	return {
		handlers,
		qaOverflow: (args) => liveHub.ingest({ dir: stringArg(args, 0, "dir"), changes: [], overflow: true, dirGone: false }),
		qaHoldEnrichment: (args) => {
			heldPrefix = stringArg(args, 0, "prefix");
			const ops = Array.isArray(args[1]) ? args[1].filter((op): op is string => typeof op === "string") : [];
			heldOps.clear();
			for (const op of ops.length > 0 ? ops : ["enrichEntries", "finderMetadata"]) heldOps.add(op);
			return heldReleases.length;
		},
		qaReleaseEnrichment: (args) => {
			const named = Array.isArray(args[0]) ? new Set(args[0].filter((op): op is string => typeof op === "string")) : new Set<string>();
			const releasing = named.size > 0 ? named : new Set(heldOps);
			for (const op of releasing) heldOps.delete(op);
			// Keep the prefix while another op stays held; a later hold sets it again.
			if (heldOps.size === 0) heldPrefix = null;
			let released = 0;
			for (const waiting of [...heldReleases]) {
				if (!releasing.has(waiting.op)) continue;
				heldReleases.splice(heldReleases.indexOf(waiting), 1);
				waiting.release();
				released += 1;
			}
			return released;
		},
		async dispose() {
			stopPlacesWatch();
			versionFamilies.stop();
			// The index daemon (Everything / fsearch) is a separate OS process that
			// outlives the app unless asked to exit; left running it pins userData.
			// The librarian thread owns the real one: its shutdown stops the daemon and lets the librarian end the MinSync
			// children it started, in one call. That runs beside the watch release, not after it, because main bounds the
			// whole dispose (QUIT_DISPOSE_MS) and kills the worker, and the daemon with a stop still in flight, at the limit.
			// `stop()` reports its own failures, so it cannot block the watch release.
			await Promise.all([
				watch.dispose(),
				// A direct or test-injected index stops itself; the Windows one stops inside `librarian`'s shutdown below.
				(deps.fileNameSearch ?? directFileNameSearch)?.stop() ?? Promise.resolve(),
				librarian.dispose(),
				searchLibrarian.dispose(),
				fsService.disposeEvidenceFolders?.() ?? Promise.resolve(),
			]);
		},
	};
}

const LIBRARIAN_THREAD_FILE = "librarian-thread.mjs";

/**
 * The real librarian thread: the build entry `librarian-thread.mjs` beside the fs worker's own. The name stays out of a
 * literal `new URL("./...", import.meta.url)` so the bundler does not try to resolve it as a source file.
 */
function spawnLibrarianThread(userDataDir: string): LibrarianThread {
	const worker = new Worker(new URL(LIBRARIAN_THREAD_FILE, import.meta.url), { workerData: { userDataDir } satisfies LibrarianThreadData });
	// Never keep the worker's event loop alive: the worker ends by being killed, and the thread with it.
	worker.unref();
	return {
		port: adaptWorker(worker),
		onExit: (listener) => {
			let error: Error | null = null;
			worker.once("error", (reason: unknown) => {
				error = reason instanceof Error ? reason : new Error(String(reason));
			});
			worker.once("exit", (code) => listener(code, error));
		},
		terminate: async () => {
			await worker.terminate();
		},
	};
}

/**
 * `@parcel/watcher` is a native module: load it on the first watch, so a
 * worker that never watches (a test, a crash-looping start) never maps it.
 */
function lazyParcelBackend(): WatchBackend {
	let backend: Promise<WatchBackend> | null = null;
	return {
		async subscribe(dir, onEvents, onError) {
			backend ??= import("../main/watch-backend").then((module) => module.createParcelWatchBackend());
			return (await backend).subscribe(dir, onEvents, onError);
		},
	};
}
