/**
 * Settings — prototype-aligned shell (`docs/prototypes/settings`).
 *
 * Two panes: a searchable sidebar whose groups mirror the prototype
 * (계정 / 기본 / AI / 검색 / 연결된 앱, the last listing every configured
 * datasource) and a content pane that renders one page. The shell owns the
 * loaded app settings, config snapshot and datasource snapshot and hands each
 * page the writers it needs, so a write from one page reconciles the others.
 */

import { errorReason } from "../../../shared/error-reason";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { LocaleKey } from "../../../shared/i18n/core";
import { ChartNoAxesColumn, Copy, FileText, Globe, Keyboard, ListOrdered, MonitorSmartphone, MousePointerClick, PanelLeft, Plug, RefreshCw, Server, Settings, ShieldCheck, Sparkles, User, type LucideIcon } from "lucide-react";
import type { AppSettings, AutoRagConfigSnapshot, DataSourcesSnapshot } from "../../../shared/settings-contract";
import { isAppCustomizerSurface, type AppCustomizerSurface } from "../../../shared/app-customizer-contract";
import { canonicalDatasourceTemplate } from "../../../shared/datasource-template";
import { isJsonObject } from "../../../shared/settings-contract";
import { AccountPage, PlanPage } from "./settings/AccountPlanPages";
import { AiPage } from "./settings/AiPage";
import { LtrPage } from "./settings/LtrPage";
import { PrivacyPage } from "./settings/PrivacyPage";
import { AppsPage, IndexingPage, SourceDetailPage } from "./settings/AppsPages";
import { ConnectAppPage } from "./settings/ConnectAppPage";
import { DuplicatesPage, WebPage } from "./settings/ConfigPages";
import { GeneralPage } from "./settings/GeneralPage";
import { AppCustomizerPanel } from "./settings/AppCustomizerPanel";
import { SettingsAssistantContext, type SettingsAssistantDock } from "./settings/SettingsAssistantDock";
import { McpPage } from "./settings/McpPage";
import { SidebarPage } from "./settings/SidebarPage";
import { RemoteAccessPage } from "./settings/RemoteAccessPage";
import { ContextMenuPage } from "./settings/ContextMenuPage";
import { ShortcutsPage } from "./settings/ShortcutsPage";
import { sourceTitle } from "./settings/datasourceTemplates";
import { SourceIcon } from "./settings/SourceIcon";
import { settings } from "../settings-runtime";
import { attachSettingsNavigation } from "../state/settings-navigation";
import { cn } from "../lib/cn";
import { useFormattedShortcut, useShortcutTitle } from "../hooks/useShortcutSettings";
import { useLingering } from "../hooks/useLingering";
import { DEFAULT_SIDEBAR_MS } from "../state/window-layout";
import { hostPlatform } from "../lib/shortcuts";
import { ChevronLeftIcon, InspectorToggleIcon, PanelLeftIcon, SearchIcon } from "./icons";
import { iconButtonClass } from "./primitives/icon-button";
import { Keycap } from "./primitives/Keycap";

const autorag = { settings };

export type StaticSettingsCategory = "account" | "plan" | "general" | "sidebar" | "contextMenu" | "shortcuts" | "remote" | "privacy" | "about" | "ai" | "web" | "ltr" | "mcp" | "indexing" | "reading" | "duplicates" | "apps";
/** Legacy ids stay accepted so an old deep link still lands on a page. 검색 범위 (`scope`) is part of 인덱싱 now. */
type LegacyCategory = "llm" | "embedding" | "reranker" | "sources" | "deep" | "light" | "scope";
/** `source:<alias>` is one connection's page; `connect:<template>` is an app's page before it is connected. */
export type SettingsCategory = StaticSettingsCategory | LegacyCategory | `source:${string}` | `connect:${string}`;

type NavLabelKey =
	| "settingsCore.nav.account"
	| "settingsCore.nav.plan"
	| "settingsCore.nav.general"
	| "settingsCore.nav.sidebar"
	| "settingsCore.nav.contextMenu"
	| "settingsCore.nav.shortcuts"
	| "settingsCore.nav.remote"
	| "settingsCore.nav.privacy"
	| "settingsCore.nav.ai"
	| "settingsCore.nav.web"
	| "settingsCore.nav.indexing"
	| "settingsCore.nav.reading"
	| "settingsCore.nav.duplicates"
	| "settingsCore.nav.ltr"
	| "settingsCore.nav.mcp"
	| "settingsCore.nav.apps";

type NavGroupKey =
	| "settingsCore.nav.group.account"
	| "settingsCore.nav.group.basic"
	| "settingsCore.nav.group.ai"
	| "settingsCore.nav.group.search"
	| "settingsCore.nav.group.apps";

