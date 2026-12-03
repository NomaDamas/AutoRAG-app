import { afterEach, describe, expect, it, vi } from "vitest";
import { editErrorMessage } from "../src/renderer/src/lib/edit-error";
import { i18n } from "../src/shared/i18n/core";

describe("editor file errors read as a sentence in the app's language", () => {
	afterEach(async () => {
		await i18n.changeLanguage("ko");
	});

	const ipc = (code: string): Error =>
		new Error(`Error invoking remote method 'documentEditor:pdfApply': Error: ${code}: operation not permitted, rename 'C:\\x\\.dazzi-pdf-1.tmp' -> 'C:\\x\\a.pdf'`);

	it("explains a file another program holds open on Windows, with what to do", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await i18n.changeLanguage("ko");
		const message = editErrorMessage(ipc("EPERM"), "win32");
		expect(message).toContain("다른 프로그램");
		expect(message).not.toContain("EPERM");
		expect(message).not.toContain("remote method");
		await i18n.changeLanguage("ja");
		expect(editErrorMessage(ipc("EBUSY"), "darwin")).toContain("ほかのアプリ");
	});

	it.each([
		["EACCES", "권한"],
		["EPERM", "권한"],
		["ENOENT", "찾을 수 없습니다"],
		["ENOSPC", "디스크 공간"],
		["EWHATEVER", "적용하지 못했습니다"],
	])("says what %s means on macOS", async (code, words) => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await i18n.changeLanguage("ko");
		expect(editErrorMessage(ipc(code), "darwin")).toContain(words);
	});
});
