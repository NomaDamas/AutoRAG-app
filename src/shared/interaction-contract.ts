/**
 * What the AI Search agent asks the person, and how the person answers, shared by the
 * Electron main process and the renderer.
 *
 * Three things reach the person or constrain a run (the permission mode and questions from librarian v2.15):
 *
 * - The **permission mode** ({@link ApprovalMode}): `readonly` (default) enforces
 *   OS-level read-only filesystem sandboxing on `bash`/`powershell` and blocks
 *   write/edit/mutating tools; `full` allows unrestricted file reads and writes.
 * - A **question** from the `ask_user` tool: the agent needs a decision or a fact
 *   it cannot find out itself. It is multiple choice, free text, or 2-4 independent
 *   questions together.
 * - An **automation** the agent is about to save with `manage_automations`: the person sees the rule filled in
 *   (Figma 672:3740), may change it, and adds it or not. Nothing is written before that answer.
 *
 * The question and the automation are requests tied to one running search (`searchId`). The panel of that search
 * shows the open request in place of its message box and sends the answer back with
 * {@link InteractionBridge.answer}; the run waits for it. Stop, or the run ending,
 * closes the request. All payloads are plain serializable shapes, never pi or
 * librarian class instances.
 */

import type { AutomationDraft } from "./automation-contract";
import type { MagicAction } from "./context-menu-contract";

export type ApprovalMode = "readonly" | "full";

/** Order the mode menu lists them, strictest first. */
export const APPROVAL_MODES: readonly ApprovalMode[] = ["readonly", "full"];

export const DEFAULT_APPROVAL_MODE: ApprovalMode = "readonly";

export function isApprovalMode(value: unknown): value is ApprovalMode {
	return typeof value === "string" && (APPROVAL_MODES as readonly string[]).includes(value);
}

/** Migrate persisted v2.12–v2.14 modes (`ask` / `auto`) to `readonly`, preserving valid modes and falling back otherwise. */
export function normalizeApprovalMode(value: unknown, fallback: ApprovalMode = DEFAULT_APPROVAL_MODE): ApprovalMode {
	if (isApprovalMode(value)) return value;
	if (typeof value === "string") {
		const normalized = value.trim().toLowerCase();
		if (normalized === "read-only" || normalized === "ask" || normalized === "auto") return "readonly";
		if (normalized === "full") return "full";
	}
	return fallback;
}

export const INTERACTION_CHANNELS = {
	getMode: "interaction:getMode",
	setMode: "interaction:setMode",
	modeChanged: "interaction:modeChanged",
	pending: "interaction:pending",
	request: "interaction:request",
	closed: "interaction:closed",
	answer: "interaction:answer",
} as const;

/** What a flagged call does to a file that existed before it ran (the librarian's categories). */
export type ChangeCategory = "delete" | "move" | "rename" | "overwrite" | "edit" | "unclear";

export const CHANGE_CATEGORIES: readonly ChangeCategory[] = ["delete", "move", "rename", "overwrite", "edit", "unclear"];

/** One choice of a question. `title` is also what the model receives back as the selection. */
export interface QuestionOption {
	readonly title: string;
	readonly description?: string;
}

export interface Question {
	readonly question: string;
	/** What the agent found out so far; shown with the question. */
	readonly context?: string;
	/** Empty: a text answer only. */
	readonly options: readonly QuestionOption[];
	/** Several options may be picked. */
	readonly allowMultiple: boolean;
	/** The person may write an answer instead of picking (always true when there are no options). */
	readonly allowFreeform: boolean;
}

interface RequestBase {
	/** Unique per request; the key of the answer. */
	readonly id: string;
	/** The search run this request belongs to. */
	readonly searchId: string;
}

/** `ask_user`: one question, or 2-4 shown together under an optional `heading`. */
export interface QuestionRequest extends RequestBase {
	readonly kind: "question";
	readonly heading?: string;
	readonly questions: readonly Question[];
}