export interface PageMeta {
	readonly id: StaticSettingsCategory;
	readonly labelKey: NavLabelKey;
	readonly icon: LucideIcon;
	readonly groupKey: NavGroupKey;
	/** Search-only synonyms, translated like the label. */
	readonly keywordsKey: LocaleKey;
}

/** Group identity comparison uses this literal key, never translated text. */
export const GROUP_APPS: NavGroupKey = "settingsCore.nav.group.apps";

export const PAGES = [
	{ id: "account", labelKey: "settingsCore.nav.account", icon: User, groupKey: "settingsCore.nav.group.account", keywordsKey: "settingsCore.nav.keywords.account" },
	{ id: "plan", labelKey: "settingsCore.nav.plan", icon: ChartNoAxesColumn, groupKey: "settingsCore.nav.group.account", keywordsKey: "settingsCore.nav.keywords.plan" },
	{ id: "general", labelKey: "settingsCore.nav.general", icon: Settings, groupKey: "settingsCore.nav.group.basic", keywordsKey: "settingsCore.nav.keywords.general" },
	{ id: "sidebar", labelKey: "settingsCore.nav.sidebar", icon: PanelLeft, groupKey: "settingsCore.nav.group.basic", keywordsKey: "settingsCore.nav.keywords.sidebar" },
	{ id: "contextMenu", labelKey: "settingsCore.nav.contextMenu", icon: MousePointerClick, groupKey: "settingsCore.nav.group.basic", keywordsKey: "settingsCore.nav.keywords.contextMenu" },
	{ id: "shortcuts", labelKey: "settingsCore.nav.shortcuts", icon: Keyboard, groupKey: "settingsCore.nav.group.basic", keywordsKey: "settingsCore.nav.keywords.shortcuts" },
	{ id: "remote", labelKey: "settingsCore.nav.remote", icon: MonitorSmartphone, groupKey: "settingsCore.nav.group.basic", keywordsKey: "settingsCore.nav.keywords.remote" },
	{ id: "privacy", labelKey: "settingsCore.nav.privacy", icon: ShieldCheck, groupKey: "settingsCore.nav.group.basic", keywordsKey: "settingsCore.nav.keywords.privacy" },
	{ id: "ai", labelKey: "settingsCore.nav.ai", icon: Sparkles, groupKey: "settingsCore.nav.group.ai", keywordsKey: "settingsCore.nav.keywords.ai" },
	{ id: "web", labelKey: "settingsCore.nav.web", icon: Globe, groupKey: "settingsCore.nav.group.ai", keywordsKey: "settingsCore.nav.keywords.web" },
	{ id: "ltr", labelKey: "settingsCore.nav.ltr", icon: ListOrdered, groupKey: "settingsCore.nav.group.ai", keywordsKey: "settingsCore.nav.keywords.ltr" },
	{ id: "indexing", labelKey: "settingsCore.nav.indexing", icon: RefreshCw, groupKey: "settingsCore.nav.group.search", keywordsKey: "settingsCore.nav.keywords.indexing" },
	{ id: "duplicates", labelKey: "settingsCore.nav.duplicates", icon: Copy, groupKey: "settingsCore.nav.group.search", keywordsKey: "settingsCore.nav.keywords.duplicates" },
	{ id: "mcp", labelKey: "settingsCore.nav.mcp", icon: Server, groupKey: "settingsCore.nav.group.ai", keywordsKey: "settingsCore.nav.keywords.mcp" },
	{ id: "apps", labelKey: "settingsCore.nav.apps", icon: Plug, groupKey: GROUP_APPS, keywordsKey: "settingsCore.nav.keywords.apps" },
] as const satisfies readonly PageMeta[];

/** Map a legacy category onto the page that replaced it. */
export function normalizeCategory(category: SettingsCategory): SettingsCategory {
	if (category === "llm" || category === "embedding" || category === "reranker") return "ai";
	if (category === "sources" || category === "deep" || category === "light") return "apps";
	if (category === "scope") return "indexing";
	// 문서 언어 is a section of 일반 now; a link to the old page (an AI fix, say) lands there.
	if (category === "reading") return "general";
	return category;
}

export function sourceAliasOf(category: SettingsCategory): string | null {
	return category.startsWith("source:") ? category.slice("source:".length) : null;
}

export function connectTemplateOf(category: SettingsCategory): string | null {
	return category.startsWith("connect:") ? category.slice("connect:".length) : null;
}

function sourceType(raw: unknown, alias: string): string {
	return isJsonObject(raw) && typeof raw.type === "string" && raw.type.length > 0 ? raw.type : alias;
}

export interface SourceEntry {
	readonly alias: string;
	readonly type: string;
	readonly label: string;
}

function datasourceEntries(snapshot: AutoRagConfigSnapshot | null): readonly SourceEntry[] {
	if (snapshot === null || !isJsonObject(snapshot.config.datasources)) return [];
	return Object.keys(snapshot.config.datasources)
		.sort((a, b) => a.localeCompare(b))
		.map((alias) => {
			const type = canonicalDatasourceTemplate(sourceType((snapshot.config.datasources as Record<string, unknown>)[alias], alias));
			return { alias, type, label: sourceTitle({ id: alias, type }) };
		});
}

