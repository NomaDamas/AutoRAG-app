/**
 * The inspector's AI chat: AI Search shown beside the file list instead of in
 * its own tab. It is not a second kind of conversation. A chat the inspector
 * starts is an ordinary AI Search chat with an ordinary `chatId`: the main
 * process stores it in the same history, it carries the same title rules, and
 * ⤢ opens the same chat in an AI Search tab, where it continues.
 *
 * Each folder tab holds at most one inspector chat: the one it last showed.
 * A question typed in the Info view always starts a new chat about the
 * selection; "이어서 대화" goes back to the tab's chat as it was, and the chat
 * view's own composer continues it. The chat view's title opens the recent AI
 * Search history, so any earlier chat can become the tab's chat again.
 *
 * In the chat view the selection is context, not a filter: each item is
 * attached to the next question only the first time it enters the chat, so
 * asking again about the same file, or coming back to a file the chat already
 * has, attaches nothing. The Info view's composer only types: it shows no
 * attachment cards.
 *
 * The inspector lets go of its chat (the chat itself stays in history) on New
 * chat and when the tab closes. Changing the selection, moving between
 * folders, and going back to the Info view keep it.
 */

import type { AnswerRevision } from "../../../shared/answer-revision";
import type { AnswerPhase, ChatAttachment, ChatMessage, CitationEvidence, ImageGenerationUpdate, SteerTiming } from "../../../shared/search-contract";
import { mergePhaseEvidence } from "./evidence";
import { deliverSteers, restoreChat, settleSteers, type SteerItem } from "./steering";

export interface InspectorTurn {
	readonly question: string;
	/** Files the question brought into the chat: the selection's items that were new to it. */
	readonly attachments: readonly ChatAttachment[];
	/** The Quick answer, once it landed. It stays on screen when Deep lands after it, as in an AI Search tab. */
	readonly quick: AnswerPhase | null;
	/** The Deep answer, once it landed. */
	readonly deep: AnswerPhase | null;
	/** Quick text streamed so far, before `quick` lands. */
	readonly quickDraft: string;
	/** Deep text streamed so far, before `deep` lands. */
	readonly deepDraft: string;
	/** How long the run took when Deep landed, ms; null while it has not or for a chat read back from history. */
	readonly deepElapsed: number | null;
	/** Epoch ms the question was asked; 0 for a chat read back from history. */
	readonly startedAt: number;
	/** What the agent says it is doing (its note before a tool call); shown with the shimmer until Deep starts to arrive. */
	readonly progress: string;
	readonly error: string | null;
	readonly stopped: boolean;
	/** Corrections sent while the run streamed, in send order (see `state/steering.ts`). */
	readonly steers: readonly SteerItem[];
	/** The corrections the verification made to the Quick answer, in the order they arrived (see `state/answer-revisions.ts`). */
	readonly revisions: readonly AnswerRevision[];
	/** Live/completed image generations emitted during this turn. */
	readonly imageGenerations?: readonly ImageGenerationUpdate[];
}

export interface InspectorChat {
	readonly chatId: string;
	readonly turns: readonly InspectorTurn[];
	/** Epoch ms of the last question or answer, here or in the AI Search tab showing the same chat. */
	readonly updatedAt: number;
	/** The stored chat's title, for a chat opened from the history menu; a chat started here shows the selection. */
	readonly title?: string;
}

export interface InspectorChatTab {
	readonly chat: InspectorChat | null;
	readonly mode: "info" | "chat";
	/** Epoch ms the person last had the chat in front of them; an answer that landed after it is still unread. */
	readonly seenAt: number;
	/** The items the person removed from the next question with the attachment cards' ×. */
	readonly dismissed: readonly string[];
	/** Questions typed with ⌥Enter during a run, or steers the run refused: asked one by one once it ends. */
	readonly queued: readonly string[];
}

export const EMPTY_INSPECTOR_CHAT_TAB: InspectorChatTab = { chat: null, mode: "info", seenAt: 0, dismissed: [], queued: [] };

