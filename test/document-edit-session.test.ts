import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createProfileSessionMock, documentEditProfileMock } = vi.hoisted(() => ({
	createProfileSessionMock: vi.fn(),
	documentEditProfileMock: vi.fn((input: unknown) => ({ input })),
}));

vi.mock("@autorag/librarian/profiles", () => ({
	createProfileSession: createProfileSessionMock,
}));

vi.mock("../src/main/agents/profiles/document-edit", () => ({
	documentEditProfile: documentEditProfileMock,
	documentEditMessage: (req: { instruction: string }) => req.instruction,
}));

import { createDocumentEditService } from "../src/main/document-edit-service";

const tempDirs: string[] = [];

function makeTempFile(name: string, content: string): string {
	const dir = mkdtempSync(join(tmpdir(), "dazzi-doc-sess-"));
	tempDirs.push(dir);
	const file = join(dir, name);
	writeFileSync(file, content);
	return file;
}

function makeFakeSession() {
	return {
		messages: [{ role: "assistant", content: [{ type: "text", text: "Done" }] }],
		prompt: vi.fn(async () => undefined),
		abort: vi.fn(async () => undefined),
		subscribe: vi.fn(() => () => undefined),
		dispose: vi.fn(),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
});

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe("documentEditService persistent multi-turn sessions & unified imageGenerationConfig", () => {
	it("reuses one AgentSession across multiple turns on the same file until reset() is called", async () => {
		const filePath = makeTempFile("sample.png", "png-bytes");
		const backupDir = join(tmpdir(), `dazzi-doc-bak-${Date.now()}`);
		tempDirs.push(backupDir);

		const session1 = makeFakeSession();
		const session2 = makeFakeSession();
		createProfileSessionMock.mockResolvedValueOnce(session1).mockResolvedValueOnce(session2);

		let activeImageGenConfig = { provider: "openrouter", model: "bytedance-seed/seedream-5-5" };
		const service = createDocumentEditService({
			resolveModel: async () =>
				({
					model: { provider: "openrouter", id: "deepseek/deepseek-v4.1-flash", input: ["text", "image"] },
				}) as never,
			resolveImageGenerationConfig: () => activeImageGenConfig,
			agentDir: tmpdir(),
			env: {},
			language: () => "ko",
			backupDir,
		});

		const io = {
			send: vi.fn(),
			screenshot: async () => null,
		};

		await service.start("run-1", { path: filePath, instruction: "Turn 1: brighten sky", marks: [] }, io);
		await service.start("run-2", { path: filePath, instruction: "Turn 2: add clouds too", marks: [] }, io);

		expect(createProfileSessionMock).toHaveBeenCalledTimes(1);
		expect(session1.prompt).toHaveBeenCalledTimes(2);
		expect(session1.dispose).not.toHaveBeenCalled();
		expect(documentEditProfileMock).toHaveBeenCalledWith(
			expect.objectContaining({
				imageGenerationConfig: { provider: "openrouter", model: "bytedance-seed/seedream-5-5" },
			}),
		);

		await service.reset(filePath);
		expect(session1.dispose).toHaveBeenCalledTimes(1);

		await service.start("run-3", { path: filePath, instruction: "Fresh conversation", marks: [] }, io);
		expect(createProfileSessionMock).toHaveBeenCalledTimes(2);
		expect(session2.prompt).toHaveBeenCalledTimes(1);

		await service.dispose();
		expect(session2.dispose).toHaveBeenCalledTimes(1);
	});
});
