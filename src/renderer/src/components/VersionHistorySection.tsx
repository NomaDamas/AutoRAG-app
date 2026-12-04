import { useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type {
	FsDocumentVersionDiff,
	FsVersionDiffLine,
	FsVersionDiffSummaryRequest,
	FsVersionDiffSummaryResult,
	FsVersionHistoryEntry,
	FsVersionHistoryMemberInput,
	FsVersionHistoryResult,
} from "../../../shared/fs-contract";
import type { FinderEntry } from "../data/entries";
import { cn } from "../lib/cn";
import { formatModified } from "../state/format";
import { basename, dirname } from "../state/paths";
import { VERSION_TAG_KEYS, type VersionRelation } from "../state/version-family";
import { ArrowRightIcon, CloseIcon, ExpandIcon, FileIcon, HistoryIcon, SparklesIcon } from "./icons";
import { hunkPlace, type DocDiffRow, type WordSegment } from "../state/word-diff";

type HunkPlace = ReturnType<typeof hunkPlace>;

export interface InspectorFamilyMember {
	readonly path: string;
	readonly name: string;
	readonly relation: VersionRelation;
	readonly where: string;
	readonly mtimeMs?: number;
}

export interface InspectorFamily {
	readonly headPath: string;
	readonly headName: string;
	readonly headMtimeMs?: number;
	readonly members: readonly InspectorFamilyMember[];
}

export type VersionHistoryLoader = (
	members: readonly FsVersionHistoryMemberInput[],
) => Promise<FsVersionHistoryResult>;

export type VersionDiffSummarizer = (
	request: FsVersionDiffSummaryRequest,
) => Promise<FsVersionDiffSummaryResult>;

export type VersionDiffViewMode = "unified" | "split";

export interface SplitDiffRow {
	readonly left: FsVersionDiffLine | null;
	readonly right: FsVersionDiffLine | null;
}

/**
 * Aligns unified hunk lines into paired side-by-side rows: consecutive removed/added
 * runs pair up row-for-row so replacements sit directly opposite each other.
 */
export function buildSplitDiffRows(lines: readonly FsVersionDiffLine[]): readonly SplitDiffRow[] {
	const rows: SplitDiffRow[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i]!;
		if (line.kind === "context") {
			rows.push({ left: line, right: line });
			i += 1;
			continue;
		}
		const removed: FsVersionDiffLine[] = [];
		const added: FsVersionDiffLine[] = [];
		while (i < lines.length && lines[i]!.kind !== "context") {
			const cur = lines[i]!;
			if (cur.kind === "removed") removed.push(cur);
			else added.push(cur);
			i += 1;
		}
		const maxLen = Math.max(removed.length, added.length);
		for (let j = 0; j < maxLen; j += 1) {
			rows.push({ left: removed[j] ?? null, right: added[j] ?? null });
		}
	}
	return rows;
}

interface VersionHistoryCacheEntry {
	readonly result: FsVersionHistoryResult;
}

const historyCache = new Map<string, VersionHistoryCacheEntry>();
const aiSummaryCache = new Map<string, string | null>();

/** Clears the session-local version history & AI summary caches (useful for tests). */
export function clearVersionHistoryCache(): void {
	historyCache.clear();
	aiSummaryCache.clear();
}

function buildInputMembers(family: InspectorFamily): readonly FsVersionHistoryMemberInput[] {
	return [
		{ path: family.headPath, relation: "latest", ...(family.headMtimeMs !== undefined ? { mtimeMs: family.headMtimeMs } : {}) },
		...family.members.map((member) => ({
			path: member.path,
			relation: member.relation,
			...(member.mtimeMs !== undefined ? { mtimeMs: member.mtimeMs } : {}),
		})),
	];
}

function familyCacheKey(members: readonly FsVersionHistoryMemberInput[]): string {
	return members
		.map((m) => `${m.path}@${m.mtimeMs ?? "?"}:${m.relation ?? ""}`)
		.sort()
		.join("|");
}

