/**
 * Sidebar customization contract shared by the main process, the settings
 * service (`settings-state.json`), the app-customizer pi agent profile, and
 * the renderer (`places.ts`, `Sidebar.tsx`, `SidebarPage.tsx`).
 *
 * Hard invariant:
 * - `AI Search` (`app:aiSearch`) and `Automations` (`app:automations`, 자동화)
 *   are core app views and can NEVER be hidden or removed from the top of
 *   Favorites, regardless of what is written on disk, sent over IPC, or asked
 *   of the customization agent.
 */

import type { FsLocationIcon } from "./fs-contract";

export const LOCKED_SIDEBAR_ITEM_IDS = ["app:aiSearch", "app:automations"] as const;
export type LockedSidebarItemId = (typeof LOCKED_SIDEBAR_ITEM_IDS)[number];

export const SIDEBAR_SECTION_IDS = ["favorites", "cloud", "connections", "locations", "tags"] as const;
export type SidebarSectionId = (typeof SIDEBAR_SECTION_IDS)[number];

export const HIDEABLE_SIDEBAR_SECTION_IDS = ["favorites", "cloud", "connections", "locations", "tags"] as const;
export type HideableSidebarSectionId = (typeof HIDEABLE_SIDEBAR_SECTION_IDS)[number];

/** Standard OS favorite folder kinds in their default Finder order. */
export const STANDARD_FAVORITE_KINDS = [
	"recents",
	"home",
	"applications",
	"desktop",
	"documents",
	"downloads",
	"music",
	"movies",
	"pictures",
	"trash",
] as const satisfies readonly FsLocationIcon[];
export type StandardFavoriteKind = (typeof STANDARD_FAVORITE_KINDS)[number];

/** Preset hidden items for the "핵심만 표시 (미니멀)" quick preset. */
export const MINIMAL_HIDDEN_FAVORITE_IDS = [
	"place:applications",
	"place:music",
	"place:movies",
	"place:pictures",
] as const;

export interface CustomSidebarFavorite {
	readonly path: string;
	readonly label?: string;
}

export interface SidebarSettings {
	/**
	 * Item IDs hidden from the sidebar (`place:<kind>`, `custom:<path>`,
	 * `cloud:<path>`, `location:<path>`, `tag:<name>`).
	 * Locked app rows (`app:aiSearch`, `app:automations`) are NEVER stored here.
	 */
	readonly hiddenItems: readonly string[];
	/**
	 * Sections hidden as a whole (`favorites`, `cloud`, `locations`, `tags`).
	 * Hiding `favorites` hides its heading and folder rows; the locked app rows
	 * (`AI Search`) stay at the top of the sidebar on their own.
	 */
	readonly hiddenSections: readonly HideableSidebarSectionId[];
	/**
	 * Explicit ordering of customizable Favorite item IDs (`place:<kind>`, `custom:<path>`).
	 * `app:aiSearch` and `app:automations` always remain first and second in Favorites;
	 * items not listed in `favoritesOrder` follow in their default order.
	 */
	readonly favoritesOrder: readonly string[];
	/**
	 * Order of the four sidebar sections. `favorites` is always present (defaulting to first).
	 */
	readonly sectionOrder: readonly SidebarSectionId[];
	/**
	 * User-pinned custom folder rows in Favorites.
	 */
	readonly customFavorites: readonly CustomSidebarFavorite[];
	/**
	 * The last layout the person arranged by hand, kept while a preset (전체 표시 / 핵심만 표시) is applied so
	 * 사용자 지정 can bring it back. Absent until the layout first differs from every preset.
	 */
	readonly custom?: SidebarLayout;
}

/** What the 빠른 구성 presets set: which rows and sections show, and in what order. Pinned folders are content, not layout. */
export interface SidebarLayout {
	readonly hiddenItems: readonly string[];
	readonly hiddenSections: readonly HideableSidebarSectionId[];
	readonly favoritesOrder: readonly string[];
	readonly sectionOrder: readonly SidebarSectionId[];
}

export type SidebarPresetId = "all" | "minimal";

export const DEFAULT_SIDEBAR_SETTINGS: SidebarSettings = {
	hiddenItems: [],
	hiddenSections: [],
	favoritesOrder: [],
	sectionOrder: ["favorites", "cloud", "connections", "locations", "tags"],
	customFavorites: [],
};

const LOCKED_SET: ReadonlySet<string> = new Set<string>(LOCKED_SIDEBAR_ITEM_IDS);
const SECTION_SET: ReadonlySet<string> = new Set<string>(SIDEBAR_SECTION_IDS);
const HIDEABLE_SECTION_SET: ReadonlySet<string> = new Set<string>(HIDEABLE_SIDEBAR_SECTION_IDS);
const FAVORITE_KIND_SET: ReadonlySet<string> = new Set<string>(STANDARD_FAVORITE_KINDS);

