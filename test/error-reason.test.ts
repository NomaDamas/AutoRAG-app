import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorReason } from "../src/shared/error-reason";
import { i18n, t } from "../src/shared/i18n/core";

describe("errorReason", () => {
	beforeEach(async () => {
		await i18n.changeLanguage("ko");
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
	});
	afterEach(() => vi.restoreAllMocks());

	it("says a Node error code as a sentence, not the code", () => {
		const text = errorReason(new Error("EACCES: permission denied, unlink 'C:\\Users\\me\\a.pdf'"));
		expect(text).toBe(t("errors.reason.permission"));
		expect(text).not.toMatch(/EACCES|unlink/u);
	});

	it("strips the IPC wrapper before reading the reason", () => {
		expect(errorReason(new Error("Error invoking remote method 'fs:trash': Error: EBUSY: resource busy or locked"))).toBe(t("errors.reason.busy"));
	});

	it("tells a missing program apart from a missing file", () => {
		expect(errorReason("spawn ffmpeg ENOENT")).toBe(t("errors.reason.missingTool"));
		expect(errorReason("discrawl was not found on PATH")).toBe(t("errors.reason.missingTool"));
		expect(errorReason("ENOENT: no such file or directory, open 'a.txt'")).toBe(t("errors.reason.notFound"));
	});

	it("reads the Recycle Bin's refusal of a file another program holds open as busy", () => {
		expect(errorReason("Operation was aborted")).toBe(t("errors.reason.busy"));
	});

	it("reads HTTP failures by status", () => {
		expect(errorReason("status 401 Unauthorized")).toBe(t("errors.reason.auth"));
		expect(errorReason("HTTP 429 Too Many Requests")).toBe(t("errors.reason.rateLimit"));
		expect(errorReason("TypeError: fetch failed")).toBe(t("errors.reason.network"));
		expect(errorReason("status 503 Service Unavailable")).toBe(t("errors.reason.server"));
		expect(errorReason("status 402 Insufficient credits")).toBe(t("errors.reason.billing"));
		expect(errorReason("status 404 no such model")).toBe(t("errors.reason.notAvailable"));
	});

	it("keeps a message that is already written for people in the interface language", () => {
		expect(errorReason("파일이 이미 열려 있습니다.")).toBe("파일이 이미 열려 있습니다.");
	});

	it("does not keep English or code-looking text in a Korean interface", () => {
		expect(errorReason("Something odd happened")).toBe(t("errors.reason.unknown"));
		expect(errorReason("TypeError: Cannot read properties of undefined (reading 'x')")).toBe(t("errors.reason.unknown"));
	});

	it("keeps plain English in an English interface", async () => {
		await i18n.changeLanguage("en");
		expect(errorReason("The folder is no longer shared.")).toBe("The folder is no longer shared.");
		expect(errorReason("Error")).toBe("Error");
		expect(errorReason("you don't have permission to access it.")).toBe("you don't have permission to access it.");
		expect(errorReason("{\"error\":\"bad\"}")).toBe(t("errors.reason.unknown"));
	});

	it("uses the caller's fallback for an unrecognised reason", () => {
		expect(errorReason(new Error("boom"), "파일을 열지 못했습니다.")).toBe("파일을 열지 못했습니다.");
		expect(errorReason(new Error("EPERM"), "파일을 열지 못했습니다.")).toBe(t("errors.reason.permission"));
	});

	it("leaves the raw text in the console for debugging", () => {
		errorReason("EBUSY: resource busy");
		expect(console.warn).toHaveBeenCalledWith("[error]", "EBUSY: resource busy");
	});
});
