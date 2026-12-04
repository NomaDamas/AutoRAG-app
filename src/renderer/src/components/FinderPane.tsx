import { errorReason } from "../../../shared/error-reason";
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { isTagPath, isVirtualListing, RECENTS_PATH, tagNameOf } from "../../../shared/fs-contract";
import type { FinderSource } from "../data/source";
import { DirectoryDataContext, type DirectoryData } from "../hooks/useDirectoryData";
import { useFinderController, type QuickLookBridge } from "../hooks/useFinderController";
import { useWholeSearch } from "../hooks/useWholeSearch";
import type { ControllerStore } from "../hooks/usePaneControllers";
import { pressRow } from "../lib/row-drag";
import type { AiDeliveryRequest } from "../state/ai-delivery";
import { attachmentsFromDrop, isAttachmentDrag, isFileTransferDrag, isFinderDrag, readDropFiles, readDropPaths } from "../state/attachments";
import { backgroundDropDir, dropTransferOp } from "../state/file-transfer";
import { batchToast } from "../state/format";
import { listFixedWidth, resetListColumns, setListColumnWidth, toggleListColumn, type ListColumnKey, type ListColumnsState } from "../state/list-columns";
import { basename, breadcrumbTrail } from "../state/paths";
import { requestSettingsCategory } from "../state/settings-navigation";
import { AI_SEARCH_PATH, AUTOMATIONS_PATH, editorFilePathOf, isVirtualTabPath, SETTINGS_PATH } from "../state/tabs";
import { searchGroups, type SearchGroupKey } from "../state/whole-search";
import { focusPane, type Pane, type Workspace } from "../state/workspace";
import { AutomationsTab } from "./AutomationsTab";
import { ColumnBrowser } from "./ColumnBrowser";
import { ColumnHeader } from "./ColumnHeader";

const DocumentEditorTab = lazy(() => import("./DocumentEditorTab").then((m) => ({ default: m.DocumentEditorTab })));
import { FileList } from "./FileList";
import type { BackgroundDropHandlers, RowCallbacks } from "./FileRow";
import { IconGrid } from "./IconGrid";
import { IndexProblemBanner } from "./IndexProblemBanner";
import { OutdatedDaemonBanner } from "./OutdatedDaemonBanner";
import { HEADER_VIEWPORT_CLASS, LIST_COLUMN_CLASS, followScrollLeft } from "./list-scroll";
import { PathBar } from "./PathBar";
import { TabStrip } from "./TabStrip";
import { ContentResults, SearchGroupTabs, SourceResults } from "./WholeSearch";

const autorag = window.autorag;

/**
 * How long an in-app drag must dwell on a tab before the tab adopts itself
 * (Finder's spring-loaded folders, applied to the tab strip).
 */
const TAB_SPRING_LOAD_MS = 1500;

/**
 * Everything a pane needs from the window, as one stable object: the App
 * builds it once and its methods read the latest state, so a pane re-renders
 * only when its own props change.
 */
export interface PaneShell {
	readonly source: FinderSource;
	readonly store: ControllerStore;
	/** The window's directory store and entry sidecar, shared by every pane. */
	readonly directoryData: DirectoryData;
	readonly quickLook: QuickLookBridge;
	update(change: (workspace: Workspace) => Workspace): void;
	onFocusSearch(): void;
	onFocusComposer(): void;
	/** ⌥⌘S / ⇧⌘P: show or hide the left sidebar / the inspector. */
	onToggleSidebar(): void;
	onToggleInspector(): void;
	onToast(message: string): void;
	/** A failure: the same toast with the red badge, also kept in the notification center. */
	onErrorToast(message: string): void;
	/** Attach to / send a query in the focused AI Search tab once it is visible. */
	deliverToAi(request: AiDeliveryRequest): void;
	setListColumns(change: (current: ListColumnsState) => ListColumnsState): void;
	/** A strip tab started a drag: the workspace shows where it can land. */
	beginTabDrag(tabId: number, event: DragEvent<HTMLDivElement>): void;
	endTabDrag(): void;
}

