/**
 * Search/chat contract shared by the Electron main process and the renderer.
 *
 * The main process owns one AutoRAGAgent instance (the "main search agent")
 * and streams `searchDocumentsStream` events to the renderer over IPC.
 * Quick = the stream's `preliminary` event (the fast phase's plain-text answer);
 * Deep = the stream's `complete` event (full SearchDocumentsResponse). A run
 * that ends without verification (Jev judged the fast answer final, or routed
 * to a direct answer) streams only `complete`; that single answer is sent as
 * `quick`, never as `deep`, so the panel does not show the same text twice.
 * While a phase runs, the main process also forwards the agent's live model
 * stream: `thinking` signals (once per phase) that the model started
 * reasoning — the reasoning text itself never crosses IPC — and
 * `quick-draft` / `deep-draft` carry the answer text streamed so far (a full
 * snapshot, not a delta). The following `quick` / `deep` event carries the
 * authoritative full answer and supersedes the draft. `done` closes every run
 * that was not cancelled, after any `deep` or `error` event.
 *
 * When verification corrects the Quick answer it does so claim by claim (AutoRAG#2186): each correction is a `revision`
 * event, and `deep` then carries only what the librarian's final answer says beyond the corrected Quick answer, with
 * the evidence of every source the corrections cite. The corrections are stored with the answer (`revisions`) so a chat
 * read back from history shows them again.
 *
 * A message sent while a run streams steers that run instead of starting a
 * new one (`steer`): the librarian delivers it before the run's next model
 * request, cuts in-flight retrieval short, and always verifies, so the Deep
 * answer follows the correction. `steer-delivered` reports the moment a model
 * request took the run's pending steers.
 *
 * All payloads crossing IPC are plain serializable shapes defined here —
 * never pi/librarian class instances.
 */

import type { AnswerRevision } from "./answer-revision";

export const SEARCH_CHANNELS = {
	start: "search:start",
	steer: "search:steer",
	classifyFollowUp: "search:classifyFollowUp",
	cancel: "search:cancel",
	event: "search:event",
	historyList: "search:historyList",
	historyGet: "search:historyGet",
	historySearch: "search:historySearch",
	historyClear: "search:historyClear",
	pasteImage: "search:pasteImage",
} as const;

/**
 * Something attached to a chat message: a local file or folder, or a web link.
 * Files and folders dropped on AI Search (from the Finder rows or from
 * another app) and dropped links reach the agent as context: the path or URL
 * always, and file content when it can be read.
 */
export interface ChatAttachment {
	readonly kind: "file" | "folder" | "url";
	/** Absolute path for files and folders; the URL for links. */
	readonly id: string;
	/** Display name. */
	readonly name: string;
}

export interface CitationEvidence {
	readonly number: number;
	readonly title: string;
	readonly summary: string;
	/** Real source path (local files) or datasource virtual id. */
	readonly source: string | null;
	readonly excerpts: readonly string[];
	/** Relevance 0..1 when the librarian measured one; absent for results derived from the answer's citations. */
	readonly confidence?: number;
}

/** One assistant answer phase mapped for the UI. */
export interface AnswerPhase {
	readonly answer: string;
	readonly evidence: readonly CitationEvidence[];
}

export type AnswerPhaseName = "quick" | "deep";

/**
 * What the person can do about a run's error, when the main process knows: `open-plan` goes to Settings → Subscription &
 * Usage; `new-chat` answers a conversation that no longer fits the model even after pi summarised it (start a new chat,
 * or ask about less at once).
 */
export type SearchErrorAction = "open-plan" | "new-chat";

/**
 * What a run did to the model's view of the chat (issue #389), shown in the conversation where it happened: before or
 * after the run's Quick answer.
 * - `compacted`: the conversation no longer fit the model, so pi replaced its earlier turns with a summary; the model
 *   may miss details from them.
 * - `trimmed`: a result this run fetched was larger than a model request can carry, so the model saw only part of it.
 */
export interface ContextNotice {
	readonly kind: "compacted" | "trimmed";
	readonly timing: SteerTiming;
}

/**
 * Why the documents a run is about to search may not all be there:
 * - `indexing`: an index run (folders or a datasource) is still going;
 * - `failed`: the last run stopped before it finished;
 * - `empty`: nothing is indexed;
 * - `few`: a handful of documents is indexed, below what a search can work with.
 * The main process decides; the panel only words it.
 */
export type IndexNoticeReason = "indexing" | "failed" | "empty" | "few";

export interface IndexNotice {
	readonly reason: IndexNoticeReason;
	/** Documents indexed across the folders and enabled sources; `null` when the size could not be read. */
	readonly documents: number | null;
}

export interface ImageGenerationUpdate {
	readonly generationId: string;
	readonly stage: "starting" | "partial" | "completed" | "error";
	readonly prompt: string;
	readonly model?: string;
	readonly provider?: string;
	readonly partialIndex?: number;
	readonly totalPartials: number;
	readonly previewDataUrl?: string;
	readonly outputPath?: string;
	readonly error?: string;
}

