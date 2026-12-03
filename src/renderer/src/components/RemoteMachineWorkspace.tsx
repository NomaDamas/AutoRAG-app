import { ArrowUp, File, Folder, Lock, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { DirListing, FsEntry, FsLocation, FsSearchResult } from "../../../shared/fs-contract";
import { machineAccentColor, type MachineSpace } from "../state/machine-spaces";

interface RemoteRow {
	readonly key: string;
	readonly name: string;
	readonly path: string;
	readonly folder: boolean;
	readonly detail: string;
}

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
	const [rows, setRows] = useState<readonly RemoteRow[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [searching, setSearching] = useState(false);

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

	useEffect(() => {
		setQuery("");
		void load(selectedPath);
	}, [load, selectedPath]);

	const runSearch = async (): Promise<void> => {
		const trimmed = query.trim();
		if (trimmed === "") {
			void load(selectedPath);
			return;
		}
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
				<div className="flex-1" />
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
							value={query}
							onChange={(event) => setQuery(event.currentTarget.value)}
							placeholder={t("settingsCore.remote.relay.finderSearch")}
							aria-label={t("settingsCore.remote.relay.finderSearch")}
							className="h-28 w-240 rounded-6 border border-border bg-sidebar pl-26 pr-8 text-meta text-ink outline-none focus:border-accent"
						/>
					</div>
				</form>
			</div>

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
								className="flex w-full items-center gap-10 rounded-6 border-0 bg-transparent px-10 py-6 text-left text-meta text-ink hover:bg-hover cursor-pointer"
								onClick={() => {
									if (row.folder) onSelectPath(row.path);
								}}
							>
								{row.folder ? (
									<Folder size={15} className="flex-none text-accent" aria-hidden="true" />
								) : (
									<File size={15} className="flex-none text-ink-muted" aria-hidden="true" />
								)}
								<span className="min-w-0 flex-1 truncate font-medium">{row.name}</span>
								<span className="max-w-[45%] truncate text-badge text-ink-muted">{row.detail}</span>
							</button>
						</li>
					))}
				</ul>
			</div>
		</div>
	);
}
