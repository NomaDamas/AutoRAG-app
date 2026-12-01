// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractionDock } from "../src/renderer/src/components/InteractionDock";
import type { ApprovalRequest, InteractionRequest, Question, QuestionRequest, SendRequest } from "../src/shared/interaction-contract";
import { setAppLanguage, t } from "../src/shared/i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const answer = vi.fn(async () => true);
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
	await setAppLanguage("ko");
	answer.mockClear();
	Reflect.set(globalThis, "autorag", { interaction: { answer } });
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	Reflect.deleteProperty(globalThis, "autorag");
});

function render(request: InteractionRequest): void {
	act(() => root.render(<InteractionDock request={request} onStop={() => undefined} />));
}

const question = (patch: Partial<Question> = {}): Question => ({ question: "Which?", options: [], allowMultiple: false, allowFreeform: true, ...patch });

const questionRequest = (questions: readonly Question[], patch: Partial<QuestionRequest> = {}): QuestionRequest => ({
	kind: "question",
	id: "q1",
	searchId: "s1",
	questions,
	...patch,
});

const approvalRequest = (patch: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
	kind: "approval",
	id: "a1",
	searchId: "s1",
	reason: "",
	categories: [],
	call: "rm -rf build",
	sessionScope: "all",
	...patch,
});

function buttonByText(label: string): HTMLButtonElement {
	const found = [...host.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
	if (found === undefined) throw new Error(`no button labelled ${label}`);
	return found as HTMLButtonElement;
}

function options(role: "radio" | "checkbox"): HTMLButtonElement[] {
	return [...host.querySelectorAll<HTMLButtonElement>(`button[role="${role}"]`)];
}

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}): void {
	act(() => {
		target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
	});
}

