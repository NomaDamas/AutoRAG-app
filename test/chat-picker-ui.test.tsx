// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceDetailPage } from "../src/renderer/src/components/settings/AppsPages";
import { ConnectAppPage } from "../src/renderer/src/components/settings/ConnectAppPage";
import type { AutoRagConfigSnapshot } from "../src/shared/settings-contract";
import type { ChatListResult } from "../src/shared/chat-channels";

const bridge = vi.hoisted(() => {
	const settings = { configSet: vi.fn(), configPatch: vi.fn(), chatProbe: vi.fn(), chatList: vi.fn(), sourcesList: vi.fn(), refreshScheduleApply: vi.fn() };
	Reflect.set(globalThis, "autorag", { platform: "darwin", settings });
	return { settings };
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const TELEGRAM: ChatListResult = {
	ok: true,
	groups: [
		{
			id: "",
			name: null,
			dm: false,
			channels: [
				{ id: "100", name: "Family", preview: null, kind: "chat", messages: 3, threadIds: [] },
				{ id: "200", name: "Work", preview: null, kind: "chat", messages: 2, threadIds: [] },
				{ id: "300", name: null, preview: "who is this?", kind: "chat", messages: 1, threadIds: [] },
			],
		},
	],
};

const SLACK: ChatListResult = {
	ok: true,
	groups: [
		{
			id: "T1",
			name: "Acme",
			dm: false,
			channels: [
				{ id: "C1", name: "general", preview: null, kind: "channel", messages: 9, threadIds: [] },
				{ id: "D1", name: "jeffrey", preview: null, kind: "dm", messages: 2, threadIds: [] },
			],
		},
	],
};

const empty: AutoRagConfigSnapshot = { configPath: "/x/config.json", configExists: true, error: null, config: {} };

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
	for (const fn of Object.values(bridge.settings)) fn.mockReset();
	bridge.settings.configSet.mockResolvedValue(empty);
	bridge.settings.configPatch.mockResolvedValue(empty);
	bridge.settings.chatProbe.mockResolvedValue({ appInstalled: true });
	bridge.settings.chatList.mockImplementation(async (type: string) => (type === "slack" ? SLACK : TELEGRAM));
	bridge.settings.sourcesList.mockResolvedValue({ sources: [], local: { documentCount: null, updatedAt: null } });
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

const primary = (): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>(".settings-connect-primary");

function chat(label: string): HTMLInputElement | null {
	const row = [...host.querySelectorAll<HTMLLabelElement>(".settings-chat-picker label.settings-chat-row")].find((candidate) => candidate.textContent?.includes(label));
	return row?.querySelector("input[type=checkbox]") ?? null;
}

async function renderConnect(template: string, onConnected = vi.fn()): Promise<void> {
	await act(async () => root.render(<ConnectAppPage snapshot={empty} onSaved={vi.fn()} template={template} onConnected={onConnected} onBack={vi.fn()} />));
}

describe("picking chats on a messenger's connect page", () => {
	it("Telegram lists its chats directly, with no server level, and connects only the ticked ones", async () => {
		const onConnected = vi.fn();
		await renderConnect("telegram", onConnected);
		expect(bridge.settings.chatList).toHaveBeenCalledWith("telegram");
		expect(host.querySelector(".settings-chat-group-head")).toBeNull();
		expect(host.querySelector(".settings-connect-section-title")?.textContent).toBe("읽을 대화방");
		expect(primary()?.disabled).toBe(true);
		await act(async () => chat("who is this?")?.click());
		await act(async () => chat("Family")?.click());
		expect(host.textContent).toContain("이름 모를 대화방");
		expect(primary()?.textContent).toBe("대화방 2개 연결");
		await act(async () => primary()?.click());
		expect(bridge.settings.configSet).toHaveBeenCalledWith(["datasources", "telegram"], { channels: { ids: ["100", "300"] } });
		expect(onConnected).toHaveBeenCalledWith("telegram");
	});

	it("Slack groups by workspace and keeps its wiretap default next to the picked channels", async () => {
		await renderConnect("slack");
		expect(host.querySelector(".settings-chat-group-head")?.textContent).toContain("Acme");
		await act(async () => host.querySelector<HTMLInputElement>(".settings-chat-group-head input[type=checkbox]")?.click());
		expect(primary()?.textContent).toBe("채널 2개 연결");
		await act(async () => primary()?.click());
		expect(bridge.settings.configSet).toHaveBeenCalledWith(["datasources", "slack"], { connector: { syncSource: "wiretap" }, channels: { ids: ["C1", "D1"] } });
	});

	it("an app with nothing archived yet still connects, reading every chat once they arrive", async () => {
		bridge.settings.chatList.mockResolvedValue({ ok: true, groups: [] });
		await renderConnect("whatsapp");
		expect(host.textContent).toContain("WhatsApp 앱에서");
		expect(primary()?.disabled).toBe(false);
		expect(primary()?.textContent).toBe("연결");
		await act(async () => primary()?.click());
		expect(bridge.settings.configSet).toHaveBeenCalledWith(["datasources", "whatsapp"], {});
	});

	it("without the app the one action is installing it", async () => {
		bridge.settings.chatProbe.mockResolvedValue({ appInstalled: false });
		await renderConnect("kakao");
		expect(bridge.settings.chatList).not.toHaveBeenCalled();
		expect(primary()?.textContent).toContain("설치");
	});
});

describe("a messenger connection's own page", () => {
	it("edits the chats in place and saves only the list", async () => {
		const snapshot: AutoRagConfigSnapshot = { ...empty, config: { datasources: { whatsapp: { channels: { ids: ["200"] } } } } };
		await act(async () => root.render(<SourceDetailPage snapshot={snapshot} onSaved={vi.fn()} alias="whatsapp" sources={null} sourcesPending={false} setSources={vi.fn()} />));
		expect(bridge.settings.chatList).toHaveBeenCalledWith("whatsapp");
		expect(chat("Work")?.checked).toBe(true);
		const save = host.querySelector<HTMLButtonElement>("[data-action='chats-save']");
		expect(save?.disabled).toBe(true);
		await act(async () => chat("Family")?.click());
		await act(async () => save?.click());
		expect(bridge.settings.configPatch).toHaveBeenCalledWith([{ path: ["datasources", "whatsapp", "channels", "ids"], value: ["100", "200"] }]);
	});
});

describe("a connection's page keeps only the settings a person sets", () => {
	async function renderSource(alias: string, entry: Record<string, unknown>): Promise<string[]> {
		const snapshot = { ...empty, config: { datasources: { [alias]: entry } } } as AutoRagConfigSnapshot;
		await act(async () => root.render(<SourceDetailPage snapshot={snapshot} onSaved={vi.fn()} alias={alias} sources={null} sourcesPending={false} setSources={vi.fn()} />));
		return [...host.querySelectorAll(".linear-row-name")].map((name) => name.textContent ?? "");
	}

	it("a messenger shows no runtime knobs", async () => {
		for (const alias of ["telegram", "kakao", "slack"]) {
			const rows = await renderSource(alias, {});
			for (const knob of ["실행 파일 경로", "데이터베이스 경로", "설정 파일 경로", "환경 변수", "타임아웃 (ms)", "워크스페이스 id", "데이터 디렉터리"]) expect(rows).not.toContain(knob);
		}
	});

	it("a folder or list source shows only what it reads", async () => {
		const obsidian = await renderSource("obsidian", { connector: { vaultPath: "/notes" } });
		expect(obsidian).toContain("보관함 경로");
		const rss = await renderSource("rss", {});
		expect(rss).toContain("피드");
		expect(rss).not.toContain("피드당 최대 항목");
		const github = await renderSource("github", {});
		expect(github).toContain("저장소 (owner/repo)");
		expect(github).not.toContain("토큰 환경 변수 이름");
	});
});
