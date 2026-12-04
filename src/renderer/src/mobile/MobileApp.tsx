/**
 * The phone shell: what a remote browser session on a phone-sized screen
 * renders instead of the desktop Finder (src/renderer/src/main.tsx picks it).
 *
 * The desktop window (sidebar · tabbed panes · inspector · right-click menu)
 * becomes three bottom tabs, drawn in Dazzi's own look (flat white, hairlines,
 * the sunflower and its yellow/blue accents):
 *
 * - 둘러보기: filename search on top, then the sidebar as a list (최근 항목
 *   included); folders push full-screen lists. A bar over the tab bar asks the
 *   AI about the folder, the selection or the file on screen: the chat rises as
 *   a sheet over that screen, and the same conversation is the AI 에이전트 tab's.
 * - AI 에이전트: 채팅 (the desktop's AI Search panel; evidence is a sheet) and
 *   자동화 (the desktop's rules list) behind one switch.
 * - 설정: the desktop settings pages as a stack.
 *
 * Every action calls the same `FinderSource` the desktop calls, so the host
 * does the work and the desktop sees the change live. The phone only lays
 * things out and maps touch to those calls (docs/remote-access.md).
 */

import { errorReason } from "../../../shared/error-reason";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
	ArrowDownUp,
	BookOpen,
	ChevronLeft,
	ChevronRight,
	Copy,
	CreditCard,
	Database,
	Download,
	Ellipsis,
	FileArchive,
	Files,
	FolderInput,
	FolderOpen,
	FolderPlus,
	History,
	Info,
	LayoutGrid,
	Link2,
	List,
	Check,
	ChevronDown,
	Maximize2,
	Minimize2,
	PackageOpen,
	Pencil,
	Plus,
	RotateCcw,
	Settings as SettingsIcon,
	Sparkles,
	SquarePen,
	Sun,
	Tag,
	Trash2,
	Upload,
	User,
	Wrench,
	Zap,
} from "lucide-react";
import type { ActionCapabilities } from "../../../shared/actions-contract";
import { NO_CAPABILITIES } from "../../../shared/actions-contract";
import type { AccountStatus } from "../../../shared/account-contract";
import { DEFAULT_CONTEXT_MENU_SETTINGS, type ContextMenuSettings, type MagicAction } from "../../../shared/context-menu-contract";
import { RECENTS_PATH, isTagPath, tagNameOf, type FsBatchResult, type FsFileDetails } from "../../../shared/fs-contract";
import { setAppLanguage } from "../../../shared/i18n";
import { REMOTE_ROUTES } from "../../../shared/remote-contract";
import type { CitationEvidence, ChatAttachment } from "../../../shared/search-contract";
import { DEFAULT_SETTINGS, type AppSettings } from "../../../shared/settings-contract";
import { DEFAULT_MOBILE_BROWSE_SETTINGS, DEFAULT_SIDEBAR_SETTINGS, mobileSidebarOf, type MobileBrowseSettings, type SidebarSettings } from "../../../shared/sidebar-contract";
import { AiSearchPanel, type AiDockHandle } from "../components/AiSearchPanel";
import { ErrorFixDialog } from "../components/ErrorFixDialog";
import { placeGroupLabel, placeItemLabel } from "../components/Sidebar";
import { PhoneSettingsContext } from "../components/settings/SelectField";
import { PAGES, SettingsPageContent, normalizeCategory, useSettingsData, type SettingsCategory } from "../components/SettingsView";
import type { FinderEntry } from "../data/entries";
import { navGroups, type NavItem } from "../data/places";
import { useFinderSource } from "../hooks/useFinderSource";
import { useAutomations } from "../hooks/useAutomations";
import { useAutomationsShell } from "../hooks/useAutomationsShell";
import { useBackgroundTasks } from "../hooks/useBackgroundTasks";
import { openErrorFixDialog, useErrorFixStore } from "../hooks/useErrorFix";
import { useIndexActivity } from "../hooks/useIndexActivity";
import { useIndexProblem } from "../hooks/useIndexProblem";
import { openMagicActionDialog, startMagicActionRun, useMagicActionSession, useMagicActionStore } from "../hooks/useMagicAction";
import { cn } from "../lib/cn";
import { deliverToDock, mergeDelivery, type AiDelivery, type AiDeliveryRequest } from "../state/ai-delivery";
import { rulesWatching } from "../state/automations";
import { batchToast, formatSize, historyToast, indexToast } from "../state/format";
import { useModelDownload } from "../state/model-download";
import { basename, dirname } from "../state/paths";
import { requestSettingsCategory } from "../state/settings-navigation";
import { collectSidebarActivities } from "../state/sidebar-activity-queue";
import { sharedTags, sidebarTags, tagColorsOf, tagKey } from "../state/tags";
import { familyViewFor } from "../state/version-family";
import {
	DEFAULT_MOBILE_SORT,
	INITIAL_STACKS,
	MOBILE_BAR_TABS, MOBILE_SETTINGS_PAGES,
	MOBILE_SORT_KEYS,
	ancestorPaths,
	barTabOf,
	groupRecents,
	itemMenu,
	mobileListing,
	nextSort,
	popRoute,
	popToRoot,
	previewKind,
	pushRoute,
	revealStack,
	selectionActions,
	toolItems,
	type MobileRoute,
	type MobileSort,
	type MobileStacks,
	type MobileTab,
} from "./model";
import { Alert, MenuItem, MenuLabel, MenuLayer, MenuSeparator, QuickLook, type MenuAnchor } from "./overlays";
import { Cell, GlassButton, GlassText, NavTitle, ProgressRing, Section, Segment } from "./parts";
import { PhoneSettingsPage, isPhoneSettingsPage } from "./settings";
import { BrowseSettingsBody, EntryList, PlacesBody, RecentsBody, SearchButton, SearchHead, tagCss, type RowActions, type RowContext } from "./screens";
import { ActivitySheet, EvidenceBody, EvidenceSheet, FolderPicker, InfoSheet, type PickerRoot } from "./sheets";
import { MagicResult } from "./magic";
import { RulesBody } from "./rules";
import { useMobileFiles } from "./useMobileFiles";

/* ----------------------------------------------------------- Remote URLs -- */

interface RemoteUrls {
	readonly url: (route: string, params: Record<string, string>) => string;
}

function remoteUrls(): RemoteUrls | null {
	const value: unknown = Reflect.get(window, "__autoragRemote");
	if (typeof value !== "object" || value === null) return null;
	const url: unknown = Reflect.get(value, "url");
	return typeof url === "function" ? { url: url as RemoteUrls["url"] } : null;
}

/** The browser-viewable bytes for a file: the remote preview endpoint (null outside a remote session). */
function previewUrlFor(entry: FinderEntry): string | null {
	if (previewKind(entry) === null) return null;
	return remoteUrls()?.url(REMOTE_ROUTES.preview, { path: entry.path }) ?? null;
}

/** Download every path through the remote download endpoint (the bootstrap's `fs.startDrag`). */
function download(paths: readonly string[]): void {
	window.autorag.fs.startDrag(paths);
}

type UploadFs = { readonly uploadFiles?: (folder: string, files: File[]) => Promise<{ name: string; ok: boolean }[]> };

function messageOf(cause: unknown): string {
	return errorReason(cause);
}

/* ------------------------------------------------------------- Overlays -- */

type MenuKind = "item" | "view" | "add" | "path";

type Overlay =
	| { readonly type: "menu"; readonly kind: MenuKind; readonly anchor?: MenuAnchor | undefined; readonly entries: readonly FinderEntry[]; readonly open?: "tools" | "tags" | undefined }
	| { readonly type: "info"; readonly entry: FinderEntry }
	| { readonly type: "picker"; readonly verb: "move" | "copy"; readonly entries: readonly FinderEntry[] }
	| { readonly type: "ql"; readonly list: readonly FinderEntry[]; readonly index: number; readonly anchor?: readonly string[]; readonly info?: boolean }
	| { readonly type: "alert"; readonly kind: "rename" | "newFolder" | "emptyTrash"; readonly entry?: FinderEntry }
	| { readonly type: "evidence" }
	| { readonly type: "activity" };

interface ToastState {
	readonly message: string;
	readonly action?: { readonly label: string; readonly run: () => void } | undefined;
}

/* ------------------------------------------------------------- The app -- */

