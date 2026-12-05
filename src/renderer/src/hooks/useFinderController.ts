import { errorReason } from "../../../shared/error-reason";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useLatestCallback } from "./useLatestCallback";
import { useFolderListings } from "./useFolderListings";
import { useRowPipeline } from "./useRowPipeline";
import { useFinderKeyboard } from "./useFinderKeyboard";
import { revealTarget, type ScrollRequest } from "./list-reveal";
import type { MouseEvent as ReactMouseEvent, RefObject } from "react";
import { NO_CAPABILITIES, type ActionAnchor, type ActionCapabilities, type CompressFormat, type OpenWithApplication } from "../../../shared/actions-contract";
import type { QuickLookTarget } from "../../../preview/shared/contract";
import { documentEditorSurface } from "../../../shared/document-editor-contract";
import { archiveFormatOf } from "../../../shared/archive-formats";
import { isTagPath, isVirtualListing, RECENTS_PATH, tagPath } from "../../../shared/fs-contract";
import type { IndexStatus } from "../../../shared/index-contract";
import { DUPEY_LAYER_ID, type LiveMessage } from "../../../shared/live-contract";
import type { ServiceEntry } from "../../../shared/services-contract";
import type { DirectoryStore } from "../data/directory-store";
import type { FinderEntry } from "../data/entries";
import type { EntrySidecar } from "../data/entry-sidecar";
import { navGroups, type NavGroup, type NavItem } from "../data/places";
import { type FinderLocation, type FinderSource, pickInitialPath } from "../data/source";
import { useTagCatalog } from "./useTagCatalog";
import { useSidebarPins, type SidebarPins } from "./useSidebarPins";
import { useSidebarSettings } from "./useSidebarSettings";
import { useContextMenuSettings } from "./useContextMenuSettings";
import { usePlayerState } from "./usePlayerState";
import { isPlayableVideoName } from "../../../player/shared/subtitles";
import { useShortcutSettings } from "./useShortcutSettings";
import { onMagicActionDone, startMagicActionRun } from "./useMagicAction";
import { sharedTags, sidebarTags, tagKey } from "../state/tags";
import { finderDragEntries } from "../state/attachments";
import { validateName } from "../state/collision";
import {
	chooseInColumn,
	type ColumnDirection,
	columnPanes,
	columnStep,
	pruneChain,
	slideBack,
} from "../state/columns";
import {
	buildBackgroundContextMenu,
	buildContextMenu,
	type FinderMenuAction,
	type FinderMenuEntry,
} from "../state/context-menu";
import type { NewFileFormatId } from "../../../shared/new-file-contract";
import { planTransfer } from "../state/file-transfer";
import { isPeerRef } from "../../../shared/peer-path";
import { fileExtension, type FileActionTarget } from "../state/file-actions";
import { conversionErrorMessage, type ConvertRenameState } from "../state/convert-rename";
import type { ReductionLevel } from "../../../shared/size-reduction";
import { createReduceSizeDialogState, type ReduceSizeDialogState } from "../state/reduce-size-dialog";
import { cancelBackgroundTask, enqueueBackgroundTask, updateBackgroundTaskProgress } from "./useBackgroundTasks";
import { batchToast, emptyStateText, emptyTrashToast, historyToast, indexToast } from "../state/format";
import { evidenceSourceUrl, findEvidenceSource } from "../state/evidence";
import type { FocusZone } from "../state/keymap";
import { nearestExistingAncestor, pruneSelection, withoutPaths } from "../state/live";
import {
	adoptInvoke,
	adoptMessage,
	adoptResync,
	EMPTY_LAYER_STORE,
	selectDupey,
	type LayerStore,
} from "../state/layers";
import { activeNavPath, basename, breadcrumbTrail, completePath as completePathInput, dirname, resolvePathInput, type Crumb, type PathCompletion } from "../state/paths";
import {
	applyRowClick,
	EMPTY_SELECTION,
	moveSelection,
	type ScrollIntent,
	type SelectionState,
} from "../state/selection";
import {
	GROUP_STORAGE_KEY,
	parseGroupKey,
	type GroupKey,
	type GroupSection,
} from "../state/grouping";
import { locationOf } from "../state/entry-values";
import { type SortDirection, type SortKey, type SortState, SORT_STORAGE_KEY, cycleSort, explicitSort, parseStoredSort, serializeSort } from "../state/sort";
import {
	expandedFolders,
	isInsideFolder,
	toggleExpanded,
	type TreeRow,
} from "../state/folder-tree";
import {
	buildVersionFamilies,
	EMPTY_VERSION_FAMILIES,
	familyViewFor,
	stackSelectionKeys,
	type VersionFamilies,
	type VersionFamiliesResult,
	type VersionFamilyError,
	type VersionFamilyView,
	type VersionRelation,
} from "../state/version-family";
import {
	activeTab,
	AI_SEARCH_PATH,
	AUTOMATIONS_PATH,
	applyColumnChoice,
	exitVirtualTab,
	goBack,
	goForward,
	isDocumentEditorTabPath,
	isVirtualTabPath,
	navigateTab,
	openAiSearchTab,
	openEvidenceFolderTab,
	openOrSelectFolderTab,
	openTab,
	openTabAt,
	openTabRevealing,
	patchActiveTab,
	selectAdjacentTab,
	selectTab,
	setActiveTabGrouping,
	setActiveTabSort,
	showAiSearchInActiveTab,
	tabTitle,
	type TabsState,
} from "../state/tabs";
import {
	closeWorkspaceTab,
	evacuateWorkspace,
	focusTab,
	focusAiSearchInWorkspace,
	openOrSelectAutomationsInWorkspace,
	openOrSelectDocumentEditorInWorkspace,
	openOrSelectFolderInWorkspace,
	openOrSelectSettingsInWorkspace,
	reopenClosedTab as reopenClosedWorkspaceTab,
	updatePaneTabs,
	type Pane,
	type Workspace,
} from "../state/workspace";
import type { TabView } from "../components/TabStrip";
import type { ColumnPaneView } from "../components/ColumnBrowser";
import { parseViewMode, VIEW_MODE_STORAGE_KEY, type ViewMode } from "../state/view-mode";

/** --time-flash */
const FLASH_MS = 1800;
/** How long a reveal flash waits for its row to be listed before it is dropped. */
const FLASH_WAIT_MS = 10_000;

interface ContextMenuState {
	readonly cursor: { readonly x: number; readonly y: number };
	/** The row the menu targets; null for the empty-space menu. */
	readonly entry: FinderEntry | null;
	/** The folder a background New / Paste acts on (the pane the menu was opened in). */
	readonly dir: string;
}

function single(path: string): SelectionState {
	return { keys: [path], anchor: path, focus: path };
}

function readStoredViewMode(): ViewMode {
	try {
		return parseViewMode(globalThis.localStorage?.getItem(VIEW_MODE_STORAGE_KEY) ?? null);
	} catch {
		// Storage can be unavailable (sandboxed renderer, tests); the list view is the default.
		return parseViewMode(null);
	}
}

let launchGroupingKey: GroupKey | undefined;

/**
 * The grouping a tab shows until the user picks one: the last choice stored
 * before this launch, read once. Fixing it for the session keeps a tab's
 * display from changing when it moves to a pane mounted after another tab's choice.
 */
function launchGrouping(): GroupKey {
	if (launchGroupingKey === undefined) {
		try {
			launchGroupingKey = parseGroupKey(globalThis.localStorage?.getItem(GROUP_STORAGE_KEY) ?? null);
		} catch {
			// Storage can be unavailable (sandboxed renderer, tests); grouping stays off.
			launchGroupingKey = parseGroupKey(null);
		}
	}
	return launchGroupingKey;
}

let launchSortValue: SortState | null | undefined;

/**
 * The sort a tab shows until the user picks one: the last choice stored before this launch, read once, for the
 * same reason as the grouping above.
 */
function launchSort(): SortState | null {
	if (launchSortValue === undefined) {
		try {
			launchSortValue = parseStoredSort(globalThis.localStorage?.getItem(SORT_STORAGE_KEY) ?? null);
		} catch {
			// Storage can be unavailable (sandboxed renderer, tests); the folder's own order stays.
			launchSortValue = null;
		}
	}
	return launchSortValue;
}

/** A tab's shown sort: its own choice, else the launch sort, which search results do not take (they keep their relevance order). */
function shownSort(tab: { readonly sort: SortState | null | undefined }, searching: boolean): SortState | null {
	return tab.sort !== undefined ? tab.sort : searching ? null : launchSort();
}

/** The last choice seeds the next launch's tabs; tabs of this session keep what they have. */
function rememberSort(sort: SortState | null): void {
	try {
		globalThis.localStorage?.setItem(SORT_STORAGE_KEY, serializeSort(sort));
	} catch (error) {
		console.warn("sort could not be stored", error);
	}
}

interface RenameState {
	readonly path: string;
	readonly draft: string;
}

/** A running Compress the user asked to stop, waiting for the confirm. */
export interface CompressStopState {
	readonly id: string;
	readonly name: string;
}

