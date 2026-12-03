import { ArrowUp, Bot, Eye, File, Folder, Lock, RefreshCw, Search, X } from "lucide-react";
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { AutomationRule, AutomationsSnapshot } from "../../../shared/automation-contract";
import type { DirListing, FsEntry, FsLocation, FsSearchResult } from "../../../shared/fs-contract";
import type { RemoteFilePreview } from "../../../shared/remote-relay-contract";
import { cn } from "../lib/cn";
import { machineAccentColor, type MachineSpace } from "../state/machine-spaces";

interface RemoteRow {
	readonly key: string;
	readonly name: string;
	readonly path: string;
	readonly folder: boolean;
	readonly detail: string;
}

type RemoteTab = "files" | "automations";

function parentOf(p: string): string {
	const trimmed = p.replace(/[\\/]+$/, "");
	const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	return cut <= 0 ? "" : trimmed.slice(0, cut);
}

export function RemoteMachineWorkspace({
	machine,
	selectedPath,
	onSelectPath,
}: {
	readonly machine: MachineSpace;
	readonly selectedPath: string;
	readonly onSelectPath: (path: string) => void;
}): ReactElement {
	const { t } = useTranslation();
	const [tab, setTab] = useState<RemoteTab>("files");
	const [rows, setRows] = useState<readonly RemoteRow[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [searching, setSearching] = useState(false);
	const [preview, setPreview] = useState<RemoteFilePreview | null>(null);
	const [previewLoading, setPreviewLoading] = useState(false);
	const [automations, setAutomations] = useState<AutomationsSnapshot | null>(null);
	const [autoLoading, setAutoLoading] = useState(false);

	const load = useCallback(
		async (dir: string): Promise<void> => {
			setLoading(true);
			setSearching(false);
			setError(null);
			try {
				const result = await window.autorag.remoteRelay.browsePeer(machine.id, dir);
				if (dir === "") {
					const locs = Array.isArray(result) ? (result as readonly FsLocation[]) : [];
					setRows(
						locs
							.filter((loc) => loc.available !== false)
							.map((loc) => ({ key: loc.path, name: loc.name, path: loc.path, folder: true, detail: loc.path })),
					);
				} else {
					const entries = Array.isArray(result)
						? (result as readonly (FsEntry & { isDirectory?: boolean })[])
						: ((result as DirListing | null)?.entries ?? []);
					setRows(
						entries.map((entry) => ({
							key: entry.path,
							name: entry.name,
							path: entry.path,
							folder: entry.kind === "folder" || (entry as { isDirectory?: boolean }).isDirectory === true,
							detail: entry.path,
						})),
					);
				}
			} catch (cause) {
				setError(cause instanceof Error ? cause.message : String(cause));
				setRows([]);
			} finally {
				setLoading(false);
			}
		},
		[machine.id],
	);

	const loadAutomations = useCallback(async (): Promise<void> => {
		setAutoLoading(true);
		setError(null);
		try {
			const snap = (await window.autorag.remoteRelay.automationsPeer(machine.id)) as AutomationsSnapshot | null;
			setAutomations(snap);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setAutoLoading(false);
		}
	}, [machine.id]);

	useEffect(() => {
		setQuery("");
		setPreview(null);
		void load(selectedPath);
	}, [load, selectedPath]);

	useEffect(() => {
		if (tab === "automations") void loadAutomations();
	}, [loadAutomations, tab]);

	const openPreview = async (filePath: string): Promise<void> => {
		setPreviewLoading(true);
		setError(null);
		try {
			const res = await window.autorag.remoteRelay.previewPeer(machine.id, filePath);
			setPreview(res);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setPreviewLoading(false);
		}
	};

	const runSearch = async (): Promise<void> => {
		const trimmed = query.trim();
		if (trimmed === "") {
			void load(selectedPath);
			return;
		}
		setTab("files");
		setLoading(true);
		setError(null);
		try {
			const hits = await window.autorag.remoteRelay.searchPeer(machine.id, trimmed, selectedPath || undefined);
			const list = Array.isArray(hits) ? hits : [];
			setRows(
				list.map((raw) => {
					const hit = raw as Partial<FsSearchResult> & { name?: string; path?: string; isDirectory?: boolean };
					const entry = hit.entry;
					const name = entry?.name ?? hit.name ?? hit.path ?? "";
					const path = entry?.path ?? hit.path ?? "";
					const folder = entry ? entry.kind === "folder" : hit.isDirectory === true;
					return { key: path, name, path, folder, detail: hit.location ?? path };
				}),
			);
			setSearching(true);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setLoading(false);
		}
	};

	const accent = machineAccentColor(machine.accentIndex);
	const rules: readonly AutomationRule[] = Array.isArray(automations?.rules) ? automations.rules : [];

	return (
		<div
			data-testid="remote-machine-workspace"
			className="flex min-h-0 flex-1 flex-col bg-window text-ink"
		>
			<div className="flex flex-none items-center gap-8 border-b border-border px-16 py-10">
				<span className="size-8 flex-none rounded-full" style={{ backgroundColor: accent }} aria-hidden="true" />
				<span className="text-body font-semibold text-ink">{machine.name}</span>
				<span className="inline-flex items-center gap-4 rounded-full bg-selected-nav px-8 py-2 text-badge text-ink-muted">
					<Lock size={11} strokeWidth={2} aria-hidden="true" />
					{t("machines.remoteE2eeHint")}
				</span>

				<div className="ml-8 inline-flex rounded-6 border border-border bg-sidebar p-2" role="tablist">
					<button
						type="button"
						role="tab"
						aria-selected={tab === "files"}
						data-testid="remote-tab-files"
						onClick={() => setTab("files")}
						className={cn(
							"rounded-4 border-0 px-8 py-3 text-badge font-medium cursor-pointer",
							tab === "files" ? "bg-window text-ink shadow-xs" : "bg-transparent text-ink-muted hover:text-ink",
						)}
					>
						{t("machines.filesTab")}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={tab === "automations"}
						data-testid="remote-tab-automations"
						onClick={() => setTab("automations")}
						className={cn(
							"inline-flex items-center gap-4 rounded-4 border-0 px-8 py-3 text-badge font-medium cursor-pointer",
							tab === "automations" ? "bg-window text-ink shadow-xs" : "bg-transparent text-ink-muted hover:text-ink",
						)}
					>
						<Bot size={11} aria-hidden="true" />
						{t("machines.automationsTab")}
					</button>
				</div>

				<div className="flex-1" />

				{tab === "files" ? (
					<>
						<button
							type="button"
							className="linear-btn shrink-0"
							disabled={selectedPath === "" || loading}
							aria-label={t("settingsCore.remote.relay.finderUp")}
							onClick={() => onSelectPath(parentOf(selectedPath))}
						>
							<ArrowUp size={13} aria-hidden="true" />
						</button>
						<button
							type="button"
							className="linear-btn shrink-0"
							disabled={loading}
							aria-label={t("machines.refresh")}
							onClick={() => void load(selectedPath)}
						>
							<RefreshCw size={13} aria-hidden="true" />
						</button>
						<form
							className="flex items-center gap-6"
							onSubmit={(event) => {
								event.preventDefault();
								void runSearch();
							}}
						>
							<div className="relative flex items-center">
								<Search size={13} className="pointer-events-none absolute left-8 text-ink-muted" aria-hidden="true" />
								<input
									type="search"
									data-testid="remote-search-input"
									value={query}
									onChange={(event) => setQuery(event.currentTarget.value)}
									placeholder={t("settingsCore.remote.relay.finderSearch")}
									aria-label={t("settingsCore.remote.relay.finderSearch")}
									className="h-28 w-240 rounded-6 border border-border bg-sidebar pl-26 pr-8 text-meta text-ink outline-none focus:border-accent"
								/>
							</div>
						</form>
					</>
				) : (
					<button
						type="button"
						className="linear-btn shrink-0"
						disabled={autoLoading}
						aria-label={t("machines.refresh")}
						onClick={() => void loadAutomations()}
					>
						<RefreshCw size={13} aria-hidden="true" />
					</button>
				)}
			</div>

			{tab === "files" ? (
				<>
					<div className="flex flex-none items-center gap-6 border-b border-border px-16 py-6 text-badge text-ink-muted">
						<button
							type="button"
							className="border-0 bg-transparent p-0 text-badge text-ink-muted hover:text-ink cursor-pointer"
							onClick={() => onSelectPath("")}
						>
							{t("settingsCore.remote.relay.finderRoot")}
						</button>
						{selectedPath !== "" ? <span className="truncate font-mono">{selectedPath}</span> : null}
					</div>

					<div className="flex min-h-0 flex-1 overflow-hidden">
						<div className="min-h-0 flex-1 overflow-auto p-12">
							{error !== null ? (
								<div className="rounded-8 border border-border bg-sidebar p-12 text-meta text-red-500" role="alert">
									{error}
								</div>
							) : null}
							{loading ? <p className="px-8 py-6 text-meta text-ink-muted">{t("settingsCore.remote.relay.finderLoading")}</p> : null}
							{!loading && error === null && rows.length === 0 ? (
								<p className="px-8 py-6 text-meta text-ink-muted">
									{t(searching ? "settingsCore.remote.relay.finderNoResults" : "settingsCore.remote.relay.finderEmpty")}
								</p>
							) : null}
							<ul className="m-0 flex list-none flex-col gap-2 p-0">
								{rows.map((row) => (
									<li key={row.key}>
										<button
											type="button"
											data-testid={`remote-row-${row.name}`}
											className={cn(
												"flex w-full items-center gap-10 rounded-6 border-0 bg-transparent px-10 py-6 text-left text-meta text-ink hover:bg-hover cursor-pointer",
												preview?.path === row.path && "bg-selected-nav",
											)}
											onClick={() => {
												if (row.folder) onSelectPath(row.path);
												else void openPreview(row.path);
											}}
										>
											{row.folder ? (
												<Folder size={15} className="flex-none text-accent" aria-hidden="true" />
											) : (
												<File size={15} className="flex-none text-ink-muted" aria-hidden="true" />
											)}
											<span className="min-w-0 flex-1 truncate font-medium">{row.name}</span>
											{!row.folder ? <Eye size={13} className="flex-none text-ink-faint" aria-hidden="true" /> : null}
											<span className="max-w-[40%] truncate text-badge text-ink-muted">{row.detail}</span>
										</button>
									</li>
								))}
							</ul>
						</div>

						{previewLoading || preview !== null ? (
							<div
								data-testid="remote-preview-pane"
								className="flex w-[42%] min-w-260 max-w-420 flex-none flex-col border-l border-border bg-sidebar"
							>
								<div className="flex flex-none items-center justify-between border-b border-border px-12 py-8">
									<span className="min-w-0 flex-1 truncate text-meta font-semibold text-ink">
										{preview?.name ?? t("machines.previewTitle")}
									</span>
									<button
										type="button"
										className="flex size-22 items-center justify-center rounded-6 border-0 bg-transparent text-ink-muted hover:bg-hover hover:text-ink cursor-pointer"
										aria-label={t("machines.previewClose")}
										onClick={() => setPreview(null)}
									>
										<X size={13} aria-hidden="true" />
									</button>
								</div>
								<div className="min-h-0 flex-1 overflow-auto p-12">
									{previewLoading ? (
										<p className="text-meta text-ink-muted">{t("machines.previewLoading")}</p>
									) : preview?.kind === "text" ? (
										<pre className="m-0 whitespace-pre-wrap break-words font-mono text-badge text-ink">{preview.text ?? ""}</pre>
									) : preview?.kind === "image" && preview.dataUrl ? (
										<img src={preview.dataUrl} alt={preview.name} className="max-w-full rounded-6 border border-border" />
									) : preview !== null ? (
										<p className="text-meta text-ink-muted">
											{t("machines.previewBinary", { size: preview.size, mime: preview.mimeType })}
										</p>
									) : null}
								</div>
							</div>
						) : null}
					</div>
				</>
			) : (
				<div data-testid="remote-automations-view" className="min-h-0 flex-1 overflow-auto p-16">
					{error !== null ? (
						<div className="mb-12 rounded-8 border border-border bg-sidebar p-12 text-meta text-red-500" role="alert">
							{error}
						</div>
					) : null}
					{autoLoading ? (
						<p className="text-meta text-ink-muted">{t("settingsCore.remote.relay.finderLoading")}</p>
					) : (
						<>
							<p className="mb-12 text-badge text-ink-muted">
								{automations?.daemon?.running ? t("machines.automationsDaemonOn") : t("machines.automationsDaemonOff")}
							</p>
							{rules.length === 0 ? (
								<p className="text-meta text-ink-muted">{t("machines.automationsEmpty")}</p>
							) : (
								<ul className="m-0 flex list-none flex-col gap-8 p-0">
									{rules.map((rule) => (
										<li
											key={rule.id}
											className="flex flex-col gap-4 rounded-8 border border-border bg-sidebar p-12"
										>
											<div className="flex items-center justify-between gap-8">
												<span className="text-meta font-semibold text-ink">{rule.id}</span>
												<span className="rounded-full bg-selected-nav px-8 py-2 text-badge text-ink-muted">
													{rule.enabled === false ? "Off" : "On"}
												</span>
											</div>
											<span className="truncate font-mono text-badge text-ink-muted">{rule.paths.join(", ")}</span>
											{rule.agent?.task ? <span className="text-badge text-ink-body">{rule.agent.task}</span> : null}
										</li>
									))}
								</ul>
							)}
						</>
					)}
				</div>
			)}
		</div>
	);
}