export function MobileApp(): ReactElement {
	const { t } = useTranslation();
	const source = useFinderSource();
	const frameRef = useRef<HTMLDivElement>(null);
	const pageRef = useRef<HTMLDivElement>(null);

	const [tab, setTab] = useState<MobileTab>("browse");
	const [stacks, setStacks] = useState<MobileStacks>(INITIAL_STACKS);
	const [motion, setMotion] = useState<"push" | "pop" | null>(null);
	const [scrolled, setScrolled] = useState(false);
	const [overlay, setOverlay] = useState<Overlay | null>(null);
	const [toast, setToast] = useState<ToastState | null>(null);
	const [sort, setSort] = useState<MobileSort>(DEFAULT_MOBILE_SORT);
	const [grid, setGrid] = useState(false);
	const [selecting, setSelecting] = useState(false);
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
	const [chatTitle, setChatTitle] = useState<string | null>(null);
	const [searchOpen, setSearchOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [hits, setHits] = useState<readonly FinderEntry[] | null>(null);
	const [recents, setRecents] = useState<readonly FinderEntry[] | null>(null);
	const [flashPath, setFlashPath] = useState<string | null>(null);
	const [details, setDetails] = useState<FsFileDetails | null>(null);
	const [capabilities, setCapabilities] = useState<ActionCapabilities>(NO_CAPABILITIES);
	const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
	const [account, setAccount] = useState<AccountStatus | null>(null);
	const searchInput = useRef<HTMLInputElement>(null);

	const showToast = useCallback((message: string, action?: ToastState["action"]) => setToast({ message, action }), []);
	const showError = useCallback((message: string) => setToast({ message: t("mobile.toast.failed", { message: errorReason(message) }) }), [t]);
	useEffect(() => {
		if (toast === null) return;
		const timer = window.setTimeout(() => setToast(null), toast.action === undefined ? 2600 : 5000);
		return () => window.clearTimeout(timer);
	}, [toast]);

	const files = useMobileFiles(source, showError);

	// The interface language, hidden files, sidebar and context-menu settings follow the desktop's settings, live.
	useEffect(() => {
		const apply = (settings: AppSettings): void => {
			setAppSettings(settings);
			void setAppLanguage(settings.language);
		};
		void window.autorag.settings.get().then(apply);
		return window.autorag.settings.onChanged?.(apply);
	}, []);
	useEffect(() => {
		void source.actions.capabilities().then(setCapabilities, () => undefined);
	}, [source]);
	useEffect(() => {
		void window.autorag.account?.status().then(setAccount, () => undefined);
	}, []);

	const sidebar: SidebarSettings = appSettings.sidebar ?? DEFAULT_SIDEBAR_SETTINGS;
	const contextMenu: ContextMenuSettings = appSettings.contextMenu ?? DEFAULT_CONTEXT_MENU_SETTINGS;
	const magicActions: readonly MagicAction[] = useMemo(() => contextMenu.magicActions.filter((action) => action.enabled), [contextMenu.magicActions]);
	// 둘러보기 is the desktop sidebar minus what this phone layout hides; hiding here never touches the desktop's own layout.
	const mobileBrowse: MobileBrowseSettings = appSettings.mobileBrowse ?? DEFAULT_MOBILE_BROWSE_SETTINGS;
	const desktopGroups = useMemo(() => navGroups(files.locations, sidebarTags(files.tagCatalog), sidebar), [files.locations, files.tagCatalog, sidebar]);
	const groups = useMemo(() => navGroups(files.locations, sidebarTags(files.tagCatalog), mobileSidebarOf(sidebar, mobileBrowse)), [files.locations, files.tagCatalog, sidebar, mobileBrowse]);
	const setMobileBrowse = useCallback((next: MobileBrowseSettings) => {
		setAppSettings((current) => ({ ...current, mobileBrowse: next }));
		void window.autorag.settings.set({ mobileBrowse: next }).then(setAppSettings, (error: unknown) => showError(error instanceof Error ? error.message : String(error)));
	}, [showError]);
	const tagColors = useMemo(() => tagColorsOf(files.tagCatalog), [files.tagCatalog]);
	const machine = window.autorag.platform === "darwin" ? "Mac" : "PC";

	/* --------------------------------------------------------- Navigation -- */

	const stack = stacks[tab];
	const route = stack[stack.length - 1] ?? INITIAL_STACKS[tab][0]!;
	const folderPath = route.kind === "folder" ? route.path : route.kind === "recents" ? RECENTS_PATH : null;

	useEffect(() => {
		files.open(folderPath === RECENTS_PATH ? null : folderPath);
	}, [files.open, folderPath]);

	// Recents is its own listing so switching tabs never loses the folder on screen.
	const loadRecents = useCallback(() => {
		source.list(RECENTS_PATH).then(setRecents, (cause: unknown) => showError(messageOf(cause)));
	}, [showError, source]);
	useEffect(() => {
		if (route.kind === "recents") loadRecents();
	}, [loadRecents, route.kind]);

	const leaveSelection = useCallback(() => {
		setSelecting(false);
		setSelected(new Set());
	}, []);

	const go = useCallback((next: MobileRoute) => {
		setStacks((current) => pushRoute(current, tab, next));
		setMotion("push");
		setScrolled(false);
		leaveSelection();
	}, [leaveSelection, tab]);
	const back = useCallback(() => {
		setStacks((current) => popRoute(current, tab));
		setMotion("pop");
		setScrolled(false);
		leaveSelection();
	}, [leaveSelection, tab]);
	const switchTab = useCallback((next: MobileTab) => {
		if (next === tab) setStacks((current) => popToRoot(current, next));
		setTab(next);
		setMotion(null);
		setScrolled(false);
		setSearchOpen(false);
		leaveSelection();
	}, [leaveSelection, tab]);
	const revealIn = useCallback((path: string, flash?: string) => {
		setStacks((current) => ({ ...current, browse: revealStack(path, ancestorPaths(path)) }));
		setAiSheet(null);
		setTab("browse");
		setMotion("push");
		setSearchOpen(false);
		setOverlay(null);
		leaveSelection();
		if (flash !== undefined) {
			setFlashPath(flash);
			window.setTimeout(() => setFlashPath(null), 1800);
		}
	}, [leaveSelection]);

	useEffect(() => {
		pageRef.current?.scrollTo({ top: 0 });
	}, [route, tab]);
	useEffect(() => {
		if (flashPath === null) return;
		const row = frameRef.current?.querySelector(`[data-path="${CSS.escape(flashPath)}"]`);
		row?.scrollIntoView({ block: "center" });
	}, [flashPath, files.folder]);

	/* --------------------------------------------------------------- AI -- */

	const aiRef = useRef<AiDockHandle | null>(null);
	const aiPending = useRef<AiDelivery | null>(null);
	const [aiTick, setAiTick] = useState(0);
	const [evidence, setEvidence] = useState<readonly CitationEvidence[]>([]);
	const [selectedEvidence, setSelectedEvidence] = useState<number | null>(null);
	const deliverToAi = useCallback((request: AiDeliveryRequest) => {
		aiPending.current = mergeDelivery(aiPending.current, request);
		setAiSheet(null);
		setTab("ai");
		setOverlay(null);
		setSearchOpen(false);
		leaveSelection();
		setAiTick((value) => value + 1);
	}, [leaveSelection]);
	useEffect(() => {
		const dock = aiRef.current;
		const pending = aiPending.current;
		if (dock === null || pending === null || tab !== "ai") return;
		aiPending.current = null;
		deliverToDock(dock, pending);
	}, [aiTick, tab]);
	const attachmentsOf = (entries: readonly FinderEntry[]): ChatAttachment[] => entries.map((entry) => ({ kind: entry.kind, id: entry.path, name: entry.name }));

	// The chat as a sheet over the screen it was asked from. It is the AI 에이전트 tab's own panel, lifted over the
	// page, so the conversation is one; what the sheet attached is taken back out if it closes without a question.
	const [aiSheet, setAiSheet] = useState<readonly string[] | null>(null);
	const [aiSheetTarget, setAiSheetTarget] = useState<{ readonly kind: "folder" | "file" | "selection"; readonly name: string; readonly count: number } | null>(null);
	// Full screen is the same sheet grown to the top: the screen it was asked from is still under it, so closing it
	// returns to that folder or preview at the same depth.
	const [aiSheetFull, setAiSheetFull] = useState(false);
	// A source opened from the sheet is a second screen inside it, not a sheet over a sheet: same sheet, same height,
	// and a back button to the chat.
	const [aiSheetSource, setAiSheetSource] = useState(false);
	const [aiSheetHistory, setAiSheetHistory] = useState(false);
	/** What the sheet was opened about, so a new chat started from the sheet is still about it. */
	const aiSheetAttachments = useRef<readonly ChatAttachment[]>([]);
	const aiSheetIds = useRef<readonly string[] | null>(null);
	aiSheetIds.current = aiSheet;
	const openAiSheet = useCallback((attachments: readonly ChatAttachment[]) => {
		const dock = aiRef.current;
		if (dock === null) return;
		dock.attach(attachments, { focus: false });
		aiSheetAttachments.current = attachments;
		const only = attachments.length === 1 ? attachments[0] : undefined;
		setAiSheetTarget(only === undefined ? { kind: "selection", name: "", count: attachments.length } : { kind: only.kind === "folder" ? "folder" : "file", name: only.name, count: 1 });
		setAiSheetFull(false);
		setAiSheetSource(false);
		setAiSheet(attachments.map((attachment) => attachment.id));
	}, []);
	const closeAiSheet = useCallback(() => {
		if (aiSheetIds.current !== null) aiRef.current?.detach(aiSheetIds.current);
		setAiSheetSource(false);
		setAiSheet(null);
	}, []);
	useEffect(() => {
		if (aiSheet === null) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			// One step back at a time: the source screen first, then the sheet.
			if (aiSheetSource) setAiSheetSource(false);
			else closeAiSheet();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [aiSheet, aiSheetSource, closeAiSheet]);
	const imageActions = useMemo(() => ({
		onOpenImage: (target: { readonly path: string; readonly name: string }) => {
			// Over the chat sheet the preview stands above it, so closing the preview is back on the chat.
			const entry = { name: target.name, path: target.path, kind: "file" as const, ext: target.name.split(".").pop()?.toLowerCase() ?? "", size: null, mtimeMs: 0, birthtimeMs: 0 };
			setOverlay({ type: "ql", list: [entry], index: 0 });
		},
		onOpenUrl: (target: string) => void window.open(target, "_blank", "noopener"),
	}), []);
	/** Open a source: a web page in a new tab, a file in the preview with the cited lines marked. */
	const revealEvidence = (path: string, excerpts?: readonly string[]): void => {
		if (/^https?:/u.test(path)) {
			window.open(path, "_blank", "noopener");
			return;
		}
		const name = basename(path);
		const entry: FinderEntry = { name, path, kind: "file", ext: name.split(".").pop()?.toLowerCase() ?? "", size: null, mtimeMs: 0, birthtimeMs: 0 };
		// A phone browser frames a PDF as its first page only; its own viewer in a new tab scrolls, zooms and searches.
		if (previewKind(entry) === "pdf") {
			window.open(previewUrlFor(entry) ?? "", "_blank", "noopener");
			return;
		}
		// Every other file previews here, the cited lines marked in text; a type no browser draws gets the download card, not a jump to its folder.
		setOverlay({ type: "ql", list: [entry], index: 0, ...(excerpts === undefined ? {} : { anchor: excerpts }) });
	};
	const evidenceNumber = evidence.find((item) => item.number === selectedEvidence)?.number ?? evidence[0]?.number ?? 1;

	// Questions and file-change approvals the agent is waiting on: the AI 검색 tab carries a red badge while another tab is shown.
	const [openRequests, setOpenRequests] = useState<ReadonlySet<string>>(new Set());
	useEffect(() => {
		const bridge = window.autorag.interaction;
		if (bridge === undefined) return;
		let live = true;
		void bridge.pending().then((list) => live && setOpenRequests(new Set(list.map((request) => request.id))), () => undefined);
		const offRequest = bridge.onRequest((request) => setOpenRequests((current) => new Set(current).add(request.id)));
		const offClosed = bridge.onClosed((event) => setOpenRequests((current) => {
			const next = new Set(current);
			next.delete(event.id);
			return next;
		}));
		return () => {
			live = false;
			offRequest();
			offClosed();
		};
	}, []);

	/* ------------------------------------------------------- Automations -- */

	const { view: automationsView, store: automationsStore } = useAutomations();
	const automations = useAutomationsShell({
		store: automationsStore,
		view: automationsView,
		active: tab === "automations",
		openAiDraft: (draft) => deliverToAi({ draft }),
		openFolder: (folder) => revealIn(folder),
		showInList: () => switchTab("automations"),
		onError: showError,
	});

	/* ---------------------------------------------------------- Activity -- */

	const indexActivity = useIndexActivity();
	const indexProblem = useIndexProblem();
	const errorFix = useErrorFixStore();
	const magicAction = useMagicActionStore();
	const backgroundTasks = useBackgroundTasks();
	const modelDownload = useModelDownload();
	const openSettingsPage = useCallback((category: SettingsCategory) => {
		requestSettingsCategory(category);
		setStacks((current) => ({ ...current, settings: [{ kind: "settings" }, { kind: "settingsPage", category }] }));
		setAiSheet(null);
		setTab("settings");
		setOverlay(null);
	}, []);
	const activities = collectSidebarActivities({
		indexActivity,
		indexProblem,
		errorFix,
		magicAction,
		backgroundTasks,
		modelDownload: modelDownload.status,
		t,
		onOpenIndexing: () => openSettingsPage("indexing"),
		onOpenErrorFix: (id) => openErrorFixDialog(id),
		onOpenMagicAction: (id) => openMagicActionDialog(id),
		onOpenAiSettings: () => openSettingsPage("ai"),
	});
	// A phone shows two kinds only: what the person started and sent to the background (an automation run from a
	// file's menu, a conversion), and what needs them (an index problem, a repair). Indexing and a model download
	// run on the computer on their own and are read in Settings, so they take no room on the phone.
	const isUserRun = (entry: { readonly id: string }): boolean => entry.id.startsWith("magic-action:") || entry.id.startsWith("task:");
	const phoneActivities = activities.filter((entry) => isUserRun(entry) || entry.id.startsWith("error-fix:") || entry.id === "index-problem");
	// A run opened from the ask bar's mark rises from the bottom edge, where it was tapped; one just started stays the alert.
	const [magicSheet, setMagicSheet] = useState(false);
	const magicDialogOpen = useMagicActionSession().dialogOpen;
	useEffect(() => {
		if (!magicDialogOpen) setMagicSheet(false);
	}, [magicDialogOpen]);

	/* ------------------------------------------------------- File actions -- */

	const listing = useMemo(() => {
		if (files.folder === null || route.kind !== "folder" || files.folder.path !== route.path) return null;
		return mobileListing(files.folder.entries, sort, appSettings.showHiddenFiles);
	}, [appSettings.showHiddenFiles, files.folder, route, sort]);
	const inTrash = route.kind === "folder" && groups.some((group) => group.items.some((item) => item.kind === "trash" && item.path === route.path));

	const afterBatch = useCallback((verb: Parameters<typeof batchToast>[0], result: FsBatchResult, undoable: boolean) => {
		files.refresh();
		if (route.kind === "recents") loadRecents();
		const message = batchToast(verb, result);
		if (!undoable || result.ok.length === 0) {
			showToast(message);
			return;
		}
		showToast(message, {
			label: t("mobile.toast.undo"),
			run: () => {
				void source.undo().then((outcome) => {
					files.refresh();
					const text = historyToast("undo", outcome);
					if (text !== null) showToast(text);
				});
			},
		});
	}, [files, loadRecents, showToast, source, t, tab]);

	const run = useCallback(<T,>(work: Promise<T>, done: (value: T) => void) => {
		work.then(done, (cause: unknown) => showError(messageOf(cause)));
	}, [showError]);

	const trash = useCallback((entries: readonly FinderEntry[]) => {
		setOverlay(null);
		leaveSelection();
		const paths = entries.map((entry) => entry.path);
		if (inTrash) run(source.restoreFromTrash(paths), (result) => afterBatch("putBack", result, true));
		else run(source.trash(paths), (result) => afterBatch("trash", result, true));
	}, [afterBatch, inTrash, leaveSelection, run, source]);

	const moveOrCopy = useCallback((verb: "move" | "copy", entries: readonly FinderEntry[], folder: string) => {
		setOverlay(null);
		leaveSelection();
		const paths = entries.map((entry) => entry.path);
		run(verb === "move" ? source.moveInto(paths, folder) : source.copyInto(paths, folder), (result) => {
			files.refresh();
			const message = batchToast(verb, result);
			showToast(message, { label: t("mobile.toast.show"), run: () => revealIn(folder, result.ok[0]) });
		});
	}, [files, leaveSelection, revealIn, run, showToast, source, t]);

	const setIndexed = useCallback((entries: readonly FinderEntry[], included: boolean) => {
		setOverlay(null);
		run(files.setIndexed(entries, included), () => {
			const first = entries[0];
			if (first !== undefined) showToast(entries.length === 1 ? indexToast(first.name, included) : t(included ? "contextMenu.includeInIndex" : "contextMenu.excludeFromIndex"));
		});
	}, [files, run, showToast, t]);

	const toggleTag = useCallback((entries: readonly FinderEntry[], name: string) => {
		const on = sharedTags(entries.map((entry) => entry.finder)).has(tagKey(name));
		run(source.setTags(entries.map((entry) => entry.path), on ? { add: [], remove: [name] } : { add: [name], remove: [] }), () => {
			files.refresh();
			setOverlay(null);
		});
	}, [files, run, source]);

	const archive = useCallback((kind: "compress" | "extract", entries: readonly FinderEntry[]) => {
		setOverlay(null);
		leaveSelection();
		run(source.actions.run(entries.map((entry) => entry.path), { kind }), (outcome) => {
			if (outcome.output !== null) void source.recordCreated(outcome.output, kind);
			files.refresh();
			showToast(outcome.note);
		});
	}, [files, leaveSelection, run, showToast, source]);

	const open = useCallback((entry: FinderEntry, list: readonly FinderEntry[]) => {
		if (entry.kind === "folder") {
			go({ kind: "folder", path: entry.path });
			return;
		}
		const previewable = list.filter((item) => item.kind === "file");
		const index = Math.max(0, previewable.findIndex((item) => item.path === entry.path));
		void source.quickLook(entry.path);
		setOverlay({ type: "ql", list: previewable, index });
	}, [go, source]);

	const openInfo = useCallback((entry: FinderEntry) => {
		setDetails(null);
		setOverlay({ type: "info", entry });
		window.autorag.fs.details(entry.path).then(setDetails, () => undefined);
	}, []);

	const upload = useCallback((folder: string) => {
		const input = document.createElement("input");
		input.type = "file";
		input.multiple = true;
		input.addEventListener("change", () => {
			const chosen = [...(input.files ?? [])];
			const fs = window.autorag.fs as typeof window.autorag.fs & UploadFs;
			if (chosen.length === 0 || fs.uploadFiles === undefined) return;
			fs.uploadFiles(folder, chosen).then((results) => {
				files.refresh();
				const failed = results.filter((result) => !result.ok);
				const firstFailed = failed[0];
				if (firstFailed !== undefined) showToast(t("mobile.toast.uploadFailed", { name: firstFailed.name }));
				else showToast(results.length === 1 ? t("mobile.toast.uploaded", { name: results[0]?.name ?? "" }) : t("mobile.toast.uploadedMany", { count: results.length }));
			}, (cause: unknown) => showError(messageOf(cause)));
		});
		input.click();
	}, [files, showError, showToast, t]);

	/* ------------------------------------------------------------ Search -- */

	useEffect(() => {
		if (!searchOpen) return;
		const needle = query.trim();
		if (needle.length === 0) {
			setHits(null);
			return;
		}
		let live = true;
		const timer = window.setTimeout(() => {
			source.search(needle).then((result) => live && setHits(result), () => live && setHits([]));
		}, 160);
		return () => {
			live = false;
			window.clearTimeout(timer);
		};
	}, [query, searchOpen, source]);
	useEffect(() => {
		if (searchOpen) searchInput.current?.focus();
	}, [searchOpen]);

	/* ----------------------------------------------------------- Rows -- */

	const ctx: RowContext = {
		selecting,
		selected,
		tagColors,
		indexStatus: files.indexStatus,
		previewUrl: previewUrlFor,
		inTrash,
		flashPath,
		where: route.kind === "recents" || searchOpen ? (entry) => basename(dirname(entry.path)) || dirname(entry.path) : undefined,
	};
	const listFor = (): readonly FinderEntry[] => (searchOpen ? (hits ?? []) : route.kind === "recents" ? (recents ?? []) : (listing ?? []));
	/** An element's box inside the phone frame, for the small menu that opens beside it. */
	const anchorOf = (element: HTMLElement): MenuAnchor => {
		const box = element.getBoundingClientRect();
		const frame = frameRef.current?.getBoundingClientRect();
		return { top: box.top - (frame?.top ?? 0), bottom: box.bottom - (frame?.top ?? 0), right: box.right - (frame?.left ?? 0) };
	};
	const rowActions: RowActions = {
		onOpen: (entry) => open(entry, listFor()),
		onToggleSelect: (entry) => setSelected((current) => {
			const next = new Set(current);
			if (next.has(entry.path)) next.delete(entry.path);
			else next.add(entry.path);
			return next;
		}),
		onLongPress: (entry, row) => {
			navigator.vibrate?.(8);
			setOverlay({ type: "menu", kind: "item", entries: [entry], anchor: anchorOf(row) });
		},
		onMore: (entry, button) => setOverlay({ type: "menu", kind: "item", entries: [entry], anchor: anchorOf(button.closest<HTMLElement>(".phone-row") ?? button) }),
		onTrash: (entry) => trash([entry]),
	};
	const selectedEntries = (): readonly FinderEntry[] => listFor().filter((entry) => selected.has(entry.path));
	/** ＋ opens a small menu under the button; 보기 and the path are lists to choose from, so they stay sheets. */
	const openMenu = (kind: MenuKind, from: HTMLElement): void => setOverlay({ type: "menu", kind, entries: [], ...(kind === "add" ? { anchor: anchorOf(from) } : {}) });

	/* ---------------------------------------------------------- Screens -- */

	const groupLabel = useCallback((label: string) => placeGroupLabel(t, label), [t]);
	const itemLabel = useCallback((item: NavItem) => placeItemLabel(t, item), [t]);
	const folderTitle = (path: string): string => {
		const place = groups.flatMap((group) => group.items).find((item) => item.path === path);
		if (place !== undefined) return itemLabel(place);
		if (isTagPath(path)) return tagNameOf(path);
		return basename(path) || path;
	};
	const pickerRoots: readonly PickerRoot[] = groups.flatMap((group) => group.items).filter((item) => item.view === undefined && item.tag === undefined && item.kind !== "trash" && item.kind !== "recents" && item.available).map((item) => ({ path: item.path, label: itemLabel(item) }));

	let nav: ReactNode = null;
	let body: ReactNode = null;
	let hosted: "ai" | "settings" | null = null;

	const backButton = stack.length > 1 ? (
		<GlassButton label={t("mobile.back")} onClick={back}><ChevronLeft size={22} strokeWidth={1.6} /></GlassButton>
	) : null;
	const selectNav = (): ReactNode => (
		<>
			<GlassText onClick={() => setSelected(new Set(selected.size === listFor().length ? [] : listFor().map((entry) => entry.path)))}>{selected.size === listFor().length && selected.size > 0 ? t("mobile.select.none") : t("mobile.select.all")}</GlassText>
			<NavTitle title={selected.size === 0 ? t("mobile.select.title") : t("mobile.select.count", { count: selected.size })} />
			<span className="phone-spacer" />
			<GlassText prominent onClick={leaveSelection}>{t("mobile.select.done")}</GlassText>
		</>
	);
	const viewButton = (
		<GlassButton label={t("mobile.view.options")} onClick={(event) => openMenu("view", event.currentTarget)}><Ellipsis size={22} strokeWidth={1.6} /></GlassButton>
	);
	const selectButton = <GlassText onClick={() => setSelecting(true)}>{t("mobile.view.select")}</GlassText>;
	const openSearch = (): void => {
		leaveSelection();
		setSearchOpen(true);
	};
	const closeSearch = (): void => {
		setSearchOpen(false);
		setQuery("");
		setHits(null);
	};
	// 채팅 | 자동화: the two halves of the AI 에이전트 tab.
	const agentSegment = (
		<Segment
			label={t("aiSearch.segment.label")}
			value={tab === "automations" ? "automations" : "ai"}
			options={[
				{ value: "ai", label: t("aiSearch.segment.chat") },
				{ value: "automations", label: t("aiSearch.segment.automations") },
			]}
			onChange={(next) => switchTab(next)}
		/>
	);
	const historyButton = (
		<GlassButton label={t("mobile.ai.history")} onClick={() => aiRef.current?.toggleHistory()}><History size={22} strokeWidth={1.6} /></GlassButton>
	);

	if (searchOpen) {
		const needle = query.trim();
		body = (
			<>
				{needle.length === 0 ? (
					<div className="phone-empty"><span>{t("mobile.search.typeHint")}</span></div>
				) : (
					<>
						<button type="button" className="phone-ask" onClick={() => deliverToAi({ query: needle })} data-testid="phone-ask-ai">
							<Sparkles size={20} strokeWidth={1.6} aria-hidden="true" />
							<span>
								<b>{t("mobile.search.askAi", { query: needle })}</b>
								<small>{t("mobile.search.askAiHint")}</small>
							</span>
							<ChevronRight size={16} strokeWidth={1.6} aria-hidden="true" />
						</button>
						{hits === null ? (
							<div className="phone-empty">{t("mobile.loading")}</div>
						) : hits.length === 0 ? (
							<div className="phone-empty"><b>{t("mobile.search.none", { query: needle })}</b><span>{t("mobile.search.noneHint")}</span></div>
						) : (
							<>
								<div className="phone-group-head">{t("mobile.search.results", { machine, count: hits.length })}</div>
								<EntryList entries={hits} ctx={ctx} actions={rowActions} grid={false} />
							</>
						)}
					</>
				)}
			</>
		);
	} else if (tab === "browse" && route.kind === "places") {
		nav = (
			<>
				<NavTitle title={t("mobile.tabs.browse")} />
				<span className="phone-spacer" />
				<span className="phone-conn"><span className="phone-live-dot" />{t("mobile.connectedTo", { name: machine })}</span>
			</>
		);
		body = (
			<>
				<SearchButton onClick={openSearch} />
				<PlacesBody
					groups={groups}
					groupLabel={groupLabel}
					itemLabel={itemLabel}
					collapsed={collapsed}
					onToggle={(label) => setCollapsed((current) => {
						const next = new Set(current);
						if (next.has(label)) next.delete(label);
						else next.add(label);
						return next;
					})}
					onOpen={(item) => go(item.kind === "recents" ? { kind: "recents" } : { kind: "folder", path: item.path })}
				/>
			</>
		);
	} else if (route.kind === "folder") {
		const title = folderTitle(route.path);
		const folder = files.folder?.path === route.path ? files.folder : null;
		const entries = listing ?? [];
		const totalSize = entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
		const parents = ancestorPaths(route.path).length > 0;
		nav = selecting ? selectNav() : (
			<>
				{backButton}
				<NavTitle title={title} onClick={parents ? (event) => openMenu("path", event.currentTarget) : undefined} label={parents ? t("mobile.pathMenu") : undefined} />
				<span className="phone-spacer" />
				{inTrash ? null : <GlassButton label={t("mobile.add")} onClick={(event) => openMenu("add", event.currentTarget)}><Plus size={22} strokeWidth={1.6} /></GlassButton>}
				{selectButton}
			</>
		);
		body = (
			<>
				{selecting ? null : <SearchButton onClick={openSearch} />}
				{inTrash && entries.length > 0 ? (
					<div className="phone-chips"><button type="button" className="phone-chip" onClick={() => setOverlay({ type: "alert", kind: "emptyTrash" })}><Trash2 size={15} strokeWidth={1.6} />{t("contextMenu.emptyTrash")}</button></div>
				) : null}
				{folder === null || folder.loading ? (
					<div className="phone-empty">{t("mobile.loading")}</div>
				) : folder.error !== null ? (
					<div className="phone-empty">{t("mobile.loadFailed", { message: errorReason(folder.error) })}</div>
				) : entries.length === 0 ? (
					<div className="phone-empty"><b>{inTrash ? t("mobile.emptyTrash") : t("mobile.emptyFolder")}</b>{inTrash ? null : <span>{t("mobile.emptyFolderHint")}</span>}</div>
				) : (
					<>
						<div className="phone-list-head">
							<span>{totalSize > 0 ? t("mobile.itemCountSize", { count: entries.length, size: formatSize(totalSize) }) : t("mobile.itemCount", { count: entries.length })}</span>
							<button type="button" aria-label={t("mobile.view.options")} onClick={(event) => openMenu("view", event.currentTarget)} data-testid="phone-view-menu">{t(`mobile.sort.${sort.key}`)}<ArrowDownUp size={14} strokeWidth={1.6} aria-hidden="true" /></button>
						</div>
						<EntryList entries={entries} ctx={ctx} actions={rowActions} grid={grid} />
					</>
				)}
			</>
		);
	} else if (route.kind === "recents") {
		const groupsByDay = groupRecents(recents ?? [], Date.now());
		nav = selecting ? selectNav() : (
			<>
				{backButton}
				<NavTitle title={t("mobile.tabs.recents")} />
				<span className="phone-spacer" />
				{viewButton}
				{selectButton}
			</>
		);
		body = recents === null ? <div className="phone-empty">{t("mobile.loading")}</div> : <RecentsBody groups={groupsByDay} ctx={ctx} actions={rowActions} grid={grid} bucketLabel={(group) => t(`mobile.recents.buckets.${group.bucket}`)} />;
	} else if (route.kind === "chat") {
		hosted = "ai";
		const title = chatTitle ?? t("mobile.tabs.ai");
		nav = (
			<>
				{historyButton}
				<NavTitle title={title} />
				<span className="phone-spacer" />
				{evidence.length === 0 ? null : <GlassButton label={t("inspector.evidence")} onClick={() => setOverlay({ type: "evidence" })}><BookOpen size={22} strokeWidth={1.6} /></GlassButton>}
				<GlassButton label={t("mobile.ai.newChat")} onClick={() => aiRef.current?.newChat()}><SquarePen size={22} strokeWidth={1.6} /></GlassButton>
			</>
		);
	} else if (route.kind === "rules") {
		// A phone only turns automations on and off; making and changing one is the desktop's job.
		nav = <NavTitle title={t("mobile.tabs.ai")} />;
		body = (
			<RulesBody
				state={automationsView.state}
				daemonBusy={automationsView.daemonBusy}
				machine={machine}
				onSetDaemon={automations.props.onSetDaemon}
				onToggleRule={automations.props.onToggleRule}
			/>
		);
	} else if (route.kind === "settings") {
		nav = <NavTitle title={t("mobile.settingsHub.title")} />;
		const snapshot = account?.account ?? null;
		// Two groups, as a phone's own settings read: who is signed in and what they pay for, then what can be changed.
		const hubRow = (id: (typeof MOBILE_SETTINGS_PAGES)[number], icon: ReactNode, title: string, value?: string): ReactElement => (
			<Cell key={id} icon={icon} title={title} value={value} onClick={() => go({ kind: "settingsPage", category: id })} testId="phone-settings-page" />
		);
		const labelOf = (id: string): string => {
			const page = PAGES.find((meta) => meta.id === id);
			return page === undefined ? id : t(page.labelKey);
		};
		body = (
			<>
				<Section>
					{hubRow("account", <User size={22} strokeWidth={1.6} />, labelOf("account"), snapshot?.email ?? t("mobile.settingsHub.signedOut"))}
					{hubRow("plan", <CreditCard size={22} strokeWidth={1.6} />, t("mobile.settingsHub.plan"), snapshot?.plan)}
				</Section>
				<Section>
					{hubRow("general", <Sun size={22} strokeWidth={1.6} />, labelOf("general"))}
					{hubRow("ai", <Sparkles size={22} strokeWidth={1.6} />, t("mobile.settingsHub.ai"))}
					{hubRow("indexing", <Database size={22} strokeWidth={1.6} />, labelOf("indexing"))}
					{hubRow("sidebar", <FolderOpen size={22} strokeWidth={1.6} />, t("mobile.tabs.browse"))}
				</Section>
			</>
		);
	} else if (route.kind === "settingsPage" && normalizeCategory(route.category as SettingsCategory) === "sidebar") {
		// The desktop page arranges the sidebar; a phone only chooses what 둘러보기 leaves out.
		nav = (
			<>
				{backButton}
				<NavTitle title={t("mobile.tabs.browse")} />
			</>
		);
		body = <BrowseSettingsBody groups={desktopGroups} hidden={mobileBrowse} groupLabel={(label) => placeGroupLabel(t, label)} itemLabel={(item) => placeItemLabel(t, item)} machine={machine} onChange={setMobileBrowse} />;
	} else if (route.kind === "settingsPage") {
		const category = normalizeCategory(route.category as SettingsCategory);
		const page = PAGES.find((meta) => meta.id === category);
		// The pages the phone lists are its own rows; a page only a link names (a datasource, 원격 접속) is the desktop's.
		if (isPhoneSettingsPage(category)) {
			body = (
				<PhoneSettingsPage
					key={category}
					page={category}
					account={account}
					machine={machine}
					onError={showError}
					onSignOut={() => void window.autorag.account?.signOut().then(setAccount, (error: unknown) => showError(error instanceof Error ? error.message : String(error)))}
				/>
			);
		} else {
			hosted = "settings";
		}
		nav = (
			<>
				{backButton}
				<NavTitle title={page === undefined ? route.category.replace(/^source:/u, "") : page.id === "ai" ? t("mobile.settingsHub.ai") : page.id === "plan" ? t("mobile.settingsHub.plan") : t(page.labelKey)} />
			</>
		);
	}
	/** The segment sits under the bar on the AI 에이전트 tab's two roots, chat and rules. */
	const segmented = !searchOpen && (route.kind === "chat" || route.kind === "rules");

	/* -------------------------------------------------------------- Menus -- */

	const menuBody = (menu: Extract<Overlay, { type: "menu" }>): ReactNode => {
		const close = (): void => setOverlay(null);
		const entries = menu.entries;
		const first = entries[0];
		const toggleOpen = (part: "tools" | "tags"): void => setOverlay({ ...menu, open: menu.open === part ? undefined : part });
		switch (menu.kind) {
			case "item": {
				if (first === undefined) return null;
				const model = itemMenu({
					entries,
					inTrash,
					outsideFolder: route.kind === "recents" || searchOpen,
					allIndexed: entries.every((entry) => files.indexStatus.get(entry.path)?.kind === "included"),
					magicActions,
					archive: capabilities.archive,
					tags: files.tagCatalog.supported,
				});
				const many = entries.length > 1;
				const shared = sharedTags(entries.map((entry) => entry.finder));
				const paths = entries.map((entry) => entry.path);
				return model.items.map((id): ReactNode => {
					switch (id) {
						case "restore":
							return <MenuItem key={id} icon={<RotateCcw size={20} strokeWidth={1.6} />} label={many ? t("contextMenu.putBackCount", { count: entries.length }) : t("contextMenu.putBack")} onClick={() => trash(entries)} />;
						case "download":
							return <MenuItem key={id} icon={<Download size={20} strokeWidth={1.6} />} label={t("mobile.menu.download")} onClick={() => { close(); download(paths); showToast(many ? t("mobile.toast.downloadingMany", { count: entries.length }) : t("mobile.toast.downloading", { name: first.name })); }} />;
						case "rename":
							return <MenuItem key={id} icon={<Pencil size={20} strokeWidth={1.6} />} label={t("contextMenu.rename")} onClick={() => setOverlay({ type: "alert", kind: "rename", entry: first })} />;
						case "copy":
							return <MenuItem key={id} icon={<Copy size={20} strokeWidth={1.6} />} label={t("mobile.menu.copy")} onClick={() => setOverlay({ type: "picker", verb: "copy", entries })} />;
						case "move":
							return <MenuItem key={id} icon={<FolderInput size={20} strokeWidth={1.6} />} label={t("mobile.menu.move")} onClick={() => setOverlay({ type: "picker", verb: "move", entries })} />;
						case "compress":
							return <MenuItem key={id} icon={<FileArchive size={20} strokeWidth={1.6} />} label={many ? t("contextMenu.compressCount", { count: entries.length }) : t("contextMenu.compress")} onClick={() => archive("compress", entries)} />;
						case "reveal":
							return <MenuItem key={id} icon={<FolderOpen size={20} strokeWidth={1.6} />} label={t("mobile.menu.reveal")} onClick={() => revealIn(dirname(first.path), first.path)} />;
						case "magic":
							// Each automation that fits the file is a row under its own name, its mark in the accent; its result opens over the list.
							return (
								<div key={id} style={{ display: "contents" }}>
									{model.magic.map((action) => (
										<MenuItem key={action.id} tone="accent" icon={<Zap size={20} strokeWidth={1.6} />} label={action.label} testId="phone-menu-magic" onClick={() => {
											close();
											startMagicActionRun(action, paths);
										}} />
									))}
								</div>
							);
						case "tools": {
							const tools = toolItems(entries, capabilities.archive);
							return (
								<div key={id} style={{ display: "contents" }}>
									<MenuItem icon={<Wrench size={20} strokeWidth={1.6} />} label={t("mobile.menu.tools")} hint={t("mobile.menu.toolsHint")} submenu open={menu.open === "tools"} onClick={() => toggleOpen("tools")} />
									{menu.open === "tools" ? tools.map((tool) => {
										if (tool === "extract") return <MenuItem key={tool} sub icon={<PackageOpen size={18} strokeWidth={1.6} />} label={t("contextMenu.extract")} onClick={() => archive("extract", entries)} />;
										if (tool === "index") return <MenuItem key={tool} sub icon={<Sparkles size={18} strokeWidth={1.6} />} label={model.indexIncludes ? t("contextMenu.includeInIndex") : t("contextMenu.excludeFromIndex")} onClick={() => setIndexed(entries, model.indexIncludes)} />;
										if (tool === "copyPath") return <MenuItem key={tool} sub icon={<Link2 size={18} strokeWidth={1.6} />} label={t("contextMenu.copyPath")} onClick={() => { close(); run(source.copyPaths(paths), () => showToast(t("toasts.copiedPath"))); }} />;
										return <MenuItem key={tool} sub icon={<Files size={18} strokeWidth={1.6} />} label={t("contextMenu.duplicate")} onClick={() => { close(); run(source.duplicate(paths), (result) => afterBatch("duplicate", result, true)); }} />;
									}) : null}
								</div>
							);
						}
						case "tags":
							return (
								<div key={id} className="phone-menu-tags" role="group" aria-label={t("contextMenu.tags")}>
									{sidebarTags(files.tagCatalog).slice(0, 7).map((tag) => {
										const on = shared.has(tagKey(tag.name));
										return (
											<button key={tag.name} type="button" aria-pressed={on} aria-label={tag.name} style={{ background: tagCss(tag.color), ["--phone-tag" as string]: tagCss(tag.color) }} onClick={() => toggleTag(entries, tag.name)}>
												{on ? <Tag size={12} strokeWidth={3} /> : null}
											</button>
										);
									})}
								</div>
							);
						case "info":
							return <MenuItem key={id} icon={<Info size={20} strokeWidth={1.6} />} label={t("mobile.menu.info")} onClick={() => openInfo(first)} />;
						case "trash":
							return (
								<div key={id} style={{ display: "contents" }}>
									<MenuSeparator />
									<MenuItem icon={<Trash2 size={20} strokeWidth={1.6} />} tone="danger" label={t("mobile.select.trash")} onClick={() => trash(entries)} />
								</div>
							);
						default:
							return null;
					}
				});
			}
			case "view": {
				return (
					<>
						<MenuItem icon={<LayoutGrid size={20} strokeWidth={1.6} />} label={t("mobile.view.grid")} selected={grid} onClick={() => { close(); setGrid(true); }} />
						<MenuItem icon={<List size={20} strokeWidth={1.6} />} label={t("mobile.view.list")} selected={!grid} onClick={() => { close(); setGrid(false); }} />
						{route.kind === "folder" ? (
							<>
								<MenuSeparator />
								<MenuLabel>{t("mobile.sort.title")}</MenuLabel>
								{MOBILE_SORT_KEYS.map((key) => (
									<MenuItem key={key} checked={sort.key === key} selected={sort.key === key} label={t(`mobile.sort.${key}`)} trailing={sort.key === key ? t(sort.ascending ? "mobile.sort.ascending" : "mobile.sort.descending") : undefined} onClick={() => setSort((current) => nextSort(current, key))} />
								))}
							</>
						) : null}
					</>
				);
			}
			case "add": {
				if (route.kind !== "folder") return null;
				const dir = route.path;
				return (
					<>
						<MenuItem icon={<FolderPlus size={20} strokeWidth={1.6} />} label={t("mobile.create.newFolder")} onClick={() => setOverlay({ type: "alert", kind: "newFolder" })} />
						<MenuItem icon={<Upload size={20} strokeWidth={1.6} />} label={t("mobile.create.upload")} hint={t("mobile.create.uploadHint")} onClick={() => { close(); upload(dir); }} />
					</>
				);
			}
			case "path": {
				if (route.kind !== "folder") return null;
				return (
					<>
						{[...ancestorPaths(route.path)].reverse().map((path) => (
							<MenuItem key={path} icon={<FolderOpen size={20} strokeWidth={1.6} />} label={folderTitle(path)} onClick={() => revealIn(path)} />
						))}
					</>
				);
			}
		}
	};

	/* ----------------------------------------------------------- Overlay -- */

	const overlayNode = ((): ReactNode => {
		if (overlay === null) return null;
		const close = (): void => setOverlay(null);
		const infoSheet = (entry: FinderEntry, onClose: () => void): ReactElement => (
			<InfoSheet
				entry={entry}
				details={details}
				status={files.indexStatus.get(entry.path)}
				family={familyViewFor(entry.path, files.families)}
				rules={entry.kind === "folder" ? rulesWatching(automationsView.state.rules, entry.path) : []}
				tagColors={tagColors}
				previewUrl={previewUrlFor(entry)}
				onClose={onClose}
				onToggleIndex={(included) => run(files.setIndexed([entry], included), () => showToast(indexToast(entry.name, included)))}
				onOpenMember={(path) => revealIn(dirname(path), path)}
				onOpenRule={() => switchTab("automations")}
			/>
		);
		switch (overlay.type) {
			case "menu":
				return <MenuLayer anchor={overlay.anchor} label={t("mobile.more")} onDismiss={close}>{menuBody(overlay)}</MenuLayer>;
			case "info":
				return infoSheet(overlay.entry, close);
			case "picker": {
				const start = route.kind === "folder" ? route.path : (overlay.entries[0] === undefined ? null : dirname(overlay.entries[0].path));
				return <FolderPicker source={source} roots={pickerRoots} start={start} verb={overlay.verb} count={overlay.entries.length} onClose={close} onPick={(folder) => moveOrCopy(overlay.verb, overlay.entries, folder)} onError={showError} />;
			}
			case "ql": {
				// 정보 rises over the preview and leaves it where it was; closing the sheet is back on the file.
				const shown = overlay.list[overlay.index];
				const closeInfo = (): void => setOverlay({ ...overlay, info: false });
				return (
					<>
					<QuickLook
						entries={overlay.list}
						index={overlay.index}
						previewUrl={previewUrlFor}
						onIndex={(index) => setOverlay({ ...overlay, index })}
						onClose={close}
						onInfo={(entry) => {
							setDetails(null);
							setOverlay({ ...overlay, info: true });
							window.autorag.fs.details(entry.path).then(setDetails, () => undefined);
						}}
						onDownload={(entry) => { download([entry.path]); showToast(t("mobile.toast.downloading", { name: entry.name })); }}
						onAsk={(entry) => openAiSheet(attachmentsOf([entry]))}
						onTrash={(entry) => trash([entry])}
						anchor={overlay.anchor}
					/>
					{overlay.info === true && shown !== undefined ? <div className="phone-over-ql">{infoSheet(shown, closeInfo)}</div> : null}
					</>
				);
			}
			case "alert":
				if (overlay.kind === "rename" && overlay.entry !== undefined) {
					const entry = overlay.entry;
					return (
						<Alert title={t("mobile.rename.title")} input={entry.name} selectStem={entry.kind === "file"} okLabel={t("mobile.rename.ok")} cancelLabel={t("common.cancel")} onCancel={close} onOk={(name) => {
							const next = name.trim();
							close();
							if (next.length === 0 || next === entry.name) return;
							run(source.rename(entry.path, next), () => {
								files.refresh();
								showToast(t("mobile.toast.renamed", { name: next }), { label: t("mobile.toast.undo"), run: () => void source.undo().then(() => files.refresh()) });
							});
						}} />
					);
				}
				if (overlay.kind === "newFolder" && route.kind === "folder") {
					const dir = route.path;
					return (
						<Alert title={t("mobile.newFolder.title")} input={t("mobile.newFolder.placeholder")} okLabel={t("mobile.newFolder.ok")} cancelLabel={t("common.cancel")} onCancel={close} onOk={(name) => {
							close();
							run(source.createFolder(dir), async (made) => {
								const wanted = name.trim();
								if (wanted.length > 0 && wanted !== made.name) await source.rename(made.path, wanted).catch((cause: unknown) => showError(messageOf(cause)));
								files.refresh();
								showToast(t("mobile.toast.created", { name: wanted.length > 0 ? wanted : made.name }));
							});
						}} />
					);
				}
				if (overlay.kind === "emptyTrash") {
					return (
						<Alert title={t("mobile.confirm.emptyTrash")} text={t("mobile.confirm.emptyTrashBody")} okLabel={t("mobile.confirm.emptyTrashOk")} cancelLabel={t("common.cancel")} danger onCancel={close} onOk={() => {
							close();
							run(source.emptyTrash(), () => files.refresh());
						}} />
					);
				}
				return null;
			case "evidence":
				return (
					<EvidenceSheet
						evidence={evidence}
						selected={evidenceNumber}
						onSelect={setSelectedEvidence}
						onReveal={revealEvidence}
						onShowInFolder={(path) => revealIn(dirname(path), path)}
						imageActions={imageActions}
						onClose={close}
					/>
				);
			case "activity":
				return <ActivitySheet entries={phoneActivities} onClose={close} />;
		}
	})();

	/* ------------------------------------------------------------ Bottom -- */

	const pendingApprovals = openRequests.size;
	const accessoryOf = (list: typeof phoneActivities): ReactElement | null => {
		const primaryActivity = list[0];
		return primaryActivity === undefined || searchOpen || selecting ? null : (
		<button type="button" className="phone-accessory" onClick={() => setOverlay({ type: "activity" })} aria-label={t("mobile.activity.open")} data-testid="phone-accessory">
			<ProgressRing percent={primaryActivity.tone === "queued" ? 0 : primaryActivity.percent} tone={primaryActivity.tone === "error" ? "error" : undefined}>
				<Sparkles size={13} strokeWidth={1.6} />
			</ProgressRing>
			<span className="phone-acc-main">
				<b>{primaryActivity.headline}</b>
				<small>{primaryActivity.title}</small>
			</span>
			{list.length > 1 ? <span className="phone-acc-count">+{list.length - 1}</span> : null}
		</button>
		);
	};
	const tabIcon = (id: MobileTab): ReactElement => {
		if (id === "browse") return <FolderOpen size={24} strokeWidth={1.8} />;
		if (id === "settings") return <SettingsIcon size={24} strokeWidth={1.8} />;
		return <Sparkles size={24} strokeWidth={1.8} />;
	};
	const selection = selectedEntries();
	// What the bar over the tab bar asks about: the picked rows while selecting, else the folder on screen.
	const askTarget = ((): { readonly label: string; readonly attachments: readonly ChatAttachment[] } | null => {
		if (searchOpen || tab !== "browse" || inTrash) return null;
		if (selecting) return selection.length === 0 ? null : { label: t("mobile.askBar.selection", { count: selection.length }), attachments: attachmentsOf(selection) };
		if (route.kind !== "folder") return null;
		return { label: t("mobile.askBar.folder"), attachments: [{ kind: "folder", id: route.path, name: folderTitle(route.path) }] };
	})();
	// Where the ask bar shows, a run the person sent to the background is the bar's own mark instead of a row over
	// it: a ring while it runs, then a check or a failure mark that stays until its result has been opened.
	const barRun = askTarget === null ? undefined : phoneActivities.find(isUserRun);
	const askBar = askTarget === null ? null : barRun === undefined ? (
		<button type="button" className="phone-askbar" onClick={() => openAiSheet(askTarget.attachments)} data-testid="phone-askbar">
			<Sparkles size={20} strokeWidth={1.6} aria-hidden="true" />
			<span>{askTarget.label}</span>
		</button>
	) : (
		<div className="phone-askbar has-mark">
			<button type="button" className="phone-askbar-mark" aria-label={barRun.ariaLabel} title={barRun.title} data-tone={barRun.tone} data-testid="phone-askbar-mark" onClick={() => {
				setMagicSheet(true);
				barRun.onSelect?.();
			}}>
				{barRun.tone === "ok" ? (
					<span className="phone-run-mark"><Check size={18} strokeWidth={2.8} aria-hidden="true" /></span>
				) : barRun.tone === "error" ? (
					<span className="phone-run-mark is-error" aria-hidden="true"><b>!</b></span>
				) : (
					<ProgressRing percent={barRun.tone === "queued" ? 0 : barRun.percent}><Sparkles size={13} strokeWidth={1.6} /></ProgressRing>
				)}
			</button>
			<button type="button" className="phone-askbar-main" onClick={() => openAiSheet(askTarget.attachments)} data-testid="phone-askbar">{askTarget.label}</button>
		</div>
	);
	const accessory = accessoryOf(askTarget === null ? phoneActivities : phoneActivities.filter((entry) => !isUserRun(entry)));
	const selectionButton = (action: ReturnType<typeof selectionActions>[number]): ReactElement => {
		const off = selection.length === 0;
		const paths = selection.map((entry) => entry.path);
		switch (action) {
			case "restore":
				return <button key={action} type="button" disabled={off} onClick={() => trash(selection)}><RotateCcw size={22} strokeWidth={1.6} />{t("mobile.select.restore")}</button>;
			case "download":
				return <button key={action} type="button" disabled={off} onClick={() => { download(paths); showToast(selection.length === 1 ? t("mobile.toast.downloading", { name: selection[0]?.name ?? "" }) : t("mobile.toast.downloadingMany", { count: selection.length })); leaveSelection(); }}><Download size={22} strokeWidth={1.6} />{t("mobile.menu.download")}</button>;
			case "copy":
				return <button key={action} type="button" disabled={off} onClick={() => setOverlay({ type: "picker", verb: "copy", entries: selection })}><Copy size={22} strokeWidth={1.6} />{t("mobile.select.copy")}</button>;
			case "move":
				return <button key={action} type="button" disabled={off} onClick={() => setOverlay({ type: "picker", verb: "move", entries: selection })}><FolderInput size={22} strokeWidth={1.6} />{t("mobile.select.move")}</button>;
			case "compress":
				return <button key={action} type="button" disabled={off} onClick={() => archive("compress", selection)}><FileArchive size={22} strokeWidth={1.6} />{t("contextMenu.compress")}</button>;
			case "trash":
				return <button key={action} type="button" className="is-danger" disabled={off} onClick={() => trash(selection)}><Trash2 size={22} strokeWidth={1.6} />{t("mobile.select.trash")}</button>;
		}
	};
	const bottom = (
		<div className="phone-bottom">
			{toast === null ? null : (
				<div className={cn("phone-toast", toast.action === undefined && "is-plain")} role="status">
					<span>{toast.message}</span>
					{toast.action === undefined ? null : <button type="button" onClick={() => { toast.action?.run(); setToast(null); }}>{toast.action.label}</button>}
				</div>
			)}
			{selecting ? (
				<>
					{askBar}
					<div className="phone-selbar" role="toolbar" aria-label={t("mobile.select.title")}>
						{selectionActions(inTrash, capabilities.archive).map(selectionButton)}
					</div>
				</>
			) : (
				<>
					{accessory}
					{askBar}
					{searchOpen ? null : (
						<div className="phone-tabbar" role="tablist" aria-label={t("mobile.tabs.aria")}>
							{MOBILE_BAR_TABS.map((id) => (
								<button key={id} type="button" role="tab" className="phone-tab" aria-selected={barTabOf(tab) === id} onClick={() => switchTab(id)} data-testid={`phone-tab-${id}`}>
									{tabIcon(id)}
									<span>{t(`mobile.tabs.${id}`)}</span>
									{id === "ai" && tab !== "ai" && pendingApprovals > 0 ? <i className="phone-tab-badge">{pendingApprovals}</i> : null}
								</button>
							))}
						</div>
					)}
				</>
			)}
		</div>
	);

	return (
		<div ref={frameRef} className={cn("phone-app", scrolled && "is-scrolled", segmented && "has-segment", selecting && "is-selecting", searchOpen && "is-search", askTarget !== null && "has-askbar", aiSheet !== null && "has-ai-sheet")} data-testid="mobile-app">
			{hosted === null || searchOpen ? (
				<div
					ref={pageRef}
					key={`${tab}:${stack.length}:${searchOpen ? "s" : ""}`}
					className={cn("phone-page", motion === "push" && "is-push", motion === "pop" && "is-pop")}
					onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 4)}
				>
					{body}
				</div>
			) : null}
			{aiSheet === null ? null : <button type="button" className="phone-scrim is-ai" aria-label={t("common.close")} onClick={closeAiSheet} data-testid="phone-ai-scrim" />}
			<div
				className={cn("phone-hosted is-ai", aiSheet !== null && "is-sheet", aiSheet !== null && aiSheetFull && "is-full", aiSheet === null && (hosted !== "ai" || searchOpen) && "hidden")}
				role={aiSheet === null ? undefined : "dialog"}
				aria-modal={aiSheet === null ? undefined : true}
				aria-label={aiSheet === null ? undefined : t("mobile.tabs.ai")}
				aria-hidden={aiSheet === null && hosted !== "ai" ? true : undefined}
				data-testid={aiSheet === null ? undefined : "phone-ai-sheet"}
			>
				{aiSheet === null ? null : (
					<AiSheetHead
						title={chatTitle ?? t("mobile.ai.newChat")}
						historyLabel={t("mobile.ai.history")}
						historyOpen={aiSheetHistory}
						onHistory={() => aiRef.current?.toggleHistory()}
						newChatLabel={t("mobile.ai.newChat")}
						onNewChat={() => {
							// A new chat empties the composer; the sheet is still about what it was opened on.
							aiRef.current?.newChat();
							aiRef.current?.attach(aiSheetAttachments.current, { focus: false });
						}}
						full={aiSheetFull}
						expandLabel={t("mobile.askBar.expand")}
						collapseLabel={t("mobile.askBar.collapse")}
						onExpand={() => setAiSheetFull(true)}
						onCollapse={() => setAiSheetFull(false)}
						onClose={closeAiSheet}
						source={aiSheetSource ? { title: t("inspector.evidence"), backLabel: t("mobile.back"), onBack: () => setAiSheetSource(false) } : null}
					/>
				)}
				{aiSheet !== null && aiSheetSource ? (
					<div className="phone-ai-sheet-source" data-testid="phone-ai-sheet-source">
						<EvidenceBody evidence={evidence} selected={evidenceNumber} onSelect={setSelectedEvidence} onReveal={revealEvidence} imageActions={imageActions} />
					</div>
				) : null}
				<AiSearchPanel
					ref={aiRef}
					active={tab === "ai" || aiSheet !== null}
					phoneSheet={aiSheet === null || aiSheetTarget === null ? undefined : {
						placeholder: aiSheetTarget.kind === "folder" ? t("mobile.askBar.folder") : aiSheetTarget.kind === "file" ? t("mobile.askBar.file") : t("mobile.askBar.selection", { count: aiSheetTarget.count }),
						suggestions: aiSheetTarget.kind === "folder" ? [t("mobile.askSheet.folderSummary"), t("mobile.askSheet.folderLatest")] : aiSheetTarget.kind === "file" ? [t("mobile.askSheet.fileSummary"), t("mobile.askSheet.fileKeyPoints")] : [t("mobile.askSheet.selectionCommon"), t("mobile.askSheet.selectionDiff")],
					}}
					visible={tab === "ai" || aiSheet !== null}
					selectedEvidence={evidence.length === 0 ? null : evidenceNumber}
					onSelectEvidence={setSelectedEvidence}
					onCitation={(number) => {
						setSelectedEvidence(number);
						// From the chat sheet the source is a screen inside the sheet; on the AI 에이전트 tab it rises as its own sheet.
						if (aiSheetIds.current !== null) setAiSheetSource(true);
						else setOverlay({ type: "evidence" });
					}}
					phone
					onTitle={setChatTitle}
					onHistoryOpen={setAiSheetHistory}
					onPublish={(next) => setEvidence(next)}
					imageActions={imageActions}
					language={appSettings.language}
					onOpenSettings={(page) => openSettingsPage(page)}
					onOpenSource={(alias) => openSettingsPage(`source:${alias}`)}
				/>
			</div>
			{hosted === "settings" && route.kind === "settingsPage" ? (
				<HostedSettings category={route.category as SettingsCategory} onNavigate={(category) => go({ kind: "settingsPage", category })} />
			) : null}
			{searchOpen ? (
				<SearchHead value={query} onChange={setQuery} onClose={closeSearch} inputRef={searchInput} />
			) : (
				<nav className="phone-navbar" aria-label={t("mobile.tabs.aria")}>{nav}</nav>
			)}
			{segmented ? agentSegment : null}
			{bottom}
			{overlayNode}
			<ErrorFixDialog onOpenSettings={(page) => openSettingsPage(page)} onOpenSource={(alias) => openSettingsPage(`source:${alias}`)} />
			<MagicResult sheet={magicSheet} />
		</div>
	);
}