export interface FinderPaneProps {
	readonly pane: Pane;
	readonly focused: boolean;
	readonly canCloseTabs: boolean;
	/** The window is split: the focused pane marks its active tab. */
	readonly split: boolean;
	readonly showHiddenFiles: boolean;
	readonly listColumns: ListColumnsState;
	readonly draggingTabId: number | null;
	readonly shell: PaneShell;
}

/**
 * One workspace pane: its tab strip, the active tab's view, and the path bar.
 * Each pane runs its own Finder controller and publishes it to the window
 * chrome, which follows the focused pane.
 */
export const FinderPane = memo(function FinderPane({
	pane,
	focused,
	canCloseTabs,
	split,
	showHiddenFiles,
	listColumns,
	draggingTabId,
	shell,
}: FinderPaneProps): ReactElement {
	const { t } = useTranslation();
	const binding = useMemo(() => ({ pane, focused, canCloseTabs, update: shell.update }), [pane, focused, canCloseTabs, shell]);
	const finder = useFinderController(shell.source, shell.directoryData, binding, {
		showHiddenFiles,
		quickLook: shell.quickLook,
		onFocusSearch: shell.onFocusSearch,
		onFocusComposer: shell.onFocusComposer,
		onToggleSidebar: shell.onToggleSidebar,
		onToggleInspector: shell.onToggleInspector,
		onToast: shell.onToast,
		onErrorToast: shell.onErrorToast,
	});
	// The whole search (⌘F): the document index and every datasource answer next to the filename list, one group each.
	const wholeQuery = finder.searching && !isVirtualTabPath(finder.path) ? finder.query.trim() : "";
	const whole = useWholeSearch(shell.source, wholeQuery);
	const [groupChoice, setGroupChoice] = useState<{ readonly query: string; readonly key: SearchGroupKey }>({ query: "", key: "files" });
	const groups = useMemo(() => (whole === null ? [] : searchGroups(whole, finder.rows.length)), [whole, finder.rows.length]);
	// A new query starts on the file names; a group that is gone (a datasource removed) falls back to them too.
	const group: SearchGroupKey = groupChoice.query === wholeQuery && groups.some((candidate) => candidate.key === groupChoice.key) ? groupChoice.key : "files";
	const selectGroup = useCallback((key: SearchGroupKey) => setGroupChoice({ query: wholeQuery, key }), [wholeQuery]);
	const selectedDatasource = groups.find((candidate) => candidate.key === group)?.datasource ?? null;
	const headerViewportRef = useRef<HTMLDivElement>(null);
	// The list is the one sideways scroller; the column header follows it (`list-scroll.ts`).
	const listElement = finder.listRef.current;
	useLayoutEffect(() => {
		const header = headerViewportRef.current;
		return listElement === null || header === null ? undefined : followScrollLeft(listElement, header);
	}, [listElement, finder.layout]);
	const finderRef = useRef(finder);
	finderRef.current = finder;
	useLayoutEffect(() => {
		shell.store.publish(pane.id, finder);
	});
	useLayoutEffect(() => () => shell.store.remove(pane.id, finderRef.current), [shell, pane.id]);

	const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
	const [dropTabId, setDropTabId] = useState<number | null>(null);
	const [dropBackgroundDir, setDropBackgroundDir] = useState<string | null>(null);

	/**
	 * Spring-loaded tabs: dwelling with an in-app drag over a tab for
	 * TAB_SPRING_LOAD_MS adopts that tab, so the rows can then be dropped into a
	 * folder inside it. Leaving the tab, dropping, or the drag ending cancels
	 * the pending switch.
	 */
	const springTabRef = useRef<{ readonly id: number; readonly timer: number } | null>(null);
	const cancelSpringTab = useCallback((): void => {
		const armed = springTabRef.current;
		if (armed === null) return;
		window.clearTimeout(armed.timer);
		springTabRef.current = null;
	}, []);
	const armSpringTab = useCallback(
		(id: number): void => {
			if (springTabRef.current?.id === id) return;
			cancelSpringTab();
			springTabRef.current = {
				id,
				timer: window.setTimeout(() => {
					springTabRef.current = null;
					setDropTabId(null);
					finderRef.current.selectTabId(id);
				}, TAB_SPRING_LOAD_MS),
			};
		},
		[cancelSpringTab],
	);
	useEffect(() => cancelSpringTab, [cancelSpringTab]);

	/* A drag that leaves the app (or ends anywhere) clears the drop highlights. */
	useEffect(() => {
		const reset = (): void => {
			setDropTargetPath(null);
			setDropTabId(null);
			setDropBackgroundDir(null);
			cancelSpringTab();
		};
		window.addEventListener("dragend", reset);
		window.addEventListener("drop", reset);
		return () => {
			window.removeEventListener("dragend", reset);
			window.removeEventListener("drop", reset);
		};
	}, [cancelSpringTab]);

	/**
	 * Only browser files need a byte upload; desktop paths keep the existing
	 * transfer below. Relist the captured destination, not the folder the user
	 * may have navigated to while the upload was running.
	 */
	const uploadDropped = useCallback(
		(event: DragEvent<HTMLDivElement>, folder: string): boolean => {
			if (folder === "" || isVirtualListing(folder) || isVirtualTabPath(folder)) return false;
			const fs: typeof autorag.fs & {
				readonly uploadFiles?: (folder: string, files: File[]) => Promise<{ name: string; ok: boolean }[]>;
			} = autorag.fs;
			const uploadFiles = fs.uploadFiles;
			const files = readDropFiles(event.dataTransfer, autorag.pathForFile, typeof uploadFiles === "function");
			if (files.length === 0 || uploadFiles === undefined) return false;
			event.preventDefault();
			void uploadFiles(folder, files)
				.then(async (results) => {
					const failed = results.filter((result) => !result.ok);
					(failed.length > 0 ? shell.onErrorToast : shell.onToast)(batchToast("copy", {
						ok: results.filter((result) => result.ok).map((result) => result.name),
						failed: failed.map((result) => ({
							path: result.name,
							message: t("common.error"),
						})),
					}));
					const outcome = await shell.directoryData.store.load(folder, "silent");
					if (outcome.kind === "error") throw outcome.error;
				})
				.catch((error: unknown) => shell.onErrorToast(errorReason(error)));
			return true;
		},
		[shell, t],
	);

	const backgroundDrop = useCallback(
		(dir: string): BackgroundDropHandlers => ({
			onContextMenu: (event) => {
				// A row/tile's own context menu owns the event; only the empty
				// background opens the New / Paste menu.
				if (event.target instanceof Element && event.target.closest('[role="row"], [role="option"]') !== null) return;
				event.preventDefault();
				// Recents (and the virtual tabs) have no folder to create into.
				if (dir === "" || finder.searching) return;
				finder.openBackgroundContextMenu(event, dir);
			},
			// A folder row claims its drop (`preventDefault`); anywhere else in the
			// listing — empty space or a file row — the drop lands in this folder.
			onDragOver: (event) => {
				const destination = backgroundDropDir(dir, { searching: finder.searching, claimed: event.defaultPrevented });
				if (destination === null || !isFileTransferDrag(event.dataTransfer.types)) return;
				event.preventDefault();
				event.dataTransfer.dropEffect = dropTransferOp(isFinderDrag(event.dataTransfer.types), event.altKey);
				setDropTargetPath(null);
				setDropTabId(null);
				setDropBackgroundDir((current) => (current === destination ? current : destination));
			},
			onDrop: (event) => {
				const destination = backgroundDropDir(dir, { searching: finder.searching, claimed: event.defaultPrevented });
				setDropBackgroundDir(null);
				if (destination === null) return;
				if (uploadDropped(event, destination)) return;
				const paths = readDropPaths(event.dataTransfer, autorag.pathForFile);
				if (paths.length === 0) return;
				event.preventDefault();
				const copy = dropTransferOp(isFinderDrag(event.dataTransfer.types), event.altKey) === "copy";
				finder.transferDropped(paths, destination, copy);
			},
			onDragLeave: (event) => {
				if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
				setDropBackgroundDir((current) => (current === dir ? null : current));
			},
		}),
		[finder.searching, finder.transferDropped, finder.openBackgroundContextMenu, uploadDropped],
	);

	// One object per drop highlight, not per render: every row and tile gets
	// it, and the controller's handlers are stable (useLatestCallback).
	const dragEntries = finder.dragEntries;
	const transferDropped = finder.transferDropped;
	const rowCallbacks = useMemo<RowCallbacks>(
		() => ({
			onClick: finder.clickRow,
			onOpen: finder.openEntry,
			onContextMenu: finder.openContextMenu,
			// Inside the window the rows are an in-app drag; past its edge, the OS's file drag.
			onPointerDown: (entry, event) => pressRow(event, { entries: () => dragEntries(entry), startNative: autorag.fs.startDrag }),
			// A folder row claims an in-app drag (the rows move into it, ⌥ copies); the
			// listing's own handler sees `defaultPrevented` and stays out.
			onDragOver: (entry, event) => {
				if (entry.kind !== "folder" || !isFileTransferDrag(event.dataTransfer.types)) return;
				event.preventDefault();
				event.dataTransfer.dropEffect = dropTransferOp(isFinderDrag(event.dataTransfer.types), event.altKey);
				setDropBackgroundDir(null);
				setDropTargetPath((current) => (current === entry.path ? current : entry.path));
			},
			onDrop: (entry, event) => {
				setDropTargetPath(null);
				setDropBackgroundDir(null);
				if (entry.kind !== "folder") return;
				if (uploadDropped(event, entry.path)) return;
				const paths = readDropPaths(event.dataTransfer, autorag.pathForFile);
				if (paths.length === 0) return;
				// No stopPropagation: the window "drop" listener clears the AI panel's
				// drag overlay (and the highlights) once the transfer has started.
				event.preventDefault();
				const copy = dropTransferOp(isFinderDrag(event.dataTransfer.types), event.altKey) === "copy";
				transferDropped(paths, entry.path, copy);
			},
			dropTargetPath,
			onToggleIndex: finder.toggleIndex,
			onToggleStack: finder.toggleStack,
			onToggleFolder: finder.toggleFolder,
			onRenameChange: finder.setRenameDraft,
			onRenameCommit: finder.commitRename,
			onRenameCancel: finder.cancelRename,
			onVisible: finder.noteVisible,
		}),
		[
			finder.clickRow,
			finder.openEntry,
			finder.openContextMenu,
			dragEntries,
			transferDropped,
			uploadDropped,
			dropTargetPath,
			finder.toggleIndex,
			finder.toggleStack,
			finder.toggleFolder,
			finder.setRenameDraft,
			finder.commitRename,
			finder.cancelRename,
			finder.noteVisible,
		],
	);

	const focusedEntry = finder.focusedEntry;
	const familyEntries = focusedEntry !== null ? finder.familyEntriesFor(focusedEntry.path) : null;
	const variantColumn =
		familyEntries !== null && finder.layout === "columns" && familyEntries.members.length > 0
			? { count: familyEntries.members.length, rows: familyEntries.members }
			: null;
	const listingDir = finder.path === RECENTS_PATH || isVirtualTabPath(finder.path) ? "" : finder.path;

	return (
		<DirectoryDataContext value={shell.directoryData}>
			<section
				className="finder flex h-full flex-col min-w-0 min-h-0"
				aria-label="Finder"
				data-pane-id={pane.id}
				data-focused={focused ? "true" : undefined}
				onMouseDownCapture={() => {
					shell.update((workspace) => focusPane(workspace, pane.id));
					finder.focusFinder();
				}}
			>
				<TabStrip
					tabs={finder.tabs}
					canClose={finder.canCloseTabs}
					onSelect={finder.selectTabId}
					onClose={finder.closeTabId}
					onNewTab={finder.newTab}
					dropTabId={dropTabId}
					focusMark={split && focused}
					draggingTabId={draggingTabId}
					onTabDragStart={shell.beginTabDrag}
					onTabDragEnd={shell.endTabDrag}
					onTabDragOver={(id, event) => {
						const aiTab = finder.tabs.some((tab) => tab.id === id && tab.aiSearch);
						if (aiTab ? !isAttachmentDrag(event.dataTransfer.types) : !isFileTransferDrag(event.dataTransfer.types)) return;
						setDropBackgroundDir(null);
						event.preventDefault();
						event.dataTransfer.dropEffect = aiTab ? "copy" : dropTransferOp(isFinderDrag(event.dataTransfer.types), event.altKey);
						setDropTabId((current) => (current === id ? current : id));
						if (finder.tabs.some((tab) => tab.id === id && !tab.active)) armSpringTab(id);
					}}
					onTabDragLeave={(id) => {
						cancelSpringTab();
						setDropTabId((current) => (current === id ? null : current));
					}}
					onTabDrop={(id, event) => {
						cancelSpringTab();
						setDropTabId(null);
						setDropBackgroundDir(null);
						if (finder.tabs.some((tab) => tab.id === id && tab.aiSearch)) {
							// An AI Search tab takes the drop as chat attachments, not a file move.
							if (!isAttachmentDrag(event.dataTransfer.types)) return;
							event.preventDefault();
							const dropped = attachmentsFromDrop(event.dataTransfer, autorag.pathForFile);
							if (dropped.length === 0) return;
							finder.selectTabId(id);
							shell.deliverToAi({ attach: dropped });
							return;
						}
						const target = pane.tabs.find((tab) => tab.id === id);
						if (target !== undefined && uploadDropped(event, target.path)) {
							finder.selectTabId(id);
							return;
						}
						const paths = readDropPaths(event.dataTransfer, autorag.pathForFile);
						if (paths.length === 0) return;
						event.preventDefault();
						const copy = dropTransferOp(isFinderDrag(event.dataTransfer.types), event.altKey) === "copy";
						finder.dropOnTab(id, paths, copy);
					}}
				/>
				{finder.path === SETTINGS_PATH ? (
					// Settings takes over the whole window (App renders it) while this tab is focused.
					<div className="min-h-0 flex-1 bg-subtle-alt" />
				) : finder.path === AUTOMATIONS_PATH ? (
					<AutomationsTab />
				) : finder.path === AI_SEARCH_PATH ? (
					// The tab's chat is mounted by the workspace over this body, so it survives moving panes.
					<div className="min-h-0 flex-1 bg-subtle-alt" />
				) : editorFilePathOf(finder.path) !== null ? (
					<Suspense fallback={<div className="min-h-0 flex-1 bg-window" />}>
						<DocumentEditorTab
							key={finder.path}
							filePath={editorFilePathOf(finder.path)!}
							onOpenExternal={(targetPath) => void shell.source.open(targetPath)}
							onOpenEditorFile={finder.openDocumentEditor}
						/>
					</Suspense>
				) : (
					<>
						{/* Figma 428:1845: the group tabs sit right on the results; no scope row, no ask button. */}
						{whole !== null ? <SearchGroupTabs groups={groups} selected={group} onSelect={selectGroup} /> : null}
						<IndexProblemBanner
							onFixEmbedding={() => {
								// The embedding choice lives on Settings > AI.
								requestSettingsCategory("ai");
								finder.openSettings();
							}}
						/>
						<OutdatedDaemonBanner
							onOpenSettings={() => {
								requestSettingsCategory("indexing");
								finder.openSettings();
							}}
						/>
						{whole !== null && group === "content" ? (
							<ContentResults query={whole.query} content={whole.content} onOpen={finder.openEntry} onReveal={finder.revealEntryInNewTab} />
						) : whole !== null && selectedDatasource !== null ? (
							<SourceResults
								query={whole.query}
								datasource={selectedDatasource}
								answer={whole.sources.get(selectedDatasource.id)}
								onOpenUrl={(url) => void shell.source.openUrl(url)}
							/>
						) : finder.layout === "icons" ? (
							<IconGrid
								sections={finder.stackSections}
								listRef={finder.listRef}
								searching={finder.searching}
								emptyText={finder.emptyText}
								selectedKeys={finder.selection.keys}
								focusedZone={focused && finder.zone === "finder"}
								flashPath={finder.flashPath}
								renamePath={finder.renamePath}
								renameDraft={finder.renameDraft}
								versionFamilyError={finder.versionFamilyError}
								onRetryVersionFamilies={finder.retryVersionFamilies}
								background={backgroundDrop(listingDir)}
								dropBackground={dropBackgroundDir === finder.path}
								callbacks={rowCallbacks}
								onMarqueeSelect={finder.marqueeSelect}
							/>
						) : finder.layout === "columns" ? (
							<ColumnBrowser
								panes={finder.columnPanes}
								listRef={finder.listRef}
								emptyText={finder.emptyText}
								selectedKeys={finder.selection.keys}
								focusedZone={focused && finder.zone === "finder"}
								flashPath={finder.flashPath}
								renamePath={finder.renamePath}
								renameDraft={finder.renameDraft}
								versionFamilyError={finder.versionFamilyError}
								onRetryVersionFamilies={finder.retryVersionFamilies}
								variantColumn={variantColumn}
								onSelectVariant={finder.revealEntry}
								columnCallbacks={{ onClick: finder.clickColumnRow }}
								paneBackground={backgroundDrop}
								dropBackgroundDir={dropBackgroundDir}
								callbacks={rowCallbacks}
							/>
						) : (
							<div className={LIST_COLUMN_CLASS}>
								<div ref={headerViewportRef} className={HEADER_VIEWPORT_CLASS}>
								<ColumnHeader
									sort={finder.sort}
									searching={finder.searching}
									onSort={finder.sortBy}
									columns={listColumns}
									minWidth={listFixedWidth(listColumns)}
									onToggleColumn={(key: ListColumnKey) => shell.setListColumns((current) => toggleListColumn(current, key))}
									onResetColumns={() => shell.setListColumns(() => resetListColumns())}
									onResizeColumn={(key: string, px: number) => shell.setListColumns((current) => setListColumnWidth(current, key, px))}
								/>
								</div>
								<FileList
									sections={finder.stackSections}
									listPath={finder.path}
									columns={listColumns}
									minWidth={listFixedWidth(listColumns)}
									versionFamilyError={finder.versionFamilyError}
									onRetryVersionFamilies={finder.retryVersionFamilies}
									listRef={finder.listRef}
									searching={finder.searching}
									{...(finder.searching ? { highlight: finder.query } : {})}
									emptyText={finder.emptyText}
									selectedKeys={finder.selection.keys}
									focusedZone={focused && finder.zone === "finder"}
									flashPath={finder.flashPath}
									renamePath={finder.renamePath}
									renameDraft={finder.renameDraft}
									background={backgroundDrop(listingDir)}
									dropBackground={dropBackgroundDir === finder.path}
									callbacks={rowCallbacks}
								/>
							</div>
						)}
						<PathBar
							path={finder.path}
							crumbs={finder.inTrashLocation ? [{ label: t("places.trash"), path: finder.path, separator: false, isLast: true }] : breadcrumbTrail(finder.path, Number.MAX_SAFE_INTEGER)}
							selectedName={focusedEntry !== null && focusedEntry.kind === "file" ? focusedEntry.name : null}
							selectedPath={focusedEntry !== null && focusedEntry.kind === "file" ? focusedEntry.path : null}
							onNavigate={finder.navigate}
							onCopyPath={finder.copyPathText}
							onGoToPath={finder.goToPath}
							completePath={finder.completePath}
							openEditor={finder.pathEditingCount}
							onEditorClosed={finder.endPathEdit}
						/>
					</>
				)}
			</section>
		</DirectoryDataContext>
	);
});
