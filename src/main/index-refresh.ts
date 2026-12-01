import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AutoRAGLite, type AutoRAGRefreshResult, type RefreshMethod } from "@autorag/librarian";
import { readRawConfigObject, resolveConfigPath, resolveConfigReadOnly, type CliConfig } from "@autorag/librarian/core";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readDazziPlanCredential } from "./dazzi-plan-credential";
import type { ConfigRefreshDiagnostic, ConfigRefreshResult } from "../shared/settings-contract";
import { APP_INDEXING_CAPABILITIES, applyAppIndexing, readAppIndexing } from "./app-indexing";
import { preflightEmbedder } from "./embedder-preflight";
import {
	embedderKind,
	isEmbeddingTimeout,
	smallerBatchSize,
	saveLearnedBatchSize,
	startingBatchSize,
} from "./embedding-batch";
import { ensureEmbeddingForConfig, localModelMissing } from "./embedding-daemon";
import { readCurrentIndexingTier } from "./hardware-probe";
import { ensureMessengerConfigsFor } from "./messenger-config";
import { takeSharedParseFailures } from "./parse-isolation";
import { runWithRecovery } from "./refresh-recovery";
import { findUnavailableRoots } from "./search-roots";
import { runWithoutSemanticIndexing } from "./semantic-policy";
import { t } from "../shared/i18n/core";
import { refreshFailureReport, reportError } from "./error-report-core";

/**
 * The single AutoRAG index-refresh path shared by Settings (manual refresh) and
 * onboarding (the first index run). Both resolve the one config every surface
 * (CLI, TUI, serve, this app) reads, apply the app's code-folder exclusions, and
 * run the same AutoRAGLite methods, so their diagnostics and semantics never
 * drift apart.
 */
export interface AutoragRefreshDeps {
	readonly env: NodeJS.ProcessEnv;
	readonly cwd: string;
	/** Test seam: waits between retries of a transient file error; production uses `RECOVERY_BACKOFF_MS`. */
	readonly recoveryBackoffMs?: readonly number[];
	/** Test seam for the embedder preflight request; production uses the global `fetch`. */
	readonly preflightFetch?: typeof fetch;
}

export const REFRESH_METHODS: Record<string, true> = {
	parsed: true,
	visual: true,
	minsync: true,
	datasources: true,
	jikji: true,
	everything: true,
	fsearch: true,
};

/** Stage 1 (default/onboarding) refresh: fast base parsing + MinSync only. */
export const LOCAL_REFRESH_METHODS: readonly RefreshMethod[] = ["parsed", "minsync"];

/** Stage 2 (opt-in) advanced visual parsing: keeps Stage 1 mirrors intact and builds VLM/OCR mirrors on top. */
export const VISUAL_REFRESH_METHODS: readonly string[] = ["visual", "minsync"];

/** The config resolver input shared by every helper here. */
export function configInput(deps: AutoragRefreshDeps): { flags: Record<string, never>; env: NodeJS.ProcessEnv; cwd: string } {
	return { flags: {}, env: deps.env, cwd: deps.cwd };
}

/**
 * The config the app actually runs with: raw config read, `appIndexing`
 * exclusions already applied. Onboarding reads the workspace path from here so
 * progress files land where AutoRAGLite wrote them.
 */
export async function resolveEffectiveConfig(
	deps: AutoragRefreshDeps,
): Promise<{ readonly configPath: string; readonly raw: Record<string, unknown>; readonly config: CliConfig }> {
	const input = configInput(deps);
	const configPath = resolveConfigPath(input).configPath;
	const raw = existsSync(configPath) ? readRawConfigObject(configPath) : {};
	const config = await applyAppIndexing(resolveConfigReadOnly(input), raw);
	return { configPath, raw, config };
}

/**
 * Manual index refresh from Settings; returns diagnostics instead of throwing for known failures.
 * A failed run is reported here, so every caller (Settings, onboarding, the Finder checkbox in the
 * fs worker) reports the same way.
 */
export async function refreshAutoragIndex(deps: AutoragRefreshDeps, methods?: readonly string[]): Promise<ConfigRefreshResult> {
	const context: { excludePathsCount?: number; failedPhase?: string } = {};
	const result = await runRefresh(deps, methods, context);
	const report = refreshFailureReport(result, context);
	if (report !== null) reportError(report);
	return result;
}

