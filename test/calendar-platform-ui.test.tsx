// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppsPage } from "../src/renderer/src/components/settings/AppsPages";
import { setAppLanguage } from "../src/shared/i18n";
import type { AutoRagConfigSnapshot } from "../src/shared/settings-contract";

// AppsPages reads `window.autorag.settings` while it is being imported; hoisted code runs before the imports.
vi.hoisted(() => {
	Reflect.set(globalThis, "autorag", { platform: "darwin", settings: { discordProbe: () => Promise.resolve({ appInstalled: null }) } });
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
	// The gallery rows are found by their English names.
	await setAppLanguage("en");
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	Reflect.deleteProperty(globalThis, "autorag");
	vi.restoreAllMocks();
});

const snapshot: AutoRagConfigSnapshot = { configPath: "/x/config.json", configExists: true, error: null, config: {} };

function render(platform: string): void {
	Reflect.set(globalThis, "autorag", { platform, settings: {} });
	act(() => root.render(<AppsPage snapshot={snapshot} onSaved={vi.fn()} sources={null} sourcesPending={false} onOpenSource={vi.fn()} onOpenTemplate={vi.fn()} />));
}

const galleryCard = (title: string): HTMLButtonElement | undefined =>
	[...host.querySelectorAll<HTMLButtonElement>(".settings-app-card")].find((card) => card.querySelector(".settings-app-card-name")?.textContent === title);

describe("the Apple Calendar gallery row", () => {
	it.each(["win32", "linux"])("%s: Connect is disabled and the row says it needs macOS", (platform) => {
		render(platform);
		const card = galleryCard("Apple Calendar & Reminders");
		expect(card).toBeDefined();
		expect(card?.disabled).toBe(true);
		expect(card?.querySelector(".settings-app-card-status")?.textContent).toContain("macOS");
	});

	it("macOS: Connect works", () => {
		render("darwin");
		expect(galleryCard("Apple Calendar & Reminders")?.disabled).toBe(false);
	});

	it("every other row stays connectable on Windows", () => {
		render("win32");
		const history = galleryCard("Browser history");
		expect(history?.disabled).toBe(false);
		// Nothing a person reads on this row names the program.
		expect(history?.textContent).not.toMatch(/nogon|hister/i);
		expect(galleryCard("Slack")?.disabled).toBe(false);
	});
});

describe("the Spotlight gallery row", () => {
	it.each(["win32", "linux"])("%s: Connect is disabled and the row names Spotlight, not EventKit", (platform) => {
		render(platform);
		const card = galleryCard("Spotlight");
		expect(card).toBeDefined();
		expect(card?.disabled).toBe(true);
		const meta = card?.querySelector(".settings-app-card-status")?.textContent ?? "";
		expect(meta).toContain("macOS");
		expect(meta).toContain("Spotlight");
		expect(meta).not.toContain("EventKit");
	});

	it("Apple Calendar keeps its own EventKit sentence next to it", () => {
		render("win32");
		expect(galleryCard("Apple Calendar & Reminders")?.querySelector(".settings-app-card-status")?.textContent).toContain("EventKit");
	});

	it("macOS: Connect works and the row shows the Spotlight summary, not a lock note", () => {
		render("darwin");
		const card = galleryCard("Spotlight");
		expect(card?.disabled).toBe(false);
		expect(card?.querySelector(".settings-app-card-summary")?.textContent).toContain("Spotlight");
		expect(card?.querySelector(".settings-app-card-status")).toBeNull();
	});
});
