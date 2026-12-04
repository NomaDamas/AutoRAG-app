import { describe, expect, it } from "vitest";
import { createAgentInteraction } from "../src/main/agent-interaction";
import { createInteractionHub } from "../src/main/interaction-hub";
import type { InteractionRequest, SendRequest } from "../src/shared/interaction-contract";

/**
 * A message the agent wants to send leaves the machine and cannot be taken back, so the window shows the whole
 * draft and the person decides. The librarian asks through `approveSend`; the app answers it with a card.
 */

function harness() {
	const requests: InteractionRequest[] = [];
	let counter = 0;
	const hub = createInteractionHub({
		emitRequest: (request) => requests.push(request),
		emitClosed: () => undefined,
		newId: () => `r${++counter}`,
	});
	const interaction = createAgentInteraction();
	interaction.bind({ open: (body, signal) => hub.open("run-1", body, signal) });
	return { hub, requests, interaction };
}

const draft = {
	channel: "mail",
	destination: 'email from your own mailbox (Himalaya account "gmail")',
	to: ["minji@example.com"],
	subject: "Q3 numbers",
	text: "Attached.\n두 번째 줄",
};

describe("send approval through the interaction hub", () => {
	it("opens a send request holding the whole draft, and sends only on the person's yes", async () => {
		const { hub, requests, interaction } = harness();
		const decision = interaction.approveSend(draft);
		expect(requests).toHaveLength(1);
		const request = requests[0] as SendRequest;
		expect(request).toMatchObject({ kind: "send", searchId: "run-1", ...draft });
		expect(hub.answer(request.id, { kind: "send", choice: "send" })).toBe(true);
		expect(await decision).toEqual({ approved: true });
	});

	it("does not send on a refusal, and passes the person's note back for the model", async () => {
		const { hub, requests, interaction } = harness();
		const plain = interaction.approveSend(draft);
		hub.answer((requests[0] as SendRequest).id, { kind: "send", choice: "deny" });
		expect(await plain).toEqual({ approved: false });

		const noted = interaction.approveSend(draft);
		hub.answer((requests[1] as SendRequest).id, { kind: "send", choice: "deny-with-note", note: "make it shorter" });
		expect(await noted).toEqual({ approved: false, note: "make it shorter" });
	});

	it("does not send when the card is dismissed or the run stops", async () => {
		const { hub, requests, interaction } = harness();
		const dismissed = interaction.approveSend(draft);
		hub.answer((requests[0] as SendRequest).id, { kind: "cancel" });
		expect(await dismissed).toEqual({ approved: false });

		const stopped = interaction.approveSend(draft);
		hub.closeRun("run-1", "cancelled");
		expect(await stopped).toEqual({ approved: false });
	});

	it("never sends when no run is open to ask: nobody can be asked, so it fails instead of guessing yes", async () => {
		const interaction = createAgentInteraction();
		await expect(interaction.approveSend(draft)).rejects.toThrow(/no open search|nobody/i);
	});

	it("refuses an answer that does not belong to a send request, and keeps the card open", () => {
		const { hub, requests, interaction } = harness();
		void interaction.approveSend(draft);
		const id = (requests[0] as SendRequest).id;
		expect(hub.answer(id, { kind: "approval", choice: "allow-once" })).toBe(false);
		expect(hub.answer(id, { kind: "question", answers: [] })).toBe(false);
		expect(hub.answer(id, { kind: "send", choice: "send-all" })).toBe(false);
		expect(hub.pending().map((request) => request.id)).toEqual([id]);
	});

	it("a note only goes with a refusal: a yes with a note is still just a yes", async () => {
		const { hub, requests, interaction } = harness();
		const decision = interaction.approveSend(draft);
		hub.answer((requests[0] as SendRequest).id, { kind: "send", choice: "send", note: "ignored" });
		expect(await decision).toEqual({ approved: true });
	});
});
