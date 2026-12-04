import { baselineJev } from "./baseline-jev";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AssistantMessage, type FauxResponseStep, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentInteraction } from "../src/main/agent-interaction";
import { createInteractionHub } from "../src/main/interaction-hub";
import { InteractiveSearchAgent } from "../src/main/interactive-search-agent";
import type { ApprovalMode, InteractionAnswer, InteractionRequest } from "../src/shared/interaction-contract";

/**
 * The real librarian agent (v2.12) on pi's scripted model, with the app's hub behind its questions: what the
 * person is asked and what the model then sees, end to end through the file-change gate and `ask_user`.
 */

let root: string;
const disposers: (() => void)[] = [];

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "dazzi-interactive-agent-")));
});

afterEach(() => {
	for (const dispose of disposers.splice(0)) dispose();
	rmSync(root, { recursive: true, force: true });
});

interface ToolResult {
	readonly toolName: string;
	readonly isError: boolean;
	readonly text: string;
}

async function build(
	mode: ApprovalMode,
	responses: FauxResponseStep[],
	respond: (request: InteractionRequest) => InteractionAnswer,
	input: ("text" | "image")[] = ["text", "image"],
	extra: Record<string, unknown> = {},
) {
	const registration = registerFauxProvider({ api: `faux-dazzi-${randomUUID()}`, models: [{ id: "interactive", input }] });
	registration.setResponses(responses);
	disposers.push(() => registration.unregister());
	const agentDir = join(root, "agent");
	mkdirSync(agentDir, { recursive: true });
	const model = registration.getModel();
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: model.provider, defaultModel: model.id }));

	const requests: InteractionRequest[] = [];
	const hub = createInteractionHub({
		emitRequest: (request) => {
			requests.push(request);
			// Answered the way the window would: after the request has been shown.
			queueMicrotask(() => hub.answer(request.id, respond(request)));
		},
		emitClosed: () => undefined,
	});
	const agent = new InteractiveSearchAgent(
		{
			model,
			apiKey: "test-key",
			searchPaths: [root],
			workspacePath: root,
			memoryPath: join(root, "memory.json"),
			minSync: { autoInstall: false },
			jikji: false,
			piAgentDir: agentDir,
			piSessionDir: join(root, "sessions"),
			jev: baselineJev(),
			filee: false,
			permissionMode: "full",
			...extra,
		},
		createAgentInteraction(),
	);
	agent.setApprovalMode(mode);
	// The chat's conversation is what the host UI is bound to: nothing can be asked before it is open.
	await agent.openSession();
	disposers.push(() => agent.closeSession());
	agent.bindRun({ open: (body, signal) => hub.open("run-1", body, signal) });

	const results: ToolResult[] = [];
	agent.subscribe((event) => {
		if (event.type !== "tool_execution_end") return;
		const content: unknown = event.result?.content;
		const text = Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? "").join("\n") : "";
		results.push({ toolName: event.toolName, isError: event.isError === true, text });
	});
	return { agent, hub, requests, results };
}

/** Fast answer, then the verification pass in which the model calls a tool and finishes. */
function toolThenFinish(toolName: string, args: Parameters<typeof fauxToolCall>[1]): FauxResponseStep[] {
	return [
		fauxAssistantMessage("fast answer", { stopReason: "stop" }),
		fauxAssistantMessage([fauxToolCall(toolName, args)], { stopReason: "toolUse" }),
		fauxAssistantMessage("all done", { stopReason: "stop" }),
	];
}

// The model's shell is bash, where unquoted backslashes in a Windows path are escapes.
const shellPath = (path: string): string => path.replaceAll("\\", "/");
const removeFile = (path: string) => toolThenFinish("bash", { command: `rm ${shellPath(path)}` });