function aiSummaryKey(entry: FsVersionHistoryEntry, language: string): string {
	const diff = entry.diff;
	const added = diff?.summary.addedCount ?? 0;
	const removed = diff?.summary.removedCount ?? 0;
	return `${language}|${entry.previousPath ?? ""}|${entry.path}|${entry.mtimeMs}|+${added}/-${removed}`;
}

function formatShortDate(mtimeMs: number): string {
	if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) return "";
	return formatModified(mtimeMs);
}

/**
 * Fallback chronological list before the async diff arrives (or when no loader is available).
 * Orders by mtimeMs descending so the latest version by modification date sits at the top.
 */
function fallbackHistoryEntries(family: InspectorFamily): readonly FsVersionHistoryEntry[] {
	const raw = [
		{ path: family.headPath, name: family.headName, mtimeMs: family.headMtimeMs ?? 0, relation: "latest" as const },
		...family.members.map((m) => ({ path: m.path, name: m.name, mtimeMs: m.mtimeMs ?? 0, relation: m.relation })),
	];
	raw.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));
	return raw.map((item, idx) => ({
		path: item.path,
		name: item.name,
		mtimeMs: item.mtimeMs,
		relation: idx === 0 ? "latest" : item.relation,
		isLatest: idx === 0,
		previousPath: raw[idx + 1]?.path ?? null,
		diff: null,
	}));
}