export type SearchStreamEvent =
	| { readonly type: "progress"; readonly searchId: string; readonly text: string }
	| { readonly type: "image-generation"; readonly searchId: string; readonly generation: ImageGenerationUpdate }
	| { readonly type: "thinking"; readonly searchId: string; readonly phase: AnswerPhaseName }
	| { readonly type: "quick-draft"; readonly searchId: string; readonly text: string }
	| { readonly type: "deep-draft"; readonly searchId: string; readonly text: string }
	| { readonly type: "quick"; readonly searchId: string; readonly sessionId: string; readonly phase: AnswerPhase }
	| { readonly type: "deep"; readonly searchId: string; readonly sessionId: string; readonly phase: AnswerPhase }
	/**
	 * The verification corrected the Quick answer the person already read. One event per correction, after `quick` and
	 * before `deep`. `original` is the claim as the person read it in the Quick answer.
	 */
	| { readonly type: "revision"; readonly searchId: string; readonly revision: AnswerRevision }
	/** `action` accompanies an error the person can act on (the weekly credits are used up, the conversation outgrew the model). */
	| { readonly type: "error"; readonly searchId: string; readonly message: string; readonly action?: SearchErrorAction }
	| { readonly type: "cancelled"; readonly searchId: string }
	/** The run is searching the person's own documents (Jev routed it to the local branch) and the index is not ready. */
	| { readonly type: "index-notice"; readonly searchId: string; readonly notice: IndexNotice }
	/** A model request of the run took every steer sent so far. */
	| { readonly type: "steer-delivered"; readonly searchId: string }
	/** pi is summarising the chat's earlier turns (`active`), or has stopped: the run is not stuck meanwhile. */
	| { readonly type: "compacting"; readonly searchId: string; readonly active: boolean }
	| { readonly type: "context-notice"; readonly searchId: string; readonly notice: ContextNotice }
	| { readonly type: "done"; readonly searchId: string }
	/** Sent after `done`, once the chat has a model-written title (see {@link ChatRecord.summaryTitle}). */
	| { readonly type: "title"; readonly searchId: string; readonly chatId: string; readonly title: string };

/** What a message sent during a run is: a correction of that run, or the next question. */
export type FollowUpKind = "steer" | "next";

/** When a steer reached the run: before or after its Quick answer was shown. */
export type SteerTiming = "before-quick" | "after-quick";

export interface ChatMessageUser {
	readonly role: "user";
	readonly text: string;
	readonly attachments: readonly ChatAttachment[];
	readonly at: string;
	/** Sent while the run streamed, to correct it; absent on the question that started the run. */
	readonly steer?: SteerTiming;
}

export interface ChatMessageAssistant {
	readonly role: "assistant";
	readonly sessionId: string;
	readonly quick: AnswerPhase | null;
	readonly deep: AnswerPhase | null;
	readonly stopped: boolean;
	readonly at: string;
	/** What the run did to the model's view of the chat, in order; absent when nothing. */
	readonly context?: readonly ContextNotice[];
	/** The corrections the verification made to `quick`, in order; absent when it made none. */
	readonly revisions?: readonly AnswerRevision[];
}

export type ChatMessage = ChatMessageUser | ChatMessageAssistant;

export interface ChatSummary {
	readonly id: string;
	readonly title: string;
	/** First Quick answer with markup stripped. */
	readonly snippet: string;
	readonly updatedAt: string;
}

export interface ChatRecord extends ChatSummary {
	readonly messages: readonly ChatMessage[];
	/** The short title the answer model wrote once the first answer was in; it replaces the first question as `title`. */
	readonly summaryTitle?: string;
}

/**
 * Explicit Turn-1 route override chosen by the user (for example clicking Find / Summarize / Organize / Automate
 * in AI Agent). When provided, the first turn bypasses Jev's initial query-route classification and runs the
 * matching branch directly.
 */
export type SearchRouteOverride = "local" | "organize" | "extra" | "config";

/** Valid values for {@link SearchRouteOverride}, used for IPC payload validation. */
export function isSearchRouteOverride(value: unknown): value is SearchRouteOverride {
	return value === "local" || value === "organize" || value === "extra" || value === "config";
}

export interface SearchBridge {
	/**
	 * Start a Quick+Deep search. Events stream to the sender via SEARCH_CHANNELS.event. `viewingFolder` is the folder the
	 * person has open when they ask from the right sidebar with nothing selected: a hint to the model, never a limit.
	 * `routeOverride` bypasses Jev's initial branch classification on Turn 1 when the person picked an explicit mode.
	 */
	start(
		searchId: string,
		chatId: string,
		query: string,
		attachments: readonly ChatAttachment[],
		viewingFolder?: string,
		routeOverride?: SearchRouteOverride,
	): Promise<void>;
	/**
	 * Steer the running search `searchId` with a correction. Resolves true when
	 * the run took it, false when that run is not running (finished, stopped,
	 * past its last model request, or unknown): the caller then asks the text
	 * as a new question.
	 */
	steer(searchId: string, text: string): Promise<boolean>;
	/** Sorts a message sent during the run `searchId`; `next` when it cannot tell. Absent: every such message is `next`. */
	classifyFollowUp?(searchId: string, text: string): Promise<FollowUpKind>;
	cancel(searchId: string): Promise<void>;
	/**
	 * Keep an image pasted from the clipboard (`base64` is the file's bytes) and return the file attachment that stands for
	 * it. null when nothing was kept: the model takes no images, or the image is not a PNG, JPEG, GIF or WebP.
	 */
	pasteImage(mimeType: string, base64: string): Promise<ChatAttachment | null>;
	historyList(): Promise<readonly ChatSummary[]>;
	historyGet(chatId: string): Promise<ChatRecord | null>;
	historySearch(query: string): Promise<readonly ChatSummary[]>;
	historyClear(): Promise<void>;
	readonly onEvent?: (listener: (event: SearchStreamEvent) => void) => () => void;
}
