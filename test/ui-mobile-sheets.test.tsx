// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalModeMenu } from "../src/renderer/src/components/ApprovalModeMenu";
import { PhoneSettingsContext, SelectField } from "../src/renderer/src/components/settings/SelectField";
import { RulesBody } from "../src/renderer/src/mobile/rules";
import { EvidenceBody } from "../src/renderer/src/mobile/sheets";
import type { AutomationRule, AutomationsSnapshot } from "../src/shared/automation-contract";
import { setAppLanguage } from "../src/shared/i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let frame: HTMLDivElement;
let root: Root;

beforeEach(async () => {
	await setAppLanguage("ko");
	// The hosted desktop components find the phone frame by its class and portal their sheets into it.
	frame = document.createElement("div");
	frame.className = "phone-app";
	const host = document.createElement("div");
	frame.append(host);
	document.body.append(frame);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	frame.remove();
});

const render = (node: ReactElement): void => act(() => root.render(node));
const click = (element: Element | null): void => {
	if (!(element instanceof HTMLElement)) throw new Error("nothing to click");
	act(() => element.click());
};
const sheet = (id: string): HTMLElement | null => frame.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("the phone's bottom sheets for hosted desktop controls", () => {
	it("opens the file permission as a sheet in the phone frame and reports the chosen mode", () => {
		const onChange = vi.fn();
		render(<ApprovalModeMenu mode="readonly" onChange={onChange} phone />);
		const trigger = frame.querySelector("button[data-mode]");
		expect(trigger?.textContent).toBe("");
		expect(trigger?.getAttribute("aria-label")).toContain("읽기 전용");
		expect(sheet("phone-approval-sheet")).toBeNull();

		click(trigger);
		const rows = [...(sheet("phone-approval-sheet")?.querySelectorAll('[role="radio"]') ?? [])];
		expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual(["true", "false"]);
		expect(rows[1]?.textContent).toContain("전체 허용");
		expect(rows[1]?.querySelector("small")?.textContent?.length).toBeGreaterThan(0);

		click(rows[1] ?? null);
		expect(onChange).toHaveBeenCalledWith("full");
		expect(sheet("phone-approval-sheet")).toBeNull();
	});

	it("closes the permission sheet from the dimmed screen without changing the mode", () => {
		const onChange = vi.fn();
		render(<ApprovalModeMenu mode="full" onChange={onChange} phone />);
		click(frame.querySelector("button[data-mode]"));
		click(frame.querySelector(".phone-scrim"));
		expect(sheet("phone-approval-sheet")).toBeNull();
		expect(onChange).not.toHaveBeenCalled();
	});

	it("raises a Settings dropdown's options as a sheet inside the phone shell", () => {
		const onValueChange = vi.fn();
		render(
			<PhoneSettingsContext.Provider value={true}>
				<SelectField aria-label="화면 모드" value="light" options={[{ value: "light", label: "라이트" }, { value: "dark", label: "다크" }]} onValueChange={onValueChange} />
			</PhoneSettingsContext.Provider>,
		);
		const field = frame.querySelector(".select-field");
		expect(field?.textContent).toBe("라이트");
		click(field);
		expect(sheet("phone-select-sheet")?.getAttribute("aria-label")).toBe("화면 모드");
		click(sheet("phone-select-sheet")?.querySelector('[data-value="dark"]') ?? null);
		expect(onValueChange).toHaveBeenCalledWith("dark");
		expect(sheet("phone-select-sheet")).toBeNull();
	});
});

describe("an answer's sources on a phone", () => {
	const evidence = [
		{ number: 1, title: "plan.txt", summary: "", source: "/home/me/Documents/plan.txt", excerpts: ["The show opens in February."] },
		{ number: 2, title: "quote.txt", summary: "", source: "/home/me/Documents/quote.txt", excerpts: ["Two hundred posters."] },
	];
	const imageActions = { onOpenImage: vi.fn(), onOpenUrl: vi.fn() };

	it("opens the cited file from inside the chat sheet without a way to leave for its folder", () => {
		const onReveal = vi.fn();
		const onSelect = vi.fn();
		render(<EvidenceBody evidence={evidence} selected={2} onSelect={onSelect} onReveal={onReveal} imageActions={imageActions} />);
		const tabs = [...frame.querySelectorAll('.phone-ev-tabs [role="tab"]')];
		expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "true"]);
		click(tabs[0] ?? null);
		expect(onSelect).toHaveBeenCalledWith(1);
		const buttons = [...frame.querySelectorAll(".phone-btn-row button")];
		expect(buttons).toHaveLength(1);
		click(buttons[0] ?? null);
		expect(onReveal).toHaveBeenCalledWith("/home/me/Documents/quote.txt", ["Two hundred posters."]);
	});

	it("keeps the folder button where the source rises as its own sheet", () => {
		const onShowInFolder = vi.fn();
		render(<EvidenceBody evidence={evidence} selected={1} onSelect={vi.fn()} onReveal={vi.fn()} onShowInFolder={onShowInFolder} imageActions={imageActions} />);
		const buttons = [...frame.querySelectorAll(".phone-btn-row button")];
		expect(buttons).toHaveLength(2);
		click(buttons[0] ?? null);
		expect(onShowInFolder).toHaveBeenCalledWith("/home/me/Documents/plan.txt");
	});
});

describe("자동화 on a phone", () => {
	const rule = (id: string, enabled?: boolean): AutomationRule => ({
		id,
		...(enabled === undefined ? {} : { enabled }),
		paths: ["/home/me/Documents"],
		events: ["create"],
		include: ["**/*.pdf"],
		exclude: [],
		run: ["autorag", "search", "x"],
		appendFiles: true,
		debounceMs: 0,
		timeoutMs: 0,
		lastRun: null,
	});
	const snapshot = (running: boolean): AutomationsSnapshot => ({
		ready: true,
		rules: [rule("downloads-pdf-summary"), rule("receipts-sort", false)],
		daemon: { platform: "win32", installed: true, running },
		configPath: "",
		configError: null,
		error: null,
	} as AutomationsSnapshot);

	it("lists each automation with its own switch and nothing to add or open", () => {
		const onToggleRule = vi.fn();
		render(<RulesBody state={snapshot(true)} daemonBusy={false} machine="PC" onSetDaemon={vi.fn()} onToggleRule={onToggleRule} />);
		expect(frame.querySelector(".phone-section-head")?.textContent).toBe("자동화 (2)");
		const rows = [...frame.querySelectorAll('[data-testid="phone-rule"]')];
		expect(rows).toHaveLength(2);
		expect(rows.every((row) => row.tagName === "DIV")).toBe(true);
		const switches = rows.map((row) => row.querySelector('[role="switch"]'));
		expect(switches.map((item) => item?.getAttribute("aria-checked"))).toEqual(["true", "false"]);
		click(switches[1] ?? null);
		expect(onToggleRule).toHaveBeenCalledWith("receipts-sort");
		expect(frame.querySelector(".phone-big-btn")).toBeNull();
		expect(frame.querySelector(".phone-section-foot")?.textContent).toContain("PC");
	});

	it("locks the per-automation switches while background running is off", () => {
		render(<RulesBody state={snapshot(false)} daemonBusy={false} machine="Mac" onSetDaemon={vi.fn()} onToggleRule={vi.fn()} />);
		const switches = [...frame.querySelectorAll<HTMLButtonElement>('[data-testid="phone-rule"] [role="switch"]')];
		expect(switches.every((item) => item.disabled)).toBe(true);
	});
});