export type AgeUnit = "now" | "minutes" | "hours" | "days" | "months" | "years";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago `at` was, in the largest whole unit: "이어서 대화 · 5분 전", "· 2시간 전", "· 3일 전", "· 1달 전", "· 1년 전". */
export function relativeAge(at: number, now: number): { readonly unit: AgeUnit; readonly count: number } {
	const elapsed = Math.max(0, now - at);
	if (elapsed < MINUTE) return { unit: "now", count: 0 };
	if (elapsed < HOUR) return { unit: "minutes", count: Math.floor(elapsed / MINUTE) };
	if (elapsed < DAY) return { unit: "hours", count: Math.floor(elapsed / HOUR) };
	const days = Math.floor(elapsed / DAY);
	if (days < 30) return { unit: "days", count: days };
	if (days < 365) return { unit: "months", count: Math.floor(days / 30) };
	return { unit: "years", count: Math.floor(days / 365) };
}

/** An answer landed in the tab's chat since the person last looked at it: "이어서 대화" carries a dot. */
export function hasUnreadAnswer(tab: InspectorChatTab): boolean {
	return tab.chat !== null && tab.mode === "info" && tab.chat.updatedAt > tab.seenAt;
}

/** Every local file and folder the chat has been given so far. */
export function chatContext(chat: InspectorChat | null): ReadonlySet<string> {
	const ids = new Set<string>();
	for (const turn of chat?.turns ?? []) for (const att of turn.attachments) ids.add(att.id);
	return ids;
}

/**
 * What the next question carries of `targets` (the selection): the items the chat does not have yet and the person
 * did not take off with ×. A first question always carries the whole selection.
 */
export function pendingAttachments(tab: InspectorChatTab, targets: readonly ChatAttachment[]): readonly ChatAttachment[] {
	if (tab.chat === null) return targets;
	const context = chatContext(tab.chat);
	return targets.filter((target) => !tab.dismissed.includes(target.id) && !context.has(target.id));
}

/** The stored chat as inspector turns: both phases of each answer, as stored. */
export function turnsFromHistory(messages: readonly ChatMessage[]): readonly InspectorTurn[] {
	return restoreChat(messages).map((turn) => ({
		question: turn.question.text,
		attachments: turn.question.attachments,
		quick: turn.assistant?.quick ?? null,
		deep: turn.assistant?.deep ?? null,
		quickDraft: "",
		deepDraft: "",
		deepElapsed: null,
		startedAt: 0,
		progress: "",
		error: null,
		stopped: turn.assistant?.stopped ?? false,
		steers: turn.steers,
		revisions: turn.assistant?.revisions ?? [],
	}));
}

/** A question just asked: nothing has arrived yet. */
export function newTurn(question: string, attachments: readonly ChatAttachment[], startedAt: number): InspectorTurn {
	return { question, attachments, quick: null, deep: null, quickDraft: "", deepDraft: "", deepElapsed: null, startedAt, progress: "", error: null, stopped: false, steers: [], revisions: [] };
}

/** The verification corrected the running turn's Quick answer. */
export function addTurnRevision(chat: InspectorChat, revision: AnswerRevision): InspectorChat {
	return updateLastTurn(chat, (turn) => ({ ...turn, revisions: [...turn.revisions, revision] }));
}

/** Update or remove an image generation progress/result entry on the running turn. */
export function applyTurnImageGeneration(chat: InspectorChat, generation: ImageGenerationUpdate): InspectorChat {
	return updateLastTurn(chat, (turn) => {
		const list = turn.imageGenerations ?? [];
		if (generation.stage === "error") {
			return { ...turn, imageGenerations: list.filter((item) => item.generationId !== generation.generationId) };
		}
		const idx = list.findIndex((item) => item.generationId === generation.generationId);
		const next = idx === -1 ? [...list, generation] : list.map((item, i) => (i === idx ? generation : item));
		return { ...turn, imageGenerations: next };
	});
}

/** What a turn shows of the Quick answer: its landed phase, else the text streamed so far. */
export function quickTextOf(turn: InspectorTurn): string {
	return turn.quick?.answer ?? turn.quickDraft;
}

