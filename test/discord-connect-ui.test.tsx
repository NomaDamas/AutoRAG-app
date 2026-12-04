// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppsPage, SourceDetailPage } from "../src/renderer/src/components/settings/AppsPages";
import { ConnectAppPage } from "../src/renderer/src/components/settings/ConnectAppPage";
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
			name: "Sunflower Club",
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
const connected: AutoRagConfigSnapshot = { ...empty, config: { datasources: { discord: { channels: { ids: ["c-general"] } } } } };

let host: HTMLDivElement;
let root: Root;
let openUrl: ReturnType<typeof vi.fn>;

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
	openUrl = vi.fn();
	Reflect.set(globalThis, "autorag", { platform: "darwin", settings: bridge.settings, fs: { openUrl } });
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	Reflect.deleteProperty(globalThis, "autorag");
});

const card = (name: string): HTMLButtonElement | undefined =>
	[...host.querySelectorAll<HTMLButtonElement>(".settings-app-card")].find((candidate) => candidate.querySelector(".settings-app-card-name")?.textContent === name);

const primary = (): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>(".settings-connect-primary");

function channel(label: string): HTMLInputElement | null {
	const row = [...host.querySelectorAll<HTMLLabelElement>(".settings-discord-picker label.settings-discord-channel")].find((candidate) => candidate.textContent?.includes(label));
	return row?.querySelector("input[type=checkbox]") ?? null;
}

const serverBox = (index: number): HTMLInputElement | null => host.querySelectorAll<HTMLInputElement>(".settings-discord-server input[type=checkbox]")[index] ?? null;

async function expandAll(): Promise<void> {
	for (const button of [...host.querySelectorAll<HTMLButtonElement>(".settings-discord-expand[aria-expanded='false']")]) await act(async () => button.click());
}

async function renderApps(snapshot: AutoRagConfigSnapshot = empty, handlers: { onOpenSource?: () => void; onOpenTemplate?: () => void } = {}): Promise<void> {
	await act(async () =>
		root.render(<AppsPage snapshot={snapshot} onSaved={vi.fn()} sources={null} sourcesPending={false} onOpenSource={handlers.onOpenSource ?? vi.fn()} onOpenTemplate={handlers.onOpenTemplate ?? vi.fn()} />),
	);
}

async function renderConnect(onConnected = vi.fn()): Promise<void> {
	await act(async () => root.render(<ConnectAppPage snapshot={empty} onSaved={vi.fn()} template="discord" onConnected={onConnected} onBack={vi.fn()} />));
}

describe("the Discord card on 연결된 앱", () => {
	it("says the Discord app was found and opens Discord's own page, not a prompt", async () => {
		const onOpenTemplate = vi.fn();
		await renderApps(empty, { onOpenTemplate });
		expect(card("Discord")?.querySelector(".settings-app-card-status")?.textContent).toBe("Discord 앱 감지됨");
		await act(async () => card("Discord")?.click());
		expect(onOpenTemplate).toHaveBeenCalledWith("discord");
		expect(document.body.querySelector(".settings-modal")).toBeNull();
	});

	it("search keeps only the apps that match", async () => {
		await renderApps();
		const search = host.querySelector<HTMLInputElement>(".settings-apps-search input");
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "dis");
			search?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect([...host.querySelectorAll(".settings-app-card-name")].map((name) => name.textContent)).toEqual(["Discord"]);
	});

	it("once connected it says so and opens the connection", async () => {
		const onOpenSource = vi.fn();
		await renderApps(connected, { onOpenSource });
		expect(card("Discord")?.querySelector(".settings-app-card-status")?.textContent).toContain("연결됨");
		await act(async () => card("Discord")?.click());
		expect(onOpenSource).toHaveBeenCalledWith("discord");
	});
});

describe("Discord's connect page", () => {
	it("shows a spinner while the channels load", async () => {
		bridge.settings.discordChannels.mockReturnValue(new Promise(() => undefined));
		await renderConnect();
		const status = host.querySelector(".settings-discord-picker [role=status]");
		expect(status?.textContent).toContain("불러오는 중");
		expect(status?.querySelector(".animate-spin")).not.toBeNull();
	});

	it("asks for nothing to type: tick a server, then one button connects its channels", async () => {
		const onConnected = vi.fn();
		await renderConnect(onConnected);
		expect(host.querySelector(".settings-connect-crumb")?.textContent).toContain("Discord");
		expect(host.querySelector("input:not([type=checkbox], [type=search])")).toBeNull();
		expect(channel("release")).toBeNull();
		expect(primary()?.disabled).toBe(true);
		expect(primary()?.textContent).toBe("연결");
		await act(async () => serverBox(0)?.click());
		expect(channel("release")?.checked).toBe(true);
		expect(primary()?.textContent).toContain("채널 3개 연결");
		await act(async () => primary()?.click());
		expect(bridge.settings.configSet).toHaveBeenCalledWith(["datasources", "discord"], { channels: { ids: ["c-release", "t-folded", "c-general", "c-777"] } });
		expect(onConnected).toHaveBeenCalledWith("discord");
	});

	it("a partly ticked server shows the mixed state, and an unnamed channel shows its latest message", async () => {
		await renderConnect();
		await expandAll();
		await act(async () => channel("general")?.click());
		expect(serverBox(0)?.indeterminate).toBe(true);
		const unnamed = [...host.querySelectorAll(".settings-discord-channel")].find((row) => row.textContent?.includes("lunch at noon?"));
		expect(unnamed?.textContent).toContain("이름 모를 채널");
	});

	it("without the Discord app the one action is installing it", async () => {
		setProbe({ appInstalled: false });
		await renderConnect();
		expect(bridge.settings.discordChannels).not.toHaveBeenCalled();
		expect(primary()?.textContent).toContain("설치");
		await act(async () => primary()?.click());
		expect(openUrl).toHaveBeenCalledWith("https://discord.com/download");
	});

	it("says what to do when Discord has no channels to offer yet", async () => {
		bridge.settings.discordChannels.mockResolvedValue({ ok: true, servers: [] });
		await renderConnect();
		expect(host.textContent).toContain("Discord 앱에서");
	});
});

describe("a Discord connection's own page", () => {
	it("edits the channels in place and saves only the list", async () => {
		await act(async () => root.render(<SourceDetailPage snapshot={connected} onSaved={vi.fn()} alias="discord" sources={null} sourcesPending={false} setSources={vi.fn()} />));
		expect(document.body.querySelector(".settings-modal")).toBeNull();
		expect(host.textContent).not.toContain("길드");
		expect(channel("general")?.checked).toBe(true);
		const save = host.querySelector<HTMLButtonElement>("[data-action='discord-save']");
		expect(save?.disabled).toBe(true);
		await act(async () => channel("release")?.click());
		expect(save?.disabled).toBe(false);
		await act(async () => save?.click());
		expect(bridge.settings.configPatch).toHaveBeenCalledWith([{ path: ["datasources", "discord", "channels", "ids"], value: ["c-release", "t-folded", "c-general"] }]);
	});
});
