/**
 * First-run contract shared by the main process, the preload bridge, and the
 * Finder window's first-run layer (`src/renderer/src/first-run/`).
 *
 * The first run asks one thing before it reads anything: the Finder window opens
 * with the pending flag and the layer shows the folders it is about to read
 * (`folders`: Desktop, Documents and Downloads switched on; iCloud Drive and the other
 * cloud drives found on this computer switched off). The person can switch any of
 * them, then `start` takes the chosen ones and one progress bar follows while the
 * main process does the rest on its own (macOS asks for per-folder access as each
 * folder is read; refused folders are left out):
 *
 *  1. `scanning`  — pre-scans the chosen folders, which gives the index its file total;
 *  2. `planning`  — when a model can be called, smart indexing proposes generated
 *     sub-folders to leave out and every proposal is taken; without a model the
 *     app's code-folder exclusions are all there is;
 *  3. `duplicates` — the duplicate (dupey) scan, started with the folders and run beside
 *     planning; the first index waits for it (the tour's duplicate steps read its result);
 *  4. `indexing`  — writes the folders into the shared AutoRAG config in
 *     keyword-only mode (parsed mirror + MinSync's bundled SPLADE encoder; dense
 *     embedding stays opt-in in Settings) and runs the first index;
 *  5. `preparing` — picks one question from the user's own documents that keyword
 *     retrieval provably answers from that document and the real AI Search answers
 *     with a citation of it, for the guided tour; the run does not end without one;
 *  6. `ready`.
 *
 * Account and plan come at the end of the tour, never before the first index.
 */

import type { RevealLightFrame } from "./reveal-light";

/** What `pickPaths` lets the person choose. */
export type PickPathKind = "folder" | "file" | "any";

export function isPickPathKind(value: unknown): value is PickPathKind {
	return value === "folder" || value === "file" || value === "any";
}

export const ONBOARDING_CHANNELS = {
	load: "onboarding:load",
	permissions: "onboarding:permissions",
	openFullDiskAccess: "onboarding:openFullDiskAccess",
	// Full Disk Access is deferred to the features that really need it (Finder tag colours, KakaoTalk/WhatsApp/Mail).
	/** The folders the first run offers to read, before it starts. */
	folders: "onboarding:folders",
	/** The OS folder chooser, for Settings → Scope to add a folder. */
	pickFolders: "onboarding:pickFolders",
	/** Starts the setup run, or returns the one in flight / finished. */
	start: "onboarding:start",
	status: "onboarding:status",
	/** main → renderer event carrying one {@link SetupStatus}. */
	progress: "onboarding:progress",
	/** The native chooser Settings → 검색 범위 uses for paths to leave out of the index. */
	pickPaths: "onboarding:pickPaths",
	/** Sets the OS-wide desktop dimmer opacity `[0..1]` during the Ready → Finder reveal (`0` tears it down). */
	revealBackdrop: "onboarding:revealBackdrop",
	/** Pre-creates hidden desktop backdrop windows while the Ready screen is up so reveal starts without a spawn hitch. */
	revealBackdropPrewarm: "onboarding:revealBackdropPrewarm",
	complete: "onboarding:complete",
} as const;

/** Preload argument the main process adds while the first run is still pending. */
export const ONBOARDING_PENDING_FLAG = "--autorag-onboarding=1";

/**
 * Files per minute the keyword-only path sustains (documents are read and listed, never embedded).
 * With a floor of {@link NONE_MIN_MINUTES}: the folder walk and parse have a fixed cost.
 */
export const NONE_FILES_PER_MINUTE = 450;
export const NONE_MIN_MINUTES = 8;

export interface OnboardingSnapshot {
	/** True while the first run still has to happen. */
	readonly pending: boolean;
	/** False when `AUTORAG_SKIP_ONBOARDING=1` (QA lanes): the contextual tutorials stay off too. */
	readonly tutorials: boolean;
}

export interface PermissionStatus {
	/** `process.platform`. */
	readonly platform: string;
	/** macOS Full Disk Access probe (opens a TCC-protected file); null where the platform has no such gate. */
	readonly fullDiskAccess: boolean | null;
}

/** Running totals of one folder's pre-scan (supported, size-capped files outside skipped folders). */
export interface FolderScan {
	readonly path: string;
	readonly files: number;
	readonly bytes: number;
	/** Cloud placeholders (iCloud / File Provider files not downloaded yet). */
	readonly onlineOnly: number;
	readonly done: boolean;
	readonly error: string | null;
}