describe("readonly / full permission gate through InteractiveSearchAgent", () => {
	it("readonly mode: blocks write tool and kernel-blocks shell deletions without asking Jev or opening dialogs", async () => {
		const file = join(root, "report.pdf");
		writeFileSync(file, "x");
		const created = join(root, "new.txt");
		const t = await build(
			"readonly",
			[
				fauxAssistantMessage("fast answer", { stopReason: "stop" }),
				fauxAssistantMessage([fauxToolCall("write", { path: created, content: "nope" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall("bash", { command: `rm ${shellPath(file)}` })], { stopReason: "toolUse" }),
				fauxAssistantMessage("all done", { stopReason: "stop" }),
			],
			() => ({ kind: "cancel" }),
		);

		await t.agent.searchDocuments("delete the report");

		expect(t.requests).toHaveLength(0);
		expect(existsSync(created)).toBe(false);
		expect(existsSync(file)).toBe(true);
		expect(t.results.find((result) => result.toolName === "write")?.text).toMatch(/read-only/i);
		expect(t.results.find((result) => result.toolName === "bash")?.isError).toBe(true);
	});

	it("readonly mode: still allows reading files via bash", async () => {
		const file = join(root, "notes.txt");
		writeFileSync(file, "hello-readonly");
		const t = await build("readonly", toolThenFinish("bash", { command: `cat ${shellPath(file)}` }), () => ({ kind: "cancel" }));

		await t.agent.searchDocuments("read the notes");

		expect(t.requests).toHaveLength(0);
		const bashRes = t.results.find((result) => result.toolName === "bash");
		expect(bashRes?.isError, bashRes?.text).toBe(false);
		expect(bashRes?.text).toContain("hello-readonly");
	});

	it("full mode allows file modifications, and switching readonly -> full mid-session takes effect immediately", async () => {
		const file = join(root, "report.pdf");
		writeFileSync(file, "x");
		const t = await build("readonly", removeFile(file), () => ({ kind: "cancel" }));
		t.agent.setApprovalMode("full");

		await t.agent.searchDocuments("delete the report");

		expect(t.requests).toHaveLength(0);
		expect(existsSync(file)).toBe(false);
	});
});

describe("ask_user through the app's interaction hub", () => {
	const askReport = {
		question: "Which report should I use?",
		context: "Found two",
		options: [{ title: "Q3", description: "older" }, { title: "Q4", description: "latest" }],
	};

	it("shows the model's question and hands the chosen option back as the tool result", async () => {
		const t = await build("readonly", toolThenFinish("ask_user", askReport), () => ({
			kind: "question",
			answers: [{ kind: "selection", selections: ["Q4"] }],
		}));

		await t.agent.searchDocuments("summarize the report");

		expect(t.requests).toHaveLength(1);
		expect(t.requests[0]).toMatchObject({
			kind: "question",
			questions: [
				{
					question: "Which report should I use?",
					context: "Found two",
					options: [{ title: "Q3", description: "older" }, { title: "Q4", description: "latest" }],
					allowMultiple: false,
					allowFreeform: true,
				},
			],
		});
		expect(t.results.find((result) => result.toolName === "ask_user")?.text).toBe("User answered: Q4");
	});

	it("tells the model the person cancelled instead of inventing an answer", async () => {
		const t = await build("readonly", toolThenFinish("ask_user", askReport), () => ({ kind: "cancel" }));

		await t.agent.searchDocuments("summarize the report");

		expect(t.results.find((result) => result.toolName === "ask_user")?.text).toBe("User cancelled the question");
	});
});

describe("onLocalTrack on the real librarian agent", () => {
	const answer = (text: string): FauxResponseStep => fauxAssistantMessage(text, { stopReason: "stop" });

	it("calls back once when a first question takes the local search track", async () => {
		const t = await build("readonly", [answer("fast answer"), answer("verified answer")], () => ({ kind: "cancel" }));
		const taken = vi.fn();
		const stop = t.agent.onLocalTrack(taken);
		disposers.push(stop);

		await t.agent.searchDocuments("what do my notes say about the refund policy?");

		expect(taken).toHaveBeenCalledTimes(1);
	});

	it("stays quiet for a follow-up the conversation answers by itself", async () => {
		const t = await build("readonly", [answer("fast answer"), answer("verified answer"), answer("follow-up answer")], () => ({ kind: "cancel" }));
		await t.agent.searchDocuments("what do my notes say about the refund policy?");
		const taken = vi.fn();
		disposers.push(t.agent.onLocalTrack(taken));

		await t.agent.searchDocuments("and who approves it?");

		expect(taken).not.toHaveBeenCalled();
	});

	it("reads the route the librarian's own progress tracker reports, so a librarian release that renames it fails here", async () => {
		const t = await build("readonly", [], () => ({ kind: "cancel" }));
		const tracker: unknown = Reflect.get(t.agent, "searchProgress");
		const progress = tracker as { begin(query: string): void; end(): void; beginStep(id: string, label: string): void; endStep(id: string, status: "done" | "failed", detail?: string): void };
		const taken = vi.fn();
		disposers.push(t.agent.onLocalTrack(taken));

		progress.begin("rename the invoices");
		progress.beginStep("route", "Routing the question");
		progress.endStep("route", "done", "organize");
		progress.end();
		expect(taken).not.toHaveBeenCalled();

		progress.begin("what is in my notes?");
		progress.beginStep("route", "Routing the question");
		expect(taken).not.toHaveBeenCalled();
		progress.endStep("route", "done", "local");
		expect(taken).toHaveBeenCalledTimes(1);
		progress.end();
	});
});

describe("pictures attached to a question", () => {
	const png = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };

	/** The image blocks of every request the scripted model received, as the provider would send them. */
	function recordImages(requests: number[]): FauxResponseStep[] {
		const seen = (context: { messages: readonly { content: unknown }[] }): AssistantMessage => {
			const count = context.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((block: { type?: string }) => block.type === "image").length;
			requests.push(count);
			return fauxAssistantMessage("answer", { stopReason: "stop" });
		};
		return [(context) => seen(context), (context) => seen(context), (context) => seen(context)];
	}

	it("puts them in front of the model on the first question and on a follow-up", async () => {
		const counts: number[] = [];
		const t = await build("readonly", recordImages(counts), () => ({ kind: "cancel" }));

		t.agent.setAttachmentImages([png]);
		await t.agent.searchDocuments("what is in this screenshot?");
		expect(counts.length).toBeGreaterThan(0);
		expect(counts.every((count) => count === 1)).toBe(true);

		counts.length = 0;
		t.agent.setAttachmentImages([png]);
		await t.agent.searchDocuments("and now?");
		// The first picture stays in the conversation and the follow-up adds its own.
		expect(Math.max(...counts)).toBe(2);
	});

	it("sends a question without pictures when none were set", async () => {
		const counts: number[] = [];
		const t = await build("readonly", recordImages(counts), () => ({ kind: "cancel" }));

		await t.agent.searchDocuments("hello");

		expect(counts.every((count) => count === 0)).toBe(true);
	});

	it("leaves them out for a model that takes no images, and still answers", async () => {
		const counts: number[] = [];
		const t = await build("readonly", recordImages(counts), () => ({ kind: "cancel" }), ["text"]);

		t.agent.setAttachmentImages([png]);
		await t.agent.searchDocuments("what is in this screenshot?");

		expect(counts.length).toBeGreaterThan(0);
		expect(counts.every((count) => count === 0)).toBe(true);
	});

	it("does not repeat them on the next question", async () => {
		const counts: number[] = [];
		const t = await build("readonly", recordImages(counts), () => ({ kind: "cancel" }));
		t.agent.setAttachmentImages([png]);
		await t.agent.searchDocuments("first");
		counts.length = 0;

		await t.agent.searchDocuments("second");

		expect(Math.max(...counts)).toBe(1);
	});
});

describe("the attachment block (the file's path) on the first question of every route", () => {
	const shot = join("/Users", "someone", "Pictures", "화면 캡처 2026.png");
	const block = `<attachments>\n<attachment index="1" kind="file" path=${JSON.stringify(shot)}>\nBinary file; content not included. Only its path is known.\n</attachment>\n</attachments>`;

	/** The text of every request the scripted model received, as it would be sent. */
	function recorder(requests: string[], steps = 4): FauxResponseStep[] {
		const seen = (context: { messages: readonly unknown[] }): AssistantMessage => {
			requests.push(JSON.stringify(context.messages));
			return fauxAssistantMessage("answer", { stopReason: "stop" });
		};
		return Array.from({ length: steps }, () => (context: { messages: readonly unknown[] }) => seen(context));
	}

	async function agentWith(requests: string[], extra: Record<string, unknown> = {}) {
		const registration = registerFauxProvider({ api: `faux-attached-${randomUUID()}`, models: [{ id: "attached", input: ["text", "image"] }] });
		registration.setResponses(recorder(requests));
		disposers.push(() => registration.unregister());
		const agentDir = join(root, "agent-attached");
		mkdirSync(agentDir, { recursive: true });
		const model = registration.getModel();
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: model.provider, defaultModel: model.id }));
		const agent = new InteractiveSearchAgent(
			{
				model,
				apiKey: "test-key",
				searchPaths: [root],
				workspacePath: root,
				memoryPath: join(root, "memory.json"),
				minSync: { autoInstall: false },
				jikji: false,
				piAgentDir: agentDir,
				piSessionDir: join(root, "sessions"),
				jev: baselineJev(),
				filee: false,
				permissionMode: "full",
				...extra,
			},
			createAgentInteraction(),
		);
		await agent.openSession();
		disposers.push(() => agent.closeSession());
		return agent;
	}

	const occurrences = (text: string): number => text.split(JSON.stringify(shot).slice(1, -1).replaceAll("\\", "\\\\")).length - 1;

	it("reaches the model in the parallel fast phase, which every user with an index runs", async () => {
		const requests: string[] = [];
		const agent = await agentWith(requests, { parallelFastPhase: true });
		agent.setAttachmentContext(block);

		await agent.searchDocuments("이 이미지 경로가 뭐야?");

		expect(requests.length).toBeGreaterThan(0);
		expect(requests[0]).toContain("화면 캡처 2026.png");
		expect(occurrences(requests.at(-1) ?? "")).toBe(1);
	});

	it("reaches the model in the sequential fast phase exactly once", async () => {
		const requests: string[] = [];
		const agent = await agentWith(requests, { parallelFastPhase: false });
		agent.setAttachmentContext(block);

		await agent.searchDocuments("이 이미지 경로가 뭐야?");

		expect(requests[0]).toContain("화면 캡처 2026.png");
		expect(occurrences(requests.at(-1) ?? "")).toBe(1);
	});

	it.each(["organize", "extra"] as const)("reaches the model on the %s route", async (routeOverride) => {
		const requests: string[] = [];
		const agent = await agentWith(requests);
		agent.setAttachmentContext(block);

		await agent.searchDocuments("이 이미지 파일 이름을 바꿔줘", { routeOverride });

		expect(requests.length).toBeGreaterThan(0);
		expect(requests[0]).toContain("화면 캡처 2026.png");
		expect(occurrences(requests.at(-1) ?? "")).toBe(1);
	});

	it("tells the model which file a picture is, not only that one was attached", async () => {
		const requests: string[] = [];
		const agent = await agentWith(requests);
		agent.setAttachmentContext(block);
		agent.setAttachmentImages([{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }]);

		await agent.searchDocuments("what is in this picture?", { routeOverride: "extra" });

		expect(requests[0]).toContain("화면 캡처 2026.png");
		expect(requests[0]).toContain("image/png");
	});
});