async function runRefresh(
	deps: AutoragRefreshDeps,
	methods?: readonly string[],
	context?: { excludePathsCount?: number; failedPhase?: string },
): Promise<ConfigRefreshResult> {
	const requested = methods ?? LOCAL_REFRESH_METHODS;
	const invalid = requested.filter((method) => REFRESH_METHODS[method] !== true);
	if (invalid.length > 0) throw new Error(`Unknown refresh method(s): ${invalid.join(", ")}`);
	if (requested.length === 0) throw new Error("At least one refresh method is required");
	const input = configInput(deps);
	const configPath = resolveConfigPath(input).configPath;
	const raw = existsSync(configPath) ? readRawConfigObject(configPath) : {};
	// Keyword-only mode still runs MinSync: as a sparse-only index (`withSemanticPolicyApplied`), it needs no dense model.
	const indexing = readAppIndexing(raw);
	const semantic = indexing.semanticSearch;
	const selected = requested as readonly RefreshMethod[];
	// Only the `full` tier embeds densely. `sparse+bm25` and `bm25-only` (a machine under 16 GiB RAM or under 4 cores)
	// run MinSync with no dense model, so a missing download must not stop them: that machine is not offered the download.
	const tier = indexing.indexingMode === "auto" ? (await readCurrentIndexingTier(deps.env)).tier : indexing.indexingMode;
	// MinSync would download the missing dense weights itself, with no progress and no way to stop it: the app's own
	// download comes first. A sparse-only index uses only the bundled SPLADE model, so keyword-only mode never waits.
	if (semantic && tier === "full" && selected.includes("minsync") && localModelMissing(raw)) {
		const message = t("main.refresh.modelMissing");
		return {
			ok: false,
			methods: selected,
			scanned: 0,
			written: 0,
			deleted: 0,
			skipped: 0,
			diagnostics: [{ code: "embedding-model-missing", severity: "error", message }],
			error: message,
		};
	}
	// Everything that embeds during this run (MinSync, mailcrawl, the chat sidecars) finds the local server by its state files.
	if (semantic) await ensureEmbeddingForConfig(raw);
	// Windows: discrawl/slacrawl cannot find the messenger apps' data without a config at their default path.
	if (selected.includes("datasources")) {
		await ensureMessengerConfigsFor(raw.datasources, { platform: process.platform, env: deps.env, home: deps.env.USERPROFILE ?? deps.env.HOME ?? "" });
	}
	// A refresh re-walks the folders, so a dot-folder created minutes ago is excluded too.
	const effective = await applyAppIndexing(resolveConfigReadOnly(input), raw, { fresh: true, configPath });
	if (context !== undefined) context.excludePathsCount = effective.excludePaths?.length ?? 0;
	mkdirSync(effective.workspacePath, { recursive: true });
	const diagnostics: ConfigRefreshDiagnostic[] = [];
	// A root that cannot be listed, or reads as empty although it was full, would make this
	// refresh delete everything indexed from it; leave the index alone until it returns.
	if (selected.includes("parsed") || selected.includes("minsync") || (selected as readonly string[]).includes("visual")) {
		const problems = await findUnavailableRoots(effective.searchPaths, effective.workspacePath);
		if (problems.length > 0) {
			const message = problems.map((problem) => t("main.refresh.rootUnavailable", { folder: problem.root, indexed: problem.indexed })).join(" ");
			return {
				ok: false,
				methods: selected,
				scanned: 0,
				written: 0,
				deleted: 0,
				skipped: 0,
				diagnostics: [{ code: "search-root-unavailable", severity: "error", message, folders: problems.map((problem) => problem.root) }],
				error: message,
			};
		}
	}
	if (
		selected.includes("minsync") &&
		effective.minSync?.embedder?.id === "openai:qwen/qwen3-embedding-0.6b" &&
		effective.minSync.embedder.apiKeyEnv === "OPENAI_API_KEY" &&
		(typeof process.env.OPENAI_API_KEY !== "string" || process.env.OPENAI_API_KEY.length === 0)
	) {
		const bridged =
			deps.env.OPENAI_API_KEY ||
			(await readDazziPlanCredential(getAgentDir()));
		if (typeof bridged === "string" && bridged.length > 0) {
			process.env.OPENAI_API_KEY = bridged;
		}
	}
	// One embedding request before any document is parsed: a remote embedder that cannot
	// work would otherwise fail only when MinSync starts, after the whole parse phase.
	if (selected.includes("minsync")) {
		const preflight = await preflightEmbedder(effective.minSync?.embedder, {
			env: process.env,
			...(deps.preflightFetch === undefined ? {} : { fetchImpl: deps.preflightFetch }),
		});
		if (!preflight.ok) {
			return {
				ok: false,
				methods: selected,
				scanned: 0,
				written: 0,
				deleted: 0,
				skipped: 0,
				diagnostics: [{ code: "embedder-preflight-failed", severity: "error", message: preflight.message, reason: preflight.reason }],
				error: preflight.message,
			};
		}
	}
	try {
		// A file the OS keeps failing to read is left out of this run, not allowed to abort every other document.
		let recovered: { retries: number; quarantined: readonly string[]; code: string | null } = { retries: 0, quarantined: [], code: null };
		const refreshOnce = async (): Promise<AutoRAGRefreshResult> => {
			const outcome = await runWithRecovery(
				(left) => new AutoRAGLite({ ...effective, excludePaths: [...(effective.excludePaths ?? []), ...left] }).refresh(false, { methods: selected }),
				{ searchPaths: effective.searchPaths, ...(deps.recoveryBackoffMs === undefined ? {} : { backoffMs: deps.recoveryBackoffMs }) },
			);
			recovered = { retries: recovered.retries + outcome.retries, quarantined: [...new Set([...recovered.quarantined, ...outcome.quarantined])], code: outcome.code ?? recovered.code };
			return outcome.value;
		};
		// Keyword-only mode also turns the datasources' own embedding steps off for the duration of the run.
		// MinSync manages its own per-batch embedding deadlines (exit 7) and durable stage/sync resumption;
		// the app must not kill MinSync children on CPU idle (both `minsync stage` and HTTP-backed `minsync sync`
		// legitimately sit at ~0 CPU while waiting on parsing or the embedding daemon).
		const result = await (semantic ? refreshOnce() : runWithoutSemanticIndexing(refreshOnce));
		if (recovered.retries > 0 || recovered.quarantined.length > 0) {
			diagnostics.push({
				code: recovered.quarantined.length > 0 ? "files-left-out" : "refresh-retried",
				severity: "warning",
				...(recovered.quarantined.length > 0 ? { count: recovered.quarantined.length } : {}),
				message: t(recovered.quarantined.length > 0 ? "main.refresh.filesLeftOut" : "main.refresh.retried", { files: recovered.quarantined.length, retries: recovered.retries, code: recovered.code ?? "" }),
			});
		}
		// The librarian reports every failed parse with one generic message; what killed the file is only known here.
		const killed = takeSharedParseFailures();
		if (killed.timedOut > 0 || killed.crashed > 0) {
			diagnostics.push({ code: "parse-killed", severity: "warning", message: t("main.refresh.parseKilled", { timedOut: killed.timedOut, crashed: killed.crashed }), count: killed.timedOut + killed.crashed });
		}
		const toDiagnostic = (diagnostic: { readonly code: unknown; readonly severity: ConfigRefreshDiagnostic["severity"]; readonly message: string }): ConfigRefreshDiagnostic => ({
			code: String(diagnostic.code),
			severity: diagnostic.severity,
			message: diagnostic.message,
		});
		// The embedding gateway aborts a request after 30 s. When a MinSync batch is
		// too big for this machine, halve it and re-run only the MinSync step
		// (`syncMinSync`, not a full refresh) until it fits.
		let minsyncOk = result.minsync?.ok;
		let minsyncReason = result.minsync?.reason;
		let minsyncDiagnostics: readonly ConfigRefreshDiagnostic[] = [
			...(result.minsync?.diagnostics ?? []),
			...result.diagnostics.filter((diagnostic) => diagnostic.code === "minsync-file-skipped"),
		].map(toDiagnostic);
		if (selected.includes("minsync")) {
			const embedder = effective.minSync?.embedder;
			const initial = embedder?.batchSize ?? startingBatchSize(configPath, raw);
			let batch = initial;
			// MinSync 0.4.8 aborts (`ok: false`) when the first files time out, and exits 6
			// (`ok: true`, `minsync-file-skipped`) when a later batch times out mid-run;
			// either way, halving the batch and re-running `syncMinSync` retries the skipped files.
			const minsyncTimedOut = (): boolean =>
				isEmbeddingTimeout([minsyncReason, ...minsyncDiagnostics.map((diagnostic) => diagnostic.message)]);
			while (minsyncTimedOut()) {
				const next = smallerBatchSize(batch);
				if (next === null) break;
				batch = next;
				const retry = await new AutoRAGLite({ ...effective, minSync: { ...effective.minSync, embedder: { ...embedder, batchSize: batch } } }).syncMinSync();
				minsyncOk = retry?.ok;
				minsyncReason = retry?.reason;
				const baseDiagnostics: ConfigRefreshDiagnostic[] =
					retry?.diagnostic === undefined
						? retry?.ok === false
							? [{ code: "minsync-sync-failed", severity: "error", message: `MinSync sync failed: ${retry.reason ?? "failed"}` }]
							: []
						: [{ code: retry.diagnostic.code, severity: retry.ok ? "info" : "error", message: retry.diagnostic.message }];
				const skippedDiagnostics: ConfigRefreshDiagnostic[] = (retry?.filesFailed ?? []).map((failure) => ({
					code: "minsync-file-skipped",
					severity: "warning",
					message: `MinSync skipped this file at the ${failure.stage} stage and will retry it on the next sync: ${failure.error}`,
				}));
				minsyncDiagnostics = [...baseDiagnostics, ...skippedDiagnostics];
			}
			if (minsyncOk !== false && !minsyncTimedOut() && batch < initial) {
				// Remember what worked so the next refresh does not repeat the failures.
				saveLearnedBatchSize(configPath, embedderKind(embedder), batch);
			}
		}
		// Since librarian 2.13.7 MinSync syncs alongside parsing, and a sync that fails leaves one warning per file it
		// covered (`minsync-sync-failed` whose source is the file, not "minsync"): a corpus-sized pile of identical lines.
		// They become one counted diagnostic, which the banner counts as files left out; MinSync's own diagnostic stays.
		const isBatchWarning = (diagnostic: { readonly code: unknown; readonly source?: string | undefined }): boolean => diagnostic.code === "minsync-sync-failed" && diagnostic.source !== undefined && diagnostic.source !== "minsync";
		const batchSkipped = result.diagnostics.filter(isBatchWarning).length;
		// Everything but MinSync's own diagnostics comes from the one full refresh; MinSync's
		// are the last attempt's, so a superseded timeout never reaches the user.
		diagnostics.push(
			...result.diagnostics.filter((diagnostic) => diagnostic.source !== "minsync" && diagnostic.code !== "minsync-file-skipped" && !isBatchWarning(diagnostic)).map(toDiagnostic),
			...(batchSkipped > 0 ? [{ code: "minsync-batch-skipped", severity: "warning" as const, count: batchSkipped, message: t("main.refresh.batchSkipped", { files: batchSkipped }) }] : []),
			...minsyncDiagnostics,
		);
		const failures: string[] = [];
		if (minsyncOk === false) failures.push(`minsync: ${minsyncReason ?? "failed"}`);
		if (result.everything !== undefined && result.everything.ok === false) failures.push(`everything: ${result.everything.reason ?? "failed"}`);
		// fsearch-cli is an optional user install: without it file-name search falls
		// back to a filesystem walk, so a missing binary must not fail the refresh.
		if (result.fsearch !== undefined && result.fsearch.ok === false && result.fsearch.reason !== "binary-missing") {
			failures.push(`fsearch: ${result.fsearch.message ?? result.fsearch.reason ?? "failed"}`);
		}
		for (const datasource of result.datasources ?? []) {
			if (datasource.ok === false) failures.push(`datasources ${datasource.skill}: ${datasource.message ?? datasource.error ?? "failed"}`);
		}
		for (const diagnostic of diagnostics) {
			if (diagnostic.severity === "error") failures.push(diagnostic.message);
		}
		const settings = readAppIndexing(raw);
		if (settings.excludeCodeFolders) {
			const unsupported = selected
				.filter((method): method is "everything" | "fsearch" => method === "everything" || method === "fsearch")
				.filter((method) => APP_INDEXING_CAPABILITIES[method] !== true);
			if (unsupported.length > 0) {
				diagnostics.push({
					code: "code-folder-exclusions-unsupported",
					severity: "warning",
					message: `Automatic code-folder exclusions are not forwarded to ${unsupported.join(", ")} (its native client has no exclusion option).`,
				});
			}
		}
		const error = failures.length > 0 ? failures.join("; ") : null;
		return {
			ok: error === null,
			methods: selected,
			scanned: result.scanned,
			written: result.written,
			deleted: result.deleted,
			skipped: result.skipped,
			diagnostics,
			error,
		};
	} catch (error) {
		const message = formatCaughtRefreshError(error);
		if (context !== undefined && context.failedPhase === undefined) {
			const progressPhase = readLastRefreshPhase(effective.workspacePath);
			if (progressPhase !== undefined) context.failedPhase = progressPhase;
		}
		return {
			ok: false,
			methods: selected,
			scanned: 0,
			written: 0,
			deleted: 0,
			skipped: 0,
			diagnostics,
			error: message,
		};
	}
}

function formatCaughtRefreshError(error: unknown): string {
	if (!(error instanceof Error)) return String(error);
	const stderr =
		"stderr" in error && typeof (error as { stderr?: unknown }).stderr === "string"
			? (error as { stderr: string }).stderr.trim()
			: "";
	if (stderr.length === 0 || error.message.includes(stderr.slice(0, 64))) return error.message;
	const tail = stderr.length <= 512 ? stderr : `…${stderr.slice(stderr.length - 512)}`;
	return `${error.message} stderr: ${tail}`;
}

function readLastRefreshPhase(workspacePath: string): string | undefined {
	try {
		const parsed: unknown = JSON.parse(readFileSync(join(workspacePath, ".autorag", "refresh-progress.json"), "utf8"));
		if (typeof parsed === "object" && parsed !== null && "phase" in parsed && typeof parsed.phase === "string" && parsed.phase.length > 0) {
			return parsed.phase;
		}
	} catch {
		// best effort only
	}
	return undefined;
}
