import { describe, expect, it } from "vitest";
import { DEFAULT_MOBILE_BROWSE_SETTINGS, DEFAULT_SIDEBAR_SETTINGS, mobileSidebarOf, normalizeMobileBrowseSettings } from "../src/shared/sidebar-contract";
import { MOBILE_SETTINGS_PAGES } from "../src/renderer/src/mobile/model";

describe("the phone's own 둘러보기 layout", () => {
	it("hides what the phone hid on top of what the desktop hid, and leaves the desktop layout alone", () => {
		const desktop = { ...DEFAULT_SIDEBAR_SETTINGS, hiddenItems: ["place:music"], hiddenSections: ["tags" as const], customFavorites: [{ path: "/work" }] };
		const merged = mobileSidebarOf(desktop, { hiddenItems: ["place:downloads", "place:music"], hiddenSections: ["cloud"] });
		expect(merged.hiddenItems).toEqual(["place:music", "place:downloads"]);
		expect(merged.hiddenSections).toEqual(["tags", "cloud"]);
		expect(merged.customFavorites).toEqual(desktop.customFavorites);
		expect(desktop.hiddenItems).toEqual(["place:music"]);
	});

	it("with nothing hidden on the phone is the desktop layout", () => {
		expect(mobileSidebarOf(DEFAULT_SIDEBAR_SETTINGS, DEFAULT_MOBILE_BROWSE_SETTINGS)).toEqual(DEFAULT_SIDEBAR_SETTINGS);
	});

	it("keeps only real ids and never hides the locked app rows", () => {
		expect(normalizeMobileBrowseSettings(undefined)).toEqual(DEFAULT_MOBILE_BROWSE_SETTINGS);
		expect(normalizeMobileBrowseSettings({ hiddenItems: ["place:documents", 3, "app:aiSearch", "place:documents"], hiddenSections: ["cloud", "favorites", "nope"] })).toEqual({ hiddenItems: ["place:documents"], hiddenSections: ["cloud", "favorites"] });
	});

	it("lists six settings pages", () => {
		expect(MOBILE_SETTINGS_PAGES).toEqual(["account", "plan", "general", "ai", "indexing", "sidebar"]);
	});
});
