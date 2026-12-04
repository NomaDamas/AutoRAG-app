// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GmailSendSection } from "../src/renderer/src/components/settings/GmailSendSection";
import type { GmailConnectResult, GmailStatus } from "../src/shared/gmail-contract";
import { setAppLanguage, t } from "../src/shared/i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const off: GmailStatus = { connected: false, email: null, canConnect: true };
const on: GmailStatus = { connected: true, email: "me@gmail.com", canConnect: true };

let host: HTMLDivElement;
let root: Root;
const status = vi.fn<() => Promise<GmailStatus>>();
const connect = vi.fn<() => Promise<GmailConnectResult>>();
const cancel = vi.fn(async () => undefined);
const disconnect = vi.fn<() => Promise<GmailStatus>>();

beforeEach(async () => {
	await setAppLanguage("en");
	for (const mock of [status, connect, cancel, disconnect]) mock.mockReset();
	cancel.mockResolvedValue(undefined);
	Reflect.set(globalThis, "autorag", { gmail: { status, connect, cancel, disconnect } });
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	Reflect.deleteProperty(globalThis, "autorag");
});

async function show(): Promise<void> {
	await act(async () => {
		root.render(<GmailSendSection />);
	});
}

function button(label: string): HTMLButtonElement | undefined {
	return [...host.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
}

const buttons = () => [...host.querySelectorAll("button")].map((candidate) => candidate.textContent?.trim());

describe("Settings: Send mail with Gmail", () => {
	it("not connected: names the service and offers Connect, nothing else", async () => {
		status.mockResolvedValue(off);
		await show();
		expect(host.textContent).toContain(t("settingsSources.gmail.title"));
		expect(buttons()).toEqual([t("settingsSources.gmail.connect")]);
		expect(host.querySelector("svg")).toBeNull();
	});

	it("connected: shows the address and only Disconnect", async () => {
		status.mockResolvedValue(on);
		await show();
		expect(host.textContent).toContain("me@gmail.com");
		expect(buttons()).toEqual([t("settingsSources.gmail.disconnect")]);
	});

	it("Connect shows that Google is being waited for, with a Cancel, until the person has answered", async () => {
		status.mockResolvedValue(off);
		let answer: (result: GmailConnectResult) => void = () => undefined;
		connect.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		await show();
		await act(async () => button(t("settingsSources.gmail.connect"))?.click());
		expect(host.textContent).toContain(t("settingsSources.gmail.waiting"));
		expect(buttons()).toEqual([t("common.cancel")]);
		await act(async () => answer({ ok: true, status: on }));
		expect(host.textContent).toContain("me@gmail.com");
		expect(host.textContent).not.toContain(t("settingsSources.gmail.waiting"));
		expect(buttons()).toEqual([t("settingsSources.gmail.disconnect")]);
	});

	it("Cancel stops the wait and goes back to Connect without an error", async () => {
		status.mockResolvedValue(off);
		connect.mockImplementation(
			() =>
				new Promise((resolve) =>
					cancel.mockImplementationOnce(async () => {
						resolve({ ok: false, code: "cancelled", message: "The login was cancelled." });
						return undefined;
					}),
				),
		);
		await show();
		await act(async () => button(t("settingsSources.gmail.connect"))?.click());
		await act(async () => button(t("common.cancel"))?.click());
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(buttons()).toEqual([t("settingsSources.gmail.connect")]);
		expect(host.querySelector('[role="alert"]')).toBeNull();
	});

	it("shows what Google said when the login fails, and lets the person try again", async () => {
		status.mockResolvedValue(off);
		connect.mockResolvedValue({ ok: false, code: "failed", message: "You did not allow access, so nothing was connected." });
		await show();
		await act(async () => button(t("settingsSources.gmail.connect"))?.click());
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("You did not allow access");
		expect(buttons()).toEqual([t("settingsSources.gmail.connect")]);
	});

	it("Disconnect removes the login and goes back to Connect", async () => {
		status.mockResolvedValue(on);
		disconnect.mockResolvedValue(off);
		await show();
		await act(async () => button(t("settingsSources.gmail.disconnect"))?.click());
		expect(disconnect).toHaveBeenCalledTimes(1);
		expect(buttons()).toEqual([t("settingsSources.gmail.connect")]);
		expect(host.textContent).not.toContain("me@gmail.com");
	});

	it("a build with no Google client says so in the page and cannot start a login", async () => {
		status.mockResolvedValue({ ...off, canConnect: false });
		await show();
		expect(host.textContent).toContain(t("settingsSources.gmail.noClient"));
		const only = host.querySelector("button");
		expect(only === null || (only as HTMLButtonElement).disabled).toBe(true);
		expect(connect).not.toHaveBeenCalled();
	});

	it("a status that cannot be read is shown as an error, not a crash", async () => {
		status.mockRejectedValue(new Error("boom"));
		await show();
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("boom");
	});
});