/** What a turn shows of the Deep answer: its landed phase, else the text streamed so far. */
export function deepTextOf(turn: InspectorTurn): string {
	return turn.deep?.answer ?? turn.deepDraft;
}

/** Every source either phase cites, by citation number (Deep wins a number both name): what a citation chip in either phase opens. */
export function turnEvidence(turn: InspectorTurn): readonly CitationEvidence[] {
	return mergePhaseEvidence(turn.deep?.evidence ?? [], turn.quick?.evidence ?? []);
}

/** Replace the chat's last turn. */
export function updateLastTurn(chat: InspectorChat, change: (turn: InspectorTurn) => InspectorTurn): InspectorChat {
	const last = chat.turns[chat.turns.length - 1];
	if (last === undefined) return chat;
	return { ...chat, turns: [...chat.turns.slice(0, -1), change(last)] };
}

/** How many questions the chat holds. */
export function questionCount(chat: InspectorChat | null): number {
	return chat?.turns.length ?? 0;
}

/** A correction was just sent to the chat's running turn: it waits for the next model request. */
export function addSteer(chat: InspectorChat, steer: SteerItem): InspectorChat {
	return updateLastTurn(chat, (turn) => ({ ...turn, steers: [...turn.steers, steer] }));
}

/** Take the steer `id` out of whichever turn holds it (the run refused it; it is asked as the next question instead). */
export function removeSteer(chat: InspectorChat, id: string): InspectorChat {
	if (!chat.turns.some((turn) => turn.steers.some((steer) => steer.id === id))) return chat;
	return { ...chat, turns: chat.turns.map((turn) => (turn.steers.some((steer) => steer.id === id) ? { ...turn, steers: turn.steers.filter((steer) => steer.id !== id) } : turn)) };
}

/** The steer `id` as it is while still held in the app, or undefined once it was sent, moved or removed. */
export function heldSteer(tab: InspectorChatTab, id: string): SteerItem | undefined {
	return tab.chat?.turns.flatMap((turn) => turn.steers).find((steer) => steer.id === id && steer.status === "held");
}

/** The held steer `id` goes out now: it waits for the next model request, placed by where the answer stands. */
export function sendHeldSteer(chat: InspectorChat, id: string): InspectorChat {
	const timing = steerTiming(chat);
	return updateLastTurn(chat, (turn) => ({ ...turn, steers: turn.steers.map((steer) => (steer.id === id ? { ...steer, timing, status: "pending" } : steer)) }));
}

/** The run is over: corrections never sent leave the chat and, with `requeue`, wait as next questions. */
export function releaseHeldSteers(tab: InspectorChatTab, requeue: boolean): InspectorChatTab {
	const held = tab.chat?.turns.flatMap((turn) => turn.steers).filter((steer) => steer.status === "held") ?? [];
	if (tab.chat === null || held.length === 0) return tab;
	const turns = tab.chat.turns.map((turn) => ({ ...turn, steers: turn.steers.filter((steer) => steer.status !== "held") }));
	return { ...tab, chat: { ...tab.chat, turns }, queued: requeue ? [...tab.queued, ...held.map((steer) => steer.text)] : tab.queued };
}

/** A model request of the running turn took every steer sent so far. */
export function deliverTurnSteers(chat: InspectorChat): InspectorChat {
	return updateLastTurn(chat, (turn) => {
		const steers = deliverSteers(turn.steers);
		return steers === turn.steers ? turn : { ...turn, steers };
	});
}

/** The run ended: a steer still waiting will never reach it. */
export function settleTurnSteers(chat: InspectorChat): InspectorChat {
	return updateLastTurn(chat, (turn) => {
		const steers = settleSteers(turn.steers);
		return steers === turn.steers ? turn : { ...turn, steers };
	});
}

/** When a steer sent now reaches the running turn: after its Quick answer landed, or before. */
export function steerTiming(chat: InspectorChat): SteerTiming {
	return chat.turns[chat.turns.length - 1]?.quick == null ? "before-quick" : "after-quick";
}