function errorMessage(error: unknown): string {
	return errorReason(error);
}

/**
 * Every Settings page docks an AI assistant in the window's right sidebar so settings can be edited
 * immediately from any tab. Individual datasource detail pages (`source:<alias>`) dock the dedicated
 * `source` surface.
 */
function customizerSurfaceOf(page: SettingsCategory): AppCustomizerSurface {
	if (sourceAliasOf(page) !== null) return "source";
	if (connectTemplateOf(page) !== null) return "apps";
	return isAppCustomizerSurface(page) ? page : "all";
}


/**
 * What every settings page reads and writes: the app settings, the config
 * snapshot, and the datasource scan. One owner per settings surface, so a write
 * from one page reconciles the others. The desktop pane and the phone shell's
 * settings stack each hold one.
 */
export interface SettingsData {
	readonly appSettings: AppSettings | null;
	readonly snapshot: AutoRagConfigSnapshot | null;
	readonly sources: DataSourcesSnapshot | null;
	readonly sourcesReady: boolean;
	readonly loading: boolean;
	readonly error: string | null;
	/** Configured datasources, sorted by alias. */
	readonly entries: readonly SourceEntry[];
	readonly setError: (error: string | null) => void;
	readonly setSources: (sources: DataSourcesSnapshot) => void;
	readonly saveSnapshot: (next: AutoRagConfigSnapshot) => void;
	readonly changeAppSettings: (next: AppSettings) => void;
	/** Counts the assistant turns that changed something; a page that loads its own data (MCP servers) keys on it to read again. */
	readonly assistantRevision: number;
	/** Reads the config and the app preferences again without a loading state: a page opened later shows what is on disk now. */
	readonly refresh: () => Promise<void>;
	/** An assistant changed the shared config, the MCP file or a datasource behind the pages' backs: read them again. */
	readonly reloadAfterAssistant: () => Promise<void>;
}

export function useSettingsData(onSettingsChanged?: (settings: AppSettings) => void): SettingsData {
	const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
	const [snapshot, setSnapshot] = useState<AutoRagConfigSnapshot | null>(null);
	const [sources, setSources] = useState<DataSourcesSnapshot | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [assistantRevision, setAssistantRevision] = useState(0);
	/** False until the first datasource scan has answered (or failed): the pages say "checking" instead of "none". */
	const [sourcesReady, setSourcesReady] = useState(false);
	const scanSeq = useRef(0);
	const changedRef = useRef(onSettingsChanged);
	changedRef.current = onSettingsChanged;

	/**
	 * Ask for the datasource state. It runs a status command per backend CLI, so it is the slow call (hundreds of
	 * milliseconds, more with many connections); nothing the first screen shows depends on it. Only the newest scan's
	 * answer is kept, so a slow earlier scan can never overwrite a later one. Resolves to that answer, else null.
	 */
	const scan = useCallback((): Promise<DataSourcesSnapshot | null> => {
		const id = ++scanSeq.current;
		return autorag.settings.sourcesList().then(
			(list) => {
				if (id !== scanSeq.current) return null;
				setSources(list);
				setSourcesReady(true);
				return list;
			},
			() => {
				if (id === scanSeq.current) setSourcesReady(true);
				return null;
			},
		);
	}, []);

	const load = useCallback(async (): Promise<void> => {
		setLoading(true);
		// Started before the cheap reads, not after them: the page opens on those and the scan fills in behind it.
		const scanning = scan();
		try {
			const [app, config] = await Promise.all([autorag.settings.get(), autorag.settings.configGet()]);
			setAppSettings(app);
			setSnapshot(config);
			setError(config.error);
			setLoading(false);
			const list = await scanning;
			if (list !== null) setError((current) => current ?? list.error);
		} catch (cause) {
			setError(errorMessage(cause));
			setLoading(false);
		}
	}, [scan]);
	useEffect(() => {
		void load();
	}, [load]);
	useEffect(() => {
		return autorag.settings.onChanged?.((next) => {
			setAppSettings(next);
			changedRef.current?.(next);
		});
	}, []);

	const entries = useMemo(() => datasourceEntries(snapshot), [snapshot]);
	const saveSnapshot = useCallback((next: AutoRagConfigSnapshot): void => {
		setSnapshot(next);
		setError(next.error);
		void scan();
	}, [scan]);
	const changeAppSettings = useCallback((next: AppSettings): void => {
		setAppSettings(next);
		changedRef.current?.(next);
	}, []);

	const refresh = useCallback(async (): Promise<void> => {
		try {
			const [app, config] = await Promise.all([autorag.settings.get(), autorag.settings.configGet()]);
			setAppSettings(app);
			setSnapshot(config);
			setError(config.error);
		} catch {
			// A failed quiet re-read keeps what is shown; the page's own writes still report their errors.
		}
	}, []);

	const reloadAfterAssistant = useCallback(async (): Promise<void> => {
		setAssistantRevision((revision) => revision + 1);
		void scan();
		try {
			const config = await autorag.settings.configGet();
			setSnapshot(config);
			setError(config.error);
		} catch (cause) {
			setError(errorMessage(cause));
		}
	}, [scan]);

	return { appSettings, snapshot, sources, sourcesReady, loading, error, entries, setError, setSources, saveSnapshot, changeAppSettings, assistantRevision, refresh, reloadAfterAssistant };
}