/** Which folder a first-run choice is; the renderer turns it into a label and an icon. */
export type FirstRunFolderKind = "desktop" | "documents" | "downloads" | "iCloudDrive" | "googleDrive" | "dropbox" | "oneDrive";

/** One folder the first run offers to read. */
export interface FirstRunFolder {
	readonly path: string;
	readonly kind: FirstRunFolderKind;
	/** Switched on before the person changes anything: the OS's own folders are, every cloud drive (iCloud Drive too) is not. */
	readonly selected: boolean;
}

export type SetupStage = "idle" | "scanning" | "planning" | "duplicates" | "indexing" | "preparing" | "ready" | "failed";

/**
 * The question the tour asks: normally written from one indexed document, returned by keyword retrieval,
 * accepted by Jev, and answered by the real AI Search agent with a citation of that document. When indexing
 * finishes cleanly on a sparse/fresh computer with too few readable documents to synthesize a personalized
 * question, `fallback` is true and `question` carries a localized default example question instead.
 */
export interface FirstRunDemo {
	readonly question: string;
	/** The document the question came from (empty string for a default fallback question). */
	readonly sourcePath: string;
	/** How long the verifying retrieval took (0 for a default fallback question). */
	readonly latencyMs: number;
	/** True when no personalized question could be generated (e.g. too few readable files) and a default example is shown. */
	readonly fallback?: boolean;
}

export interface SetupStatus {
	readonly stage: SetupStage;
	/** 0–100 across every stage; reaches 100 only at `ready`. */
	readonly progress: number;
	/** Null when unknown, or once indexing is over. */
	readonly remainingMinutes: number | null;
	/** Files the first index expects to read (pre-scan totals minus left-out folders). */
	readonly totalFiles: number;
	/** Files the first index has read so far. */
	readonly processedFiles: number;
	/** Most recently read file name, while indexing. */
	readonly recentFile: string | null;
	/** Sub-folders smart indexing left out. */
	readonly excludedFolders: number;
	/** The tour's question; can appear while indexing, and is null at `ready` when no model could be called, Jev could not be asked, or no question passed every check including a real cited answer. */
	readonly demo: FirstRunDemo | null;
	/** Why the run stopped; null unless `stage` is `failed`. */
	readonly error: string | null;
	readonly startedAt: string | null;
	readonly finishedAt: string | null;
}

export interface OnboardingBridge {
	/** True when this window opened on the first run (preload argument; `load` is authoritative). */
	readonly pending: boolean;
	load(): Promise<OnboardingSnapshot>;
	permissions(): Promise<PermissionStatus>;
	/** Opens System Settings › Privacy & Security › Full Disk Access. */
	openFullDiskAccess(): Promise<void>;
	// System Settings offers Quit & Reopen itself once Full Disk Access is toggled for a running app.
	/** The folders the first run offers, in the order they are shown. */
	folders(): Promise<readonly FirstRunFolder[]>;
	/** Opens the OS folder chooser and resolves with the chosen folders (none when cancelled). */
	pickFolders(): Promise<readonly { readonly path: string }[]>;
	/**
	 * Starts the setup run over `folders` (paths from {@link folders}; anything else is ignored), or over the
	 * folders the last run used, or the ones switched on by default, when omitted. A failed run starts again;
	 * resolves with its status right away.
	 */
	start(folders?: readonly string[]): Promise<SetupStatus>;
	status(): Promise<SetupStatus>;
	onProgress(listener: (status: SetupStatus) => void): () => void;
	/** Marks the first run done: the next launch opens the Finder straight away. */
	/**
	 * Native chooser for paths to leave out of the index (Settings → 검색 범위 → 제외 추가): folders, files, or either.
	 * "any" only shows both on macOS; Windows and Linux show a folder chooser for it, so they ask for one kind.
	 * Empty when cancelled. Absent on a remote browser, which types the path.
	 */
	pickPaths?(kind: PickPathKind): Promise<readonly string[]>;
	/**
	 * Draws one frame of the Ready → Finder reveal's light on the desktop behind the window (`src/shared/reveal-light.ts`);
	 * a frame with no dusk and no light, or `null`, removes it. Optional on remote browsers.
	 */
	setRevealBackdrop?(frame: RevealLightFrame | null): void;
	/** Pre-creates hidden desktop backdrop windows while on the Ready screen. Optional on remote browsers. */
	prewarmRevealBackdrop?(): void;
	complete(): Promise<void>;
}