/** Common human/agent aliases mapped to canonical item IDs. */
const ITEM_ALIAS_MAP: Readonly<Record<string, string>> = {
	"app:aisearch": "app:aiSearch",
	"aisearch": "app:aiSearch",
	"ai-search": "app:aiSearch",
	"ai_search": "app:aiSearch",
	"ai search": "app:aiSearch",
	"ai 검색": "app:aiSearch",
	"ai검색": "app:aiSearch",
	"ai 検索": "app:aiSearch",
	"ai検索": "app:aiSearch",
	"ai 搜索": "app:aiSearch",
	"ai搜索": "app:aiSearch",
	"ai chat": "app:aiSearch",
	"aichat": "app:aiSearch",
	"ai-chat": "app:aiSearch",
	"ai 채팅": "app:aiSearch",
	"ai채팅": "app:aiSearch",
	"ai チャット": "app:aiSearch",
	"aiチャット": "app:aiSearch",
	"ai 聊天": "app:aiSearch",
	"ai聊天": "app:aiSearch",
	"ai agent": "app:aiSearch",
	"aiagent": "app:aiSearch",
	"ai-agent": "app:aiSearch",
	"ai 에이전트": "app:aiSearch",
	"ai에이전트": "app:aiSearch",
	"ai エージェント": "app:aiSearch",
	"aiエージェント": "app:aiSearch",
	"ai 智能体": "app:aiSearch",
	"ai智能体": "app:aiSearch",
	"app:automations": "app:automations",
	"automations": "app:automations",
	"automation": "app:automations",
	"자동화": "app:automations",
	"自動化": "app:automations",
	"自动化": "app:automations",
	"recent": "place:recents",
	"recents": "place:recents",
	"최근 항목": "place:recents",
	"최근항목": "place:recents",
	"最近の項目": "place:recents",
	"最近项目": "place:recents",
	"home": "place:home",
	"홈": "place:home",
	"ホーム": "place:home",
	"个人专属": "place:home",
	"主目录": "place:home",
	"applications": "place:applications",
	"apps": "place:applications",
	"응용 프로그램": "place:applications",
	"응용프로그램": "place:applications",
	"アプリケーション": "place:applications",
	"应用程序": "place:applications",
	"desktop": "place:desktop",
	"데스크탑": "place:desktop",
	"바탕화면": "place:desktop",
	"デスクトップ": "place:desktop",
	"桌面": "place:desktop",
	"documents": "place:documents",
	"docs": "place:documents",
	"문서": "place:documents",
	"書類": "place:documents",
	"文稿": "place:documents",
	"文档": "place:documents",
	"downloads": "place:downloads",
	"download": "place:downloads",
	"다운로드": "place:downloads",
	"ダウンロード": "place:downloads",
	"下载": "place:downloads",
	"music": "place:music",
	"음악": "place:music",
	"ミュージック": "place:music",
	"音乐": "place:music",
	"movies": "place:movies",
	"videos": "place:movies",
	"동영상": "place:movies",
	"비디오": "place:movies",
	"ムービー": "place:movies",
	"ビデオ": "place:movies",
	"影片": "place:movies",
	"视频": "place:movies",
	"pictures": "place:pictures",
	"photos": "place:pictures",
	"그림": "place:pictures",
	"사진": "place:pictures",
	"ピクチャ": "place:pictures",
	"图片": "place:pictures",
	"照片": "place:pictures",
	"trash": "place:trash",
	"recycle bin": "place:trash",
	"휴지통": "place:trash",
	"ゴミ箱": "place:trash",
	"ごみ箱": "place:trash",
	"废纸篓": "place:trash",
	"回收站": "place:trash",
};

/** Canonical sidebar item ID for a place kind (`place:desktop`, etc.). */
export function placeSidebarItemId(kind: FsLocationIcon): string {
	return `place:${kind}`;
}

/** Canonical sidebar item ID for a custom pinned folder (`custom:/path`). */
export function customSidebarItemId(path: string): string {
	return `custom:${path}`;
}

/** The folder path of a custom pin's item ID (`custom:/path` -> `/path`); null for any other ID. */
export function customPathOfSidebarItemId(id: string): string | null {
	return id.startsWith("custom:") ? id.slice("custom:".length) : null;
}

/** Canonical sidebar item ID for a cloud drive (`cloud:/path`). */
export function cloudSidebarItemId(path: string): string {
	return `cloud:${path}`;
}

/** Canonical sidebar item ID for a connected datasource folder (`connection:/path`). */
export function connectionSidebarItemId(path: string): string {
	return `connection:${path}`;
}