export interface FinderController {
	readonly tabs: readonly TabView[];
	/** The window holds more than one tab, so a close can succeed. */
	readonly canCloseTabs: boolean;
	readonly path: string;
	readonly crumbs: readonly Crumb[];
	readonly canGoBack: boolean;
	readonly canGoForward: boolean;
	readonly query: string;
	readonly searchFocused: boolean;
	/** Bumped by every ⇧⌘G (and ⌘L, while that chord is still the default): each bump opens the path bar's editor. */
	readonly pathEditingCount: number;
	/** Start editing the path (⇧⌘G). */
	editPath(): void;
	/** The edit ended: Enter, Escape, or the bar closed it itself. */
	endPathEdit(): void;
	readonly searching: boolean;
	readonly emptyText: string;
	readonly rows: readonly FinderEntry[];
	readonly stackRows: readonly TreeRow[];
	/** The same rows split into the toolbar Group control's visual sections. */
	readonly stackSections: readonly GroupSection<TreeRow>[];
	readonly sort: SortState | null;
	/** The toolbar Group control's active criterion. */
	readonly grouping: GroupKey;
	readonly zone: FocusZone;
	readonly selection: SelectionState;
	readonly flashPath: string | null;
	readonly renamePath: string | null;
	readonly renameDraft: string;
	/** AutoRAG local-index state for a file path; rows read it from the sidecar directly. */
	indexStatusFor(path: string): IndexStatus | null;
	/** Non-null when dupey is missing or a version-family scan failed. */
	readonly versionFamilyError: VersionFamilyError | null;
	/** Path of the sidebar row that owns the current folder (null when none does). */
	readonly activeNavPath: string | null;
	/** Sidebar groups built from the live OS locations. */
	readonly navGroups: readonly NavGroup[];
	/** Pin, unpin, and reorder of the sidebar's Favorites (they write `AppSettings.sidebar`). */
	readonly sidebarPins: SidebarPins;
	/** The open right-click menu; `onEntry` is false for the empty-space menu. */
	readonly contextMenu: { readonly cursor: { readonly x: number; readonly y: number }; readonly onEntry: boolean } | null;
	readonly contextMenuEntries: readonly FinderMenuEntry[];
	/** The mode the toolbar toggle shows as chosen. */
	readonly viewMode: ViewMode;
	/** The view actually rendered: the column view shows search results as a list. */
	readonly layout: ViewMode;
	/** Search scope: every location, or only the current folder subtree (v7 scope bar). */
	readonly searchScope: SearchScope;
	setSearchScope(scope: SearchScope): void;
	/** The single focused row (null when the selection is empty or multiple). */
	readonly focusedEntry: FinderEntry | null;
	/** Every selected row in visual order — the Inspector summarizes the set when more than one is selected. */
	readonly selectedEntries: readonly FinderEntry[];
	/** The dupey family a path heads or belongs to — the inspector "Versions" section. */
	versionFamilyFor(path: string): VersionFamilyView | null;
	/** Same family with real entries attached — the column view's variants pane. */
	familyEntriesFor(path: string): { readonly head: FinderEntry; readonly members: readonly { readonly entry: FinderEntry; readonly relation: VersionRelation }[] } | null;
	/** Navigate the current tab to the entry's folder and reveal the row (version-member click). */
	revealEntry(entry: FinderEntry): void;
	/** Navigate the current tab to `entry`'s folder and scroll `entry` into view without selecting it, so a guided click lands on the real row. */
	showEntryFolder(entry: FinderEntry): void;
	/** Open a new tab on the entry's enclosing folder and reveal the row, keeping the current tab's search intact. */
	revealEntryInNewTab(entry: FinderEntry): void;
	/** Create an "untitled folder" in the current directory and select it. */
	newFolder(): void;
	/** Create a new file of `format` in the current directory and select it. */
	newFile(format: NewFileFormatId): void;
	/** Trash a single entry (inspector chip). */
	trashEntry(entry: FinderEntry): void;
	/** Copy a single entry's path to the system clipboard (inspector chip). */
	copyEntryPath(entry: FinderEntry): void;
	/** Copy one absolute path (a path bar segment) to the system clipboard. */
	copyPathText(path: string): void;
	/** What this machine can run, so the Inspector action bar never offers a dead button. */
	readonly actionCapabilities: ActionCapabilities;
	/** Run one Inspector action (open, share, or an action request). */
	runEntryAction(entry: FinderEntry, target: FileActionTarget, anchor: ActionAnchor | null): void;
	/** Run one Inspector action over the whole multi-selection (Compress, Share). */
	runSelectionAction(target: FileActionTarget, anchor?: ActionAnchor | null): void;
	/** Trash every selected entry (the multi-selection inspector's Trash button). */
	trashSelection(): void;
	/** Include every selected entry in the index, or leave every one out (the multi-selection inspector's index button). */
	setSelectionIndexed(include: boolean): void;
	/** The applications the OS registers for `entry`'s type, default first (the "다른 앱으로 열기" menu). */
	loadOpenWithApplications(entry: FinderEntry): Promise<readonly OpenWithApplication[]>;
	/** The "용량 줄이기" dialog (choosing level/mode, or actively reducing with live progress); null when closed. */
	readonly reduceDialog: ReduceSizeDialogState | null;
	setReduceDialogLevel(level: ReductionLevel): void;
	setReduceDialogReplaceOriginal(replaceOriginal: boolean): void;
	confirmReduceSize(): void;
	cancelReduceSize(): void;
	minimizeReduceSize(): void;
	/** The rows a drag of `entry` carries: the whole selection when it is selected, else just `entry`. */
	dragEntries(entry: FinderEntry): readonly FinderEntry[];
	/** Copy the current selection to the in-app file clipboard (⌘C). */
	copySelection(): void;
	/** Cut the current selection to the in-app file clipboard (⌘X). */
	cutSelection(): void;
	/** Paste the file clipboard into the current folder (⌘V; `move` is ⌥⌘V). */
	pasteClipboard(move: boolean): void;
	/** Undo the newest recorded file operation (⌘Z). */
	undoLastOperation(): void;
	/** Redo the operation the last undo took back (⇧⌘Z). */
	redoLastOperation(): void;
	/** True while the focused tab lists the Trash location itself. */
	readonly inTrashLocation: boolean;
	/** Put the selected trashed rows back where they came from (Trash view). */
	putBackSelection(): void;
	/** Open the destructive confirm for 휴지통 비우기. */
	requestEmptyTrash(): void;
	/** Run the confirmed 휴지통 비우기. */
	confirmEmptyTrash(): void;
	/** Close the 휴지통 비우기 confirm without deleting. */
	cancelEmptyTrash(): void;
	/** Whether the 휴지통 비우기 confirm is showing. */
	readonly emptyTrashConfirm: boolean;
	/** The Compress awaiting a stop answer (its sidebar row was clicked); null when none. */
	readonly compressStop: CompressStopState | null;
	/** Stop that Compress; the partial archive is removed. */
	confirmCompressStop(): void;
	/** Close the stop confirm and let the Compress run on. */
	keepCompressing(): void;
	/** The rename that would convert the file, waiting for the keep/replace answer or running; null when none. */
	readonly convertRename: ConvertRenameState | null;
	/** Convert into the new name: keep the original, or replace it (the original moves to the Trash). */
	confirmConvertRename(keepOriginal: boolean): void;
	/** Drop the pending question, or stop the conversion that is running. */
	cancelConvertRename(): void;
	/** Hide the active conversion modal while keeping the conversion running in the background queue. */
	minimizeConvertRename(): void;
	/** Open a temporary Evidence Folder in a new tab with the session's local evidence files. */
	openEvidenceFolder(paths: readonly string[]): void;
	/** Whether the close-Evidence-Folder confirm modal is showing. */
	readonly closeEvidenceFolderConfirm: boolean;
	/** Confirm closing the Evidence Folder tab and deleting its temporary directory. */
	confirmCloseEvidenceFolder(): void;
	/** Cancel closing the Evidence Folder tab. */
	cancelCloseEvidenceFolder(): void;
	/** An in-app row drop: ⌥ copies, otherwise the rows move into the target folder. */
	transferDropped(paths: readonly string[], destDir: string, copy: boolean): void;
	/** A drop on another tab: switch to it, then move/copy the rows into its folder. */
	dropOnTab(tabId: number, paths: readonly string[], copy: boolean): void;
	/** Column view panes, left to right (empty outside the column layout). */
	readonly columnPanes: readonly ColumnPaneView[];
	readonly listRef: RefObject<HTMLDivElement | null>;
	readonly searchRef: RefObject<HTMLInputElement | null>;
	navigate(path: string): void;
	/**
	 * The path bar's editor: go to a typed or pasted location. A folder opens,
	 * a file is revealed in its folder; resolves false (after a toast) when the
	 * text names nothing that exists.
	 */
	goToPath(input: string): Promise<boolean>;
	/** Direct child folder candidates for the path bar's inline completion. */
	completePath(input: string): Promise<readonly PathCompletion[]>;
	navigateNav(item: NavItem): void;
	/** Command-click on a sidebar folder: a new tab on that folder, leaving the current tab where it was. */
	openNavInNewTab(item: NavItem): void;
	/** Unmount the volume behind a sidebar row; tabs inside it move out first. */
	ejectNav(item: NavItem): void;
	selectTabId(id: number): void;
	closeTabId(id: number): void;
	newTab(): void;
	openSettings(): void;
	/** Sidebar "AI Search": the focused tab becomes AI Search. */
	showAiSearch(): void;
	/** Sidebar 자동화 / "자동화 탭에서 보기": the open Automations tab, else the focused tab becomes it. */
	showAutomations(): void;
	/** A new AI Search tab with an empty chat ("AI 요약", content search). */
	openAiSearch(): void;
	/** ⌘K: adopt the nearest AI Search tab, or open one. */
	focusAiSearch(): void;
	/** `dazzi <folder>`: focus the tab already showing the folder, else open a new tab on it. */
	openFolder(path: string): void;
	/** Open an editable file inside Dazzi's Document Editor tab (Option/Alt+click or Quick Look edit handoff). */
	openDocumentEditor(path: string): void;
	/** A filename search from a Settings / AI Search tab returns that tab to its folder. */
	leaveVirtualTab(): void;
	back(): void;
	forward(): void;
	setQuery(value: string): void;
	setSearchFocused(value: boolean): void;
	sortBy(key: SortKey): void;
	/** The toolbar Sort menu: an explicit key and direction (synced with the header cycle). */
	applySort(key: SortKey, direction: SortDirection): void;
	/** The toolbar Group menu: choose the grouping criterion (persisted). */
	setGrouping(key: GroupKey): void;
	showToast(message: string): void;
	/** In-app Quick Look for an arbitrary path (evidence source). */
	quickLookPath(path: string): void;
	/** Arrow keys pressed inside the Quick Look window move the Finder selection. */
	moveSelectionBy(delta: 1 | -1): void;
	/** Open the path's enclosing folder in a NEW tab, revealing the row; a web source opens in the OS browser. */
	revealEvidence(path: string): void;
	focusFinder(): void;
	clickRow(entry: FinderEntry, event: ReactMouseEvent<HTMLDivElement>): void;
	/**
	 * A marquee drag in the icon grid: the tiles it covers become the
	 * selection (`keys` in view order); the last one carries focus.
	 */
	marqueeSelect(keys: readonly string[]): void;
	/** A click in column-view pane `pane`: a folder opens in the next pane. */
	clickColumnRow(pane: number, entry: FinderEntry, event: ReactMouseEvent<HTMLDivElement>): void;
	setViewMode(mode: ViewMode): void;
	openEntry(entry: FinderEntry): void;
	openContextMenu(entry: FinderEntry, event: ReactMouseEvent<HTMLDivElement>): void;
	/** The empty-space menu for `dir` (New / Paste); defaults to the folder in view. */
	openBackgroundContextMenu(event: ReactMouseEvent<HTMLDivElement>, dir?: string): void;
	closeContextMenu(): void;
	runMenuAction(
		action: FinderMenuAction,
		format?: NewFileFormatId | null,
		serviceId?: string | null,
		tagName?: string | null,
		magicActionId?: string | null,
	): void;
	toggleIndex(entry: FinderEntry): void;
	toggleStack(entry: FinderEntry): void;
	/** Folder disclosure triangle: nest or hide the folder's contents in place. */
	toggleFolder(entry: FinderEntry): void;
	/** A row/tile mounted without an OS icon; the controller fills it in on scroll. */
	noteVisible(entry: FinderEntry): void;
	/** Scan for version stacks again; resolves once the scan has answered: true when it came back without an error. */
	retryVersionFamilies(): Promise<boolean>;
	setRenameDraft(value: string): void;
	commitRename(): void;
	cancelRename(): void;
}

export interface QuickLookBridge {
	readonly onQuickLook: (target: QuickLookTarget) => void;
	readonly closeQuickLook: () => void;
	readonly isQuickLookOpen: () => boolean;
}

/**
 * The workspace pane a controller drives: its tab strip comes from the pane,
 * and every tab change is written back through `update` (the App's
 * workspace state), so tab ids stay unique across panes.
 */
export interface PaneBinding {
	readonly pane: Pane;
	/** This pane has the window's focus: it alone answers the keyboard. */
	readonly focused: boolean;
	/** The window holds more than one tab, so a close can succeed. */
	readonly canCloseTabs: boolean;
	readonly update: (change: (workspace: Workspace) => Workspace) => void;
}

/** v7 search scope bar: the whole Mac or only the current folder subtree. */
export type SearchScope = "all" | "current";