describe("explicit Turn-1 routeOverride", () => {
	it("bypasses Jev route classification when routeOverride is passed (organize / extra / local)", async () => {
		const askedQuestionIds: string[] = [];
		const registration = registerFauxProvider({ api: `faux-route-${randomUUID()}`, models: [{ id: "interactive", input: ["text"] }] });
		registration.setResponses([fauxAssistantMessage("organized files", { stopReason: "stop" })]);
		disposers.push(() => registration.unregister());
		const agentDir = join(root, "agent-route");
		mkdirSync(agentDir, { recursive: true });
		const model = registration.getModel();
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: model.provider, defaultModel: model.id }));

		const agent = new InteractiveSearchAgent(
			{
				model,
				apiKey: "test-key",
				searchPaths: [root],
				workspacePath: root,
				memoryPath: join(root, "memory.json"),
				minSync: { autoInstall: false },
				jikji: false,
				piAgentDir: agentDir,
				piSessionDir: join(root, "sessions"),
				jev: {
					backend: {
						name: "recording-override",
						async judge(request) {
							askedQuestionIds.push(...request.questions.map((q) => q.id));
							return { answers: request.questions.map(() => ({ answer: 0.1 })) };
						},
					},
				},
				filee: false,
				permissionMode: "full",
			},
			createAgentInteraction(),
		);
		await agent.openSession();
		disposers.push(() => agent.closeSession());

		const response = await agent.searchDocuments("sort my files", { routeOverride: "organize" });
		expect(response.answer).toContain("organized files");
		// Jev route classification ("route") must NOT be called when routeOverride is explicit.
		expect(askedQuestionIds).not.toContain("route");
		expect(response.diagnostics?.some((d) => d.code === "query-routed" && d.source === "route-override" && d.message.includes("organize"))).toBe(true);
	});
});