/**
 * The chat sheet's head: the handle, the chat's title (a tap drops the chat history under it), a new chat, and the
 * button that grows the sheet to full screen or brings it back to half. A tap or an upward pull on the handle grows it; a downward pull takes it one step smaller
 * (full to half, half to closed). There is no ✕: the dimmed screen behind the half sheet closes it. While a source is
 * open the left side is the way back to the chat and the handle is gone at full size, where nothing is left to pull.
 */
function AiSheetHead({ title, historyLabel, historyOpen, onHistory, newChatLabel, onNewChat, full, expandLabel, collapseLabel, onExpand, onCollapse, onClose, source }: {
	readonly source: { readonly title: string; readonly backLabel: string; readonly onBack: () => void } | null;
	readonly title: string;
	readonly historyLabel: string;
	readonly historyOpen: boolean;
	readonly onHistory: () => void;
	readonly newChatLabel: string;
	readonly onNewChat: () => void;
	readonly full: boolean;
	readonly expandLabel: string;
	readonly collapseLabel: string;
	readonly onExpand: () => void;
	readonly onCollapse: () => void;
	readonly onClose: () => void;
}): ReactElement {
	const start = useRef<number | null>(null);
	return (
		<div
			className={cn("phone-ai-sheet-head", full && "is-full")}
			onPointerDown={(event) => {
				if ((event.target as HTMLElement).closest("button") !== null) return;
				start.current = event.clientY;
				event.currentTarget.setPointerCapture(event.pointerId);
			}}
			onPointerUp={(event) => {
				if (start.current === null) return;
				const dy = event.clientY - start.current;
				start.current = null;
				// A pull down takes the sheet one step smaller (full to half, half to closed); a tap or a pull up grows it.
				if (dy > 60) (full ? onCollapse : onClose)();
				else if (dy < 12 && !full) onExpand();
			}}
			onPointerCancel={() => { start.current = null; }}
		>
			{full ? null : <span className="phone-grabber" aria-hidden="true" />}
			{source !== null ? (
				<>
					<button type="button" className="phone-gbtn is-back" aria-label={source.backLabel} onClick={source.onBack} data-testid="phone-ai-sheet-back"><ChevronLeft size={22} strokeWidth={1.6} /></button>
					<b className="phone-ai-sheet-title">{source.title}</b>
				</>
			) : (
				<>
					<button type="button" className="phone-ai-sheet-chat" aria-haspopup="menu" aria-expanded={historyOpen} aria-label={`${title}, ${historyLabel}`} onClick={onHistory} data-testid="phone-ai-sheet-chat">
						<span>{title}</span>
						<ChevronDown size={16} strokeWidth={2} aria-hidden="true" />
					</button>
					<button type="button" className="phone-gbtn" aria-label={newChatLabel} title={newChatLabel} onClick={onNewChat} data-testid="phone-ai-sheet-new"><SquarePen size={20} strokeWidth={1.6} /></button>
				</>
			)}
			<button type="button" className="phone-gbtn" aria-label={full ? collapseLabel : expandLabel} title={full ? collapseLabel : expandLabel} onClick={full ? onCollapse : onExpand} data-testid="phone-ai-expand">{full ? <Minimize2 size={20} strokeWidth={1.6} /> : <Maximize2 size={20} strokeWidth={1.6} />}</button>
		</div>
	);
}

/** One desktop settings page in the phone frame, with its own data owner (desktop pages reconcile through it). */
function HostedSettings({ category, onNavigate }: { readonly category: SettingsCategory; readonly onNavigate: (category: SettingsCategory) => void }): ReactElement {
	const data = useSettingsData();
	return (
		<div className="phone-hosted is-settings">
			<div className="settings-view settings-panel">
				<main className="settings-content">
					<div className="settings-content-wrap">
						{data.error !== null ? <div className="settings-error" role="alert">{data.error}</div> : null}
						<PhoneSettingsContext.Provider value={true}>
							<SettingsPageContent data={data} category={category} onNavigate={onNavigate} />
						</PhoneSettingsContext.Provider>
					</div>
				</main>
			</div>
		</div>
	);
}
