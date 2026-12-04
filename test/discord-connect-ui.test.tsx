// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppsPage, SourceDetailPage } from "../src/renderer/src/components/settings/AppsPages";
import type { AutoRagConfigSnapshot } from "../src/shared/settings-contract";
import type { DiscordChannelsResult, DiscordProbe } from "../src/shared/discord-channels";

const bridge = vi.hoisted(() => {
	const settings = { configSet: vi.fn(), configPatch: vi.fn(), discordProbe: vi.fn(), discordChannels: vi.fn(), sourcesList: vi.fn(), refreshScheduleApply: vi.fn() };
	Reflect.set(globalThis, "autorag", { platform: "darwin", settings });
	return { settings };
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const CHANNELS: DiscordChannelsResult = {
	ok: true,
	servers: [
		{
			id: "g-1",
			name: null,
			dm: false,
			channels: [
				{ id: "c-release", name: "release", kind: "channel", messages: 127, threadIds: ["t-folded"], preview: null },
				{ id: "c-general", name: "general", kind: "channel", messages: 40, threadIds: [], preview: null },
				{ id: "c-777", name: null, kind: "channel", messages: 2, threadIds: [], preview: "lunch at noon?" },
			],
		},
		{ id: "@me", name: null, dm: true, channels: [{ id: "d-1", name: "Alice", kind: "dm", messages: 9, threadIds: [], preview: null }] },
	],
};

const empty: AutoRagConfigSnapshot = { configPath: "/x/config.json", configExists: true, error: null, config: {} };

let host: HTMLDivElement;
let root: Root;

function setProbe(probe: DiscordProbe): void {
	bridge.settings.discordProbe.mockResolvedValue(probe);
}

beforeEach(() => {
	for (const fn of Object.values(bridge.settings)) fn.mockReset();
	bridge.settings.configSet.mockResolvedValue(empty);
	bridge.settings.configPatch.mockResolvedValue(empty);
	bridge.settings.discordChannels.mockResolvedValue(CHANNELS);
	bridge.settings.sourcesList.mockResolvedValue({ sources: [], local: { documentCount: null, updatedAt: null } });
	setProbe({ appInstalled: true });
	Reflect.set(globalThis, "autorag", { platform: "darwin", settings: bridge.settings, fs: { openUrl: vi.fn() } });
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	Reflect.deleteProperty(globalThis, "autorag");
});

async function renderApps(snapshot: AutoRagConfigSnapshot = empty, onOpenSource = vi.fn()): Promise<void> {
	await act(async () => root.render(<AppsPage snapshot={snapshot} onSaved={vi.fn()} sources={null} sourcesPending={false} onOpenSource={onOpenSource} />));
}

function discordRow(): HTMLElement | undefined {
	return [...host.querySelectorAll<HTMLElement>(".settings-list-row")].find((row) => row.querySelector(".settings-list-title")?.textContent === "Discord");
}

function checkbox(label: string): HTMLInputElement | null {
	const row = [...document.body.querySelectorAll<HTMLLabelElement>(".settings-discord-picker label.settings-discord-channel")].find((candidate) => candidate.textContent?.includes(label));
	return row?.querySelector("input[type=checkbox]") ?? null;
}

/** Servers start folded; open each one the way a user clicks its arrow. */
async function expandAll(): Promise<void> {
	for (const button of [...document.body.querySelectorAll<HTMLButtonElement>(".settings-discord-expand[aria-expanded='false']")]) {
		await act(async () => button.click());
	}
}

function serverBox(index: number): HTMLInputElement | null {
	return document.body.querySelectorAll<HTMLInputElement>(".settings-discord-server input[type=checkbox]")[index] ?? null;
}

describe("connecting Discord from Settings → 연결된 앱", () => {
	it("says the Discord app was found and connects without asking for a connection id", async () => {
		const onOpenSource = vi.fn();
		await renderApps(empty, onOpenSource);
		expect(discordRow()?.textContent).toContain("Discord 앱을 찾았어요");
		await act(async () => discordRow()?.querySelector("button")?.click());
		expect(document.body.querySelector(".settings-modal input:not([type=checkbox], [type=search])")).toBeNull();
		expect(bridge.settings.discordChannels).toHaveBeenCalledTimes(1);

		await expandAll();
		await act(async () => checkbox("release")?.click());
		await act(async () => checkbox("Alice")?.click());
		await act(async () => document.body.querySelector<HTMLButtonElement>(".settings-modal .settings-btn-primary")?.click());

		expect(bridge.settings.configSet).toHaveBeenCalledWith(["datasources", "discord"], { channels: { ids: ["c-release", "t-folded", "d-1"] } });
		expect(onOpenSource).toHaveBeenCalledWith("discord");
	});

	it("shows a spinner while the channels load", async () => {
		bridge.settings.discordChannels.mockReturnValue(new Promise(() => undefined));
		await renderApps();
		await act(async () => discordRow()?.querySelector("button")?.click());
		const status = document.body.querySelector(".settings-discord-picker [role=status]");
		expect(status?.textContent).toContain("불러오는 중");
		expect(status?.querySelector(".animate-spin")).not.toBeNull();
	});

	it("servers come first, folded; ticking a server takes all its channels and opens it to untick some", async () => {
		await renderApps();
		await act(async () => discordRow()?.querySelector("button")?.click());
		expect(checkbox("release")).toBeNull();
		await act(async () => serverBox(0)?.click());
		expect(checkbox("release")?.checked).toBe(true);
		expect(checkbox("general")?.checked).toBe(true);
		expect(checkbox("Alice")).toBeNull();
		await act(async () => checkbox("general")?.click());
		expect(serverBox(0)?.checked).toBe(false);
		expect(serverBox(0)?.indeterminate).toBe(true);
	});

	it("a channel Discord never named is shown by its latest message", async () => {
		await renderApps();
		await act(async () => discordRow()?.querySelector("button")?.click());
		await expandAll();
		const unnamed = [...document.body.querySelectorAll(".settings-discord-channel")].find((row) => row.textContent?.includes("lunch at noon?"));
		expect(unnamed?.textContent).toContain("이름 모를 채널");
	});

	it("nothing is saved until a channel is chosen", async () => {
		await renderApps();
		await act(async () => discordRow()?.querySelector("button")?.click());
		expect(document.body.querySelector<HTMLButtonElement>(".settings-modal .settings-btn-primary")?.disabled).toBe(true);
	});

	it("without the Discord app the row offers the download instead of a connection", async () => {
		setProbe({ appInstalled: false });
		await renderApps();
		expect(discordRow()?.textContent).toContain("Discord 앱을 설치하면");
		await act(async () => discordRow()?.querySelector("button")?.click());
		expect(bridge.settings.discordChannels).not.toHaveBeenCalled();
		expect((globalThis as unknown as { autorag: { fs: { openUrl: ReturnType<typeof vi.fn> } } }).autorag.fs.openUrl).toHaveBeenCalledWith("https://discord.com/download");
	});

	it("an existing Discord connection reopens the picker with its channels ticked and saves only the list", async () => {
		const connected: AutoRagConfigSnapshot = { ...empty, config: { datasources: { discord: { channels: { ids: ["c-general"] } } } } };
		await renderApps(connected);
		await act(async () => discordRow()?.querySelector("button")?.click());
		expect(checkbox("general")?.checked).toBe(true);
		await act(async () => checkbox("release")?.click());
		await act(async () => document.body.querySelector<HTMLButtonElement>(".settings-modal .settings-btn-primary")?.click());
		expect(bridge.settings.configPatch).toHaveBeenCalledWith([{ path: ["datasources", "discord", "channels", "ids"], value: ["c-release", "t-folded", "c-general"] }]);
		expect(bridge.settings.configSet).not.toHaveBeenCalled();
	});

	it("says what to do when Discord has no channels to offer yet", async () => {
		bridge.settings.discordChannels.mockResolvedValue({ ok: true, servers: [] });
		await renderApps();
		await act(async () => discordRow()?.querySelector("button")?.click());
		expect(document.body.querySelector(".settings-modal")?.textContent).toContain("Discord 앱에서");
	});
});

describe("a Discord connection's own page", () => {
	const connected: AutoRagConfigSnapshot = { ...empty, config: { datasources: { discord: { channels: { ids: ["c-release", "t-folded"] } } } } };

	it("shows the channels it reads, with a way to change them, and no server id or runtime fields", async () => {
		await act(async () => root.render(<SourceDetailPage snapshot={connected} onSaved={vi.fn()} alias="discord" sources={null} sourcesPending={false} setSources={vi.fn()} />));
		const row = host.querySelector<HTMLElement>("[data-settings-row='discord-channels']");
		expect(row?.textContent).toContain("고른 채널만");
		expect(host.textContent).not.toContain("길드");
		await act(async () => row?.querySelector("button")?.click());
		expect(checkbox("release")?.checked).toBe(true);
	});
});
