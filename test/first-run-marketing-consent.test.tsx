// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignInSheet } from "../src/renderer/src/first-run/FirstRun";
import { setAppLanguage } from "../src/shared/i18n";
import type { AccountStatus } from "../src/shared/account-contract";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const signedOut = { state: "signedOut", account: null, error: null, offline: false, baseUrl: "https://api.dazziapp.com" } as unknown as AccountStatus;
const signedIn = { ...signedOut, state: "signedIn", account: { email: "person@example.com" } } as unknown as AccountStatus;

let container: HTMLDivElement;
let root: Root;
let account: Record<string, ReturnType<typeof vi.fn>>;

function setInput(selector: string, value: string): void {
	const input = container.querySelector<HTMLInputElement>(selector);
	if (input === null) throw new Error(`no ${selector}`);
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function signInWithEmail(): Promise<void> {
	setInput('input[type="email"]', "person@example.com");
	await act(async () => container.querySelector<HTMLButtonElement>('[data-signin="email"]')?.click());
	setInput('input[autocomplete="one-time-code"]', "054810");
	await act(async () => container.querySelector<HTMLFormElement>(".fr-signin-form")?.requestSubmit());
}

beforeEach(async () => {
	await setAppLanguage("en");
	account = {
		status: vi.fn(async () => signedOut),
		onChanged: vi.fn(() => () => undefined),
		sendEmailOtp: vi.fn(async (email: string) => ({ ok: true, email, expiresInSeconds: 600 })),
		verifyEmailOtp: vi.fn(async () => signedIn),
		setMarketingConsent: vi.fn(async (subscribed: boolean) => ({ subscribed, updatedAt: "2026-12-04T06:00:00.000Z" })),
	};
	Reflect.set(globalThis, "autorag", { platform: "darwin", account });
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	await act(async () => root.render(<SignInSheet platform="darwin" onFinish={() => undefined} />));
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
	Reflect.deleteProperty(globalThis, "autorag");
	vi.restoreAllMocks();
});

describe("sign-in sheet marketing email opt-in", () => {
	it("offers an optional box that starts unticked", () => {
		const box = container.querySelector<HTMLInputElement>('[data-consent="marketing"]');
		expect(box).not.toBeNull();
		expect(box?.checked).toBe(false);
	});

	it("records the opt-in on the account once sign-in finishes when the box was ticked", async () => {
		await act(async () => container.querySelector<HTMLInputElement>('[data-consent="marketing"]')?.click());
		await signInWithEmail();

		expect(account.verifyEmailOtp).toHaveBeenCalled();
		expect(account.setMarketingConsent).toHaveBeenCalledTimes(1);
		expect(account.setMarketingConsent).toHaveBeenCalledWith(true, "app-signup");
	});

	it("records nothing when the box was left empty", async () => {
		await signInWithEmail();

		expect(account.verifyEmailOtp).toHaveBeenCalled();
		expect(account.setMarketingConsent).not.toHaveBeenCalled();
	});
});