/** One settings page's body for `category`; `onNavigate` follows a page's own link to another page. */
export function SettingsPageContent({
	data,
	category,
	onNavigate,
	customizerOpen = true,
	onOpenCustomizer = () => undefined,
	onStartMagicAction,
}: {
	readonly data: SettingsData;
	readonly category: SettingsCategory;
	readonly onNavigate: (category: SettingsCategory) => void;
	readonly customizerOpen?: boolean;
	readonly onOpenCustomizer?: () => void;
	/** 우클릭 메뉴's 매직 액션 만들기: open the new-action card in the assistant beside the page. Without it, the modal makes it. */
	readonly onStartMagicAction?: (() => void) | undefined;
}): ReactElement {
	const { t } = useTranslation();
	const { appSettings, snapshot, sources, sourcesReady, saveSnapshot, setSources, setError, changeAppSettings } = data;
	if (data.loading || appSettings === null || snapshot === null) return <p className="linear-section-desc settings-loading">{t("common.loading")}</p>;
	const page = normalizeCategory(category);
	const sourceAlias = sourceAliasOf(page);
	if (sourceAlias !== null) return <SourceDetailPage key={sourceAlias} snapshot={snapshot} onSaved={saveSnapshot} alias={sourceAlias} sources={sources} sourcesPending={!sourcesReady} setSources={setSources} onOpenApps={() => onNavigate("apps")} />;
	const connectTemplate = connectTemplateOf(page);
	if (connectTemplate !== null) {
		return (
			<ConnectAppPage
				key={connectTemplate}
				snapshot={snapshot}
				onSaved={saveSnapshot}
				template={connectTemplate}
				onConnected={(alias) => {
					onNavigate(`source:${alias}`);
					void autorag.settings.sourcesList().then(setSources, () => undefined);
				}}
				onBack={() => onNavigate("apps")}
			/>
		);
	}
	switch (page) {
		case "account":
			return <AccountPage />;
		case "plan":
			return <PlanPage />;
		// 정보 is now part of 일반 (versions) and 인덱싱 (the embedding server); an old link to it lands on 일반.
		case "about":
		case "general":
			return <GeneralPage appSettings={appSettings} onAppSettingsChanged={changeAppSettings} onSettingsError={setError} snapshot={snapshot} onSaved={saveSnapshot} />;
		case "sidebar":
			return <SidebarPage appSettings={appSettings} onAppSettingsChanged={changeAppSettings} onSettingsError={setError} />;
		case "contextMenu":
			return <ContextMenuPage appSettings={appSettings} onAppSettingsChanged={changeAppSettings} onSettingsError={setError} customizerOpen={customizerOpen} onOpenCustomizer={onOpenCustomizer} onStartMagicAction={onStartMagicAction} />;
		case "shortcuts":
			return <ShortcutsPage appSettings={appSettings} onAppSettingsChanged={changeAppSettings} onSettingsError={setError} />;
		case "remote":
			return <RemoteAccessPage appSettings={appSettings} onAppSettingsChanged={changeAppSettings} onSettingsError={setError} />;
		case "privacy":
			return <PrivacyPage snapshot={snapshot} onSaved={saveSnapshot} />;
		case "ai":
			return <AiPage snapshot={snapshot} onSaved={saveSnapshot} assistantRevision={data.assistantRevision} />;
		case "ltr":
			return <LtrPage snapshot={snapshot} onSaved={saveSnapshot} onOpenAi={() => onNavigate("ai")} assistantRevision={data.assistantRevision} />;
		case "web":
			return <WebPage snapshot={snapshot} onSaved={saveSnapshot} />;
		case "indexing":
			return <IndexingPage snapshot={snapshot} onSaved={saveSnapshot} sources={sources} sourcesPending={!sourcesReady} setSources={setSources} onOpenSource={(alias) => onNavigate(`source:${alias}`)} onOpenApps={() => onNavigate("apps")} />;
		case "duplicates":
			return (
				<DuplicatesPage
					snapshot={snapshot}
					onSaved={saveSnapshot}
					dupeyInterval={appSettings.dupeyScanIntervalMinutes}
					onDupeyInterval={(minutes) => void autorag.settings.set({ dupeyScanIntervalMinutes: minutes }).then(changeAppSettings)}
				/>
			);
		case "mcp":
			return <McpPage key={data.assistantRevision} />;
		default:
			return <AppsPage snapshot={snapshot} onSaved={saveSnapshot} sources={sources} sourcesPending={!sourcesReady} onOpenSource={(alias) => onNavigate(`source:${alias}`)} onOpenTemplate={(template) => onNavigate(`connect:${template}`)} />;
	}
}

