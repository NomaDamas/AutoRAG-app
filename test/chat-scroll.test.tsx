// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CHAT_FOLLOW_THRESHOLD_PX,
	clampChatScrollTop,
	distanceFromChatBottom,
	followChatScrollTarget,
	isAwayFromChatBottom,
	maxChatScrollTop,
} from "../src/renderer/src/state/chat-scroll";
import { AiSearchPanel, type AiDockHandle } from "../src/renderer/src/components/AiSearchPanel";
import { InspectorChatView } from "../src/renderer/src/components/InspectorChat";
import { SidebarChatShell } from "../src/renderer/src/components/SidebarChat";
import type { InspectorChatTab } from "../src/renderer/src/state/inspector-chat";
import { setAppLanguage } from "../src/shared/i18n";

// AiSearchPanel caches `window.autorag` at module evaluation time; hoisted setup installs the bridge before imports.
const bridge = vi.hoisted(() => {
	const listeners = new Set<(event: unknown) => void>();
	const started: { searchId: string; chatId: string }[] = [];
	const autorag = {
		platform: "darwin",
		search: {
			onEvent: (cb: (event: unknown) => void) => {
				listeners.add(cb);
				return () => listeners.delete(cb);
			},
			start: async (searchId: string, chatId: string) => {
				started.push({ searchId, chatId });
			},
			cancel: async () => {},
			steer: async () => false,
			historyList: async () => [],
			historySearch: async () => [],
			historyGet: async () => null,
			pasteImage: async () => null,
		},
		interaction: {
			getMode: async () => "readonly",
			setMode: async (mode: string) => mode,
			pending: async () => [],
			onMode: () => () => {},
			onRequest: () => () => {},
			onClosed: () => () => {},
			respond: async () => {},
		},
		voice: undefined,
		pathForFile: () => "",
	};
	Reflect.set(globalThis, "autorag", autorag);
	return { listeners, started };
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

describe("chat scroll math clamps overscroll and avoids redundant writes", () => {
	it("computes maxChatScrollTop safely with and without overflow", () => {
		expect(maxChatScrollTop({ scrollHeight: 549, clientHeight: 549 })).toBe(0);
		expect(maxChatScrollTop({ scrollHeight: 300, clientHeight: 549 })).toBe(0);
		expect(maxChatScrollTop({ scrollHeight: 1400, clientHeight: 549 })).toBe(851);
		expect(maxChatScrollTop({ scrollHeight: Number.NaN, clientHeight: 500 })).toBe(0);
	});

	it("clamps negative and past-bottom macOS overscroll offsets into [0, max]", () => {
		expect(clampChatScrollTop({ scrollTop: -64, scrollHeight: 1200, clientHeight: 500 })).toBe(0);
		expect(clampChatScrollTop({ scrollTop: 950, scrollHeight: 1200, clientHeight: 500 })).toBe(700);
		expect(clampChatScrollTop({ scrollTop: 120, scrollHeight: 500, clientHeight: 500 })).toBe(0);
	});

	it("computes distanceFromChatBottom and isAwayFromChatBottom cleanly across overscroll", () => {
		expect(distanceFromChatBottom({ scrollTop: 950, scrollHeight: 1200, clientHeight: 500 })).toBe(0);
		expect(isAwayFromChatBottom({ scrollTop: 950, scrollHeight: 1200, clientHeight: 500 })).toBe(false);
		expect(isAwayFromChatBottom({ scrollTop: 700 - CHAT_FOLLOW_THRESHOLD_PX, scrollHeight: 1200, clientHeight: 500 })).toBe(false);
		expect(isAwayFromChatBottom({ scrollTop: 700 - CHAT_FOLLOW_THRESHOLD_PX - 1, scrollHeight: 1200, clientHeight: 500 })).toBe(true);
		expect(isAwayFromChatBottom({ scrollTop: -30, scrollHeight: 400, clientHeight: 500 })).toBe(false);
	});

	it("returns null while thinking with no overflow and scrollTop already 0", () => {
		expect(followChatScrollTarget({ scrollTop: 0, scrollHeight: 549, clientHeight: 549 })).toBeNull();
	});

	it("snaps stray non-zero scrollTop back to 0 when there is no overflow", () => {
		expect(followChatScrollTarget({ scrollTop: 180, scrollHeight: 549, clientHeight: 549 })).toBe(0);
		expect(followChatScrollTarget({ scrollTop: -24, scrollHeight: 549, clientHeight: 549 })).toBe(0);
	});

	it("targets exact maxScrollTop (never scrollHeight) when streaming content grows", () => {
		expect(followChatScrollTarget({ scrollTop: 200, scrollHeight: 1200, clientHeight: 500 })).toBe(700);
		expect(followChatScrollTarget({ scrollTop: 700, scrollHeight: 1200, clientHeight: 500 })).toBeNull();
		expect(followChatScrollTarget({ scrollTop: 699.5, scrollHeight: 1200, clientHeight: 500 })).toBeNull();
	});

	it("snaps overscrolled scrollTop past max back to exact maxScrollTop", () => {
		expect(followChatScrollTarget({ scrollTop: 950, scrollHeight: 1200, clientHeight: 500 })).toBe(700);
	});
});

function mockScrollMetrics(el: HTMLElement, metrics: { scrollHeight: number; clientHeight: number; initialScrollTop?: number }): {
	readonly sets: number[];
	setGeometry: (next: { scrollHeight: number; clientHeight: number }) => void;
	setRawScrollTop: (value: number) => void;
} {
	let scrollHeight = metrics.scrollHeight;
	let clientHeight = metrics.clientHeight;
	let scrollTop = metrics.initialScrollTop ?? 0;
	const sets: number[] = [];
	Object.defineProperties(el, {
		scrollHeight: { configurable: true, get: () => scrollHeight },
		clientHeight: { configurable: true, get: () => clientHeight },
		scrollTop: {
			configurable: true,
			get: () => scrollTop,
			set: (value: number) => {
				sets.push(value);
				scrollTop = value;
			},
		},
	});
	return {
		sets,
		setGeometry: (next) => {
			scrollHeight = next.scrollHeight;
			clientHeight = next.clientHeight;
		},
		setRawScrollTop: (value) => {
			scrollTop = value;
		},
	};
}

describe("chat scroll containers clamp scrollTop during thinking, streaming, and overscroll", () => {
	const noop = (): void => {};
	let host: HTMLDivElement;
	let root: Root;

	beforeEach(async () => {
		await setAppLanguage("ko");
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
	});

	afterEach(() => {
		act(() => root.unmount());
		host.remove();
	});

	it("SidebarChatShell pins to exact maxScrollTop (never scrollHeight) and clamps overscroll on scroll events", () => {
		const renderShell = (followKey: string, running: boolean): void => {
			act(() =>
				root.render(
					<SidebarChatShell running={running} followKey={followKey} footer={<footer className="customizer-panel__foot" />}>
						<div className="customizer-panel__turns">{followKey}</div>
					</SidebarChatShell>,
				),
			);
		};

		renderShell("turn-1:thinking", true);
		const body = host.querySelector<HTMLDivElement>(".customizer-panel__body")!;
		const scrollToSpy = vi.fn();
		body.scrollTo = scrollToSpy;
		const tracked = mockScrollMetrics(body, { scrollHeight: 500, clientHeight: 500, initialScrollTop: 0 });

		// Thinking update with no overflow: should not write scrollTop = 500.
		renderShell("turn-1:thinking:2", true);
		expect(tracked.sets).toEqual([]);

		// Streaming expands scrollHeight to 1200 -> maxScrollTop is 700 (not 1200).
		tracked.setGeometry({ scrollHeight: 1200, clientHeight: 500 });
		renderShell("turn-1:stream:1", true);
		expect(tracked.sets.at(-1)).toBe(700);
		expect(body.scrollTop).toBe(700);

		// Simulate macOS trackpad overscroll past bottom during streaming -> clamped back to 700.
		tracked.setRawScrollTop(880);
		act(() => {
			body.dispatchEvent(new Event("scroll"));
		});
		expect(body.scrollTop).toBe(700);

		// Scroll up > 120px, then click ScrollToBottomButton -> smooth-scrolls to exact 700 (not 1200).
		tracked.setRawScrollTop(200);
		act(() => {
			body.dispatchEvent(new Event("scroll"));
		});
		const jumpBtn = host.querySelector<HTMLButtonElement>('button[data-action="scroll-to-bottom"]');
		expect(jumpBtn).not.toBeNull();
		act(() => {
			jumpBtn!.click();
		});
		expect(scrollToSpy).toHaveBeenCalledWith({ top: 700, behavior: "smooth" });
	});

	it("AiSearchPanel pins to exact maxScrollTop during thinking and streaming and clamps past-bottom overscroll", async () => {
		bridge.listeners.clear();
		bridge.started.length = 0;

		let dockHandle: AiDockHandle | null = null;
		await act(async () => {
			root.render(
				<AiSearchPanel
					ref={(handle) => {
						dockHandle = handle;
					}}
					active
					visible
					selectedEvidence={null}
					onSelectEvidence={noop}
					onPublish={noop}
					imageActions={{ onOpenImage: noop, onOpenUrl: noop }}
					language="ko"
					onOpenSettings={noop}
					onOpenSource={noop}
				/>,
			);
			await Promise.resolve();
		});
		const body = host.querySelector<HTMLDivElement>(".ai-body")!;
		const scrollToSpy = vi.fn();
		body.scrollTo = scrollToSpy;
		const tracked = mockScrollMetrics(body, { scrollHeight: 549, clientHeight: 549, initialScrollTop: 0 });

		act(() => {
			dockHandle!.sendQuery("테스트 질문");
		});
		expect(bridge.started.length).toBe(1);
		const { searchId } = bridge.started[0]!;

		// Progress updates during thinking with no overflow must not write scrollTop = 549.
		act(() => {
			for (const cb of bridge.listeners) cb({ type: "progress", searchId, text: "파일을 읽는 중..." });
		});
		expect(tracked.sets).toEqual([]);
		expect(body.scrollTop).toBe(0);

		// Overscroll during thinking (no overflow) snaps straight back to 0.
		tracked.setRawScrollTop(120);
		act(() => {
			body.dispatchEvent(new Event("scroll"));
		});
		expect(body.scrollTop).toBe(0);

		// Streaming expands scrollHeight to 1400 -> maxScrollTop is 851 (never 1400).
		tracked.setGeometry({ scrollHeight: 1400, clientHeight: 549 });
		act(() => {
			for (const cb of bridge.listeners) cb({ type: "quick-draft", searchId, text: "긴 스트리밍 답변..." });
		});
		expect(tracked.sets.at(-1)).toBe(851);
		expect(body.scrollTop).toBe(851);

		// Continuous downward trackpad overscroll during streaming -> clamped back to 851.
		tracked.setRawScrollTop(1100);
		act(() => {
			body.dispatchEvent(new Event("scroll"));
		});
		expect(body.scrollTop).toBe(851);

		// Scrolling up shows ScrollToBottomButton and clicking it smooth-scrolls to 851 (not 1400).
		tracked.setRawScrollTop(200);
		act(() => {
			body.dispatchEvent(new Event("scroll"));
		});
		const jumpBtn = host.querySelector<HTMLButtonElement>('button[data-action="scroll-to-bottom"]');
		expect(jumpBtn).not.toBeNull();
		act(() => {
			jumpBtn!.click();
		});
		expect(scrollToSpy).toHaveBeenCalledWith({ top: 851, behavior: "smooth" });
	});

	it("InspectorChatView pins to exact maxScrollTop during streaming and clamps past-bottom scroll", () => {
		const makeTab = (quickDraft: string): InspectorChatTab => ({
			mode: "chat",
			seenAt: 0,
			dismissed: [],
			queued: [],
			chat: {
				chatId: "chat-scroll-1",
				updatedAt: 0,
				turns: [
					{
						question: "질문",
						attachments: [],
						quick: null,
						deep: null,
						quickDraft,
						deepDraft: "",
						deepElapsed: null,
						startedAt: 1,
						progress: "생각하는 중",
						error: null,
						stopped: false,
						steers: [],
						revisions: [],
					},
				],
			},
		});

		const renderChat = (quickDraft: string): void => {
			act(() =>
				root.render(
					<InspectorChatView
						tab={makeTab(quickDraft)}
						targetName="doc.md"
						pending={[]}
						running
						imageActions={{ onOpenImage: noop, onOpenUrl: noop }}
						request={null}
						onAsk={() => true}
						onSteer={() => false}
						onQueue={noop}
						onUnqueue={noop}
						onStop={noop}
						onBack={noop}
						onNewChat={noop}
						onExpand={noop}
						onOpenChat={noop}
						onDismiss={noop}
						onReveal={noop}
						onPreview={noop}
					/>,
				),
			);
		};

		renderChat("");
		const body = host.querySelector<HTMLDivElement>(".inspector-chat .overflow-y-auto")!;
		const tracked = mockScrollMetrics(body, { scrollHeight: 600, clientHeight: 600, initialScrollTop: 0 });

		// Streaming chunk arrives and overflows to 1350px -> maxScrollTop is 750 (not 1350).
		tracked.setGeometry({ scrollHeight: 1350, clientHeight: 600 });
		renderChat("스트리밍 본문...");
		expect(tracked.sets.at(-1)).toBe(750);
		expect(body.scrollTop).toBe(750);

		// Overscrolled past bottom -> clamped back to 750.
		tracked.setRawScrollTop(940);
		act(() => {
			body.dispatchEvent(new Event("scroll"));
		});
		expect(body.scrollTop).toBe(750);
	});
});