describe("a message the agent wants to send is put to the person as a card", () => {
	/**
	 * The Gmail login a host keeps for the agent (in memory: never the real keychain), and Gmail's send endpoint caught on
	 * the global fetch, which is where the agent's channel calls it. Each send is read back: recipients and text.
	 */
	function fakeGmail(): { readonly options: Record<string, unknown>; readonly sends: () => { to: string; text: string }[] } {
		const values = new Map<string, string>();
		const key = (service: string, account: string) => `${service}\u0000${account}`;
		values.set(
			key("autorag-gmail-oauth", "me@gmail.com"),
			JSON.stringify({ version: 1, email: "me@gmail.com", clientId: "c", clientSecret: "s", refreshToken: "r", accessToken: "a", expiresAt: Date.now() + 3_600_000, scopes: [] }),
		);
		const store = {
			get: async (service: string, account: string) => values.get(key(service, account)),
			set: async (service: string, account: string, value: string) => void values.set(key(service, account), value),
			delete: async (service: string, account: string) => void values.delete(key(service, account)),
		};
		const sends: { to: string; text: string }[] = [];
		const realFetch = globalThis.fetch;
		vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			if (url !== "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") return realFetch(input, init);
			const mail = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString("utf8");
			const [head = "", body = ""] = mail.split("\r\n\r\n");
			sends.push({ to: /^To: (.*)$/m.exec(head)?.[1] ?? "", text: Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8") });
			return new Response(JSON.stringify({ id: "m1", labelIds: ["SENT"] }), { status: 200 });
		});
		disposers.push(() => vi.unstubAllGlobals());
		return {
			options: { messaging: { channels: { mail: { kind: "gmail", account: "me@gmail.com" } } }, messagingSecrets: store },
			sends: () => sends,
		};
	}

	const sendCall = fauxToolCall("send_message", { channel: "mail", to: ["minji@example.com"], subject: "Q3 numbers", text: "Attached the numbers." });
	const script = (): FauxResponseStep[] => [
		fauxAssistantMessage("fast answer", { stopReason: "stop" }),
		fauxAssistantMessage([sendCall], { stopReason: "toolUse" }),
		fauxAssistantMessage("done", { stopReason: "stop" }),
	];

	for (const mode of ["readonly", "full"] as const) {
		it(`shows the whole draft as a card and sends only after the person says send (${mode})`, async () => {
			const gmail = fakeGmail();
			const t = await build(mode, script(), () => ({ kind: "send", choice: "send" }), ["text", "image"], gmail.options);
			await t.agent.searchDocuments("email Minji the numbers");

			const cards = t.requests.filter((request) => request.kind === "send");
			expect(cards).toHaveLength(1);
			expect(cards[0]).toMatchObject({
				kind: "send",
				channel: "mail",
				to: ["minji@example.com"],
				subject: "Q3 numbers",
				text: "Attached the numbers.",
			});
			expect((cards[0] as { destination?: string }).destination).toBe("your own Gmail (me@gmail.com)");
			// Where it goes, as data: the card words it in the interface language.
			expect((cards[0] as { where?: unknown }).where).toEqual({ kind: "gmail", account: "me@gmail.com", mode: "send" });
			expect(gmail.sends()).toEqual([{ to: "minji@example.com", text: "Attached the numbers." }]);
		});

		it(`sends nothing when the person presses don't send (${mode})`, async () => {
			const gmail = fakeGmail();
			const t = await build(mode, script(), () => ({ kind: "send", choice: "deny" }), ["text", "image"], gmail.options);
			await t.agent.searchDocuments("email Minji the numbers");
			expect(t.requests.filter((request) => request.kind === "send")).toHaveLength(1);
			expect(gmail.sends()).toHaveLength(0);
		});

		it(`sends nothing when the card is dismissed (${mode})`, async () => {
			const gmail = fakeGmail();
			const t = await build(mode, script(), () => ({ kind: "cancel" }), ["text", "image"], gmail.options);
			await t.agent.searchDocuments("email Minji the numbers");
			expect(gmail.sends()).toHaveLength(0);
		});
	}

	it("tells the model what the person said to do instead, and still sends nothing", async () => {
		const gmail = fakeGmail();
		const t = await build(
			"readonly",
			script(),
			() => ({ kind: "send", choice: "deny-with-note", note: "make it shorter first" }),
			["text", "image"],
			gmail.options,
		);
		await t.agent.searchDocuments("email Minji the numbers");
		expect(gmail.sends()).toHaveLength(0);
		expect(t.results.find((result) => result.toolName === "send_message")?.text).toContain("make it shorter first");
	});
});