/**
 * Settings takes over the window: this view is the left sidebar (a back button, the title, search and the pages) and the
 * content beside it, with no tab strip or view/sort toolbar above. The right sidebar stays the window's.
 */
export function SettingsView({
	initialCategory = "general",
	onSettingsChanged,
	navWidth,
	onBack,
	inspectorHidden,
	onShowInspector,
	sidebarHidden = false,
	sidebarOverlay = false,
	onHideSidebar,
	onShowSidebar,
	searchRef,
}: {
	readonly initialCategory?: SettingsCategory;
	readonly onSettingsChanged?: (settings: AppSettings) => void;
	/** The width of the window's left column, which Settings' own sidebar fills. */
	readonly navWidth: number;
	/** The back button: leave Settings for where the person was. */
	readonly onBack: () => void;
	/** The window's right sidebar is hidden: the content's top-right offers to bring it back. */
	readonly inspectorHidden: boolean;
	readonly onShowInspector: () => void;
	/** The window's left sidebar is hidden: Settings hides its own too, and the content's top-left offers it back. */
	readonly sidebarHidden?: boolean;
	/** The window is too narrow for the sidebar, which was opened over the pages from its show button. */
	readonly sidebarOverlay?: boolean;
	readonly onHideSidebar?: () => void;
	readonly onShowSidebar?: () => void;
	/** The window's focus-search shortcut lands here while Settings is open (the Finder's search box is hidden). */
	readonly searchRef?: RefObject<HTMLInputElement | null>;
}): ReactElement {
	const { t } = useTranslation();
	const [category, setCategory] = useState<SettingsCategory>(() => normalizeCategory(initialCategory));
	const [query, setQuery] = useState("");
	const data = useSettingsData(onSettingsChanged);
	const { snapshot, entries, error, changeAppSettings } = data;
	/** Bumped when the user opens the assistant from a page's hero: the composer takes focus then, never on a plain visit. */
	const [customizerFocus, setCustomizerFocus] = useState(0);
	/** Prompt pre-filled into a section's right-sidebar assistant (e.g. from Notification Center "Fix with AI"). */
	const [assistantPrefill, setAssistantPrefill] = useState<{ readonly surface: AppCustomizerSurface; readonly text: string; readonly nonce: number } | null>(null);
	const prefillSeq = useRef(0);
	/** Assistants stay mounted once shown, so a conversation and a running turn survive switching sections. */
	const [mountedSurfaces, setMountedSurfaces] = useState<readonly AppCustomizerSurface[]>([]);
	/** The right sidebar hosts this node while a customizable section is open; the assistants render into it. */
	const [dockNode] = useState(() => {
		const node = document.createElement("div");
		node.className = "customizer-dock__node";
		return node;
	});
	const assistant = useContext(SettingsAssistantContext);
	const publishDock = assistant?.publish;
	const showAssistant = assistant?.show;
	const openCustomizer = useCallback((): void => {
		showAssistant?.();
		setCustomizerFocus((count) => count + 1);
	}, [showAssistant]);
	const openAiSettings = useCallback((): void => setCategory("ai"), []);
	// 매직 액션 만들기 opens a new-action card in the 우클릭 메뉴 assistant, as 새 자동화 does in the AI column.
	const [magicStarter, setMagicStarter] = useState(0);
	const startMagicAction = useCallback((): void => {
		showAssistant?.();
		setMagicStarter((count) => count + 1);
	}, [showAssistant]);

	const applyNavigationRequest = useCallback(
		(request: { readonly category: SettingsCategory; readonly assistantPrompt?: string }): void => {
			const next = normalizeCategory(request.category);
			setCategory(next);
			if (request.assistantPrompt !== undefined && request.assistantPrompt.trim().length > 0) {
				const targetSurface = customizerSurfaceOf(next);
				showAssistant?.();
				setMountedSurfaces((current) => (current.includes(targetSurface) ? current : [...current, targetSurface]));
				prefillSeq.current += 1;
				setAssistantPrefill({ surface: targetSurface, text: request.assistantPrompt, nonce: prefillSeq.current });
				setCustomizerFocus((count) => count + 1);
			}
		},
		[showAssistant],
	);

	// The sidebar's indexing block and notification center ask for a page from outside; honour a request made before this view mounted.
	useEffect(() => {
		const { initial, detach } = attachSettingsNavigation(applyNavigationRequest);
		if (initial !== null) applyNavigationRequest(initial);
		return detach;
	}, [applyNavigationRequest]);

	// Something else may have changed the config or the preferences since Settings was loaded (another window, the CLI, the file
	// edited by hand, an assistant in another session): opening a page shows what is there now.
	const firstPage = useRef(true);
	useEffect(() => {
		if (firstPage.current) {
			firstPage.current = false;
			return;
		}
		void data.refresh();
	}, [category]);

	// Every page opens at its top, not at wherever the last page was scrolled to.
	const contentRef = useRef<HTMLElement>(null);
	useLayoutEffect(() => {
		if (contentRef.current !== null) contentRef.current.scrollTop = 0;
	}, [category]);

	// Usage analytics: which page is open. A `source:<alias>` page counts as `source`, so a user-chosen alias is never sent.
	useEffect(() => {
		const page = normalizeCategory(category);
		const id = sourceAliasOf(page) === null ? PAGES.find((meta) => meta.id === page)?.id : "source";
		if (id !== undefined) window.autorag?.analytics?.track("settings_page_viewed", { page: id });
	}, [category]);

	const sourceAlias = sourceAliasOf(category);
	useEffect(() => {
		if (sourceAlias !== null && snapshot !== null && entries.every((entry) => entry.alias !== sourceAlias)) setCategory("apps");
	}, [sourceAlias, snapshot, entries]);
	const activeSurface = assistant !== null ? customizerSurfaceOf(normalizeCategory(category)) : null;
	/** Without a right sidebar to host it (no window shell) there is no assistant, so the page hero never offers it. */
	const customizerShown = assistant === null || assistant.shown;
	useEffect(() => {
		if (activeSurface !== null) setMountedSurfaces((current) => (current.includes(activeSurface) ? current : [...current, activeSurface]));
	}, [activeSurface]);
	const dock = useMemo<SettingsAssistantDock | null>(() => (activeSurface === null ? null : { surface: activeSurface, node: dockNode }), [activeSurface, dockNode]);
	useEffect(() => {
		publishDock?.(dock);
		return () => publishDock?.(null);
	}, [publishDock, dock]);

	const filteredPages = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (needle.length === 0) return PAGES;
		return PAGES.filter((page) => `${t(page.labelKey)} ${t(page.keywordsKey)}`.toLowerCase().includes(needle));
	}, [query, t]);
	const filteredSources = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (needle.length === 0) return entries;
		return entries.filter((entry) => `${entry.label} ${entry.alias} ${entry.type}`.toLowerCase().includes(needle));
	}, [query, entries]);

	const groups = useMemo(() => {
		const order: NavGroupKey[] = [];
		const map = new Map<NavGroupKey, PageMeta[]>();
		for (const page of filteredPages) {
			if (!map.has(page.groupKey)) {
				map.set(page.groupKey, []);
				order.push(page.groupKey);
			}
			map.get(page.groupKey)?.push(page);
		}
		return order.map((groupKey) => ({ groupKey, pages: map.get(groupKey) ?? [] }));
	}, [filteredPages]);

	const content = (
		<SettingsPageContent
			data={data}
			category={category}
			onNavigate={setCategory}
			customizerOpen={customizerShown}
			onOpenCustomizer={openCustomizer}
			onStartMagicAction={assistant === null ? undefined : startMagicAction}
		/>
	);

	const sourceButtons = filteredSources.map((entry) => {
		const active = sourceAlias === entry.alias;
		return (
			<button key={entry.alias} type="button" data-source-alias={entry.alias} className={`settings-nav-item settings-nav-item--source${active ? " is-active" : ""}`} aria-current={active ? "true" : undefined} onClick={() => setCategory(`source:${entry.alias}`)}>
				<SourceIcon small type={entry.type} label={entry.label} />
				<span className="settings-nav-label">{entry.label}</span>
			</button>
		);
	});

	const [searchFocused, setSearchFocused] = useState(false);
	const focusSearchShortcut = useFormattedShortcut("focusSearch");
	const hideSidebarTitle = useShortcutTitle("toggleSidebar", t("toolbar.hideSidebar"));
	const showSidebarTitle = useShortcutTitle("toggleSidebar", t("toolbar.showSidebar"));
	const showInspectorTitle = useShortcutTitle("toggleInspector", t("toolbar.showInspector"));

	// Settings' sidebar slides like the Finder's (DESIGN.md "Showing and hiding a sidebar"). The window's left column keeps
	// its width while Settings is open, so the slide is this slot's: its width runs to or from zero while the sidebar keeps
	// its own width inside, clipped, and stays drawn (inert) until it has slid out. Only a toggle slides: opening Settings
	// with the sidebar hidden, or dragging its width, changes the slot at once. A folded sidebar opened over the pages
	// (`sidebarOverlay`) takes no room in the row, so the slot stays at zero and the sidebar drops in instead of sliding.
	const navInputRef = useRef({ hidden: sidebarHidden, overlay: sidebarOverlay, width: navWidth });
	const navSlideRef = useRef(false);
	const navInput = navInputRef.current;
	if (navInput.hidden !== sidebarHidden || navInput.overlay !== sidebarOverlay || navInput.width !== navWidth) {
		navSlideRef.current = navInput.hidden !== sidebarHidden && navInput.overlay === sidebarOverlay && !sidebarOverlay && navInput.width === navWidth;
		navInputRef.current = { hidden: sidebarHidden, overlay: sidebarOverlay, width: navWidth };
	}
	const navDrawn = useLingering(!sidebarHidden, "--dur-sidebar", DEFAULT_SIDEBAR_MS);
	// The show buttons stay while the sidebar that replaces them slides in over their place, as in the Finder's toolbar.
	const showSidebarDrawn = useLingering(sidebarHidden, "--dur-sidebar", DEFAULT_SIDEBAR_MS);
	const showInspectorDrawn = useLingering(inspectorHidden, "--dur-sidebar", DEFAULT_SIDEBAR_MS);

	// Settings' sidebar slides like the Finder's (DESIGN.md "Showing and hiding a sidebar"). The window's left column keeps
	// its width while Settings is open, so the slide is this slot's: its width runs to or from zero while the sidebar keeps
	// its own width inside, clipped, and stays drawn (inert) until it has slid out. Only a toggle slides: opening Settings
	// with the sidebar hidden, or dragging its width, changes the slot at once. A folded sidebar opened over the pages
	// (`sidebarOverlay`) takes no room in the row, so the slot stays at zero and the sidebar drops in instead of sliding.
	const navInputRef = useRef({ hidden: sidebarHidden, overlay: sidebarOverlay, width: navWidth });
	const navSlideRef = useRef(false);
	const navInput = navInputRef.current;
	if (navInput.hidden !== sidebarHidden || navInput.overlay !== sidebarOverlay || navInput.width !== navWidth) {
		navSlideRef.current = navInput.hidden !== sidebarHidden && navInput.overlay === sidebarOverlay && !sidebarOverlay && navInput.width === navWidth;
		navInputRef.current = { hidden: sidebarHidden, overlay: sidebarOverlay, width: navWidth };
	}
	const navDrawn = useLingering(!sidebarHidden, "--dur-sidebar", DEFAULT_SIDEBAR_MS);
	// The show buttons stay while the sidebar that replaces them slides in over their place, as in the Finder's toolbar.
	const showSidebarDrawn = useLingering(sidebarHidden, "--dur-sidebar", DEFAULT_SIDEBAR_MS);
	const showInspectorDrawn = useLingering(inspectorHidden, "--dur-sidebar", DEFAULT_SIDEBAR_MS);

	return (
		<div className="settings-view settings-panel" role="region" aria-label={t("settings.title")}>
			<div
				className={cn("settings-sidebar-slot", navSlideRef.current && "transition-[width] duration-(--dur-sidebar) ease-(--ease-sidebar) motion-reduce:transition-none")}
				style={{ width: sidebarHidden || sidebarOverlay ? 0 : navWidth }}
				data-sliding={navSlideRef.current ? "" : undefined}
			>
			{navDrawn ? <aside className={cn("settings-sidebar", sidebarOverlay && "settings-sidebar--overlay")} style={{ width: navWidth }} aria-label={t("settingsCore.view.navAria")} data-window-panel="sidebar" data-panel-state={sidebarOverlay ? "overlay" : "docked"} inert={sidebarHidden} aria-hidden={sidebarHidden}>
				{/* Level with the Finder sidebar's head: room for the traffic lights, the sidebar toggle at the right, and the window drags from it. */}
				<div className="settings-sidebar-head">
					{onHideSidebar === undefined ? null : (
						<button type="button" className={cn(iconButtonClass({ size: "size-toolbar-icon", tone: "text-ink-muted" }), "settings-sidebar-toggle")} title={hideSidebarTitle} aria-label={t("toolbar.hideSidebar")} onClick={onHideSidebar}>
							<PanelLeftIcon size={18} />
						</button>
					)}
				</div>
				<div className="sidebar-search flex-none px-10 pt-2 pb-8">
					<label className="side-search settings-search flex items-center gap-7 h-30 pl-9 pr-6 border border-transparent rounded-8 bg-hover text-ink-muted transition-[background,border-color,box-shadow,color] duration-(--dur-color) ease-[ease] hover:bg-hover-strong focus-within:border-accent">
						<SearchIcon className="flex-none" />
						<input
							ref={searchRef}
							className="flex-1 min-w-0 h-full border-0 outline-none bg-transparent text-ink text-meta"
							type="text"
							value={query}
							placeholder={t("sidebarSearch.placeholder")}
							aria-label={t("settingsCore.view.search")}
							onChange={(event) => setQuery(event.target.value)}
							onFocus={() => setSearchFocused(true)}
							onBlur={() => setSearchFocused(false)}
						/>
						{query !== "" ? (
							<button
								type="button"
								className="flex-none flex items-center justify-center size-16 p-0 border-0 rounded-full bg-border-strong text-on-accent text-[9px] leading-none cursor-default hover:bg-ink-muted"
								title={t("sidebarSearch.clearSearch")}
								aria-label={t("sidebarSearch.clearSearch")}
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => setQuery("")}
							>
								✕
							</button>
						) : !searchFocused ? (
							<Keycap label={focusSearchShortcut} />
						) : null}
					</label>
				</div>
				<div className="settings-sidebar-scroll">
					<nav aria-label={t("settingsCore.view.menuAria")} style={{ display: "contents" }}>
						{groups.map((group) => (
							<div key={group.groupKey} className="settings-nav-group">
								<div className="settings-sidebar-group-title">{t(group.groupKey)}</div>
								{group.pages.map((page) => {
									const Icon = page.icon;
									// An app's page before it is connected belongs to 모든 연결, which stays lit.
									const active = sourceAlias === null && (normalizeCategory(category) === page.id || (page.id === "apps" && connectTemplateOf(category) !== null));
									return (
										<button key={page.id} type="button" data-settings-nav={page.id} className={`settings-nav-item${active ? " is-active" : ""}`} aria-current={active ? "true" : undefined} onClick={() => setCategory(page.id)}>
											<span className="settings-nav-icon" aria-hidden="true">
												<Icon size={14} strokeWidth={1.8} />
											</span>
											<span>{t(page.labelKey)}</span>
										</button>
									);
								})}
								{group.groupKey === GROUP_APPS ? sourceButtons : null}
							</div>
						))}
						{!groups.some((group) => group.groupKey === GROUP_APPS) && filteredSources.length > 0 ? (
							<div className="settings-nav-group">
								<div className="settings-sidebar-group-title">{t(GROUP_APPS)}</div>
								{sourceButtons}
							</div>
						) : null}
					</nav>
					{query.trim().length > 0 && groups.length === 0 && filteredSources.length === 0 ? <p className="settings-nav-empty">{t("settingsCore.view.empty")}</p> : null}
				</div>
				{/* The way out, Figma 403:8201: the sidebar's footer. */}
				<div className="settings-sidebar-foot">
					<button type="button" className="settings-sidebar-back" onClick={onBack}>
						<ChevronLeftIcon size={14} aria-hidden="true" />
						<span>{t("settingsCore.view.backToApp")}</span>
					</button>
				</div>
			</aside> : null}
			</div>
			<div className="settings-main" data-sidebar-button={sidebarHidden && onShowSidebar !== undefined ? "" : undefined}>
				<div className="settings-main-head">
					{showSidebarDrawn && onShowSidebar !== undefined ? (
						<button type="button" inert={!sidebarHidden} aria-hidden={!sidebarHidden} className={cn(iconButtonClass({ size: "size-toolbar-icon", tone: "text-ink-body" }), "settings-main-sidebar", hostPlatform() === "win32" ? "" : "settings-main-sidebar--lights")} data-action="show-sidebar" title={showSidebarTitle} aria-label={t("toolbar.showSidebar")} onClick={onShowSidebar}>
							<PanelLeftIcon size={18} />
						</button>
					) : null}
					{showInspectorDrawn ? (
						<button type="button" inert={!inspectorHidden} aria-hidden={!inspectorHidden} className={cn(iconButtonClass({ size: "size-toolbar-icon", tone: "text-ink-muted" }), "group settings-main-inspector")} data-action="show-inspector" title={showInspectorTitle} aria-label={t("toolbar.showInspector")} onClick={onShowInspector}>
							<InspectorToggleIcon open={false} />
						</button>
					) : null}
				</div>
				<main ref={contentRef} className="settings-content" aria-label={t("settingsCore.view.contentAria", { name: sourceAlias ?? normalizeCategory(category) })}>
					<div className="settings-content-wrap">
						{error !== null ? <div className="settings-error" role="alert">{error}</div> : null}
						{content}
					</div>
				</main>
			</div>
			{createPortal(
				mountedSurfaces.map((surface) => (
					<AppCustomizerPanel
						key={surface}
						surface={surface}
						sourceAlias={surface === "source" ? sourceAlias : null}
						hidden={surface !== activeSurface}
						focusRequest={surface === activeSurface ? customizerFocus : 0}
						prefill={assistantPrefill !== null && assistantPrefill.surface === surface ? assistantPrefill : null}
						starterRequest={surface === "contextMenu" ? magicStarter : 0}
						onSettingsUpdated={changeAppSettings}
						onChangesApplied={data.reloadAfterAssistant}
						onOpenAiSettings={openAiSettings}
					/>
				)),
				dockNode,
			)}
		</div>
	);
}
