// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppLanguage } from "../src/shared/i18n";
import type { RelayAgentAccessMode, RelayAgentTokenCreated, RelayPairingTicket, RemoteRelayStatus } from "../src/shared/remote-relay-contract";
import { DEFAULT_SETTINGS, type AppSettings } from "../src/shared/settings-contract";
import { RemoteAccessPage } from "../src/renderer/src/components/settings/RemoteAccessPage";

const mockRelay = vi.hoisted(() => {
	const listeners = new Set<(status: RemoteRelayStatus) => void>();
	const remoteRelay = {
		status: vi.fn<() => Promise<RemoteRelayStatus>>(),
		connect: vi.fn<() => Promise<RemoteRelayStatus>>(),
		disconnect: vi.fn<() => Promise<RemoteRelayStatus>>(),
		startPairing: vi.fn<() => Promise<RelayPairingTicket>>(),
		browsePeer: vi.fn<() => Promise<unknown>>(),
		searchPeer: vi.fn<() => Promise<unknown>>(),
		createAgentToken: vi.fn<(mode: RelayAgentAccessMode, label?: string) => Promise<RelayAgentTokenCreated>>(),
		revokeAgentToken: vi.fn<(id: string) => Promise<boolean>>(),
		onChange: (fn: (status: RemoteRelayStatus) => void) => {
			listeners.add(fn);
			return () => {
				listeners.delete(fn);
			};
		},
	};
	const settings = {
		set: vi.fn<(patch: Partial<AppSettings>) => Promise<AppSettings>>(),
	};
	Reflect.set(globalThis, "autorag", {
		platform: "darwin",
		remoteRelay,
		settings,
	});
	return {
		remoteRelay,
		settings,
		emit: (status: RemoteRelayStatus) => {
			for (const fn of listeners) fn(status);
		},
		clear: () => listeners.clear(),
	};
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
	await setAppLanguage("en");
	mockRelay.clear();
	vi.clearAllMocks();
	container = document.createElement("div");
	container.className = "settings-view";
	document.body.append(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => {
		root.unmount();
	});
	container.remove();
});

function onlineStatus(overrides: Partial<RemoteRelayStatus> = {}): RemoteRelayStatus {
	return {
		enabled: true,
		state: "online",
		relayUrl: "https://relay.dazziapp.com",
		error: null,
		deviceId: "dev-1",
		deviceName: "Jeffrey Mac",
		fingerprint: "aaaa bbbb cccc dddd eeee",
		gatewayId: "gw-test-1",
		peers: [],
		agentTokens: [],
		pairing: null,
		mcpEndpoint: "https://relay.dazziapp.com/agent/gw-test-1/mcp",
		searchEndpoint: "https://relay.dazziapp.com/agent/gw-test-1/api/search",
		...overrides,
	};
}

describe("RemoteAccessPage (consolidated Dazzi E2EE Relay)", () => {
	it("shows login required notice when signed out", async () => {
		mockRelay.remoteRelay.status.mockResolvedValue(onlineStatus({ enabled: false, state: "off", error: "login_required" }));
		await act(async () => {
			root.render(<RemoteAccessPage appSettings={DEFAULT_SETTINGS} onAppSettingsChanged={vi.fn()} onSettingsError={vi.fn()} />);
		});
		expect(container.textContent).toContain("Sign in");
		expect(container.querySelector("[data-testid='remote-relay-qr']")).toBeNull();
	});

	it("renders QR pairing section and requires explicit PII risk consent before creating an agent token", async () => {
		mockRelay.remoteRelay.status.mockResolvedValue(
			onlineStatus({
				pairing: {
					code: "ABCD-2345",
					url: "https://relay.dazziapp.com/pair/gw-test-1#code=ABCD-2345",
					expiresAt: new Date(Date.now() + 600_000).toISOString(),
				},
			}),
		);
		mockRelay.remoteRelay.createAgentToken.mockResolvedValue({
			id: "tok-1",
			label: "pii-redacted",
			mode: "pii-redacted",
			createdAt: new Date().toISOString(),
			prefix: "dza_1234",
			token: "dza_1234567890",
		});

		await act(async () => {
			root.render(<RemoteAccessPage appSettings={DEFAULT_SETTINGS} onAppSettingsChanged={vi.fn()} onSettingsError={vi.fn()} />);
		});

		expect(container.querySelector("[data-testid='remote-relay-qr']")?.textContent).toContain("ABCD-2345");
		const createBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Create token"));
		expect(createBtn?.disabled).toBe(true);

		const checkbox = container.querySelector("input[type='checkbox']") as HTMLInputElement;
		await act(async () => {
			checkbox.click();
		});
		expect(createBtn?.disabled).toBe(false);
	});
});