export function VersionHistorySection({
	family,
	entry,
	onOpenMember,
	loadVersionHistory,
	summarizeVersionDiff,
}: {
	readonly family: InspectorFamily;
	readonly entry: FinderEntry;
	readonly onOpenMember: (path: string) => void;
	readonly loadVersionHistory?: VersionHistoryLoader | undefined;
	readonly summarizeVersionDiff?: VersionDiffSummarizer | undefined;
}): ReactElement {
	const { t, i18n } = useTranslation();
	const language = i18n.language || "ko";
	const members = useMemo(() => buildInputMembers(family), [family]);
	const cacheKey = useMemo(() => familyCacheKey(members), [members]);
	const cached = historyCache.get(cacheKey)?.result ?? null;

	const [history, setHistory] = useState<FsVersionHistoryResult | null>(cached);
	const [loading, setLoading] = useState<boolean>(cached === null);
	const [failed, setFailed] = useState<boolean>(false);
	const [detailVersion, setDetailVersion] = useState<FsVersionHistoryEntry | null>(null);
	const [aiSummaries, setAiSummaries] = useState<Readonly<Record<string, string | null>>>({});
	const [aiLoadingKeys, setAiLoadingKeys] = useState<Readonly<Record<string, true>>>({});

	useEffect(() => {
		const hit = historyCache.get(cacheKey);
		if (hit !== undefined) {
			setHistory(hit.result);
			setLoading(false);
			setFailed(false);
			return;
		}
		const loader = loadVersionHistory ?? window.autorag?.fs?.versionHistory;
		if (loader === undefined) {
			setHistory(null);
			setLoading(false);
			setFailed(false);
			return;
		}
		let cancelled = false;
		setLoading(true);
		setFailed(false);
		void loader(members)
			.then((result) => {
				historyCache.set(cacheKey, { result });
				if (!cancelled) {
					setHistory(result);
					setLoading(false);
				}
			})
			.catch(() => {
				if (!cancelled) {
					setLoading(false);
					setFailed(true);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [cacheKey, members, loadVersionHistory]);

	// Async sLLM 1–2 sentence diff summarization layered on top of the instant local diff.
	useEffect(() => {
		if (history === null || history.versions.length === 0) return;
		const summarizer = summarizeVersionDiff ?? window.autorag?.fs?.summarizeVersionDiff;
		if (summarizer === undefined) return;

		const changedEntries = history.versions.filter(
			(v): v is FsVersionHistoryEntry & { readonly diff: FsDocumentVersionDiff } =>
				v.diff !== null && v.diff.status === "changed" && v.diff.hunks.length > 0 && v.previousPath !== null,
		);
		if (changedEntries.length === 0) return;

		let cancelled = false;
		const initialHits: Record<string, string | null> = {};
		const pending: Array<{ readonly key: string; readonly item: FsVersionHistoryEntry & { readonly diff: FsDocumentVersionDiff }; readonly prevName: string }> = [];

		for (const item of changedEntries) {
			const key = aiSummaryKey(item, language);
			if (aiSummaryCache.has(key)) {
				initialHits[key] = aiSummaryCache.get(key) ?? null;
			} else {
				const prevEntry = history.versions.find((v) => v.path === item.previousPath);
				const prevName = prevEntry?.name ?? (item.previousPath ? basename(item.previousPath) : "");
				pending.push({ key, item, prevName });
			}
		}

		if (Object.keys(initialHits).length > 0) {
			setAiSummaries((prev) => ({ ...prev, ...initialHits }));
		}
		if (pending.length === 0) return;

		setAiLoadingKeys((prev) => {
			const next = { ...prev };
			for (const p of pending) next[p.key] = true;
			return next;
		});

		for (const { key, item, prevName } of pending) {
			void summarizer({
				previousName: prevName,
				currentName: item.name,
				addedCount: item.diff.summary.addedCount,
				removedCount: item.diff.summary.removedCount,
				hunks: item.diff.hunks,
				language,
			})
				.then((res) => {
					const summary = typeof res?.summary === "string" && res.summary.trim().length > 0 ? res.summary.trim() : null;
					if (summary !== null) aiSummaryCache.set(key, summary);
					if (!cancelled) {
						setAiSummaries((prev) => ({ ...prev, [key]: summary }));
					}
				})
				.catch(() => {
					if (!cancelled) {
						setAiSummaries((prev) => ({ ...prev, [key]: null }));
					}
				})
				.finally(() => {
					if (!cancelled) {
						setAiLoadingKeys((prev) => {
							const { [key]: _removed, ...rest } = prev;
							return rest;
						});
					}
				});
		}

		return () => {
			cancelled = true;
		};
	}, [history, language, summarizeVersionDiff]);

	// Close detail sheet when switching to a different family.
	useEffect(() => {
		setDetailVersion(null);
	}, [cacheKey]);

	const versions: readonly FsVersionHistoryEntry[] = useMemo(() => {
		if (history !== null && history.versions.length > 0) return history.versions;
		return fallbackHistoryEntries(family);
	}, [history, family]);

	const whereByPath = useMemo(() => {
		const map = new Map<string, string>();
		map.set(family.headPath, dirname(family.headPath));
		for (const member of family.members) {
			map.set(member.path, member.where);
		}
		return map;
	}, [family]);

	return (
		<div className="versions-section flex flex-col gap-8 border-t border-divider pt-8" data-section="versions">
			<div className="section-title flex h-22 items-center justify-between">
				<span className="inline-flex items-center gap-5 text-meta font-medium leading-[16px] text-ink">
					<HistoryIcon size={13} className="text-ink-muted" />
					{t("inspector.versionHistory.title")}
				</span>
				<span className="inline-flex items-center rounded-8 border border-divider bg-window px-6 py-1 text-badge font-medium leading-[14px] text-ink">
					{versions.length}
				</span>
			</div>

			<div className="version-timeline relative flex flex-col" role="list" aria-label={t("inspector.versionHistory.title")}>
				{versions.map((item, idx) => {
					const isCurrent = item.path === entry.path;
					const isLast = idx === versions.length - 1;
					const where = whereByPath.get(item.path) ?? dirname(item.path);
					const dateLabel = formatShortDate(item.mtimeMs);
					const previousEntry = item.previousPath !== null ? versions[idx + 1] : undefined;
					const canOpenDetail = item.diff !== null && item.diff.status === "changed" && item.diff.hunks.length > 0;
					const summaryKey = aiSummaryKey(item, language);
					const aiSummary = aiSummaries[summaryKey] ?? aiSummaryCache.get(summaryKey) ?? null;
					const aiSummarizing = aiLoadingKeys[summaryKey] === true && aiSummary === null;

					return (
						<div
							key={item.path}
							role="listitem"
							data-version-path={item.path}
							data-version-current={isCurrent ? "true" : undefined}
							className="version-timeline-item relative flex gap-8 pb-6 last:pb-0"
						>
							{/* Timeline rail + node */}
							<div className="relative flex w-14 flex-none flex-col items-center pt-10">
								<span
									aria-hidden="true"
									className={cn(
										"z-10 size-7 rounded-full border transition-colors duration-(--dur-color)",
										isCurrent
											? "border-accent bg-accent ring-2 ring-accent/20"
											: "border-border-strong bg-window",
									)}
								/>
								{isLast ? null : (
									<span
										aria-hidden="true"
										className="mt-3 w-px flex-1 bg-divider"
									/>
								)}
							</div>

							{/* Version card */}
							<div
								className={cn(
									"ver-row min-w-0 flex-1 rounded-10 border px-9 py-7 transition-[background,border-color] duration-(--dur-color)",
									isCurrent
										? "border-divider bg-window shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
										: "border-transparent bg-transparent hover:border-divider hover:bg-window/70",
								)}
							>
								<button
									type="button"
									className="m-0 flex w-full cursor-pointer flex-col gap-3 border-0 bg-transparent p-0 text-left"
									onClick={() => onOpenMember(item.path)}
								>
									<div className="flex items-center justify-between gap-6">
										<VersionBadge relation={item.isLatest ? "latest" : item.relation} />
										{dateLabel.length > 0 ? (
											<span className="truncate text-[10px] font-medium leading-[13px] text-ink-faint">
												{dateLabel}
											</span>
										) : null}
									</div>
									<span className="ver-name truncate text-meta font-medium leading-[16px] text-ink">
										{item.name}
									</span>
									<span className="vwhere truncate text-[10.5px] leading-[13px] text-ink-faint">
										{where}
									</span>
								</button>

								{/* Inline concise delta vs. immediate predecessor */}
								<VersionDeltaSummary
									entry={item}
									previousName={previousEntry?.name ?? (item.previousPath ? basename(item.previousPath) : null)}
									loading={loading && item.previousPath !== null}
									failed={failed && item.previousPath !== null}
									aiSummary={aiSummary}
									aiSummarizing={aiSummarizing}
									onOpenDetail={canOpenDetail ? () => setDetailVersion(item) : undefined}
								/>
							</div>
						</div>
					);
				})}
			</div>

			{detailVersion !== null && detailVersion.diff !== null ? (
				<VersionDiffModal
					version={detailVersion}
					previousName={
						versions.find((v) => v.path === detailVersion.previousPath)?.name ??
						(detailVersion.previousPath ? basename(detailVersion.previousPath) : "")
					}
					previousMtimeMs={versions.find((v) => v.path === detailVersion.previousPath)?.mtimeMs ?? null}
					diff={detailVersion.diff}
					aiSummary={aiSummaries[aiSummaryKey(detailVersion, language)] ?? aiSummaryCache.get(aiSummaryKey(detailVersion, language)) ?? null}
					onClose={() => setDetailVersion(null)}
					onOpenMember={(path) => {
						setDetailVersion(null);
						onOpenMember(path);
					}}
				/>
			) : null}
		</div>
	);
}

function VersionBadge({ relation }: { readonly relation: "latest" | VersionRelation }): ReactElement {
	const { t } = useTranslation();
	const tone =
		relation === "latest"
			? "bg-vtag-latest-bg text-vtag-latest-text"
			: relation === "near"
				? "bg-vtag-near-bg text-vtag-near-text"
				: "bg-vtag-exact-bg text-vtag-exact-text";
	return (
		<span className={cn("vtag flex-none inline-flex items-center px-6 py-2 rounded-7 text-tile-xs font-bold whitespace-nowrap leading-[12px]", tone)}>
			{t(VERSION_TAG_KEYS[relation])}
		</span>
	);
}

function VersionDeltaSummary({
	entry,
	previousName,
	loading,
	failed,
	aiSummary,
	aiSummarizing,
	onOpenDetail,
}: {
	readonly entry: FsVersionHistoryEntry;
	readonly previousName: string | null;
	readonly loading: boolean;
	readonly failed: boolean;
	readonly aiSummary: string | null;
	readonly aiSummarizing: boolean;
	readonly onOpenDetail?: (() => void) | undefined;
}): ReactElement {
	const { t } = useTranslation();

	if (entry.previousPath === null) {
		return (
			<div className="mt-5 flex items-center text-[10.5px] leading-[14px] text-ink-faint" data-diff-status="base">
				{t("inspector.versionHistory.baseVersion")}
			</div>
		);
	}

	if (loading) {
		return (
			<div className="mt-5 flex items-center gap-4 text-[10.5px] leading-[14px] text-ink-faint" data-diff-status="loading">
				<span className="inline-block size-5 animate-pulse rounded-full bg-border-strong" aria-hidden="true" />
				{t("inspector.versionHistory.loading")}
			</div>
		);
	}

	if (failed || entry.diff === null) {
		return (
			<div className="mt-5 text-[10.5px] leading-[14px] text-ink-faint" data-diff-status="error">
				{t("inspector.versionHistory.error")}
			</div>
		);
	}

	const { diff } = entry;

	if (diff.status === "identical") {
		return (
			<div className="mt-5 text-[10.5px] leading-[14px] text-ink-faint" data-diff-status="identical">
				{t("inspector.versionHistory.identical")}
			</div>
		);
	}

	if (diff.status === "unsupported") {
		return (
			<div className="mt-5 text-[10.5px] leading-[14px] text-ink-faint" data-diff-status="unsupported">
				{t("inspector.versionHistory.unsupported")}
			</div>
		);
	}

	if (diff.status === "error") {
		return (
			<div className="mt-5 text-[10.5px] leading-[14px] text-ink-faint" data-diff-status="error">
				{t("inspector.versionHistory.error")}
			</div>
		);
	}

	const { summary } = diff;
	const addedPreview = summary.addedHighlights.slice(0, 2);
	const removedPreview = summary.removedHighlights.slice(0, 1);

	return (
		<div
			className="mt-6 flex flex-col gap-4 border-t border-divider/70 pt-5"
			data-diff-status="changed"
		>
			{aiSummary !== null ? (
				<p
					className="m-0 flex items-start gap-4 text-[11px] leading-[15.5px] text-ink-body"
					data-diff-ai-summary="ready"
				>
					<SparklesIcon size={11} className="mt-2 flex-none text-accent-text" />
					<span className="min-w-0 [overflow-wrap:anywhere]">{aiSummary}</span>
				</p>
			) : (
				<>
					{aiSummarizing ? (
						<div className="flex items-center gap-4 text-[10px] leading-[13px] text-ink-faint" data-diff-ai-summary="loading">
							<SparklesIcon size={10} className="flex-none animate-pulse text-accent-text/70" />
							<span>{t("inspector.versionHistory.summarizing")}</span>
						</div>
					) : null}
					{addedPreview.length > 0 || removedPreview.length > 0 ? (
						<div className="flex flex-col gap-2" data-diff-local-highlights="true">
							{addedPreview.map((line, i) => (
								<div key={`a-${i}`} className="flex items-baseline gap-4 text-[11px] leading-[15px]">
									<span className="flex-none font-mono text-[10px] font-bold text-ok-text" aria-hidden="true">+</span>
									<span className="min-w-0 truncate text-ink-body" title={line}>{line}</span>
								</div>
							))}
							{removedPreview.map((line, i) => (
								<div key={`r-${i}`} className="flex items-baseline gap-4 text-[11px] leading-[15px]">
									<span className="flex-none font-mono text-[10px] font-bold text-danger-text" aria-hidden="true">−</span>
									<span className="min-w-0 truncate text-ink-muted line-through decoration-danger-text/50" title={line}>{line}</span>
								</div>
							))}
						</div>
					) : null}
				</>
			)}

			<div className="flex items-center justify-end gap-4">
				{onOpenDetail !== undefined ? (
					<button
						type="button"
						data-action="version-diff-detail"
						className="inline-flex h-20 flex-none cursor-pointer items-center gap-3 rounded-5 border border-border bg-window px-6 text-[10.5px] font-medium leading-[13px] text-ink-body transition-colors duration-(--dur-color) hover:bg-hover hover:text-ink"
						onClick={onOpenDetail}
						title={previousName ? t("inspector.versionHistory.vsPrevious", { name: previousName }) : undefined}
					>
						<ExpandIcon size={10} />
						{t("inspector.versionHistory.viewDetail")}
					</button>
				) : null}
			</div>
		</div>
	);
}

/**
 * Clean Bloom-styled diff sheet for inspecting the exact line-level changes between
 * a version and its immediate predecessor, supporting both unified (inline) and
 * side-by-side (old | new) layouts.
 */
function VersionDiffModal({
	version,
	previousName,
	previousMtimeMs,
	diff,
	aiSummary,
	onClose,
	onOpenMember,
}: {
	readonly version: FsVersionHistoryEntry;
	readonly previousName: string;
	readonly previousMtimeMs: number | null;
	readonly diff: FsDocumentVersionDiff;
	readonly aiSummary: string | null;
	readonly onClose: () => void;
	readonly onOpenMember: (path: string) => void;
}): ReactElement {
	const { t } = useTranslation();
	const [viewMode, setViewMode] = useState<VersionDiffViewMode>("unified");
	// Hunks read as text; one where only markup changed is left out, unless that is every hunk.
	const places = useMemo(() => {
		const all = diff.hunks.map((hunk, idx) => ({ key: `${hunk.previousStart}-${hunk.currentStart}-${idx}`, place: hunkPlace(hunk) }));
		const changed = all.filter(({ place }) => place.changed);
		return changed.length > 0 ? changed : all;
	}, [diff.hunks]);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.stopPropagation();
				onClose();
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [onClose]);

	return (
		<div
			className="version-diff-modal fixed inset-0 z-80 flex items-center justify-center bg-black/30 p-20"
			role="presentation"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<div
				className={cn(
					"flex max-h-[84vh] w-full flex-col overflow-hidden rounded-12 border border-border bg-window shadow-menu animate-[rise_var(--dur-menu)_var(--ease-out)]",
					"max-w-[720px]",
				)}
				role="dialog"
				aria-modal="true"
				aria-label={t("inspector.versionHistory.title")}
				data-diff-view-mode={viewMode}
			>
				{/* Header */}
				<div className="flex flex-none flex-col gap-10 border-b border-divider bg-subtle px-16 pt-12 pb-10">
					<div className="flex items-start gap-8">
						<div className="flex min-w-0 flex-1 items-center gap-10" data-diff-compare="true">
							<div className="flex min-w-0 flex-col gap-2">
								<span className="text-[10.5px] leading-[13px] text-ink-faint">
									{t("inspector.versionHistory.previousLabel")}
									{previousMtimeMs !== null ? ` · ${formatShortDate(previousMtimeMs)}` : ""}
								</span>
								<span className="truncate text-[12.5px] leading-[18px] text-ink-muted" title={previousName}>{previousName}</span>
							</div>
							<ArrowRightIcon size={14} className="mt-12 flex-none text-ink-faint" />
							<div className="flex min-w-0 flex-col gap-2">
								<span className="text-[10.5px] leading-[13px] text-ink-faint">
									{t("inspector.versionHistory.currentLabel")} · {formatShortDate(version.mtimeMs)}
								</span>
								<span className="flex min-w-0 items-center gap-6">
									<span className="truncate text-[13px] font-semibold leading-[18px] text-ink" title={version.name}>{version.name}</span>
									<VersionBadge relation={version.isLatest ? "latest" : version.relation} />
								</span>
							</div>
						</div>
						<button
							type="button"
							aria-label={t("inspector.versionHistory.close")}
							className="-mt-2 -mr-6 flex size-26 flex-none cursor-pointer items-center justify-center rounded-7 border-0 bg-transparent text-ink-muted transition-colors duration-(--dur-color) hover:bg-hover hover:text-ink"
							onClick={onClose}
						>
							<CloseIcon size={12} />
						</button>
					</div>
					<div className="flex items-center justify-between gap-6">
						<div
							className="inline-flex h-24 items-center rounded-6 bg-segment-track p-2"
							role="group"
							aria-label={t("inspector.versionHistory.viewModeGroup")}
						>
							<button
								type="button"
								data-action="diff-mode-unified"
								aria-pressed={viewMode === "unified"}
								className={cn(
									"h-20 cursor-pointer rounded-4 border-0 px-10 text-meta font-medium transition-colors duration-(--dur-color)",
									viewMode === "unified" ? "bg-segment-thumb text-ink shadow-xs" : "bg-transparent text-ink-muted hover:text-ink",
								)}
								onClick={() => setViewMode("unified")}
							>
								{t("inspector.versionHistory.viewModeUnified")}
							</button>
							<button
								type="button"
								data-action="diff-mode-split"
								aria-pressed={viewMode === "split"}
								className={cn(
									"h-20 cursor-pointer rounded-4 border-0 px-10 text-meta font-medium transition-colors duration-(--dur-color)",
									viewMode === "split" ? "bg-segment-thumb text-ink shadow-xs" : "bg-transparent text-ink-muted hover:text-ink",
								)}
								onClick={() => setViewMode("split")}
							>
								{t("inspector.versionHistory.viewModeSplit")}
							</button>
						</div>
						<button
							type="button"
							className="inline-flex h-26 cursor-pointer items-center gap-4 rounded-7 border border-border bg-window px-8 text-badge font-medium text-ink-body transition-colors duration-(--dur-color) hover:bg-hover hover:text-ink"
							onClick={() => onOpenMember(version.path)}
						>
							<FileIcon size={12} />
							{t("inspector.versionHistory.openFile")}
						</button>
					</div>
				</div>

				{/* Optional concise sLLM summary banner */}
				{aiSummary !== null ? (
					<div className="flex flex-none items-start gap-6 border-b border-divider bg-subtle/60 px-16 py-8 text-[12px] leading-[17px] text-ink-body">
						<SparklesIcon size={13} className="mt-2 flex-none text-accent-text" />
						<span className="min-w-0 [overflow-wrap:anywhere]">{aiSummary}</span>
					</div>
				) : null}

				{/* Split column header */}
				{viewMode === "split" ? (
					<div className="grid flex-none grid-cols-2 border-b border-divider bg-subtle/80 text-[11px] font-medium text-ink-muted">
						<div className="flex items-center gap-6 border-r border-divider px-12 py-6">
							<span className="truncate">{t("inspector.versionHistory.previousLabel")}</span>
						</div>
						<div className="flex items-center gap-6 px-12 py-6">
							<span className="truncate">{t("inspector.versionHistory.currentLabel")}</span>
						</div>
					</div>
				) : null}

				{/* Diff hunks */}
				<div className="flex-1 overflow-auto bg-window p-12">
					<div className="flex flex-col gap-14 [&>*+*]:border-t [&>*+*]:border-divider/70 [&>*+*]:pt-14">
						{places.map(({ key, place }) =>
							viewMode === "split" ? <SplitDiffHunkCard key={key} place={place} /> : <UnifiedDiffHunkCard key={key} place={place} />,
						)}
					</div>
					{diff.truncated ? (
						<p className="mt-10 mb-0 text-center text-badge text-ink-faint">
							{t("inspector.versionHistory.truncatedNotice")}
						</p>
					) : null}
				</div>
			</div>
		</div>
	);
}

function DiffWords({ segments, side }: { readonly segments: readonly WordSegment[]; readonly side: "both" | "previous" | "current" }): ReactElement {
	return (
		<>
			{segments.map((seg, i) => {
				if (seg.kind === "same") {
					// The space parted a removed word from the one that replaced it; one side alone does not need it.
					const parting = segments[i - 1]?.kind === "removed" && segments[i + 1]?.kind === "added";
					return parting && side !== "both" ? null : <span key={i}>{seg.text}</span>;
				}
				if (seg.kind === "removed") {
					return side === "current" ? null : (
						<del key={i} data-diff-word="removed" className={cn("rounded-3 bg-danger-bg px-2 text-danger-text", side === "previous" ? "no-underline" : "line-through decoration-danger-text/60")}>
							{seg.text}
						</del>
					);
				}
				return side === "previous" ? null : (
					<ins key={i} data-diff-word="added" className="rounded-3 bg-ql-evidence-mark px-2 font-medium text-ink no-underline">
						{seg.text}
					</ins>
				);
			})}
		</>
	);
}

/** One line of the document view; `side` picks what a changed line shows (both edits, or one version's words). */
function DocDiffLine({ row, side }: { readonly row: DocDiffRow | null; readonly side: "both" | "previous" | "current" }): ReactElement {
	if (row === null) return <div data-diff-line="empty" className="min-h-[22px] px-14 py-2" />;
	const kind = row.kind;
	return (
		<div
			data-diff-line={kind}
			className={cn(
				"whitespace-pre-wrap border-l-2 px-12 py-2 [overflow-wrap:anywhere]",
				kind === "context" && "border-transparent text-ink-muted",
				kind === "changed" && "border-transparent text-ink",
				kind === "added" && "border-ql-evidence-mark-ring bg-ql-evidence-mark/45 text-ink",
				kind === "removed" && "border-danger-text/60 bg-danger-bg-soft text-ink-muted",
				kind === "removed" && side !== "previous" && "line-through decoration-danger-text/50",
			)}
		>
			{row.kind === "changed" ? <DiffWords segments={row.segments} side={side} /> : row.text.length > 0 ? row.text : " "}
		</div>
	);
}

function DiffPlaceTitle({ title }: { readonly title: string | null }): ReactElement | null {
	if (title === null) return null;
	return (
		<div className="truncate px-14 pb-4 text-[11px] font-semibold leading-[15px] text-ink-faint" data-diff-place="true">
			{title}
		</div>
	);
}

function UnifiedDiffHunkCard({ place }: { readonly place: HunkPlace }): ReactElement {
	return (
		<div>
			<DiffPlaceTitle title={place.title} />
			<div className="flex flex-col text-[13px] leading-[21px]">
				{place.rows.map((row, rowIdx) => (
					<DocDiffLine key={rowIdx} row={row} side="both" />
				))}
			</div>
		</div>
	);
}

function SplitDiffHunkCard({ place }: { readonly place: HunkPlace }): ReactElement {
	return (
		<div data-diff-split-hunk="true">
			<DiffPlaceTitle title={place.title} />
			<div className="flex flex-col text-[13px] leading-[21px]">
				{place.rows.map((row, rowIdx) => (
					<div key={rowIdx} className="grid grid-cols-2" data-diff-split-row="true">
						<div data-diff-side="previous" className="min-w-0 border-r border-divider">
							<DocDiffLine row={row.kind === "added" ? null : row} side="previous" />
						</div>
						<div data-diff-side="current" className="min-w-0">
							<DocDiffLine row={row.kind === "removed" ? null : row} side="current" />
						</div>
					</div>
				))}
			</div>
		</div>
	);
}