/** Type into a controlled field the way React reads it: through the native value setter plus an input event. */
function setField(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
	Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(el, value);
	el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("InteractionDock in a narrow sidebar", () => {
	it("pages a batch from the head (‹ n / N ›) and keeps Skip and Stop together in a footer that wraps (Figma 625:7171)", () => {
		render(
			questionRequest(
				[
					question({ question: "One?", options: [{ title: "a" }], allowFreeform: false }),
					question({ question: "Two?", options: [{ title: "b" }], allowFreeform: false }),
				],
				{ heading: "Convert videos" },
			),
		);

		const card = host.querySelector('[role="dialog"]') as HTMLElement;
		// It narrows with the sidebar down to the sidebar's minimum width, then is cut rather than squeezed.
		expect(card.className).toContain("min-w-(--dock-card-min-width)");
		expect(card.querySelector("strong")?.textContent).toBe("Convert videos");
		expect(card.textContent).toContain(t("interaction.step", { current: 1, total: 2 }));
		expect(host.querySelector<HTMLButtonElement>(`button[aria-label="${t("interaction.prevQuestion")}"]`)?.disabled).toBe(true);
		const row = (label: string): HTMLElement => buttonByText(label).parentElement as HTMLElement;
		expect(row(t("interaction.stop"))).toBe(row(t("interaction.skip")));
		expect(row(t("interaction.stop")).parentElement?.className).toContain("flex-wrap");
	});
});

describe("InteractionDock question card", () => {
	it("titles a single question with itself, marks the picked option, and sends it with Send (Figma 625:7022)", () => {
		render(
			questionRequest([
				question({ question: "Which plan?", options: [{ title: "Free" }, { title: "Pro" }], allowFreeform: false }),
			]),
		);

		expect(host.querySelector('[role="dialog"] strong')?.textContent).toBe("Which plan?");
		expect(buttonByText(t("interaction.submit")).disabled).toBe(true);
		act(() => options("radio")[0]?.click());
		act(() => options("radio")[1]?.click());
		expect(answer).not.toHaveBeenCalled();
		expect(options("radio")[1]?.getAttribute("aria-checked")).toBe("true");

		act(() => buttonByText(t("interaction.submit")).click());
		expect(answer).toHaveBeenCalledTimes(1);
		expect(answer).toHaveBeenCalledWith("q1", { kind: "question", answers: [{ kind: "selection", selections: ["Pro"] }] });
	});

	it("keeps a multiple-choice question open until Submit and sends the picks in option order", () => {
		render(
			questionRequest([
				question({ options: [{ title: "A" }, { title: "B" }, { title: "C" }], allowMultiple: true, allowFreeform: false }),
			]),
		);

		const submit = buttonByText(t("interaction.submit"));
		expect(submit.disabled).toBe(true);

		act(() => options("checkbox")[2]?.click());
		act(() => options("checkbox")[0]?.click());
		expect(buttonByText(t("interaction.submit")).disabled).toBe(false);
		expect(answer).not.toHaveBeenCalled();

		act(() => buttonByText(t("interaction.submit")).click());
		expect(answer).toHaveBeenCalledWith("q1", { kind: "question", answers: [{ kind: "selection", selections: ["A", "C"] }] });
	});

	it("never sends an empty freeform text and ignores an IME-composing Enter", () => {
		render(questionRequest([question({ options: [] })]));
		expect(answer).not.toHaveBeenCalled();

		const textarea = host.querySelector("textarea");
		expect(textarea).not.toBeNull();

		act(() => setField(textarea!, "   "));
		press(textarea!, "Enter");
		expect(answer).not.toHaveBeenCalled();

		act(() => setField(textarea!, "  use the June plan  "));
		press(textarea!, "Enter", { isComposing: true });
		expect(answer).not.toHaveBeenCalled();

		press(textarea!, "Enter");
		expect(answer).toHaveBeenCalledWith("q1", { kind: "question", answers: [{ kind: "freeform", text: "use the June plan" }] });
	});

	it("steps through a batch and sends ordered answers with null for the skipped question", () => {
		render(
			questionRequest([
				question({ question: "One?", options: [{ title: "a" }], allowFreeform: false }),
				question({ question: "Two?", options: [{ title: "b" }], allowFreeform: false }),
				question({ question: "Three?", options: [{ title: "c" }], allowFreeform: false }),
			]),
		);

		act(() => options("radio")[0]?.click());
		act(() => buttonByText(t("interaction.next")).click());
		expect(host.textContent).toContain(t("interaction.step", { current: 2, total: 3 }));
		expect(host.textContent).toContain("Two?");
		act(() => host.querySelector<HTMLButtonElement>(`button[aria-label="${t("interaction.nextQuestion")}"]`)?.click());
		act(() => options("radio")[0]?.click());
		act(() => buttonByText(t("interaction.submit")).click());

		expect(answer).toHaveBeenCalledWith("q1", {
			kind: "question",
			answers: [{ kind: "selection", selections: ["a"] }, null, { kind: "selection", selections: ["c"] }],
		});
	});

	it("cancels the question on Escape instead of stopping the run", () => {
		const stop = vi.fn();
		act(() => root.render(<InteractionDock request={questionRequest([question({ options: [{ title: "A" }] })])} onStop={stop} />));

		press(document.body, "Escape");

		expect(answer).toHaveBeenCalledWith("q1", { kind: "cancel" });
		expect(stop).not.toHaveBeenCalled();
	});
});

describe("InteractionDock approval card", () => {
	it("uses the ask-mode headline and hides the tool-name reason when nothing was classified", () => {
		render(approvalRequest({ sessionScope: "all", reason: "shell" }));
		expect(host.textContent).toContain(t("interaction.approval.headlineRun"));
		expect(host.textContent).not.toContain("shell");
	});

	it("tells the person plainly that a call could not be classified, without the raw configuration error or a claim that files change", () => {
		render(approvalRequest({ sessionScope: "unclassified", call: "cat notes.md", reason: "JEV_BACKEND=openrouter needs OPENROUTER_API_KEY." }));
		expect(host.textContent).toContain(t("interaction.approval.headlineUnclassified"));
		expect(host.textContent).toContain(t("interaction.approval.noteUnclassified"));
		expect(host.textContent).not.toContain("OPENROUTER_API_KEY");
		expect(host.textContent).not.toContain(t("interaction.approval.headlineChange"));
		expect(host.textContent).toContain(t("interaction.allowSession.unclassified"));
	});

	it("shows the change headline, the call, and under it the categories and the judgement reason", () => {
		render(
			approvalRequest({
				sessionScope: "categories",
				categories: ["delete", "rename"],
				call: "rm -rf build",
				reason: "removes the build output",
			}),
		);
		expect(host.textContent).toContain(t("interaction.approval.headlineChange"));
		expect(host.textContent).toContain(t("interaction.category.delete"));
		expect(host.textContent).toContain(t("interaction.category.rename"));
		expect(host.querySelector("pre")?.textContent).toBe("rm -rf build");
		expect(host.textContent).toContain("removes the build output");
		expect(host.textContent).toContain(t("interaction.allowSession.categories"));
	});

	it("does not approve on a stray Enter, but approves an explicit click on Allow once", () => {
		render(approvalRequest({ sessionScope: "categories", categories: ["edit"] }));
		const card = host.querySelector('[role="alertdialog"]');
		expect(card).not.toBeNull();

		press(card!, "Enter");
		expect(answer).not.toHaveBeenCalled();

		act(() => buttonByText(t("interaction.allowOnce")).click());
		expect(answer).toHaveBeenCalledWith("a1", { kind: "approval", choice: "allow-once" });
	});

	it("focuses Skip first, so the approving buttons need a deliberate click, and Skip denies", () => {
		render(approvalRequest({ sessionScope: "categories", categories: ["edit"] }));
		expect(document.activeElement).toBe(buttonByText(t("interaction.skip")));
		act(() => buttonByText(t("interaction.skip")).click());
		expect(answer).toHaveBeenCalledWith("a1", { kind: "approval", choice: "deny" });
	});

	it("offers only allow once, allow for the session, and skip (Figma 564:1396)", () => {
		render(approvalRequest({ sessionScope: "categories", categories: ["edit"] }));
		const labels = [...host.querySelectorAll("button:not([data-action='copy-approval-call'])")].map((button) => button.textContent);
		expect(labels).toEqual([t("interaction.allowOnce"), t("interaction.allowSession.categories"), t("interaction.skip")]);
	});

	it("heads the call 실행할 명령 and copies it from the box", () => {
		const writeText = vi.fn(async () => undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		render(approvalRequest({ sessionScope: "categories", categories: ["delete"], call: "rm docs/old-draft.txt" }));
		expect(host.textContent).toContain(t("interaction.approval.command"));
		act(() => host.querySelector<HTMLButtonElement>('[data-action="copy-approval-call"]')?.click());
		expect(writeText).toHaveBeenCalledWith("rm docs/old-draft.txt");
		expect(answer).not.toHaveBeenCalled();
	});

	it("denies on Escape", () => {
		render(approvalRequest({ sessionScope: "categories", categories: ["edit"] }));
		press(document.body, "Escape");
		expect(answer).toHaveBeenCalledWith("a1", { kind: "approval", choice: "deny" });
	});
});

describe("InteractionDock — right-click automation confirmation card", () => {
	it("renders a verified agent right-click automation via AutomationDraftCard and answers with edits on Add", () => {
		const action = {
			id: "pdf-summary",
			label: "PDF 3줄 요약",
			enabled: true,
			selection: "single" as const,
			targetKind: "file" as const,
			extensions: ["pdf"],
			execution: { kind: "agent" as const, mode: "read" as const, prompt: "핵심 3줄로 요약해 줘", useSkills: true, useMcp: true },
		};
		render({ id: "m1", searchId: "s1", kind: "magic-action", action, isUpdate: false });
		expect(host.querySelector('[data-interaction="magic-action"]')).not.toBeNull();
		expect(host.querySelector('[data-testid="automation-request-label"]')?.textContent).toBe("PDF 3줄 요약");
		expect(host.querySelector('[data-testid="automation-request-task"]')?.textContent).toBe("핵심 3줄로 요약해 줘");
		// No AI | 스크립트 toggle exposed in the confirmation card.
		expect(host.querySelector('[data-testid="magic-editor-kind"]')).toBeNull();

		act(() => host.querySelector<HTMLButtonElement>('[data-action="automation-request-add"]')?.click());
		expect(answer).toHaveBeenCalledWith("m1", { kind: "magic-action", action });
	});

	it("renders a verified script right-click automation command cleanly and answers cancel on 취소", () => {
		const action = {
			id: "line-count",
			label: "줄 수 세기",
			enabled: true,
			selection: "single" as const,
			targetKind: "file" as const,
			extensions: ["txt"],
			execution: { kind: "script" as const, command: 'wc -l "$@"' },
		};
		render({ id: "m2", searchId: "s1", kind: "magic-action", action, isUpdate: true });
		expect(host.querySelector('[data-testid="automation-request-command"]')?.textContent).toBe('wc -l "$@"');
		expect(host.querySelector('[data-testid="automation-request-task"]')).toBeNull();

		act(() => host.querySelector<HTMLButtonElement>('[data-action="automation-request-cancel"]')?.click());
		expect(answer).toHaveBeenCalledWith("m2", { kind: "cancel" });
	});
});

const sendRequest = (patch: Partial<SendRequest> = {}): SendRequest => ({
	kind: "send",
	id: "m1",
	searchId: "s1",
	channel: "mail",
	destination: 'email from your own mailbox (Himalaya account "gmail")',
	to: ["minji@example.com", "kim@example.com"],
	subject: "Q3 numbers",
	text: "Attached.\n두 번째 줄",
	...patch,
});

describe("InteractionDock send card", () => {
	it("shows the whole draft: where it goes, who gets it, the subject, and every line of the text", () => {
		render(sendRequest());
		const card = host.textContent ?? "";
		expect(card).toContain(t("interaction.send.headline"));
		expect(card).toContain("minji@example.com");
		expect(card).toContain("kim@example.com");
		expect(card).toContain("Q3 numbers");
		expect(card).toContain("Himalaya account");
		expect(card).toContain("Attached.");
		expect(card).toContain("두 번째 줄");
		expect(card).toContain(t("interaction.send.irreversible"));
	});

	it("never cuts a long text", () => {
		const long = `start ${"word ".repeat(5000)}END`;
		render(sendRequest({ text: long }));
		expect(host.textContent).toContain("END");
		expect(host.textContent).toContain("start");
	});

	it("leaves out what a chat has no use for: no recipients and no subject lines when there are none", () => {
		render(sendRequest({ to: undefined, subject: undefined, channel: "tg", destination: "Telegram chat -100123" }));
		expect(host.textContent).not.toContain(t("interaction.send.to"));
		expect(host.textContent).not.toContain(t("interaction.send.subject"));
		expect(host.textContent).toContain("Telegram chat -100123");
	});

	it("sends only when the person presses the send button", () => {
		render(sendRequest());
		act(() => buttonByText(t("interaction.send.send")).click());
		expect(answer).toHaveBeenCalledWith("m1", { kind: "send", choice: "send" });
	});

	it("does not send on the don't-send button", () => {
		render(sendRequest());
		act(() => buttonByText(t("interaction.send.dontSend")).click());
		expect(answer).toHaveBeenCalledWith("m1", { kind: "send", choice: "deny" });
	});

	it("puts the don't-send button in focus, so a stray Enter cannot send a message", () => {
		render(sendRequest());
		expect(document.activeElement?.textContent?.trim()).toBe(t("interaction.send.dontSend"));
	});

	it("Escape refuses the send, it does not send and it does not stop the run", () => {
		render(sendRequest());
		act(() => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(answer).toHaveBeenCalledWith("m1", { kind: "send", choice: "deny" });
		expect(answer).not.toHaveBeenCalledWith("m1", { kind: "send", choice: "send" });
	});

	it("takes what the assistant should do instead and sends it back as a refusal with a note", () => {
		render(sendRequest());
		act(() => buttonByText(t("interaction.send.tellInstead")).click());
		const field = host.querySelector("textarea, input[type=text]") as HTMLTextAreaElement | HTMLInputElement;
		expect(field).not.toBeNull();
		act(() => {
			const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
			setter?.call(field, "make it shorter");
			field.dispatchEvent(new Event("input", { bubbles: true }));
		});
		act(() => buttonByText(t("interaction.send.sendNote")).click());
		expect(answer).toHaveBeenCalledWith("m1", { kind: "send", choice: "deny-with-note", note: "make it shorter" });
	});

	it("does not offer a note submit with nothing typed", () => {
		render(sendRequest());
		act(() => buttonByText(t("interaction.send.tellInstead")).click());
		expect((buttonByText(t("interaction.send.sendNote")) as HTMLButtonElement).disabled).toBe(true);
	});

	it("keeps Stop reachable while the card is open, and Stop sends nothing", () => {
		const stop = vi.fn();
		act(() => root.render(<InteractionDock request={sendRequest()} onStop={stop} />));
		act(() => buttonByText(t("interaction.stop")).click());
		expect(stop).toHaveBeenCalledTimes(1);
		expect(answer).not.toHaveBeenCalledWith("m1", { kind: "send", choice: "send" });
	});

	it("shows the channel's own line for the person, with nothing for the model in it", () => {
		render(sendRequest({ destination: 'your own mailbox (Himalaya account "gmail")' }));
		expect(host.textContent).toContain('your own mailbox (Himalaya account "gmail")');
		expect(host.textContent).not.toMatch(/needs "to"/);
	});

	it("reads like a mail: the channel, recipients and subject are a labelled list above the body, and the body is its own block", () => {
		render(sendRequest());
		const draft = host.querySelector("[data-send-draft]");
		expect(draft).not.toBeNull();
		const terms = [...(draft?.querySelectorAll("dl > dt") ?? [])].map((term) => term.textContent?.trim());
		expect(terms).toEqual([t("interaction.send.channel"), t("interaction.send.to"), t("interaction.send.subject")]);
		const values = [...(draft?.querySelectorAll("dl > dd") ?? [])].map((value) => value.textContent ?? "");
		expect(values[1]).toBe("minji@example.com, kim@example.com");
		expect(values[2]).toBe("Q3 numbers");
		const body = draft?.querySelector("[data-send-body]");
		expect(body?.textContent).toBe("Attached.\n두 번째 줄");
		expect(draft?.querySelector("dl")?.contains(body ?? null)).toBe(false);
	});

	it("keeps every way out on one row, the two answers on its end with Send last", () => {
		render(sendRequest());
		const actions = host.querySelector("[data-send-actions]");
		expect(actions).not.toBeNull();
		const labels = [...(actions?.querySelectorAll("button") ?? [])].map((button) => button.textContent?.trim());
		expect(labels).toEqual([t("interaction.send.tellInstead"), t("interaction.stop"), t("interaction.send.dontSend"), t("interaction.send.send")]);
	});
});
