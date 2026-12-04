// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { appDownloadUrl, templateLabel, templateMeta } from "../src/renderer/src/components/settings/datasourceTemplates";
import { SourceIcon } from "../src/renderer/src/components/settings/SourceIcon";
import { setAppLanguage, t } from "../src/shared/i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

afterEach(async () => {
	await setAppLanguage("en");
});

describe("Microsoft Teams datasource (renderer UI & i18n)", () => {
	it("exposes teams template metadata, download URLs, SVG icon, and 4-language i18n", async () => {
		expect(templateMeta("teams")).toMatchObject({ id: "teams", label: "Microsoft Teams", polling: true });
		expect(templateLabel("teams")).toBe("Microsoft Teams");
		expect(appDownloadUrl("teams", "darwin")).toContain("microsoft.com");
		expect(appDownloadUrl("teams", "win32")).toContain("microsoft.com");

		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		act(() => root.render(<SourceIcon type="teams" label="Microsoft Teams" />));
		expect(host.innerHTML).toContain("<svg");
		expect(host.innerHTML).toContain("#5059C9");
		expect(host.innerHTML).toContain("#4B53BC");
		act(() => root.unmount());
		host.remove();

		for (const lang of ["ko", "en", "ja", "zh"] as const) {
			await setAppLanguage(lang);
			const summary = t("settingsSources.templates.teams.summary");
			expect(summary.length).toBeGreaterThan(10);
			expect(summary).not.toBe("settingsSources.templates.teams.summary");
		}
	});
});
