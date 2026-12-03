// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAGES } from "../src/renderer/src/components/SettingsView";
import { PrivacyPage } from "../src/renderer/src/components/settings/PrivacyPage";
import { setAppLanguage, t } from "../src/shared/i18n";
import type { AutoRagConfigSnapshot, AutoRagConfigUpdate } from "../src/shared/settings-contract";

const bridge = vi.hoisted(() => {
	const settings = { configPatch: vi.fn() };
	Reflect.set(globalThis, "autorag", { platform: "darwin", settings });
	return { settings };
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;
const saved = vi.fn();

const config = (value: AutoRagConfigSnapshot["config"] = {}): AutoRagConfigSnapshot => ({
	configPath: "/x/config.json",
	configExists: true,
	error: null,
	config: value,
});
const writes = (): AutoRagConfigUpdate[][] =>
	bridge.settings.configPatch.mock.calls.map((call) => call[0] as AutoRagConfigUpdate[]);

async function render(value: AutoRagConfigSnapshot["config"] = {}): Promise<void> {
	await act(async () => {
		root.render(<PrivacyPage snapshot={config(value)} onSaved={saved} />);
	});
}

const byLabel = (label: string): HTMLElement => {
	const found = host.querySelector<HTMLElement>(`[aria-label="${label}"]`);
	if (found === null) throw new Error(`no control labelled "${label}"; page shows: ${(host.textContent ?? "").slice(0, 300)}`);
	return found;
};
const state = (label: string): string | null => byLabel(label).getAttribute("data-state");

const REDACT = (): string => t("settingsPrivacy.redact.name");
const MCP = (): string => t("settingsPrivacy.mcp.name");

beforeEach(async () => {
	await setAppLanguage("en");
	bridge.settings.configPatch.mockReset();
	saved.mockReset();
	bridge.settings.configPatch.mockResolvedValue(config());
	host = document.createElement("div");
	host.className = "settings-view";
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

describe("PrivacyPage defaults", () => {
	it("shows masking off, and the MCP server's masking on, when the config says nothing", async () => {
		await render({});
		expect(state(REDACT())).toBe("unchecked");
		expect(state(MCP())).toBe("checked");
	});

	it("reads both values from the privacy section", async () => {
		await render({ privacy: { redactSecrets: true, redactSecretsMcp: false } });
		expect(state(REDACT())).toBe("checked");
		expect(state(MCP())).toBe("unchecked");
	});

	it("ignores a value that is not a boolean and shows the default", async () => {
		await render({ privacy: { redactSecrets: "yes", redactSecretsMcp: 0 } });
		expect(state(REDACT())).toBe("unchecked");
		expect(state(MCP())).toBe("checked");
	});

	it("says that images are not masked", async () => {
		await render({});
		expect(host.textContent).toContain(t("settingsPrivacy.imageNote"));
	});
});

describe("PrivacyPage writes", () => {
	it("turning masking on writes privacy.redactSecrets true", async () => {
		await render({});
		await act(async () => byLabel(REDACT()).click());
		expect(writes()).toEqual([[{ path: ["privacy", "redactSecrets"], value: true }]]);
		expect(saved).toHaveBeenCalledTimes(1);
	});

	it("turning masking off again removes the key so the default applies", async () => {
		await render({ privacy: { redactSecrets: true } });
		await act(async () => byLabel(REDACT()).click());
		expect(writes()).toEqual([[{ path: ["privacy", "redactSecrets"], remove: true }]]);
	});

	it("turning the MCP server's masking off writes privacy.redactSecretsMcp false", async () => {
		await render({});
		await act(async () => byLabel(MCP()).click());
		expect(writes()).toEqual([[{ path: ["privacy", "redactSecretsMcp"], value: false }]]);
	});

	it("turning it back on removes the key so the default applies", async () => {
		await render({ privacy: { redactSecretsMcp: false } });
		await act(async () => byLabel(MCP()).click());
		expect(writes()).toEqual([[{ path: ["privacy", "redactSecretsMcp"], remove: true }]]);
	});

	it("shows the backend's message when a write fails", async () => {
		bridge.settings.configPatch.mockRejectedValue(new Error("Error invoking remote method 'x': Error: privacy.redactSecrets must be true or false"));
		await render({});
		await act(async () => byLabel(REDACT()).click());
		expect(host.querySelector('[role="alert"]')?.textContent).toBe("privacy.redactSecrets must be true or false");
		expect(saved).not.toHaveBeenCalled();
	});
});

describe("Privacy in the Settings sidebar", () => {
	it("is a page of its own, in the basic group, with a label in every language", async () => {
		const page = PAGES.find((meta) => meta.id === "privacy");
		expect(page?.groupKey).toBe("settingsCore.nav.group.basic");
		for (const language of ["en", "ko", "ja", "zh"] as const) {
			await setAppLanguage(language);
			expect(t("settingsCore.nav.privacy"), language).not.toBe("settingsCore.nav.privacy");
			expect(t("settingsCore.nav.keywords.privacy"), language).not.toBe("settingsCore.nav.keywords.privacy");
			expect(t("settingsPrivacy.mcp.hint"), language).not.toBe("settingsPrivacy.mcp.hint");
		}
	});
});