/** The file-change gate asks whether one call may run. */
export interface ApprovalRequest extends RequestBase {
	readonly kind: "approval";
	/**
	 * Why the person is asked, in the gate's own words (English): Jev's reason for not approving a call it
	 * flagged, or why it could not classify one. Empty in `ask`, where every call is asked and there is nothing to
	 * add; the panel's headline is translated and this is only ever shown beneath it.
	 */
	readonly reason: string;
	/** What the call does to existing files; empty in `ask` (nothing was classified) and for a call Jev could not classify. */
	readonly categories: readonly ChangeCategory[];
	/** The call: a shell command, or `write <path>` / `edit <path>`. */
	readonly call: string;
	/**
	 * What "allow for this session" covers: `categories` (those kinds of change), `unclassified`
	 * (every call Jev could not read) or `all` (every call, in `ask`).
	 */
	readonly sessionScope: "categories" | "unclassified" | "all";
}

/** `manage_automations` save: the rule the agent wrote, held until the person adds it (as it is or changed) or not. */
export interface AutomationRequest extends RequestBase {
	readonly kind: "automation";
	/** The id the agent gave the rule. */
	readonly ruleId: string;
	readonly rule: AutomationDraft;
}

/** `upsert_magic_action`: the verified right-click automation the agent built, held until the person adds it or cancels. */
export interface MagicActionRequest extends RequestBase {
	readonly kind: "magic-action";
	readonly action: MagicAction;
	readonly isUpdate: boolean;
}

/**
 * `send_message`: the agent wants to send a message out of this machine (email, a chat). It cannot be taken back, so
 * the person sees the whole draft and decides; nothing is sent before that answer. `destination` is the channel's own
 * one-line description (whose mailbox, which chat); `text` is never cut.
 */
/** Where a send goes, as data (the librarian's `SendDestination`), so the card says it in the interface language. */
export type SendDestination = { readonly kind: "gmail"; readonly account: string; readonly mode: "send" | "draft" };

export interface SendRequest extends RequestBase {
	readonly kind: "send";
	readonly channel: string;
	/** The librarian's English line: shown only when there is no `where`. */
	readonly destination?: string;
	readonly where?: SendDestination;
	readonly to?: readonly string[];
	readonly subject?: string;
	readonly text: string;
}

export type InteractionRequest = QuestionRequest | ApprovalRequest | AutomationRequest | MagicActionRequest | SendRequest;

export type SendChoice = "send" | "deny" | "deny-with-note";

export type ApprovalChoice = "allow-once" | "allow-session" | "deny" | "deny-with-note";

/** The person's answer to one question. */
export type QuestionAnswer =
	| { readonly kind: "selection"; readonly selections: readonly string[]; readonly comment?: string }
	| { readonly kind: "freeform"; readonly text: string };

export type InteractionAnswer =
	/** `note` goes with `deny-with-note`: what the model should do instead (may be empty). */
	| { readonly kind: "approval"; readonly choice: ApprovalChoice; readonly note?: string }
	/** One entry per question of the request, in order; `null` skips that question. */
	| { readonly kind: "question"; readonly answers: readonly (QuestionAnswer | null)[] }
	/** 추가하기 on an automation request: the rule to save, as the person left it. */
	| { readonly kind: "automation"; readonly rule: AutomationDraft }
	/** 추가하기 on a right-click automation request: the verified action to save, as the person left it. */
	| { readonly kind: "magic-action"; readonly action: MagicAction }
	/** The person's decision on a message to send; `note` goes with `deny-with-note` (what the model should do instead). */
	| { readonly kind: "send"; readonly choice: SendChoice; readonly note?: string }
	/** The person dismissed the request (Esc, Skip). The model is told nothing was answered. */
	| { readonly kind: "cancel" };

export interface InteractionClosed {
	readonly id: string;
	readonly searchId: string;
	/** `answered`: this window's answer arrived; `cancelled`: Stop or the person's dismissal; `ended`: the run finished first. */
	readonly reason: "answered" | "cancelled" | "ended";
}

export interface InteractionBridge {
	getMode(): Promise<ApprovalMode>;
	/** Persists the mode and applies it to every running and later agent; resolves to the mode now in force. */
	setMode(mode: ApprovalMode): Promise<ApprovalMode>;
	/** Requests still open: a panel that mounts after a request opened (tab switch, reload) reads them here. */
	pending(): Promise<readonly InteractionRequest[]>;
	/** Resolves false when no open request has this id (already answered, cancelled, or ended). */
	answer(id: string, answer: InteractionAnswer): Promise<boolean>;
	onMode(listener: (mode: ApprovalMode) => void): () => void;
	onRequest(listener: (request: InteractionRequest) => void): () => void;
	onClosed(listener: (event: InteractionClosed) => void): () => void;
}
