import type { AutoRAGAgentOptions } from "@autorag/librarian";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { createAskUserTool } from "./ask-user-tool";
import { createHostUi, type RunInteraction } from "./host-ui";

type AgentTool = NonNullable<AutoRAGAgentOptions["tools"]>[number];
type SendApprover = NonNullable<AutoRAGAgentOptions["approveSend"]>;

/**
 * What one AutoRAG agent needs to put its questions in front of the person.
 *
 * - `askUserTool` goes in the agent's `tools`: the librarian's system prompt names `ask_user` when a tool of
 *   that name exists, and this one opens its question in the AI Search panel.
 * - `ui` is bound to the chat's pi session (`InteractiveSearchAgent.openSession`, the way pi's RPC mode binds its
 *   host: `session.bindExtensions({ uiContext, mode: "rpc" })`, again after every replaced session), so the
 *   librarian's file-change gate can ask for approval.
 * - `bind` names the run the questions belong to; between runs nobody can be asked.
 * - `approveSend` goes in the agent's options: the librarian asks it before a message leaves the machine, and it
 *   puts the whole draft in front of the person as a card. It refuses (throws) when no run is open to ask, because a
 *   message nobody could be asked about must not be sent.
 * - `current` is that run, for a tool the app wraps (the automation card, `automation-confirm`).
 */
export interface AgentInteraction {
	readonly askUserTool: AgentTool;
	readonly ui: ExtensionUIContext;
	readonly approveSend: SendApprover;
	bind(run: RunInteraction | undefined): void;
	current(): RunInteraction | undefined;
}

export function createAgentInteraction(): AgentInteraction {
	let current: RunInteraction | undefined;
	return {
		askUserTool: createAskUserTool(() => current),
		ui: createHostUi(() => current),
		approveSend: async (request, signal) => {
			const run = current;
			if (run === undefined) throw new Error("there is no open search to ask: the person cannot be asked");
			const answer = await run.open({ kind: "send", ...request }, signal);
			if (answer.kind !== "send" || answer.choice === "deny" || answer.choice === "deny-with-note") {
				const note = answer.kind === "send" && answer.choice === "deny-with-note" ? answer.note?.trim() : undefined;
				return note === undefined || note === "" ? { approved: false } : { approved: false, note };
			}
			return { approved: true };
		},
		bind: (run) => {
			current = run;
		},
		current: () => current,
	};
}
