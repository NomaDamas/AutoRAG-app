import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT_DIR = join(__dirname, "..");
const readSrc = (rel: string): string => readFileSync(join(ROOT_DIR, rel), "utf8");

describe("AI chat surfaces disable macOS elastic overscroll and scroll chaining", () => {
	it("base.css locks html and body against root overflow and overscroll bounce", () => {
		const css = readSrc("src/renderer/styles/base.css");
		expect(css).toMatch(/html\s*\{[^}]*overflow:\s*hidden;[^}]*overscroll-behavior:\s*none;/s);
		expect(css).toMatch(/body\s*\{[^}]*overflow:\s*hidden;[^}]*overscroll-behavior:\s*none;/s);
	});

	it("App.tsx clips .ai-host on both axes (never overflow-x-hidden which turns overflow-y into auto)", () => {
		const appSrc = readSrc("src/renderer/src/App.tsx");
		const hostMatch = appSrc.match(/className=\{cn\("ai-host[^"]*"/);
		expect(hostMatch).not.toBeNull();
		expect(hostMatch![0]).toContain("overflow-hidden");
		expect(hostMatch![0]).not.toContain("overflow-x-hidden");
	});

	it("AiSearchPanel.tsx clips section.ai and sets overscroll-none + overflow-anchor:none on .ai-body", () => {
		const src = readSrc("src/renderer/src/components/AiSearchPanel.tsx");
		const sectionMatch = src.match(/className=\{cn\("ai [^"]*"/);
		expect(sectionMatch).not.toBeNull();
		expect(sectionMatch![0]).toContain("overflow-hidden");

		const bodyMatch = src.match(/className="ai-body[^"]*"/);
		expect(bodyMatch).not.toBeNull();
		expect(bodyMatch![0]).toContain("overscroll-none");
		expect(bodyMatch![0]).toContain("[overflow-anchor:none]");
	});

	it("InspectorChat.tsx sets overscroll-none and overflow-anchor:none on its scroll container", () => {
		const src = readSrc("src/renderer/src/components/InspectorChat.tsx");
		const bodyMatch = src.match(/className="[^"]*overflow-y-auto[^"]*"\s+ref=\{bodyRef\}/);
		expect(bodyMatch).not.toBeNull();
		expect(bodyMatch![0]).toContain("overscroll-none");
		expect(bodyMatch![0]).toContain("[overflow-anchor:none]");
	});

	it("settings.css keeps .customizer-panel clipped, disables overscroll/anchor on its body, and pins its footer", () => {
		const css = readSrc("src/renderer/styles/settings.css");
		expect(css).toMatch(/\.customizer-panel\s*\{[^}]*overflow:\s*hidden;/s);
		expect(css).toMatch(/\.customizer-panel__body\s*\{[^}]*overscroll-behavior:\s*none;[^}]*overflow-anchor:\s*none;/s);
		expect(css).toMatch(/\.customizer-panel__foot\s*\{[^}]*flex:\s*none;/s);
	});

	it("main/index.ts explicitly disables macOS BrowserWindow scrollBounce", () => {
		const mainSrc = readSrc("src/main/index.ts");
		expect(mainSrc).toMatch(/scrollBounce:\s*false/);
	});
});