export function useFinderController(
	source: FinderSource,
	data: { readonly store: DirectoryStore; readonly sidecar: EntrySidecar },
	binding: PaneBinding,
	options: {
		readonly showHiddenFiles?: boolean;
		readonly quickLook?: QuickLookBridge;
		/** ⌘F: reveal the shell that hosts the search field (it lives in the sidebar). */
		readonly onFocusSearch?: () => void;
		/** ⌘K: show an AI Search tab and focus its composer (owned by the App shell). */
		readonly onFocusComposer?: () => void;
		/** ⌥⌘S / ⇧⌘P: show or hide the left sidebar / the inspector (owned by the App shell). */
		readonly onToggleSidebar?: () => void;
		readonly onToggleInspector?: () => void;
		/** ⌘[: a view that keeps its own history (Automations) steps back itself and answers true; false leaves it to the tab's history. */
		readonly onStepBack?: () => boolean;
		/** The window's toast: one for every pane. */
		readonly onToast?: (message: string) => void;
		/** A failure: the toast with the red badge (and the notification center). Without it, failures fall back to `onToast`. */
		readonly onErrorToast?: (message: string) => void;
	} = {},
): FinderController {
	const { store, sidecar } = data;
	const { t } = useTranslation();
	const showHiddenFiles = options.showHiddenFiles ?? false;
	const quickLookRef = useRef(options.quickLook);
	quickLookRef.current = options.quickLook;
	const focusSearchRef = useRef(options.onFocusSearch);
	focusSearchRef.current = options.onFocusSearch;
	const focusComposerRef = useRef(options.onFocusComposer);
	focusComposerRef.current = options.onFocusComposer;
	const toggleSidebarRef = useRef(options.onToggleSidebar);
	toggleSidebarRef.current = options.onToggleSidebar;
	const toggleInspectorRef = useRef(options.onToggleInspector);
	toggleInspectorRef.current = options.onToggleInspector;
	const stepBackRef = useRef(options.onStepBack);
	stepBackRef.current = options.onStepBack;
	const toastRef = useRef(options.onToast);
	toastRef.current = options.onToast;
	const errorToastRef = useRef(options.onErrorToast);
	errorToastRef.current = options.onErrorToast;
	const { pane, focused, update: updateWorkspace } = binding;
	const paneId = pane.id;
	const tabsState: TabsState = { tabs: pane.tabs, activeId: pane.activeId, nextId: 0 };
	/** A `state/tabs.ts` transition on this pane's strip. */
	const setTabsState = useCallback(
		(change: (state: TabsState) => TabsState) => updateWorkspace((workspace) => updatePaneTabs(workspace, paneId, change)),
		[updateWorkspace, paneId],
	);
	/**
	 * The search box text belongs to a tab: switching tabs shows that tab's own search (or its folder), instead of
	 * carrying the active tab's query along and moving the "검색" title onto whichever tab was clicked.
	 */
	const [queries, setQueries] = useState<ReadonlyMap<number, string>>(() => new Map());
	const activeTabIdRef = useRef(tabsState.activeId);
	activeTabIdRef.current = tabsState.activeId;
	const query = queries.get(tabsState.activeId) ?? "";
	const setQueryValue = useCallback((value: string, tabId?: number) => {
		const id = tabId ?? activeTabIdRef.current;
		setQueries((current) => {
			if ((current.get(id) ?? "") === value) return current;
			const next = new Map(current);
			if (value === "") next.delete(id);
			else next.set(id, value);
			return next;
		});
	}, []);
	const [searchScope, setSearchScope] = useState<SearchScope>("all");
	const [zone, setZone] = useState<FocusZone>("finder");
	const [hits, setHits] = useState<readonly FinderEntry[]>([]);
	const [locations, setLocations] = useState<readonly FinderLocation[]>([]);
	const tagCatalog = useTagCatalog();
	/** Bumped when a background AutoRAG refresh settles, so visible rows re-read their state. */
	const [indexRevision, setIndexRevision] = useState(0);
	const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
	const [rename, setRename] = useState<RenameState | null>(null);
	const [clipboardCount, setClipboardCount] = useState(0);
	/** The OS services offered for the open context menu's target; refilled on every right-click. */
	const [menuServices, setMenuServices] = useState<readonly ServiceEntry[]>([]);
	const menuServicesToken = useRef(0);
	/** The 휴지통 비우기 confirm: destructive, so it never runs without an explicit click. */
	const [emptyTrashConfirm, setEmptyTrashConfirm] = useState(false);
	/** A rename to another format's extension: asks keep-or-replace, then converts. */
	const [convertRename, setConvertRename] = useState<ConvertRenameState | null>(null);
	/** The running Compress whose "stop?" confirm is showing; null when none. */
	const [compressStop, setCompressStop] = useState<CompressStopState | null>(null);
	/** Tab id of an Evidence Folder tab awaiting close confirmation; null when none is pending. */
	const [closingEvidenceTabId, setClosingEvidenceTabId] = useState<number | null>(null);
	const [flashPath, setFlashPath] = useState<string | null>(null);
	const [searchFocused, setSearchFocused] = useState(false);
	const [pathEditingCount, setPathEditingCount] = useState(0);
	const [revision, setRevision] = useState(0);
	const [actionCapabilities, setActionCapabilities] = useState<ActionCapabilities>(NO_CAPABILITIES);
	const [reduceDialog, setReduceDialog] = useState<ReduceSizeDialogState | null>(null);
	const backgroundReduceRef = useRef(new Map<string, ReduceSizeDialogState>());
	const backgroundConvertRef = useRef(new Map<string, ConvertRenameState>());
	const [layerStore, setLayerStore] = useState<LayerStore>(EMPTY_LAYER_STORE);
	const [stackPinned, setStackPinned] = useState<ReadonlySet<string>>(new Set());
	const [viewMode, setViewModeValue] = useState<ViewMode>(readStoredViewMode);
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
	/** The expanded folders the tree shows open, joined; set after each render from the rows. */
	const [openFoldersKey, setOpenFoldersKey] = useState("");

	const listRef = useRef<HTMLDivElement | null>(null);
	const searchRef = useRef<HTMLInputElement | null>(null);
	/** The row the next row set should scroll into view, and why. */
	const scrollTarget = useRef<ScrollRequest | null>(null);
	/** Stops a list scroll that is still waiting for a folder's open/close motion to settle. */
	const cancelReveal = useRef<(() => void) | null>(null);
	const requestScroll = (path: string | null, intent: ScrollIntent): void => {
		scrollTarget.current = path === null ? null : { path, intent };
	};
	const pathRef = useRef("");
	const tabsRef = useRef(tabsState.tabs);
	const searchingRef = useRef(false);
	const layerStoreRef = useRef<LayerStore>(EMPTY_LAYER_STORE);
	const resyncTimerRef = useRef<number | null>(null);

	const tab = activeTab(tabsState);
	const path = tab.path;
	const selection = tab.selection;
	/** The sort and grouping belong to the tab, so they stay with it when it moves between panes. */
	const searching = query.trim() !== "";
	const sort = shownSort(tab, searching);
	const grouping = tab.grouping ?? launchGrouping();
	const dupey = selectDupey(layerStore);
	layerStoreRef.current = layerStore;
	const families = useMemo<VersionFamilies>(
		() => (dupey.fenced ? EMPTY_VERSION_FAMILIES : buildVersionFamilies(dupey.result.families)),
		[dupey.fenced, dupey.result.families],
	);
	const versionFamilyError = dupey.result.error;
	pathRef.current = path;
	tabsRef.current = tabsState.tabs;
	searchingRef.current = searching;
	const layout: ViewMode = viewMode === "columns" && searching ? "list" : viewMode;
	const chain = tab.chain;
	const panePaths = useMemo(
		() => (layout === "columns" && path !== "" && !isVirtualTabPath(path) ? columnPanes(path, chain) : []),
		[layout, path, chain],
	);
	const openFolders = useMemo(() => (openFoldersKey === "" ? [] : openFoldersKey.split("\u0000")), [openFoldersKey]);

	// One probe per session: main answers with the engines it actually has, so
	// the action bar can omit anything the machine cannot run.
	useEffect(() => {
		let live = true;
		source.actions
			.capabilities()
			.then((capabilities) => {
				if (live) setActionCapabilities(capabilities);
			})
			.catch((error: unknown) => {
				// A failed probe leaves the empty capability set: no dead buttons.
				console.warn("actions: capability probe failed", error);
			});
		return () => {
			live = false;
		};
	}, [source]);

	useEffect(() => {
		if (source.actions.onProgress === undefined) return;
		return source.actions.onProgress((event) => {
			updateBackgroundTaskProgress(event.id, event.percent);
			const tracked = backgroundReduceRef.current.get(event.id);
			if (tracked !== undefined) {
				backgroundReduceRef.current.set(event.id, { ...tracked, percent: event.percent });
			}
			setReduceDialog((current) =>
				current !== null && current.id === event.id ? { ...current, percent: event.percent } : current,
			);
		});
	}, [source]);

	const showToast = useLatestCallback((message: string) => toastRef.current?.(message));
	/** Something failed: the toast with the red badge, never the green one a finished task gets. */
	const showFailure = useLatestCallback((message: string) => (errorToastRef.current ?? toastRef.current)?.(message));
	/** A batch's toast: red as soon as any item in it failed. */
	const showBatch = useLatestCallback((message: string, failedCount: number) => (failedCount > 0 ? showFailure : showToast)(message));
	const sidebarPins = useSidebarPins(locations, showToast);

	/** A failure's reason in words (see `errorReason`), in the red toast. */
	const reportError = useLatestCallback((error: unknown) => showFailure(errorReason(error)));

	/** The folder in view is gone from disk: move the tab to its nearest existing ancestor. */
	const navigateToExistingAncestor = useLatestCallback((missingPath: string) => {
		nearestExistingAncestor(missingPath, (candidate) => source.exists(candidate))
			.then((ancestor) => {
				if (pathRef.current !== missingPath || ancestor === null || ancestor === missingPath) return;
				setTabsState((state) => navigateTab(state, ancestor));
				setQueryValue("");
			})
			.catch((error: unknown) => console.error(error));
	});

	/** The folder in view relisted: selection and rename targets it no longer holds drop out. */
	const pruneToListing = useLatestCallback((survives: (path: string) => boolean) => {
		setTabsState((state) => {
			const current = activeTab(state);
			const pruned = pruneSelection(current.selection, survives);
			return pruned === current.selection ? state : patchActiveTab(state, (active) => ({ ...active, selection: pruned }));
		});
		setRename((current) => (current !== null && !survives(current.path) ? null : current));
	});

	const { listing, listingDir, panes, children } = useFolderListings({
		store,
		source,
		path,
		tabId: tab.id,
		panePaths,
		openFolders,
		revision,
		searching,
		reportError,
		onMissing: navigateToExistingAncestor,
		onRelisted: pruneToListing,
	});

	useEffect(() => store.onGone((dir) => dir === pathRef.current && navigateToExistingAncestor(dir)), [store, navigateToExistingAncestor]);

	const refresh = useLatestCallback(() => {
		setRevision((value) => value + 1);
	});

	useEffect(() => {
		let live = true;
		const load = (): void => {
			source
				.locations()
				.then((next) => {
					if (live) setLocations(next);
				})
				.catch(reportError);
		};
		load();
		// A volume mounting or a cloud account connecting re-reads the sidebar.
		const off = source.onLocationsChanged(load);
		return () => {
			live = false;
			off();
		};
		// Refresh recomputes availability, so a drive unplugged mid-session drops out.
	}, [source, reportError, revision]);

	/** The bridge source starts with no path; the first listing needs one. */
	useEffect(() => {
		if (path !== "" || locations.length === 0) {
			return;
		}
		const start = pickInitialPath(locations);
		if (start !== null) {
			setTabsState((state) => navigateTab(state, start));
		}
	}, [path, locations]);

	// Folder changes are applied by the directory store; a pane follows only the
	// live layers (version families) here.
	useEffect(
		() => source.onLive((message: LiveMessage) => setLayerStore((current) => adoptMessage(current, message))),
		[source],
	);
	// A restarted fs worker numbers its layer versions and messages from zero
	// again: drop what the old one published and adopt the new one's snapshot.
	useEffect(
		() =>
			source.onReconnect(() => {
				void source
					.liveLayers()
					.then((result) => setLayerStore(adoptResync(EMPTY_LAYER_STORE, result)))
					.catch((error: unknown) => console.error("live layer resync failed", error));
			}),
		[source],
	);

	useEffect(() => {
		if (!searching) {
			setHits([]);
			return;
		}
		let live = true;
		// A filename search defaults to the whole file-name index; the scope bar's
		// folder pill narrows it to the folder in view. The scope rides to the main
		// process so the index narrows before its result cap, not after.
		source
			.search(query, searchScope === "current" ? { scope: path } : undefined)
			.then((entries) => {
				if (!live) return;
				setHits(entries);
				store.enrich(entries);
			})
			.catch((error: unknown) => {
				if (live) {
					setHits([]);
					reportError(error);
				}
			});
		return () => {
			live = false;
		};
	}, [source, store, query, searching, revision, reportError, searchScope, path]);

	useEffect(() => {
		let live = true;
		const versionAtRequest = layerStoreRef.current.versions[DUPEY_LAYER_ID] ?? 0;
		source
			.versionFamilies()
			.then((result) => {
				if (live) {
					setLayerStore((current) => adoptInvoke(current, DUPEY_LAYER_ID, result, versionAtRequest));
				}
			})
			.catch((error: unknown) => {
				console.error("version families request failed", error);
				if (!live) return;
				const result: VersionFamiliesResult = {
					families: [],
					scannedAt: null,
					error: {
						code: "scan-failed",
						message: error instanceof Error ? error.message : String(error),
						installCommand: null,
					},
				};
				setLayerStore((current) => adoptInvoke(current, DUPEY_LAYER_ID, result, versionAtRequest));
			});
		return () => {
			live = false;
		};
	}, [source]);

	useEffect(() => {
		if (versionFamilyError === null) return;
		console.error(
			versionFamilyError.installCommand === null
				? versionFamilyError.message
				: `${versionFamilyError.message}\nInstall it with: ${versionFamilyError.installCommand}`,
		);
	}, [versionFamilyError]);

	useEffect(() => {
		let live = true;
		const resync = (): void => {
			if (path === "" || isVirtualTabPath(path)) return;
			if (!searchingRef.current) void store.load(path, "silent");
			void source
				.liveLayers()
				.then((result) => {
					if (live) setLayerStore((current) => adoptResync(current, result));
				})
				.catch((error: unknown) => console.error("live layer resync failed", error));
		};
		const queueResync = (): void => {
			if (resyncTimerRef.current !== null) window.clearTimeout(resyncTimerRef.current);
			resyncTimerRef.current = window.setTimeout(() => {
				resyncTimerRef.current = null;
				resync();
			}, 50);
		};
		const onVisibilityChange = (): void => {
			if (document.visibilityState === "visible") queueResync();
		};
		window.addEventListener("focus", queueResync);
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => {
			live = false;
			if (resyncTimerRef.current !== null) window.clearTimeout(resyncTimerRef.current);
			resyncTimerRef.current = null;
			window.removeEventListener("focus", queueResync);
			document.removeEventListener("visibilitychange", onVisibilityChange);
		};
	}, [store, path, source]);
	useEffect(() => onMagicActionDone(() => refresh()), [refresh]);

	// Only selected stack heads/members change the rows; a plain-row click must
	// not re-run sort → stack → group → tree. The joined key is value-stable
	// across renders, so the memos below see a change only when it matters.
	const stackSelection = stackSelectionKeys(selection.keys, families);
	const stackSelectionKey = stackSelection.join("\u0000");
	const stackSelected = useMemo(
		() => (stackSelectionKey === "" ? [] : stackSelectionKey.split("\u0000")),
		[stackSelectionKey],
	);
	const { stackSections, stackRows, rows, paneViews, paneEntries, viewEntries, orderedKeys } = useRowPipeline({
		sidecar,
		path,
		layout,
		searching,
		searchScope,
		hits,
		listing,
		panePaths,
		panes,
		children,
		expanded,
		sort,
		grouping,
		showHiddenFiles,
		families,
		stackPinned,
		stackSelected,
	});
	/** Every folder shown open needs its listing; the tree rows say which ones are. */
	const shownOpenKey = useMemo(() => expandedFolders(stackRows).join("\u0000"), [stackRows]);
	if (shownOpenKey !== openFoldersKey) setOpenFoldersKey(shownOpenKey);
	// The reveal flash lasts FLASH_MS from when its row is on screen, not from
	// the request: a slow first listing (a new tab on Windows) must not use it
	// up unseen. A row that never shows drops the flash after FLASH_WAIT_MS.
	const flashShown = flashPath !== null && stackRows.some((row) => row.entry.path === flashPath);
	useEffect(() => {
		if (flashPath === null) {
			return;
		}
		const timer = setTimeout(() => setFlashPath(null), flashShown ? FLASH_MS : FLASH_WAIT_MS);
		return () => clearTimeout(timer);
	}, [flashPath, flashShown]);

	/**
	 * Request AutoRAG index status in bounded viewport batches instead of firing thousands of
	 * paths at once when opening a large folder. Small folders (<= INDEX_STATUS_EAGER_LIMIT)
	 * still fetch in one shot immediately; larger folders fetch the first screenful eagerly
	 * and fill off-screen rows as they mount (`noteVisible`) or are selected.
	 */
	const INDEX_STATUS_EAGER_LIMIT = 128;
	const INDEX_STATUS_FLUSH_MS = 60;
	const INDEX_STATUS_CHUNK_SIZE = 64;
	const indexStatusQueue = useRef<Set<string>>(new Set());
	const indexStatusAsked = useRef<Set<string>>(new Set());
	const indexStatusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const indexStatusGen = useRef(0);

	const flushIndexStatus = useLatestCallback(() => {
		indexStatusTimer.current = null;
		const batch = [...indexStatusQueue.current];
		indexStatusQueue.current.clear();
		if (batch.length === 0) return;
		const gen = indexStatusGen.current;
		for (let offset = 0; offset < batch.length; offset += INDEX_STATUS_CHUNK_SIZE) {
			const chunk = batch.slice(offset, offset + INDEX_STATUS_CHUNK_SIZE);
			for (const p of chunk) indexStatusAsked.current.add(p);
			source
				.indexStatus(chunk)
				.then((statuses) => {
					if (indexStatusGen.current === gen) sidecar.setIndexStatuses(statuses);
				})
				.catch((error: unknown) => {
					if (indexStatusGen.current === gen) reportError(error);
				});
		}
	});

	const enqueueIndexStatus = useLatestCallback((targetPath: string) => {
		if (indexStatusAsked.current.has(targetPath) || indexStatusQueue.current.has(targetPath)) return;
		indexStatusQueue.current.add(targetPath);
		if (indexStatusTimer.current !== null) return;
		indexStatusTimer.current = setTimeout(flushIndexStatus, INDEX_STATUS_FLUSH_MS);
	});

	/**
	 * The files on screen, as one value-comparable key: `viewEntries` is a new
	 * array on every selection change (version stacks open on selection), but
	 * the set of files only changes when the listing does, so the index-status
	 * read below must key on this, not on the array.
	 */
	const indexStatusKey = useMemo(
		() =>
			viewEntries
				.filter((entry) => entry.kind === "file")
				.map((entry) => entry.path)
				.join("\u0000"),
		[viewEntries],
	);

	/** Every file on screen shows its real AutoRAG index state; a settled refresh re-reads it. */
	useEffect(() => {
		void indexRevision;
		indexStatusGen.current += 1;
		const gen = indexStatusGen.current;
		indexStatusQueue.current.clear();
		indexStatusAsked.current.clear();
		if (indexStatusTimer.current !== null) {
			clearTimeout(indexStatusTimer.current);
			indexStatusTimer.current = null;
		}
		if (indexStatusKey === "") {
			return;
		}
		const allPaths = indexStatusKey.split("\u0000");
		const initialPaths = allPaths.length <= INDEX_STATUS_EAGER_LIMIT ? allPaths : allPaths.slice(0, INDEX_STATUS_EAGER_LIMIT);
		for (const p of initialPaths) indexStatusAsked.current.add(p);
		let live = true;
		source
			.indexStatus(initialPaths)
			.then((statuses) => {
				// Each row re-renders only if its own status moved.
				if (live && indexStatusGen.current === gen) sidecar.setIndexStatuses(statuses);
			})
			.catch((error: unknown) => {
				if (live && indexStatusGen.current === gen) {
					reportError(error);
				}
			});
		return () => {
			live = false;
			if (indexStatusTimer.current !== null) {
				clearTimeout(indexStatusTimer.current);
				indexStatusTimer.current = null;
			}
		};
	}, [source, sidecar, indexStatusKey, indexRevision, reportError]);

	// Ensure focused/selected entries always have Finder metadata and index status (even if selected programmatically off-screen).
	useEffect(() => {
		if (selection.focus === null) return;
		const entry = viewEntries.find((candidate) => candidate.path === selection.focus);
		if (entry === undefined || entry.kind !== "file") return;
		store.requestMetadata(entry);
		enqueueIndexStatus(entry.path);
	}, [selection.focus, viewEntries, store, enqueueIndexStatus]);

	useEffect(() => () => cancelReveal.current?.(), []);

	/**
	 * Keyboard movement and reveals keep the target row in view, as Finder does: a row that is already visible
	 * leaves the scroll alone and one past an edge scrolls by what sticks out (`revealTarget`).
	 */
	useEffect(() => {
		const request = scrollTarget.current;
		if (request === null) {
			return;
		}
		// The previous folder's rows can still be on screen while a revealed folder
		// loads; the target must only be consumed by the current folder's rows (a
		// search list may come from many folders, so it is exempt).
		const rows = searchingRef.current || listingDir === path ? { sections: stackSections, orderedKeys } : null;
		const cancel = revealTarget({ layout, list: listRef.current, request, rows });
		if (cancel === null) {
			// The target's item has not rendered yet (a pane or a revealed folder still loading); keep the
			// request so the next row set scrolls to it.
			return;
		}
		scrollTarget.current = null;
		cancelReveal.current?.();
		cancelReveal.current = cancel;
	}, [orderedKeys, layout, selection, path, listingDir, stackSections]);

	const patchSelection = useLatestCallback((next: SelectionState) => {
		setTabsState((state) => patchActiveTab(state, (current) => ({ ...current, selection: next })));
	});

	// The Inspector shows the selection with its icon, OS kind, and metadata:
	// resolve those rows through the sidecar, and re-render when one of them
	// (or its index state) changes — only these rows, not the listing.
	const selectionKey = selection.keys.join("\u0000");
	const subscribeSelection = useCallback(
		(listener: () => void) => {
			const offs = selectionKey === "" ? [] : selectionKey.split("\u0000").map((key) => sidecar.subscribe(key, listener));
			return () => {
				for (const off of offs) off();
			};
		},
		[sidecar, selectionKey],
	);
	const selectionRevision = useSyncExternalStore(subscribeSelection, () =>
		selectionKey === "" ? "" : selectionKey.split("\u0000").map((key) => sidecar.revision(key)).join(","),
	);
	const focusedEntry = useMemo(() => {
		void selectionRevision;
		const entry = viewEntries.find((candidate) => candidate.path === selection.focus);
		return entry === undefined ? null : sidecar.resolve(entry);
	}, [viewEntries, selection.focus, sidecar, selectionRevision]);
	const selectedEntries = useMemo(() => {
		void selectionRevision;
		if (selection.keys.length === 0) return [];
		const keys = new Set(selection.keys);
		return viewEntries.filter((entry) => keys.has(entry.path)).map((entry) => sidecar.resolve(entry));
	}, [viewEntries, selection.keys, sidecar, selectionRevision]);

	const pruneColumns = useLatestCallback((removed: readonly string[]) => {
		setTabsState((state) =>
			patchActiveTab(state, (current) => {
				const pruned = pruneChain(current.chain, removed);
				return pruned === current.chain ? current : { ...current, chain: pruned };
			}),
		);
	});

	const chooseColumnEntry = useLatestCallback(
		(pane: number, entry: FinderEntry) => {
			setTabsState((state) => {
				const current = activeTab(state);
				return applyColumnChoice(state, chooseInColumn(current.path, current.chain, pane, entry), single(entry.path));
			});
			requestScroll(entry.path, "step");
		});

	const stepColumns = useLatestCallback(
		(direction: ColumnDirection) => {
			const target = columnStep(panePaths, paneEntries, selection.focus, direction);
			if (target === null) {
				const back = direction === "left" ? slideBack(path, chain) : null;
				if (back !== null) {
					setTabsState((state) => applyColumnChoice(state, back, single(back.focus)));
					requestScroll(back.focus, "step");
				}
				return;
			}
			const entry = paneEntries[target.pane]?.find((candidate) => candidate.path === target.path);
			if (entry !== undefined) {
				chooseColumnEntry(target.pane, entry);
			}
		});

	const setViewMode = useLatestCallback((mode: ViewMode) => {
		setViewModeValue(mode);
		try {
			globalThis.localStorage?.setItem(VIEW_MODE_STORAGE_KEY, mode);
		} catch (error) {
			console.warn("view mode could not be stored", error);
		}
	});

	const setGrouping = useLatestCallback((key: GroupKey) => {
		setTabsState((state) => setActiveTabGrouping(state, key));
		// The last choice seeds the next launch's tabs; tabs of this session keep what they have.
		try {
			globalThis.localStorage?.setItem(GROUP_STORAGE_KEY, key);
		} catch (error) {
			console.warn("grouping could not be stored", error);
		}
	});

	/** The toolbar Sort menu: an explicit key/direction, in the same state the header cycle drives. */
	const applySort = useLatestCallback((key: SortKey, direction: SortDirection) => {
		const next = explicitSort(key, direction);
		setTabsState((state) => setActiveTabSort(state, next));
		rememberSort(next);
	});

	const navigate = useLatestCallback((next: string) => {
		setTabsState((state) => navigateTab(state, next));
		setQueryValue("");
	});

	const goToPath = useLatestCallback(async (input: string): Promise<boolean> => {
		const home = locations.find((location) => location.icon === "home")?.path ?? null;
		const target = resolvePathInput(input, { current: path, home });
		if (target === null) {
			showFailure(t("finder.pathBar.invalid"));
			return false;
		}
		let entry: FinderEntry;
		try {
			entry = await source.stat(target);
		} catch {
			showFailure(t("finder.pathBar.notFound", { path: target }));
			return false;
		}
		// The bridge answers with the on-disk spelling ("autorag" typed, "AutoRAG" shown).
		if (entry.kind === "folder") navigate(entry.path);
		else revealEntry(entry);
		return true;
	});

	const completePath = useLatestCallback(async (input: string): Promise<readonly PathCompletion[]> => {
		const home = locations.find((location) => location.icon === "home")?.path ?? null;
		return completePathInput(input, { current: path, home }, (directory) => source.list(directory));
	});

	const navigateNav = useLatestCallback(
		(item: NavItem) => {
			if (!item.available) {
				showFailure(t("finderComponents.locationOpenFailed", { name: item.label }));
				return;
			}
			navigate(item.path);
		});

	const openNavInNewTab = useLatestCallback((item: NavItem) => {
		if (item.view !== undefined) return;
		if (!item.available) {
			showToast(t("finderComponents.locationOpenFailed", { name: item.label }));
			return;
		}
		// The new tab has no search of its own, and the tab it leaves keeps its query.
		setTabsState((state) => openTabAt(state, item.path));
	});

	const ejectNav = useLatestCallback(
		(item: NavItem) => {
			// Leave the volume first: an open listing holds a watcher on it, which would block the unmount.
			const fallback = locations.find((location) => location.section === "favorites" && location.icon === "home" && location.available);
			updateWorkspace((workspace) => evacuateWorkspace(workspace, item.path, fallback?.path ?? RECENTS_PATH));
			setLocations((current) => current.filter((location) => location.path !== item.path));
			source
				.ejectLocation(item.path)
				.then(() => showToast(t("finderComponents.ejected", { name: item.label })))
				.catch((error: unknown) => {
					reportError(new Error(t("finderComponents.ejectFailed", { name: item.label, error: errorReason(error) })));
				})
				.finally(() => {
					// Success or refusal, the sidebar shows what is actually mounted now.
					source.locations().then(setLocations).catch(reportError);
				});
		});

	const revealEntry = useLatestCallback((entry: FinderEntry) => {
		setTabsState((state) =>
			patchActiveTab(navigateTab(state, locationOf(entry)), (current) => ({
				...current,
				selection: { keys: [entry.path], anchor: entry.path, focus: entry.path },
			})),
		);
		setQueryValue("");
		setFlashPath(entry.path);
		requestScroll(entry.path, "reveal");
	});

	const showEntryFolder = useLatestCallback((entry: FinderEntry) => {
		const dir = locationOf(entry);
		setTabsState((state) => {
			const switched = isVirtualTabPath(activeTab(state).path) ? openOrSelectFolderTab(state, dir) : navigateTab(state, dir);
			return patchActiveTab(switched, (current) => ({ ...current, selection: EMPTY_SELECTION }));
		});
		setQueryValue("");
		requestScroll(entry.path, "reveal");
	});

	const revealEntryInNewTab = useLatestCallback((entry: FinderEntry) => {
		setTabsState((state) => openTabRevealing(state, locationOf(entry), entry.path));
		setFlashPath(entry.path);
		requestScroll(entry.path, "reveal");
	});

	const openEntry = useLatestCallback(
		(entry: FinderEntry) => {
			const location = locationOf(entry);
			if (entry.kind === "folder") {
				// In the column view the click already opened the folder in the next pane.
				if (layout === "columns" && panePaths.includes(location)) {
					return;
				}
				navigate(entry.path);
				return;
			}
			// A Recents row always opens: the view is a history, not a folder to reveal into.
			// Rows nested under an open folder are in view already, so they open too.
			const inView =
				location === path ||
				openFolders.includes(location) ||
				(layout === "columns" && panePaths.includes(location));
			if (searching || (!inView && path !== RECENTS_PATH && !isTagPath(path))) {
				revealEntry(entry);
				return;
			}
			// An archive extracts in place, exactly like the context menu's "압축 해제",
			// instead of handing the file to whatever app the OS associates with it.
			// Without the archive capability the OS default still opens it.
			if (actionCapabilities.archive && archiveFormatOf(entry.name) !== null) {
				source.actions
					.run([entry.path], { kind: "extract" })
					.then((outcome) => {
						showToast(outcome.note);
						if (outcome.output !== null) {
							recordActionOutput("extract", outcome.output);
							refresh();
						}
					})
					.catch(reportError);
				return;
			}
			// Double-click / Enter on a file: the OS default application opens it.
			source.open(entry.path).catch(reportError);
		});

	/**
	 * A trash or move just took `removed` out of their folders: drop those rows
	 * everywhere the view holds them, at once, instead of waiting for the
	 * watcher's relist. Failed items are never in `removed`, so they stay on
	 * screen and stay selected.
	 */
	const dropRemoved = useLatestCallback((removed: readonly string[]) => {
		if (removed.length === 0) return;
		const gone = new Set(removed);
		store.drop(removed);
		setHits((current) => withoutPaths(current, removed));
		setTabsState((state) => {
			const current = activeTab(state);
			const selection = pruneSelection(current.selection, (path) => !gone.has(path));
			return selection === current.selection ? state : patchActiveTab(state, (tab) => ({ ...tab, selection }));
		});
		pruneColumns(removed);
	});

	const trashPaths = useLatestCallback(
		(paths: readonly string[]) => {
			if (paths.length === 0) {
				return;
			}
			source
				.trash(paths)
				.then((result) => {
					dropRemoved(result.ok);
					showBatch(batchToast("trash", result), result.failed.length);
					refresh();
				})
				.catch(reportError);
		});

	/** Duplicate rows next to themselves (⌘D and the row menu). */
	const duplicatePaths = useLatestCallback(
		(paths: readonly string[]) => {
			if (paths.length === 0) return;
			source
				.duplicate(paths)
				.then((result) => {
					if (result.failed.length > 0) showFailure(batchToast("duplicate", result));
					refresh();
				})
				.catch(reportError);
		});

	/** The sidebar's Trash location, the only folder whose rows restore instead of trash. */
	const trashLocationPath = useMemo(
		() => locations.find((location) => location.icon === "trash")?.path ?? null,
		[locations],
	);
	const inTrashLocation = trashLocationPath !== null && path === trashLocationPath;

	/**
	 * Put trashed rows back where they came from (Trash view "Put Back").
	 * ⌘Z afterwards moves them back into the Trash.
	 */
	const restoreFromTrash = useLatestCallback(
		(paths: readonly string[]) => {
			if (paths.length === 0) {
				return;
			}
			source
				.restoreFromTrash(paths)
				.then((result) => {
					dropRemoved(result.ok);
					showBatch(batchToast("putBack", result), result.failed.length);
					refresh();
				})
				.catch(reportError);
		});

	const putBackSelection = useLatestCallback(() => restoreFromTrash(selection.keys));

	const requestEmptyTrash = useLatestCallback(() => setEmptyTrashConfirm(true));
	const cancelEmptyTrash = useLatestCallback(() => setEmptyTrashConfirm(false));
	const confirmEmptyTrash = useLatestCallback(() => {
		setEmptyTrashConfirm(false);
		source
			.emptyTrash()
			.then((result) => {
				dropRemoved(result.ok);
				showBatch(emptyTrashToast(result), result.failed.length);
				refresh();
			})
			.catch(reportError);
	});

	const openEvidenceFolder = useLatestCallback((paths: readonly string[]) => {
		if (paths.length === 0) return;
		source
			.createEvidenceFolder(paths, t("inspector.evidencePanel.evidenceFolder"))
			.then((folderPath) => {
				setTabsState((state) => openEvidenceFolderTab(state, folderPath));
				setQueryValue("");
			})
			.catch(reportError);
	});

	const cancelCloseEvidenceFolder = useLatestCallback(() => setClosingEvidenceTabId(null));
	const confirmCloseEvidenceFolder = useLatestCallback(() => {
		const id = closingEvidenceTabId;
		setClosingEvidenceTabId(null);
		if (id === null) return;
		const closing = tabsRef.current.find((candidate) => candidate.id === id);
		const folderPath = closing?.evidenceFolder;
		updateWorkspace((workspace) => closeWorkspaceTab(workspace, id));
		if (folderPath !== undefined) {
			store.drop([folderPath]);
			source.removeEvidenceFolder(folderPath).catch(reportError);
		}
	});

	/**
	 * Flips the file's `excludePaths` entry in the shared AutoRAG config. The row
	 * adopts the returned status at once (pending while the index catches up);
	 * the parsed + MinSync refresh runs in main and `onIndexRefreshed` re-reads.
	 */
	const toggleIndex = useLatestCallback(
		(entry: FinderEntry) => {
			const current = sidecar.indexStatus(entry.path);
			if (current === null || !current.toggleable) {
				return;
			}
			const exclude = !current.excluded;
			source
				.setIndexExcluded(entry.path, exclude)
				.then((status) => {
					sidecar.setIndexStatuses([status]);
					showToast(indexToast(entry.name, !exclude));
				})
				.catch(reportError);
		});

	useEffect(
		() =>
			source.onIndexRefreshed((error) => {
				if (error !== null) {
					reportError(new Error(t("finderComponents.indexRefreshFailed", { error: errorReason(error) })));
				}
				setIndexRevision((value) => value + 1);
			}),
		[source, reportError],
	);

	const toggleStack = useLatestCallback((entry: FinderEntry) => {
		setStackPinned((current) => {
			const next = new Set(current);
			if (next.has(entry.path)) {
				next.delete(entry.path);
			} else {
				next.add(entry.path);
			}
			return next;
		});
	});

	/** Collapsing a folder drops the selection it hides, so no key acts on unseen rows. */
	const setFolderOpen = useLatestCallback(
		(folder: string, open: boolean) => {
			setExpanded((current) => (current.has(folder) === open ? current : toggleExpanded(current, folder)));
			if (!open && selection.keys.some((key) => isInsideFolder(key, folder))) {
				patchSelection({ keys: [folder], anchor: folder, focus: folder });
			}
		});

	const toggleFolder = useLatestCallback(
		(entry: FinderEntry) => setFolderOpen(entry.path, !expanded.has(entry.path)));

	const versionFamilyFor = useCallback((target: string) => familyViewFor(target, families), [families]);

	const familyEntriesFor = useCallback(
		(target: string) => {
			const data = families.byHead.get(target) ?? families.memberOf.get(target)?.family;
			if (data === undefined) return null;
			const head = data.entriesByPath[data.head];
			if (head === undefined) return null;
			const members = data.members.flatMap((member) => {
				const entry = data.entriesByPath[member.path];
				return entry === undefined ? [] : [{ entry, relation: member.relation }];
			});
			return { head, members };
		},
		[families],
	);

	/**
	 * After a create, select the new row and start the inline rename, exactly
	 * like Finder's New Folder / New File: the name is editable at once.
	 */
	const revealCreated = useLatestCallback(
		(created: { readonly path: string; readonly name: string }) => {
			requestScroll(created.path, "reveal");
			patchSelection(single(created.path));
			setRename({ path: created.path, draft: created.name });
			refresh();
		});

	/** Creation targets a real folder, never search results, Recents, or a virtual tab. */
	const canCreateIn = useLatestCallback(
		(dir: string): boolean => !searching && dir !== "" && !isVirtualListing(dir) && !isVirtualTabPath(dir));

	const createFolderIn = useLatestCallback(
		(dir: string) => {
			if (!canCreateIn(dir)) {
				return;
			}
			source
				.createFolder(dir)
				.then((created) => {
					showToast(t("finderComponents.folderCreated", { name: created.name }));
					revealCreated(created);
				})
				.catch(reportError);
		});

	const createFileIn = useLatestCallback(
		(dir: string, format: NewFileFormatId) => {
			if (!canCreateIn(dir)) {
				return;
			}
			source
				.createFile(dir, format)
				.then((created) => {
					showToast(t("finderComponents.fileCreated", { name: created.name }));
					revealCreated(created);
				})
				.catch(reportError);
		});

	/** ⇧⌘N and the New menu: mkdir in the folder in view. */
	const newFolder = useLatestCallback(() => createFolderIn(path));

	/** ⌥⌘N and the New menu: create a file in the folder in view. */
	const newFile = useLatestCallback((format: NewFileFormatId) => createFileIn(path, format));

	const trashEntry = useLatestCallback((entry: FinderEntry) => trashPaths([entry.path]));

	const trashSelection = useLatestCallback(() => {
		if (selectedEntries.length > 0) trashPaths(selectedEntries.map((entry) => entry.path));
	});

	const setSelectionIndexed = useLatestCallback((include: boolean) => {
		const changing = selectedEntries.filter((entry) => {
			const current = sidecar.indexStatus(entry.path);
			return current !== null && current.toggleable && current.excluded === include;
		});
		if (changing.length === 0) return;
		Promise.all(changing.map((entry) => source.setIndexExcluded(entry.path, !include)))
			.then((statuses) => {
				sidecar.setIndexStatuses(statuses);
				showToast(changing.length === 1 ? indexToast(changing[0]?.name ?? "", include) : indexToast(t("finder.itemsCount", { count: changing.length }), include));
			})
			.catch(reportError);
	});

	const copyPathText = useLatestCallback(
		(path: string) => {
			source
				.copyPaths([path])
				.then(() => showToast(t("toasts.copiedPath")))
				.catch(reportError);
		});

	const copyEntryPath = useLatestCallback((entry: FinderEntry) => copyPathText(entry.path));

	/**
	 * Compress runs in the window-wide background queue: a large folder takes
	 * minutes, so its byte progress shows in the sidebar and the window stays
	 * usable. Clicking the row asks whether to stop it.
	 */
	const startCompress = useLatestCallback((paths: readonly string[], format: CompressFormat) => {
		const [first] = paths;
		if (first === undefined) return;
		const id = crypto.randomUUID();
		// The archive's own stem (main names it the same way): a file name, never translated.
		const name = paths.length === 1 ? basename(first) : "Archive";
		void enqueueBackgroundTask({
			id,
			kind: "compress",
			headline: name,
			queuedHeadline: name,
			doneHeadline: name,
			failedHeadline: name,
			detail: t(format === "7z" ? "inspector.actions.compress7z" : "inspector.actions.compressZip"),
			ariaLabel: t("sidebarActivity.compressOpen"),
			onSelect: () => setCompressStop({ id, name }),
			onCancel: () => {
				void source.actions.cancel?.(id).catch(reportError);
			},
			run: async () => {
				const outcome = await source.actions.run(paths, { kind: "compress", format, id });
				showToast(outcome.note);
				if (outcome.output !== null) {
					recordActionOutput("compress", outcome.output);
					refresh();
				}
			},
		})
			.catch((error: unknown) => {
				if (error instanceof Error && error.message === "Task cancelled") return;
				reportError(error);
			})
			.finally(() => {
				setCompressStop((current) => (current?.id === id ? null : current));
			});
	});

	const keepCompressing = useLatestCallback(() => setCompressStop(null));

	const confirmCompressStop = useLatestCallback(() => {
		const pending = compressStop;
		if (pending === null) return;
		setCompressStop(null);
		cancelBackgroundTask(pending.id);
		showToast(t("main.action.compressCancelled", { name: pending.name }));
	});

	/**
	 * Run one Inspector action. "AI 요약" never lands here — the App shell owns
	 * the composer — so this covers only the filesystem and OS actions. A
	 * successful action relists the folder so the new file appears at once.
	 */
	const runEntryAction = useLatestCallback(
		(entry: FinderEntry, target: FileActionTarget, anchor: ActionAnchor | null) => {
			switch (target.kind) {
				case "open":
					source.open(entry.path).catch(reportError);
					return;
				case "share":
					if (anchor === null) {
						showFailure(t("finderComponents.shareAnchorMissing"));
						return;
					}
					source.actions.share([entry.path], anchor).catch(reportError);
					return;
				case "request": {
					if (target.request.kind === "reduceSize") {
						if (reduceDialog !== null) return;
						const opened = createReduceSizeDialogState(entry, crypto.randomUUID());
						if (opened !== null) setReduceDialog(opened);
						return;
					}
					if (target.request.kind === "compress") {
						startCompress([entry.path], target.request.format ?? "zip");
						return;
					}
					source.actions
						.run([entry.path], target.request)
						.then((outcome) => {
							showToast(outcome.note);
							if (outcome.output !== null) {
								recordActionOutput(target.request.kind, outcome.output);
								refresh();
							}
						})
						.catch(reportError);
					return;
				}
				case "openWith":
				case "askAi":
					// Both open UI the caller owns (the application menu, the composer).
					return;
			}
		});

	/**
	 * Run one Inspector action over the whole multi-selection. Compress is the
	 * only one: it writes a single archive holding every selected row.
	 */
	const runSelectionAction = useLatestCallback((target: FileActionTarget, anchor: ActionAnchor | null = null) => {
		if (target.kind === "share") {
			if (anchor === null) {
				showFailure(t("finderComponents.shareAnchorMissing"));
				return;
			}
			source.actions.share(selectedEntries.map((entry) => entry.path), anchor).catch(reportError);
			return;
		}
		if (target.kind !== "request" || target.request.kind !== "compress") return;
		startCompress(
			selectedEntries.map((entry) => entry.path),
			target.request.format ?? "zip",
		);
	});

	const loadOpenWithApplications = useLatestCallback((entry: FinderEntry) =>
		source.actions.openWithApplications(entry.path));

	const setReduceDialogLevel = useLatestCallback((level: ReductionLevel) => {
		setReduceDialog((current) => (current === null || current.working ? current : { ...current, level }));
	});

	const setReduceDialogReplaceOriginal = useLatestCallback((replaceOriginal: boolean) => {
		setReduceDialog((current) => (current === null || current.working ? current : { ...current, replaceOriginal }));
	});

	const confirmReduceSize = useLatestCallback(() => {
		const pending = reduceDialog;
		if (pending === null || pending.working) return;
		const working: ReduceSizeDialogState = { ...pending, working: true, percent: null };
		backgroundReduceRef.current.set(pending.id, working);
		setReduceDialog(working);
		void enqueueBackgroundTask({
			id: pending.id,
			kind: "reduce-size",
			headline: pending.name,
			queuedHeadline: pending.name,
			doneHeadline: pending.name,
			failedHeadline: pending.name,
			detail: `${t("finder.reduce.title")} · ${t(`finder.reduce.levels.${pending.level}`)}`,
			ariaLabel: t("sidebarActivity.reduceOpen"),
			onSelect: () => {
				const live = backgroundReduceRef.current.get(pending.id);
				if (live !== undefined) setReduceDialog(live);
			},
			onCancel: () => {
				void source.actions.cancel?.(pending.id).catch(reportError);
			},
			run: async () => {
				const outcome = await source.actions.run([pending.path], {
					kind: "reduceSize",
					id: pending.id,
					level: pending.level,
					replaceOriginal: pending.replaceOriginal,
				});
				showToast(outcome.note);
				if (outcome.output !== null) {
					recordActionOutput("reduceSize", outcome.output);
					refresh();
					if (!searchingRef.current && pathRef.current === dirname(pending.path)) {
						requestScroll(outcome.output, "reveal");
						patchSelection(single(outcome.output));
						setFlashPath(outcome.output);
					}
				}
			},
		})
			.catch((error: unknown) => {
				if (error instanceof Error && error.message === "Task cancelled") return;
				reportError(error);
			})
			.finally(() => {
				backgroundReduceRef.current.delete(pending.id);
				setReduceDialog((current) => (current?.id === pending.id ? null : current));
			});
	});

	const minimizeReduceSize = useLatestCallback(() => {
		setReduceDialog((current) => (current !== null && current.working ? null : current));
	});

	const cancelReduceSize = useLatestCallback(() => {
		const pending = reduceDialog;
		if (pending === null) return;
		if (pending.working) {
			backgroundReduceRef.current.delete(pending.id);
			cancelBackgroundTask(pending.id);
		}
		setReduceDialog(null);
	});

	const dragEntries = useLatestCallback(
		(entry: FinderEntry) => finderDragEntries(entry, selection.keys, viewEntries));

	const retryVersionFamilies = useLatestCallback((): Promise<boolean> => {
		const versionAtRequest = layerStoreRef.current.versions[DUPEY_LAYER_ID] ?? 0;
		return source
			.refreshVersionFamilies()
			.then((result) => {
				setLayerStore((current) => adoptInvoke(current, DUPEY_LAYER_ID, result, versionAtRequest));
				return result.error === null;
			})
			.catch((error: unknown) => {
				console.error("version family refresh failed", error);
				const result: VersionFamiliesResult = {
					families: [],
					scannedAt: null,
					error: {
						code: "scan-failed",
						message: error instanceof Error ? error.message : String(error),
						installCommand: null,
					},
				};
				setLayerStore((current) => adoptInvoke(current, DUPEY_LAYER_ID, result, versionAtRequest));
				return false;
			});
	});

	const presentQuickLook = useLatestCallback(
		(target: { readonly path: string; readonly name: string; readonly kind?: "file" | "folder" }) => {
			quickLookRef.current?.onQuickLook({ path: target.path, name: target.name, kind: target.kind ?? "file" });
			source.quickLook(target.path).catch(reportError);
		});

	const quickLookSelection = useLatestCallback(() => {
		const entry = focusedEntry;
		if (entry === null) return;
		// Like Finder, Space previews folders too; only files land in Recents.
		if (entry.kind === "folder") {
			quickLookRef.current?.onQuickLook({ path: entry.path, name: entry.name, kind: "folder" });
			return;
		}
		presentQuickLook({ path: entry.path, name: entry.name, kind: "file" });
	});

	/** Space with a preview open closes it, whatever opened it (a row, or an evidence title with no row to toggle). */
	const closeOpenQuickLook = useLatestCallback((): boolean => {
		const quickLook = quickLookRef.current;
		if (quickLook === undefined || !quickLook.isQuickLookOpen()) return false;
		quickLook.closeQuickLook();
		return true;
	});

	const moveSelectionBy = useLatestCallback(
		(delta: 1 | -1) => {
			const next = moveSelection(orderedKeys, selection, delta);
			requestScroll(next.focus, "step");
			patchSelection(next);
		});

	const quickLookPath = useLatestCallback(
		(target: string) => {
			presentQuickLook({ path: target, name: basename(target) });
		});

	// An evidence title opens the enclosing folder in a NEW tab and selects the
	// source file; a web source (the model cited a page) opens in the OS browser.
	const revealEvidence = useLatestCallback(
		(target: string) => {
			const url = evidenceSourceUrl(target);
			if (url !== null) {
				source.openUrl(url).catch(reportError);
				return;
			}
			const folder = dirname(target);
			source
				.list(folder)
				.then((entries) => {
					const entry = findEvidenceSource(entries, target);
					if (entry === undefined) {
						throw new Error(t("finder.evidenceMissing", { name: basename(target) }));
					}
					setTabsState((state) => openTabRevealing(state, folder, entry.path));
					setFlashPath(entry.path);
					requestScroll(entry.path, "reveal");
				})
				.catch(reportError);
		});

	const menuTargets = useCallback(
		(entry: FinderEntry): readonly string[] =>
			selection.keys.includes(entry.path) && selection.keys.length > 1 ? selection.keys : [entry.path],
		[selection.keys],
	);

	/**
	 * Copy or move rows into `destDir`. A transfer that would be a no-op (the
	 * rows already live there, or the destination sits inside a dragged folder)
	 * resolves without touching the filesystem.
	 */
	const transferInto = useLatestCallback(
		(paths: readonly string[], destDir: string, op: "copy" | "move", duplicate: boolean = false): void => {
			const plan = planTransfer({ paths, destDir, op, duplicate });
			if (plan === null) {
				return;
			}
			// Pulling from another machine can take a while; say so before its result toast.
			if (plan.paths.some(isPeerRef)) showToast(t("finderState.toast.peerTransferring", { count: plan.paths.length }));
			const run =
				plan.op === "copy"
					? source.copyInto(plan.paths, plan.destDir)
					: source.moveInto(plan.paths, plan.destDir);
			run
				.then((result) => {
					if (plan.op === "move") {
						dropRemoved(result.ok);
						if (result.failed.length === 0) setClipboardCount(0);
					}
					showBatch(batchToast(plan.op, result), result.failed.length);
					refresh();
				})
				.catch(reportError);
		});

	const copyPaths = useLatestCallback(
		(paths: readonly string[]) => {
			if (paths.length === 0) return;
			source
				.clipboardSet({ op: "copy", paths })
				.then(() => setClipboardCount(paths.length))
				.catch(reportError);
		});

	const cutPaths = useLatestCallback(
		(paths: readonly string[]) => {
			if (paths.length === 0) return;
			source
				.clipboardSet({ op: "cut", paths })
				.then(() => setClipboardCount(paths.length))
				.catch(reportError);
		});

	/** ⌘V pastes the clipboard op as-is; ⌥⌘V forces a move. */
	const pasteClipboard = useLatestCallback(
		(move: boolean) => {
			if (path === "" || isVirtualListing(path) || isVirtualTabPath(path)) return;
			source
				.clipboardGet()
				.then((clipboard) => {
					if (clipboard === null || clipboard.paths.length === 0) return;
					transferInto(clipboard.paths, path, move || clipboard.op === "cut" ? "move" : "copy");
				})
				.catch(reportError);
		});

	/**
	 * Keep an Action's output in the undo history: ⌘Z moves a freshly extracted
	 * folder or compressed archive to the Trash. Other Actions are not recorded.
	 */
	const recordActionOutput = useLatestCallback((kind: string, output: string): void => {
		if (kind !== "extract" && kind !== "compress") return;
		source.recordCreated(output, kind).catch((error: unknown) => {
			console.warn(`undo history: ${kind} output not recorded`, error);
		});
	});

	/**
	 * ⌘Z / ⇧⌘Z: walk the file-operation history. An empty history is a no-op
	 * (Finder does nothing either); otherwise the toast names the operation
	 * ("이름 변경 취소") or the first failed step's verbatim reason.
	 */
	const stepHistory = useLatestCallback((direction: "undo" | "redo"): void => {
		(direction === "undo" ? source.undo() : source.redo())
			.then((outcome) => {
				const message = historyToast(direction, outcome);
				if (message === null) return;
				showBatch(message, outcome.failed.length);
				refresh();
			})
			.catch(reportError);
	});
	const undoLastOperation = useLatestCallback((): void => stepHistory("undo"));
	const redoLastOperation = useLatestCallback((): void => stepHistory("redo"));

	const copySelection = useLatestCallback(() => copyPaths(selection.keys));
	const cutSelection = useLatestCallback(() => cutPaths(selection.keys));

	/** An in-app row drop: ⌥ copies (into the rows' own folder too, as Finder duplicates), otherwise the rows move. */
	const transferDropped = useLatestCallback(
		(paths: readonly string[], destDir: string, copy: boolean) => {
			if (destDir === "" || isVirtualListing(destDir) || isVirtualTabPath(destDir)) return;
			transferInto(paths, destDir, copy ? "copy" : "move", copy);
		});

	/** A drop on another tab: show that tab, then move/copy the rows into its folder. */
	const dropOnTab = useLatestCallback(
		(tabId: number, paths: readonly string[], copy: boolean) => {
			const target = tabsRef.current.find((current) => current.id === tabId);
			if (target === undefined) return;
			updateWorkspace((workspace) => focusTab(workspace, tabId));
			setQueryValue("", tabId);
			transferDropped(paths, target.path, copy);
		});

	/** The folder a row-menu create lands in: the pane the menu opened in (column view), else the folder in view. */
	const menuCreateDir = useLatestCallback(
		(menu: ContextMenuState): string =>
			menu.entry !== null && layout === "columns" && panePaths.includes(locationOf(menu.entry))
				? locationOf(menu.entry)
				: menu.dir,
	);

	/** A shown row's Finder metadata (undefined until the metadata pass answered for it). */
	const tagsOf = useLatestCallback(
		(target: string) => {
			const row = viewEntries.find((candidate) => candidate.path === target);
			return row === undefined ? undefined : sidecar.resolve(row).finder;
		});

	/**
	 * Tag or untag `targets` with `name`: a tag every target already carries is
	 * removed, any other state adds it to all of them (Finder's own rule). The
	 * rows re-read their Finder metadata right after the write, so the dots move
	 * at once; a tag view relists, because the row may no longer belong to it.
	 */
	const toggleTag = useLatestCallback(
		(targets: readonly string[], name: string) => {
			const key = tagKey(name);
			const allCarry = targets.every((target) => tagsOf(target)?.tags.some((tag) => tagKey(tag) === key) === true);
			const change = allCarry ? { add: [], remove: [name] } : { add: [name], remove: [] };
			source
				.setTags(targets, change)
				.then((result) => {
					const first = result.failed[0];
					if (first !== undefined) showFailure(t("finderComponents.tagChangeFailed", { name: basename(first.path), message: errorReason(first.message) }));
					const changed = viewEntries.filter((row) => result.ok.includes(row.path));
					if (changed.length > 0) {
						source
							.finderMetadata(changed)
							.then((enriched) => sidecar.applyMetadata(enriched, changed))
							.catch(reportError);
					}
					if (isTagPath(path)) refresh();
				})
				.catch(reportError);
		});

	const contextMenuSettings = useContextMenuSettings();
	const playerState = usePlayerState();
	const runMenuAction = useLatestCallback(
		(
			action: FinderMenuAction,
			format: NewFileFormatId | null = null,
			serviceId: string | null = null,
			tagName: string | null = null,
			magicActionId: string | null = null,
		) => {
			const menu = contextMenu;
			if (menu === null) {
				return;
			}
			setContextMenu(null);
			if (action === "newFolder") {
				createFolderIn(menuCreateDir(menu));
				return;
			}
			if (action === "newFile") {
				createFileIn(menu.dir, format ?? "text");
				return;
			}
			if (action === "paste") {
				// The column view pastes into the pane the menu was opened in.
				const pasteDir = menuCreateDir(menu);
				source
					.clipboardGet()
					.then((clipboard) => {
						if (clipboard === null || clipboard.paths.length === 0) return;
						transferInto(clipboard.paths, pasteDir, clipboard.op === "cut" ? "move" : "copy");
					})
					.catch(reportError);
				return;
			}
			if (action === "service") {
				// The row menu acts on the whole selection, the empty-space menu on the folder in view.
				if (serviceId === null) return;
				const targets = menu.entry === null ? [menu.dir] : menuTargets(menu.entry);
				source.services.run(serviceId, targets).catch(reportError);
				return;
			}
			const entry = menu.entry;

			if (action === "emptyTrash") {
				// The background menu's 휴지통 비우기: destructive, so the confirm opens first.
				requestEmptyTrash();
				return;
			}
			// Every remaining action needs a row; the empty-space menu never offers them.
			if (entry === null) {
				return;
			}
			const targets = menuTargets(entry);
			switch (action) {
				case "quickLook":
					presentQuickLook({ path: entry.path, name: entry.name, kind: entry.kind });
					return;
				case "playVideos":
				case "addToPlaylist": {
					// The playlist follows the listing's order, not the order the rows were clicked in.
					const chosen = new Set(targets);
					const videos = viewEntries.filter((row) => chosen.has(row.path) && row.kind === "file" && isPlayableVideoName(row.name)).map((row) => row.path);
					if (videos.length === 0) return;
					const replace = action === "playVideos";
					window.autorag.player
						?.open({ paths: videos, mode: replace ? "replace" : "append", ...(replace && videos.includes(entry.path) ? { start: entry.path } : {}) })
						.catch(reportError);
					return;
				}
				case "open":
					navigate(entry.path);
					return;
				case "showInEnclosingFolder": {
					// A new tab opens on the folder that holds the file, with the row revealed.
					setTabsState((state) =>
						patchActiveTab(openTabAt(state, dirname(entry.path)), (tab) => ({
							...tab,
							selection: { keys: [entry.path], anchor: entry.path, focus: entry.path },
						})),
					);
					setQueryValue("");
					setFlashPath(entry.path);
					requestScroll(entry.path, "reveal");
					return;
				}
				case "toggleIndex":
					toggleIndex(entry);
					return;
				case "retryIndex":
					return;
				case "copy":
					copyPaths(targets);
					return;
				case "cut":
					cutPaths(targets);
					return;
				case "duplicate":
					duplicatePaths(targets);
					return;
				case "rename":
					setRename({ path: entry.path, draft: entry.name });
					return;
				case "copyPath":
					source.copyPaths(targets).catch(reportError);
					return;
				case "pinToSidebar":
					sidebarPins.pin([entry.path], null);
					return;
				case "unpinFromSidebar": {
					const pinned = sidebarPins.stateOf(entry.path);
					if (pinned?.custom === true) sidebarPins.unpin(pinned.id);
					return;
				}
				case "openWith":
					// The menu's item is the Inspector's "기타…": the OS application
					// chooser, then one launch for the whole selection.
					source.actions
						.run(targets, { kind: "openWith", application: null })
						.then((outcome) => showToast(outcome.note))
						.catch(reportError);
					return;
				case "compress7z":
					// Same one-archive-per-selection rule as zip; the undo record is still "compress".
					startCompress(targets, "7z");
					return;
				case "compress":
					startCompress(targets, "zip");
					return;
				case "extract":
					// Extraction is offered for a single archive row only.
					source.actions
						.run(targets, { kind: action })
						.then((outcome) => {
							showToast(outcome.note);
							if (outcome.output !== null) {
								recordActionOutput(action, outcome.output);
								refresh();
							}
						})
						.catch(reportError);
					return;
				case "share":
					// The sheet anchors at the cursor: the menu just closed there, and
					// that is where the user's attention is.
					source.actions
						.share(targets, { x: menu.cursor.x, y: menu.cursor.y, width: 0, height: 0 })
						.catch(reportError);
					return;
				case "trash":
					trashPaths(targets);
					return;
				case "putBack":
					restoreFromTrash(targets);
					return;
				case "toggleTag":
					if (tagName !== null) toggleTag(targets, tagName);
					return;
				case "magicAction": {
					if (magicActionId === null) return;
					const found = contextMenuSettings.magicActions.find((item) => item.id === magicActionId);
					if (found !== undefined) startMagicActionRun(found, targets);
					return;
				}
			}
		});

	const commitRename = useLatestCallback(() => {
		const editing = rename;
		if (editing === null) {
			return;
		}
		const current = basename(editing.path);
		const folder = dirname(editing.path);
		const siblings = viewEntries.filter((entry) => dirname(entry.path) === folder).map((entry) => entry.name);
		const check = validateName(editing.draft, siblings, current);
		setRename(null);
		if (!check.ok) {
			showFailure(check.message);
			return;
		}
		const next = editing.draft.trim();
		if (next === current) {
			return;
		}
		const renameOnly = (): void => {
			source
				.rename(editing.path, next)
				.then(() => {
					pruneColumns([editing.path]);
					refresh();
				})
				.catch(reportError);
		};
		const entry = viewEntries.find((candidate) => candidate.path === editing.path);
		// Only a file that changes its extension can become another format; every other rename never asks main.
		if (entry?.kind !== "file" || fileExtension(current) === fileExtension(next)) {
			renameOnly();
			return;
		}
		source.conversion
			.plan(current, next)
			.then((plan) => {
				switch (plan.kind) {
					case "rename":
						renameOnly();
						return;
					case "unsupported":
						showFailure(t("finder.convert.unsupported", { from: plan.from, to: plan.to }));
						return;
					case "convert":
						setConvertRename({ id: crypto.randomUUID(), path: editing.path, name: current, newName: next, from: plan.from, to: plan.to, working: false });
						return;
				}
			})
			.catch(reportError);
	});

	const confirmConvertRename = useLatestCallback((keepOriginal: boolean) => {
		const pending = convertRename;
		if (pending === null || pending.working) return;
		const working: ConvertRenameState = { ...pending, working: true };
		backgroundConvertRef.current.set(pending.id, working);
		setConvertRename(working);
		void enqueueBackgroundTask({
			id: pending.id,
			kind: "convert-rename",
			headline: pending.newName,
			queuedHeadline: pending.newName,
			doneHeadline: pending.newName,
			failedHeadline: pending.newName,
			detail: `${t("finder.convert.title")} · ${pending.from.toUpperCase()} → ${pending.to.toUpperCase()}`,
			ariaLabel: t("sidebarActivity.convertOpen"),
			onSelect: () => {
				const live = backgroundConvertRef.current.get(pending.id);
				if (live !== undefined) setConvertRename(live);
			},
			onCancel: () => {
				void source.conversion.cancel(pending.id).catch(reportError);
			},
			run: async () => {
				const outcome = await source.conversion.run({ id: pending.id, path: pending.path, newName: pending.newName });
				if (keepOriginal) {
					showToast(outcome.note);
					return;
				}
				const trashed = await source.trash([pending.path]);
				dropRemoved(trashed.ok);
				showBatch(trashed.failed.length === 0 ? t("finder.convert.replaced", { name: basename(outcome.output) }) : batchToast("trash", trashed), trashed.failed.length);
			},
		})
			.catch((error: unknown) => {
				if (error instanceof Error && error.message === "Task cancelled") return;
				showFailure(errorReason(error));
			})
			.finally(() => {
				backgroundConvertRef.current.delete(pending.id);
				setConvertRename((current) => (current?.id === pending.id ? null : current));
				refresh();
			});
	});

	const minimizeConvertRename = useLatestCallback(() => {
		setConvertRename((current) => (current !== null && current.working ? null : current));
	});

	const cancelConvertRename = useLatestCallback(() => {
		const pending = convertRename;
		if (pending === null) return;
		if (pending.working) {
			backgroundConvertRef.current.delete(pending.id);
			cancelBackgroundTask(pending.id);
		}
		setConvertRename(null);
	});

	/** ⌘R: inline rename of the single focused row, the same state the context menu's 이름 변경 starts. */
	const renameFocused = useLatestCallback(() => {
		const entry = focusedEntry;
		if (entry === null || selection.keys.length > 1) return;
		setRename({ path: entry.path, draft: entry.name });
	});

	/** ⌥↑: the enclosing folder, with the folder just left selected and scrolled into view. */
	const goToParentFolder = useLatestCallback(() => {
		if (path === "" || isVirtualListing(path) || isVirtualTabPath(path)) return;
		if (tab.evidenceFolder !== undefined && path === tab.evidenceFolder) return;
		const parent = dirname(path);
		if (parent === "" || parent === path) return;
		setTabsState((state) =>
			patchActiveTab(navigateTab(state, parent), (current) => ({ ...current, selection: single(path) })),
		);
		setQueryValue("");
		requestScroll(path, "reveal");
	});

	/**
	 * Ask the OS which services it offers for `paths` and show them in the open
	 * menu. The menu opens at once without them; a slow answer for a menu that
	 * has since closed or moved on (a newer right-click) is dropped.
	 */
	const loadMenuServices = useLatestCallback((paths: readonly string[]): void => {
		const token = ++menuServicesToken.current;
		setMenuServices([]);
		source.services
			.list(paths)
			.then((entries) => {
				if (token === menuServicesToken.current) setMenuServices(entries);
			})
			.catch(() => undefined);
	});

	const openContextMenu = useLatestCallback(
		(entry: FinderEntry, event: ReactMouseEvent<HTMLDivElement>) => {
			event.preventDefault();
			setZone("finder");
			if (!selection.keys.includes(entry.path)) {
				patchSelection({ keys: [entry.path], anchor: entry.path, focus: entry.path });
			}
			source
				.clipboardGet()
				.then((clipboard) => setClipboardCount(clipboard?.paths.length ?? 0))
				.catch(reportError);
			loadMenuServices(menuTargets(entry));
			setContextMenu({ cursor: { x: event.clientX, y: event.clientY }, entry, dir: path });
		});

	/** Right-click on empty space: New / Paste act on the pane's own folder. */
	const openBackgroundContextMenu = useLatestCallback(
		(event: ReactMouseEvent<HTMLDivElement>, dir?: string) => {
			event.preventDefault();
			setZone("finder");
			patchSelection(EMPTY_SELECTION);
			source
				.clipboardGet()
				.then((clipboard) => setClipboardCount(clipboard?.paths.length ?? 0))
				.catch(reportError);
			loadMenuServices([dir ?? path]);
			setContextMenu({ cursor: { x: event.clientX, y: event.clientY }, entry: null, dir: dir ?? path });
		});

	const dismiss = useLatestCallback(() => {
		if (convertRename !== null) {
			cancelConvertRename();
			return;
		}
		if (reduceDialog !== null) {
			cancelReduceSize();
			return;
		}
		if (closingEvidenceTabId !== null) {
			setClosingEvidenceTabId(null);
			return;
		}
		if (emptyTrashConfirm) {
			setEmptyTrashConfirm(false);
			return;
		}
		if (compressStop !== null) {
			setCompressStop(null);
			return;
		}
		if (contextMenu !== null) {
			setContextMenu(null);
			return;
		}
		if (rename !== null) {
			setRename(null);
			return;
		}
		if (quickLookRef.current?.isQuickLookOpen() === true) {
			quickLookRef.current.closeQuickLook();
			return;
		}
		if (query !== "") {
			setQueryValue("");
		}
	});

	const focusPath = useLatestCallback((target: string) => {
		requestScroll(target, "step");
		patchSelection(single(target));
	});
	const moveTo = useLatestCallback((next: SelectionState) => {
		requestScroll(next.focus, "step");
		patchSelection(next);
	});
	const focusSearch = useLatestCallback(() => {
		focusSearchRef.current?.();
		searchRef.current?.focus();
	});
	const editPath = useLatestCallback(() => setPathEditingCount((count) => count + 1));
	const endPathEdit = useLatestCallback(() => setPathEditingCount((count) => count));
	const duplicateSelection = useLatestCallback(() => duplicatePaths(selection.keys));
	const closeActiveTab = useLatestCallback(() => {
		const current = activeTab(tabsState);
		if (current.evidenceFolder !== undefined) {
			if (!binding.canCloseTabs) return;
			setClosingEvidenceTabId(current.id);
			return;
		}
		updateWorkspace((workspace) => {
			const paneCurrent = workspace.panes.find((candidate) => candidate.id === paneId);
			return paneCurrent === undefined ? workspace : closeWorkspaceTab(workspace, paneCurrent.activeId);
		});
	});
	const focusComposer = useLatestCallback(() => {
		updateWorkspace(focusAiSearchInWorkspace);
		focusComposerRef.current?.();
	});
	const newTab = useLatestCallback(() => setTabsState((state) => openTab(state)));
	const selectPreviousTab = useLatestCallback(() => setTabsState((state) => selectAdjacentTab(state, -1)));
	const selectNextTab = useLatestCallback(() => setTabsState((state) => selectAdjacentTab(state, 1)));
	// ⇧⌘T: the closed tab returns active in this pane; once it is the shown tab,
	// scroll to the row it had selected (the scroll offset itself is not kept).
	const revealOnReopenRef = useRef(false);
	const reopenClosedTab = useLatestCallback(() =>
		updateWorkspace((workspace) => {
			const next = reopenClosedWorkspaceTab(workspace);
			if (next !== workspace) revealOnReopenRef.current = true;
			return next;
		}),
	);
	const shownTabId = tab.id;
	useEffect(() => {
		if (!revealOnReopenRef.current) return;
		revealOnReopenRef.current = false;
		requestScroll(selection.focus, "reveal");
	}, [shownTabId]);
	const back = useLatestCallback(() => setTabsState((state) => goBack(state)));
	const forward = useLatestCallback(() => setTabsState((state) => goForward(state)));
	const stepBack = useLatestCallback(() => {
		if (stepBackRef.current?.() !== true) back();
	});
	const openSettings = useLatestCallback(() => updateWorkspace(openOrSelectSettingsInWorkspace));
	const toggleSidebar = useLatestCallback(() => toggleSidebarRef.current?.());
	const toggleInspector = useLatestCallback(() => toggleInspectorRef.current?.());
	// Every member is a stable useLatestCallback, so this object is created once.
	const keyActions = useMemo(
		() => ({
			dismiss,
			focusSearch,
			editPath,
			duplicateSelection,
			newTab,
			reopenClosedTab,
			newFolder,
			newFile,
			closeTab: closeActiveTab,
			selectPreviousTab,
			selectNextTab,
			openSettings,
			toggleSidebar,
			toggleInspector,
			focusComposer,
			quickLookSelection,
			closeOpenQuickLook,
			stepColumns,
			focusPath,
			moveTo,
			setViewMode,
			setFolderOpen,
			openEntry,
			trash: trashPaths,
			renameFocused,
			goToParentFolder,
			goBack: stepBack,
			goForward: forward,
			copySelection,
			cutSelection,
			pasteClipboard,
			undoLastOperation,
			redoLastOperation,
			back,
			forward,
		}),
		[
			dismiss,
			focusSearch,
			editPath,
			duplicateSelection,
			newTab,
			newFolder,
			newFile,
			newTab,
			reopenClosedTab,
			openSettings,
			toggleSidebar,
			toggleInspector,
			focusComposer,
			quickLookSelection,
			closeOpenQuickLook,
			stepColumns,
			focusPath,
			moveTo,
			setViewMode,
			setFolderOpen,
			openEntry,
			trashPaths,
			renameFocused,
			goToParentFolder,
			stepBack,
			selectPreviousTab,
			selectNextTab,
			copySelection,
			cutSelection,
			pasteClipboard,
			undoLastOperation,
			redoLastOperation,
			back,
			forward,
		],
	);
	useFinderKeyboard({
		focused,
		zone,
		path,
		layout,
		selection,
		orderedKeys,
		stackRows,
		stackSections,
		focusedEntry,
		listRef,
		actions: keyActions,
	});

	const tabViews = useMemo<readonly TabView[]>(
		() =>
			pane.tabs.map((current) => {
				const active = current.id === pane.activeId;
				return {
					id: current.id,
					title: current.path === trashLocationPath ? t("places.trash") : tabTitle(current, { query: queries.get(current.id) ?? "" }),
					active,
					flash: current.flash,
					aiSearch: current.path === AI_SEARCH_PATH,
					automations: current.path === AUTOMATIONS_PATH,
					documentEditor: isDocumentEditorTabPath(current.path),
				};
			}),
		// `t` changes identity with the language, so fixed titles (Settings, AI Search) re-translate.
		[pane, queries, t, trashLocationPath],
	);

	const shortcutSettings = useShortcutSettings();
	const contextMenuEntries = useMemo<readonly FinderMenuEntry[]>(() => {
		const menu = contextMenu;
		if (menu === null) {
			return [];
		}
		if (menu.entry === null) {
			return buildBackgroundContextMenu({
				clipboardCount,
				inTrash: inTrashLocation,
				services: menuServices,
				shortcuts: shortcutSettings,
			});
		}
		const entry = menu.entry;
		const targetPaths = menuTargets(entry);
		const byPath = new Map(viewEntries.map((row) => [row.path, row]));
		const targetDescriptors = targetPaths.map((targetPath) => {
			const row = byPath.get(targetPath);
			return row !== undefined ? { name: row.name, kind: row.kind } : { name: basename(targetPath), kind: entry.kind };
		});
		// One folder only: the sidebar pins a folder, never a file or a selection of rows.
		const pinned = targetPaths.length === 1 && entry.kind === "folder" ? sidebarPins.stateOf(entry.path) : undefined;
		const sidebarPin = pinned === undefined ? undefined : pinned === null || !pinned.shown ? "pin" : pinned.custom ? "unpin" : undefined;
		return buildContextMenu({
			target: { name: entry.name, kind: entry.kind },
			targets: targetDescriptors,
			selectionCount: targetPaths.length,
			indexIncluded: sidecar.indexStatus(entry.path)?.excluded !== true,
			clipboardCount,
			inRecents: path === RECENTS_PATH || isTagPath(path),
			inTrash: inTrashLocation,
			capabilities: actionCapabilities,
			canCreateFolder: canCreateIn(menuCreateDir(menu)),
			...(sidebarPin === undefined ? {} : { sidebarPin }),
			services: menuServices,
			tags: { catalog: tagCatalog.catalog, shared: sharedTags(targetPaths.map((target) => tagsOf(target))) },
			contextMenu: contextMenuSettings,
			shortcuts: shortcutSettings,
			...(playerState === undefined ? {} : { player: playerState }),
		});
		// `t` changes identity with the language, so the menu re-labels on a switch.
	}, [contextMenu, menuTargets, viewEntries, sidecar, clipboardCount, path, t, inTrashLocation, actionCapabilities, canCreateIn, menuCreateDir, layout, panePaths, menuServices, tagCatalog, tagsOf, contextMenuSettings, shortcutSettings, sidebarPins, playerState]);

	const sidebarSettings = useSidebarSettings();
	const sidebarGroups = useMemo(
		() => navGroups(locations, sidebarTags(tagCatalog.catalog), sidebarSettings),
		[locations, tagCatalog, sidebarSettings],
	);
	const navTargets = useMemo(() => {
		const visibleItems = sidebarGroups.flatMap((group) => group.items).filter((item) => item.view === undefined);
		return visibleItems.length > 0
			? visibleItems.map((item) => ({ name: item.label, path: item.path }))
			: [{ name: basename(path), path }];
	}, [sidebarGroups, path]);
	const activeNav = activeNavPath(path, navTargets);

	// Handlers handed to the view: one stable identity each (see useLatestCallback),
	// so no closure here keeps an earlier render's rows alive.
	const selectTabId = useLatestCallback((id: number) => updateWorkspace((workspace) => focusTab(workspace, id)));
	const closeTabId = useLatestCallback((id: number) => {
		const target = tabsRef.current.find((candidate) => candidate.id === id);
		if (target?.evidenceFolder !== undefined) {
			if (!binding.canCloseTabs) return;
			setClosingEvidenceTabId(id);
			return;
		}
		updateWorkspace((workspace) => closeWorkspaceTab(workspace, id));
	});
	const showAiSearch = useLatestCallback(() => setTabsState((state) => showAiSearchInActiveTab(state)));
	const showAutomations = useLatestCallback(() => updateWorkspace(openOrSelectAutomationsInWorkspace));
	const openAiSearch = useLatestCallback(() => setTabsState((state) => openAiSearchTab(state)));
	const focusAiSearch = useLatestCallback(() => updateWorkspace(focusAiSearchInWorkspace));
	const openFolder = useLatestCallback((path: string) => updateWorkspace((workspace) => openOrSelectFolderInWorkspace(workspace, path)));
	const openDocumentEditor = useLatestCallback((filePath: string) => {
		const ext = fileExtension(filePath);
		if (documentEditorSurface(ext) === null) {
			showFailure(t("documentEditor.unsupportedFile", { name: basename(filePath) }));
			return;
		}
		updateWorkspace((workspace) => openOrSelectDocumentEditorInWorkspace(workspace, filePath));
	});
	const leaveVirtualTab = useLatestCallback(() => setTabsState((state) => exitVirtualTab(state)));
	const sortBy = useLatestCallback((key: SortKey) => {
		const next = cycleSort(shownSort(activeTab(tabsState), searchingRef.current), key);
		setTabsState((state) => setActiveTabSort(state, next));
		rememberSort(next);
	});
	const focusFinder = useLatestCallback(() => setZone("finder"));
	const clickRow = useLatestCallback((entry: FinderEntry, event: ReactMouseEvent<HTMLDivElement>) => {
		setZone("finder");
		if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && entry.kind === "file") {
			event.preventDefault();
			openDocumentEditor(entry.path);
			return;
		}
		patchSelection(
			applyRowClick(selection, entry.path, orderedKeys, {
				meta: event.metaKey || event.ctrlKey,
				shift: event.shiftKey,
			}),
		);
	});
	const clickColumnRow = useLatestCallback((pane: number, entry: FinderEntry, event: ReactMouseEvent<HTMLDivElement>) => {
		setZone("finder");
		if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && entry.kind === "file") {
			event.preventDefault();
			openDocumentEditor(entry.path);
			return;
		}
		if (event.metaKey || event.ctrlKey || event.shiftKey) {
			// Multi-select stays inside one pane and closes the panes after it.
			const paneKeys = (paneEntries[pane] ?? []).map((candidate) => candidate.path);
			const inPane = { ...selection, keys: selection.keys.filter((key) => paneKeys.includes(key)) };
			const next = applyRowClick(inPane, entry.path, paneKeys, { meta: event.metaKey || event.ctrlKey, shift: event.shiftKey });
			setTabsState((state) => {
				const current = activeTab(state);
				const closed = chooseInColumn(current.path, current.chain, pane, { path: entry.path, kind: "file" });
				return applyColumnChoice(state, closed, next);
			});
			return;
		}
		chooseColumnEntry(pane, entry);
	});
	const marqueeSelect = useLatestCallback((keys: readonly string[]) => {
		setZone("finder");
		patchSelection({ keys, anchor: keys[0] ?? null, focus: keys[keys.length - 1] ?? null });
	});
	const closeContextMenu = useLatestCallback(() => setContextMenu(null));
	const setRenameDraft = useLatestCallback((value: string) => setRename((current) => (current === null ? null : { ...current, draft: value })));
	const cancelRename = useLatestCallback(() => setRename(null));
	const indexStatusFor = useCallback((target: string) => sidecar.indexStatus(target), [sidecar]);
	const noteVisible = useCallback(
		(entry: FinderEntry) => {
			if (entry.iconUrl === undefined) store.requestIcon(entry);
			if (entry.finder === undefined) store.requestMetadata(entry);
			if (sidecar.indexStatus(entry.path) === null) enqueueIndexStatus(entry.path);
		},
		[store, sidecar, enqueueIndexStatus],
	);

	return {
		tabs: tabViews,
		canCloseTabs: binding.canCloseTabs,
		path,
		crumbs: breadcrumbTrail(path),
		canGoBack: tab.back.length > 0,
		canGoForward: tab.fwd.length > 0,
		query,
		searchFocused,
		searching,
		emptyText: emptyStateText(query, path),
		rows,
		stackRows,
		stackSections,
		sort,
		grouping,
		zone,
		selection,
		flashPath,
		renamePath: rename?.path ?? null,
		renameDraft: rename?.draft ?? "",
		indexStatusFor,
		versionFamilyError,
		activeNavPath: activeNav,
		navGroups: sidebarGroups,
		sidebarPins,
		contextMenu: contextMenu === null ? null : { cursor: contextMenu.cursor, onEntry: contextMenu.entry !== null },
		contextMenuEntries,
		viewMode,
		layout,
		searchScope,
		setSearchScope,
		focusedEntry,
		selectedEntries,
		versionFamilyFor,
		familyEntriesFor,
		revealEntry,
		revealEntryInNewTab,
		newFolder,
		newFile,
		trashEntry,
		copyEntryPath,
		copyPathText,
		actionCapabilities,
		runEntryAction,
		runSelectionAction,
		trashSelection,
		setSelectionIndexed,
		loadOpenWithApplications,
		reduceDialog,
		setReduceDialogLevel,
		setReduceDialogReplaceOriginal,
		confirmReduceSize,
		cancelReduceSize,
		minimizeReduceSize,
		dragEntries,
		copySelection,
		cutSelection,
		pasteClipboard,
		undoLastOperation,
		redoLastOperation,
		inTrashLocation,
		putBackSelection,
		requestEmptyTrash,
		confirmEmptyTrash,
		cancelEmptyTrash,
		emptyTrashConfirm,
		compressStop,
		confirmCompressStop,
		keepCompressing,
		convertRename,
		confirmConvertRename,
		cancelConvertRename,
		minimizeConvertRename,
		openEvidenceFolder,
		closeEvidenceFolderConfirm: closingEvidenceTabId !== null,
		confirmCloseEvidenceFolder,
		cancelCloseEvidenceFolder,
		transferDropped,
		dropOnTab,
		columnPanes: paneViews,
		listRef,
		searchRef,
		navigate,
		goToPath,
		completePath,
		navigateNav,
		openNavInNewTab,
		ejectNav,
		selectTabId,
		closeTabId,
		newTab,
		openSettings,
		showAiSearch,
		showAutomations,
		openAiSearch,
		focusAiSearch,
		openFolder,
		openDocumentEditor,
		leaveVirtualTab,
		back,
		forward,
		setQuery: setQueryValue,
		setSearchFocused,
		pathEditingCount,
		editPath,
		endPathEdit,
		sortBy,
		applySort,
		setGrouping,
		showToast,
		quickLookPath,
		moveSelectionBy,
		revealEvidence,
		showEntryFolder,
		focusFinder,
		marqueeSelect,
		clickRow,
		clickColumnRow,
		setViewMode,
		openEntry,
		openContextMenu,
		openBackgroundContextMenu,
		closeContextMenu,
		runMenuAction,
		toggleIndex,
		toggleStack,
		toggleFolder,
		noteVisible,
		retryVersionFamilies,
		setRenameDraft,
		commitRename,
		cancelRename,
	};
}