/** Canonical sidebar item ID for a mounted volume/disk (`location:/path`). */
export function locationSidebarItemId(path: string): string {
	return `location:${path}`;
}

/** Canonical sidebar item ID for a Finder tag (`tag:Name`). */
export function tagSidebarItemId(name: string): string {
	return `tag:${name}`;
}

/**
 * Resolves a raw item identifier or natural-language alias (`"music"`,
 * `"place:music"`, `"AI Search"`, `"자동화"`, `"/Users/me/Work"`) to its
 * canonical sidebar item ID.
 */
export function normalizeSidebarItemId(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed === "") return "";
	const alias = ITEM_ALIAS_MAP[trimmed.toLowerCase()];
	if (alias !== undefined) return alias;
	if (trimmed.startsWith("place:")) {
		const kind = trimmed.slice("place:".length).trim().toLowerCase();
		if (FAVORITE_KIND_SET.has(kind)) return `place:${kind}`;
	}
	return trimmed;
}

/** True when `id` (or its alias) refers to `AI Search` or `Automations` (`자동화`). */
export function isLockedSidebarItemId(id: string): boolean {
	const normalized = normalizeSidebarItemId(id);
	return LOCKED_SET.has(normalized);
}

export function isSidebarSectionId(value: unknown): value is SidebarSectionId {
	return typeof value === "string" && SECTION_SET.has(value);
}

export function isHideableSidebarSectionId(value: unknown): value is HideableSidebarSectionId {
	return typeof value === "string" && HIDEABLE_SECTION_SET.has(value);
}

function uniqueStrings(values: Iterable<string>): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		if (value === "" || seen.has(value)) continue;
		seen.add(value);
		out.push(value);
	}
	return out;
}

/**
 * Sanitizes and normalizes any persisted or partial `SidebarSettings` object:
 * - Strips locked items (`app:aiSearch`, `app:automations`) from `hiddenItems` and `favoritesOrder`.
 * - Keeps only hideable section IDs in `hiddenSections`.
 * - Guarantees `sectionOrder` contains all 4 sections with `"favorites"` first when not explicitly moved,
 *   and every section present exactly once.
 * - Deduplicates `customFavorites` by normalized non-empty path.
 */
export function normalizeSidebarSettings(raw: unknown): SidebarSettings {
	if (typeof raw !== "object" || raw === null) return DEFAULT_SIDEBAR_SETTINGS;
	const candidate = raw as Partial<Record<keyof SidebarSettings, unknown>>;

	const hiddenItems = Array.isArray(candidate.hiddenItems)
		? uniqueStrings(
				candidate.hiddenItems
					.filter((item): item is string => typeof item === "string")
					.map(normalizeSidebarItemId)
					.filter((id) => id !== "" && !isLockedSidebarItemId(id)),
			)
		: [];

	const hiddenSections = Array.isArray(candidate.hiddenSections)
		? (uniqueStrings(
				candidate.hiddenSections.filter(isHideableSidebarSectionId),
			) as HideableSidebarSectionId[])
		: [];

	const favoritesOrder = Array.isArray(candidate.favoritesOrder)
		? uniqueStrings(
				candidate.favoritesOrder
					.filter((item): item is string => typeof item === "string")
					.map(normalizeSidebarItemId)
					.filter((id) => id !== "" && !isLockedSidebarItemId(id)),
			)
		: [];

	const rawSections = Array.isArray(candidate.sectionOrder)
		? uniqueStrings(candidate.sectionOrder.filter(isSidebarSectionId))
		: [];
	const sectionOrder: SidebarSectionId[] = [
		...(rawSections as SidebarSectionId[]),
		...SIDEBAR_SECTION_IDS.filter((section) => !rawSections.includes(section)),
	];

	const customFavorites: CustomSidebarFavorite[] = [];
	const seenPaths = new Set<string>();
	if (Array.isArray(candidate.customFavorites)) {
		for (const entry of candidate.customFavorites) {
			if (typeof entry !== "object" || entry === null) continue;
			const record = entry as Record<string, unknown>;
			const path = typeof record.path === "string" ? record.path.trim() : "";
			if (path === "" || seenPaths.has(path)) continue;
			seenPaths.add(path);
			const label = typeof record.label === "string" && record.label.trim().length > 0 ? record.label.trim() : undefined;
			customFavorites.push(label === undefined ? { path } : { path, label });
		}
	}

	const layout: SidebarLayout = { hiddenItems, hiddenSections, favoritesOrder, sectionOrder };
	// A layout that matches no preset is the person's own: it becomes the remembered 사용자 지정. Under a preset the
	// previously remembered one is kept, so trying 전체 표시 never loses it.
	const custom = sidebarPresetOf(layout) === null ? layout : rememberedSidebarLayout(candidate.custom);
	return custom === null
		? { hiddenItems, hiddenSections, favoritesOrder, sectionOrder, customFavorites }
		: { hiddenItems, hiddenSections, favoritesOrder, sectionOrder, customFavorites, custom };
}

