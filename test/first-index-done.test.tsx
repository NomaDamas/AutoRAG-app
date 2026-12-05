// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FirstIndexDone, resetFirstIndexDoneForTests } from "../src/renderer/src/first-run/FirstIndexDone";
import { setAppLanguage } from "../src/shared/i18n";
import type { SetupStatus } from "../src/shared/onboarding-contract";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const status = (patch: Partial<SetupStatus>): SetupStatus => ({
	stage: "indexing",
	progress: 50,
	remainingMinutes: null,
	totalFiles: 1284,
	processedFiles: 600,
	recentFile: null,
	excludedFolders: 0,
	demo: null,
	error: null,
	startedAt: null,
	finishedAt: null,
	...patch,
});

let listeners: ((next: SetupStatus) => void)[] = [];
let current: SetupStatus;
let container: HTMLDivElement;
let root: Root;

function emit(next: SetupStatus): void {
	current = next;
	act(() => {
		for (const listener of listeners) listener(next);
	});
}

async function mount(props: { covered?: boolean; hold?: boolean; onAsk?: () => void }): Promise<void> {
	await act(async () => {
		root.render(<FirstIndexDone covered={props.covered ?? false} hold={props.hold ?? false} onAsk={props.onAsk ?? vi.fn()} />);
	});
}

const card = (): HTMLElement | null => container.querySelector("[data-role='first-index-done']");

beforeEach(async () => {
	await setAppLanguage("ko");
	resetFirstIndexDoneForTests();
	listeners = [];
	current = status({});
	Reflect.set(window, "autorag", {
		onboarding: {
			status: () => Promise.resolve(current),
			onProgress: (listener: (next: SetupStatus) => void) => {
				listeners.push(listener);
				return () => {
					listeners = listeners.filter((candidate) => candidate !== listener);
				};
			},
		},
	});
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
	Reflect.deleteProperty(window, "autorag");
});

describe("FirstIndexDone", () => {
	it("shows once the first index finishes while the person is in the app, with the file count", async () => {
		await mount({});
		expect(card()).toBeNull();
		emit(status({ stage: "ready", progress: 100, processedFiles: 1284 }));
		expect(card()?.textContent).toContain("파일을 모두 읽었습니다");
		expect(card()?.textContent).toContain("파일 1,284개를 읽었습니다");
	});

	it("물어보기 closes the card and asks the app to open the AI 에이전트 tab", async () => {
		const onAsk = vi.fn();
		await mount({ onAsk });
		emit(status({ stage: "ready", progress: 100 }));
		act(() => (card()?.querySelector("[data-action='ask']") as HTMLButtonElement).click());
		expect(onAsk).toHaveBeenCalledTimes(1);
		expect(card()).toBeNull();
	});

	it("닫기 closes it without asking", async () => {
		const onAsk = vi.fn();
		await mount({ onAsk });
		emit(status({ stage: "ready", progress: 100 }));
		act(() => (card()?.querySelector("[data-action='close']") as HTMLButtonElement).click());
		expect(onAsk).not.toHaveBeenCalled();
		expect(card()).toBeNull();
	});

	it("stays away when the onboarding's own ready screen covered the window", async () => {
		await mount({ covered: true });
		emit(status({ stage: "ready", progress: 100 }));
		await mount({ covered: false });
		expect(card()).toBeNull();
	});

	it("waits for the tour or sign-in to go before it shows", async () => {
		await mount({ hold: true });
		emit(status({ stage: "ready", progress: 100 }));
		expect(card()).toBeNull();
		await mount({ hold: false });
		expect(card()).not.toBeNull();
	});

	it("never shows for an index that was already finished, or a second time", async () => {
		current = status({ stage: "ready", progress: 100 });
		await mount({});
		expect(card()).toBeNull();
		emit(status({ stage: "indexing" }));
		emit(status({ stage: "ready", progress: 100 }));
		expect(card()).not.toBeNull();
		act(() => root.unmount());
		root = createRoot(container);
		current = status({ stage: "indexing" });
		await mount({});
		emit(status({ stage: "ready", progress: 100 }));
		expect(card()).toBeNull();
	});
});
