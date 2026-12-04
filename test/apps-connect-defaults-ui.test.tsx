// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectAppPage } from "../src/renderer/src/components/settings/ConnectAppPage";
import type { AutoRagConfigSnapshot } from "../src/shared/settings-contract";

// ConnectAppPage reads `window.autorag.settings` while it is being imported; hoisted code runs before the imports,
// so the one bridge object the module captures is the one the tests spy on.
const bridge = vi.hoisted(() => {
	const settings = { configSet: vi.fn(), chatProbe: vi.fn(() => Promise.resolve({ appInstalled: true })), chatList: vi.fn(() => Promise.resolve({ ok: true, groups: [] })) };
	Reflect.set(globalThis, "autorag", { platform: "win32", settings });
	return { settings };
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;

const snapshot: AutoRagConfigSnapshot = { configPath: "C:/x/config.json", configExists: true, error: null, config: {} };

beforeEach(() => {
	bridge.settings.configSet.mockReset();
	bridge.settings.configSet.mockResolvedValue(snapshot);
	Reflect.set(globalThis, "autorag", { platform: "win32", settings: bridge.settings });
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

/** An app's own page → its one 연결 button, the way a user adds a connection. Nothing is typed. */
async function connect(template: string, config: AutoRagConfigSnapshot["config"] = {}): Promise<ReturnType<typeof vi.fn>> {
	const onConnected = vi.fn();
	await act(async () => root.render(<ConnectAppPage snapshot={{ ...snapshot, config }} onSaved={vi.fn()} template={template} onConnected={onConnected} onBack={vi.fn()} />));
	expect(host.querySelector("input")).toBeNull();
	await act(async () => host.querySelector<HTMLButtonElement>(".settings-connect-primary")?.click());
	return onConnected;
}

describe("connecting an app from its own page", () => {
	it("Slack is saved reading Slack Desktop (wiretap), as the onboarding path does; slacrawl's API sync needs a token and exits nonzero (#396)", async () => {
		const onConnected = await connect("slack");
		expect(bridge.settings.configSet).toHaveBeenCalledTimes(1);
		expect(bridge.settings.configSet).toHaveBeenCalledWith(["datasources", "slack"], { connector: { syncSource: "wiretap" } });
		expect(onConnected).toHaveBeenCalledWith("slack");
	});

	it("a name already taken by another connection gets a free one and keeps its type", async () => {
		await connect("slack", { datasources: { slack: { type: "rss" } } });
		expect(bridge.settings.configSet).toHaveBeenCalledWith(["datasources", "slack-2"], { type: "slack", connector: { syncSource: "wiretap" } });
	});

	it("AI Sessions connects as a plain wombat entry", async () => {
		await connect("wombat");
		expect(bridge.settings.configSet).toHaveBeenCalledWith(["datasources", "wombat"], {});
	});
});