/** The layout a preset sets. 전체 표시 is the default layout; 핵심만 표시 hides the rarely used places on top of it. */
export function sidebarPresetLayout(preset: SidebarPresetId): SidebarLayout {
	return {
		hiddenItems: preset === "minimal" ? [...MINIMAL_HIDDEN_FAVORITE_IDS] : [],
		hiddenSections: [],
		favoritesOrder: [],
		sectionOrder: [...DEFAULT_SIDEBAR_SETTINGS.sectionOrder],
	};
}

/** Which preset `layout` is, or `null` when it is the person's own arrangement. */
export function sidebarPresetOf(layout: SidebarLayout): SidebarPresetId | null {
	for (const preset of ["all", "minimal"] as const) {
		const target = sidebarPresetLayout(preset);
		if (
			sameSet(layout.hiddenItems, target.hiddenItems) &&
			sameSet(layout.hiddenSections, target.hiddenSections) &&
			sameList(layout.favoritesOrder, target.favoritesOrder) &&
			sameList(layout.sectionOrder, target.sectionOrder)
		) {
			return preset;
		}
	}
	return null;
}

/** `sidebar` with a layout applied; its pinned folders and its remembered 사용자 지정 stay. */
export function withSidebarLayout(sidebar: SidebarSettings, layout: SidebarLayout): SidebarSettings {
	return normalizeSidebarSettings({ ...sidebar, ...layout });
}

function rememberedSidebarLayout(raw: unknown): SidebarLayout | null {
	if (typeof raw !== "object" || raw === null) return null;
	const { hiddenItems, hiddenSections, favoritesOrder, sectionOrder } = normalizeSidebarSettings({ ...raw, custom: undefined });
	const layout: SidebarLayout = { hiddenItems, hiddenSections, favoritesOrder, sectionOrder };
	return sidebarPresetOf(layout) === null ? layout : null;
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
	return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sameSet<T>(a: readonly T[], b: readonly T[]): boolean {
	return a.length === b.length && a.every((value) => b.includes(value));
}

/** True when `sidebar` matches the uncustomized default configuration. */
export function isDefaultSidebarSettings(sidebar: SidebarSettings | undefined): boolean {
	if (sidebar === undefined) return true;
	const norm = normalizeSidebarSettings(sidebar);
	return (
		norm.hiddenItems.length === 0 &&
		norm.hiddenSections.length === 0 &&
		norm.favoritesOrder.length === 0 &&
		norm.customFavorites.length === 0 &&
		norm.sectionOrder.every((section, index) => section === DEFAULT_SIDEBAR_SETTINGS.sectionOrder[index])
	);
}

/**
 * What a phone hides from 둘러보기, on top of the desktop sidebar's own layout. The phone's list is the sidebar's
 * list minus these, so a folder pinned on the desktop shows up on the phone too, and hiding one on the phone
 * leaves the desktop sidebar as it was.
 */
export interface MobileBrowseSettings {
	/** Favorites rows hidden on the phone only (`place:<kind>`, `custom:<path>`). */
	readonly hiddenItems: readonly string[];
	/** Sections hidden on the phone only. */
	readonly hiddenSections: readonly HideableSidebarSectionId[];
}

export const DEFAULT_MOBILE_BROWSE_SETTINGS: MobileBrowseSettings = { hiddenItems: [], hiddenSections: [] };

export function normalizeMobileBrowseSettings(raw: unknown): MobileBrowseSettings {
	if (typeof raw !== "object" || raw === null) return DEFAULT_MOBILE_BROWSE_SETTINGS;
	const candidate = raw as Partial<Record<keyof MobileBrowseSettings, unknown>>;
	const { hiddenItems, hiddenSections } = normalizeSidebarSettings({ hiddenItems: candidate.hiddenItems, hiddenSections: candidate.hiddenSections });
	return { hiddenItems, hiddenSections };
}

/** The sidebar layout a phone draws 둘러보기 from: the desktop's, with the phone's own hidden rows and sections added. */
export function mobileSidebarOf(sidebar: SidebarSettings, mobile: MobileBrowseSettings): SidebarSettings {
	return {
		...sidebar,
		hiddenItems: uniqueStrings([...sidebar.hiddenItems, ...mobile.hiddenItems]),
		hiddenSections: uniqueStrings([...sidebar.hiddenSections, ...mobile.hiddenSections]) as HideableSidebarSectionId[],
	};
}
