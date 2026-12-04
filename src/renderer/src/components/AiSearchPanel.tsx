import { errorReason } from "../../../shared/error-reason";
import {
	Fragment,
	forwardRef,
	useContext,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type DragEvent as ReactDragEvent,
	type FormEvent,
	type ReactElement,
} from "react";
import { useTranslation } from "react-i18next";
import { Square } from "lucide-react";
import type {
	AnswerPhase,
	ChatAttachment,
	ChatSummary,
	CitationEvidence,
	ContextNotice,
	IndexNotice,
	SearchErrorAction,
	SearchRouteOverride,
	SearchStreamEvent,
} from "../../../shared/search-contract";
import type { InteractionRequest } from "../../../shared/interaction-contract";
import type { ErrorFixSettingsPage } from "../../../shared/error-fix-contract";
import { chordFromKeyEvent, resolveEffectiveShortcuts } from "../../../shared/shortcuts-contract";
import { useFormattedShortcut, useShortcutSettings } from "../hooks/useShortcutSettings";
import { composerAction, deliverSteers, restoreChat, settleSteers, sortFollowUp, type SteerItem } from "../state/steering";
import { QueuedBubble, SentActions, SteerBubble } from "./FollowUpBubbles";
import { frontRequest } from "../state/interaction";
import { useInteractionQueue } from "../hooks/useInteractionQueue";
import { isImageOnlyLine, parseAnswerBlocks, parseInline, type AnswerBlock, type InlineSegment } from "../state/answer-markdown";
import { REVISION_MARK, type AnswerChange, type AnswerRevision } from "../../../shared/answer-revision";
import { drawQuickAnswer, splitRevisionMarks } from "../state/answer-revisions";
import { AnswerRevisionMark } from "./AnswerRevisionMark";
import { CodeBlock } from "./CodeBlock";
import { summaryRequest, type SummaryLanguage } from "../state/ai-summary";
import { attachmentsFromDrop, isAttachmentDrag, isThumbnailAttachment, mergeAttachments } from "../state/attachments";
import { AttachmentThumb } from "./AttachmentThumb";
import { attachPastedImages } from "../state/pasted-images";
import { appendTranscript } from "../../../shared/voice-contract";
import { useVoiceInput } from "../state/useVoiceInput";
import { MicrophonePermissionDialog } from "./MicrophonePermissionDialog";
import { VoiceWaveform } from "./VoiceWaveform";
import { ImageRow, lineImages, type ImageActions } from "./AnswerImage";
import { AnswerLink } from "./AnswerLink";
import { ScrollToBottomButton } from "./ScrollToBottomButton";
import { SeedLoader } from "./SeedLoader";
import { PipeTable } from "./PipeTable";
import { handleChatBodyScroll, smoothScrollChatToBottom, syncChatScrollToBottom } from "../state/chat-scroll";
import dazziLogo from "../assets/dazzi-logo.png";
import dazziMark from "../assets/dazzi-mark.png";
import {
	collectSessionEvidence,
	evidenceDetail,
	evidenceHeading,
	evidenceKind,
	accumulateEvidence,
	citationSource,
	unresolvedCitationNumbers,
	type EvidenceSelectionSource,
} from "../state/evidence";
import { HISTORY_SEARCH_DEBOUNCE_MS, groupChatHistory, HISTORY_BUCKET_KEYS, historyEmptyText } from "../state/history";
import { cn } from "../lib/cn";
import { enterKeyLabel, formatShortcut, hostPlatform } from "../lib/shortcuts";
import { ArrowUpIcon, CheckIcon, CloseIcon, FileTextIcon, FolderOutlineIcon, HistoryIcon, LinkIcon, MicIcon, NewChatIcon, SearchIcon, SparklesIcon, TabCloseIcon, ZapIcon } from "./icons";
import { iconButtonClass } from "./primitives/icon-button";
import { FileTile } from "./primitives/FileTile";
import { FileMention } from "./FileMention";
import { ApprovalModeMenu, useApprovalMode } from "./ApprovalModeMenu";
import { PhoneSheet, phoneFrameOf } from "./primitives/PhoneSheet";
import { ComposerField } from "./ComposerField";
import { InteractionDock } from "./InteractionDock";
import { AgentSegment } from "./AgentSegment";
import { AutomationNudge, type NudgePhase } from "./AutomationNudge";
import { AutomationsContext } from "./AutomationsTab";
import { AutomationDraftCard, templateTaken } from "./AutomationsView";
import { rightClickSentence } from "./RightClickWhen";
import { isAutomationRequest } from "../state/automation-intent";
import { putOff, readPutOff, suggestTemplate, type SuggestableTemplate } from "../state/automation-suggest";

import { IndexNoticeBanner } from "./IndexNotice";
import { CompactingStatus, ContextNoticeView } from "./ContextNotice";
import { RunErrorNotice } from "./RunErrorNotice";

/**
 * The kinds of work the empty AI tab offers under the composer (Figma 672:3638).
 * Picking one sets an explicit Turn-1 route override so the librarian bypasses
 * Jev's initial branch classification and runs the user's chosen mode directly:
 * - `find` / `summarize` -> `local` (retrieval + local/datasource search)
 * - `organize` -> `organize` (direct file-organization turn with organize skill)
 * - `automate` -> `config` (automation/self-config turn with setup skill & automation tools)
 */
const CAPABILITIES = [
	{ id: "find", Icon: SearchIcon, route: "local" as const },
	{ id: "summarize", Icon: FileTextIcon, route: "local" as const },
	{ id: "organize", Icon: FolderOutlineIcon, route: "organize" as const },
	{ id: "automate", Icon: ZapIcon, route: "config" as const },
] as const;
type Capability = (typeof CAPABILITIES)[number]["id"];

export function capabilityRouteOverride(capability: Capability | null): SearchRouteOverride | undefined {
	if (capability === null) return undefined;
	return CAPABILITIES.find((item) => item.id === capability)?.route;
}

const autorag = window.autorag;

/** History search fires this long after the last keystroke, so typing stays smooth. */
/** The composer's column (Figma 672:3638: 680 of the 959 frame); the conversation reads in a slightly narrower one. */
const CENTERED = "mx-auto w-full max-w-[680px]";
const MESSAGES = "mx-auto w-full max-w-[620px]";

/**
 * Imperative surface the shell drives on the active AI Search tab: ⌘K focuses
 * the composer, the sidebar's content search sends a query, "AI 요약" attaches
 * and sends in one step, and a drop on the tab / sidebar item attaches files.
 * Drops on the panel itself (Finder rows, files from other apps, browser links)
 * land here directly.
 */
export interface AiDockHandle {
	/** Seed the composer with `text` and send it at once, with `atts` added to the drafts of that run. */
	sendQuery(text: string, atts?: readonly ChatAttachment[]): void;
	/** Leave `text` in the composer unsent (`focus: false` types without stealing focus mid-animation); by default the composer is focused so the person finishes the sentence. */
	prefill(text: string, options?: { readonly focus?: boolean }): void;
	/** Append draft attachments and focus the composer (`focus: false` leaves the keyboard down). */
	attach(atts: readonly ChatAttachment[], options?: { readonly focus?: boolean }): void;
	/** Take draft attachments back out by id; ones already sent with a question are not drafts and stay in the chat. */
	detach(ids: readonly string[]): void;
	/**
	 * "AI 요약": fold the target into the dock's drafts and send the summary run
	 * as one step. Sending is a single call because `attach` only reaches
	 * `attachmentsRef` on the next render, so an attach-then-send pair would
	 * leave the attachment out of the run.
	 */
	summarize(atts: readonly ChatAttachment[]): void;
	/** Focus the composer (pending until the panel is the visible tab). */
	focusComposer(): void;
	/** Open or close the 대화 기록 list (the phone shell puts the button in its own nav bar). */
	toggleHistory(): void;
	/** Start a new conversation, like the panel's 새 대화 button. */
	newChat(): void;
	/** Show stored chat `id` (the inspector's ⤢), to continue it here; ignored while a run streams. */
	openChat(id: string): void;
	/** Open the 대화 기록 list (it stays open if it already is). */
	showHistory(): void;
	/** The stored chat this tab shows, or null before its first question (the 자동화 tab's chat follows it). */
	currentChatId(): string | null;
}

export interface AiSearchPanelProps {
	/**
	 * The panel's tab is the focused one: it answers shortcuts and publishes
	 * its evidence. A hidden panel keeps its chat.
	 */
	readonly active: boolean;
	/** The panel's tab is on screen in some pane (split panes show several). */
	readonly visible: boolean;
	readonly selectedEvidence: number | null;
	/**
	 * The person picked source `number` in the Inspector's evidence tabs: the panel scrolls its text to where that source
	 * is cited. `nonce` is new for every pick, so picking the same source again scrolls again.
	 */
	readonly evidenceJump?: { readonly number: number; readonly nonce: number } | null;
	readonly onSelectEvidence: (number: number) => void;
	readonly onPublish: (evidence: readonly CitationEvidence[], sessionEvidence?: readonly CitationEvidence[], freshEvidence?: readonly number[]) => void;
	/** Images in an answer: a local picture opens in Quick Look, a web image's page in the OS browser. */
	readonly imageActions: ImageActions;
	/** The Interface language setting: "AI 요약" asks in this language. */
	readonly language: SummaryLanguage;
	/** Goes to a Settings page: an error leads to the model settings, or to Subscription & Usage when the plan is the problem; the index warning leads to Indexing. */
	readonly onOpenSettings: (page: ErrorFixSettingsPage) => void;
	/** Goes to the Settings page of one configured data source, by its alias (a button of the AI fix). */
	readonly onOpenSource: (alias: string) => void;
	/** The 자동화 half of the head's 채팅 | 자동화 (absent on the phone, which has its own tabs). */
	readonly onShowAutomations?: (() => void) | undefined;
	/**
	 * A citation chip or a source card was tapped. The desktop shows evidence in the
	 * inspector beside the chat, so it leaves this out; the phone shell has no room
	 * for that and opens its evidence sheet here.
	 */
	readonly onCitation?: ((number: number) => void) | undefined;
	/**
	 * Phone layout (remote session on a phone): the empty chat shows example
	 * questions, each answer lists its sources as tappable cards, and the desktop
	 * keyboard hints go. The desktop window never sets it.
	 */
	readonly phone?: boolean | undefined;
	/** The shown chat's title (null for a new chat): the phone shell draws it in its own nav bar. */
	readonly onTitle?: ((title: string | null) => void) | undefined;
	/** Told when 대화 기록 opens or closes, for a host that draws its own button for it (the phone's chat sheet). */
	readonly onHistoryOpen?: ((open: boolean) => void) | undefined;
	/**
	 * The phone shell shows the panel as a sheet over the screen a question is asked from: the composer names what is
	 * asked about, a row of questions to tap stands over it, and the start mark stays with the full tab.
	 */
	readonly phoneSheet?: { readonly placeholder: string; readonly suggestions: readonly string[] } | undefined;
}

/** The parent folder of a local attachment, derived from its absolute path. */
function parentFolder(att: ChatAttachment): string | null {
	if (att.kind !== "file" && att.kind !== "folder") return null;
	const parts = att.id.split(/[\\/]/u).filter((part) => part.length > 0);
	return parts.length >= 2 ? parts[parts.length - 2] ?? null : null;
}

export function formatElapsed(ms: number): string {
	return `${Math.max(1, Math.round(ms / 1000))}s`;
}

export const AiSearchPanel = forwardRef<AiDockHandle, AiSearchPanelProps>(function AiSearchPanel(
	{ active, visible, selectedEvidence, evidenceJump = null, onSelectEvidence, onPublish, imageActions, language, onOpenSettings, onOpenSource, onCitation, phone = false, onShowAutomations, onTitle, onHistoryOpen, phoneSheet },
	ref,
): ReactElement {
	const { t } = useTranslation();
	const [query, setQuery] = useState("");
	const [quick, setQuick] = useState<AnswerPhase | null>(null);
	const [deep, setDeep] = useState<AnswerPhase | null>(null);
	const [quickDraft, setQuickDraft] = useState("");
	const [deepDraft, setDeepDraft] = useState("");
	const [progress, setProgress] = useState("");
	const [searchId, setSearchIdState] = useState<string | null>(null);
	// The event listener reads the active id from a ref: it is set before
	// search.start is invoked, so no event of the new run can arrive while a
	// re-subscription is still pending.
	const searchIdRef = useRef<string | null>(null);
	const setSearchId = (value: string | null): void => {
		searchIdRef.current = value;
		setSearchIdState(value);
	};
	const [error, setError] = useState<string | null>(null);
	/** The action the main process attached to `error` (shown only while that same message is on screen). */
	const [errorAction, setErrorAction] = useState<{ readonly message: string; readonly action: SearchErrorAction } | null>(null);
	/** The warning that the index this run searches is not ready; belongs to the latest run and ends with the next question. */
	const [indexNotice, setIndexNotice] = useState<IndexNotice | null>(null);
	/** pi is summarising the chat's earlier turns for the current run (issue #389). */
	const [compacting, setCompacting] = useState(false);
	/** What the current run did to the model's view of the chat, in order. */
	const [contextNotices, setContextNotices] = useState<readonly ContextNotice[]>([]);
	/** The corrections the verification made to the Quick answer, in the order they arrived. */
	const [revisions, setRevisions] = useState<readonly AnswerRevision[]>([]);
	/** They arrived while this panel watched, so they move; a chat read back from history shows them settled. */
	const [revisionsMove, setRevisionsMove] = useState(false);
	const { mode: approvalMode, setMode: changeMode } = useApprovalMode();
	/** The agent's open requests, oldest first, across every search this panel hosts. */
	const interactionQueue = useInteractionQueue();
	const [stopped, setStopped] = useState(false);
	const [submittedQuery, setSubmittedQuery] = useState<string | null>(null);
	const [submittedAttachments, setSubmittedAttachments] = useState<readonly ChatAttachment[]>([]);
	const [chatId, setChatId] = useState<string | null>(null);
	/** Earlier turns of this chat, oldest first; the live state above is the latest turn. */
	const [pastTurns, setPastTurns] = useState<readonly PastTurn[]>([]);
	const pastTurnsRef = useRef(pastTurns);
	pastTurnsRef.current = pastTurns;
	const chatIdRef = useRef(chatId);
	/** The head's title: the chat's model-written title, its first question until that arrives, or null for a new chat. */
	const [chatTitle, setChatTitle] = useState<string | null>(null);
	useEffect(() => onTitle?.(chatTitle), [chatTitle, onTitle]);
	/** Which turn and phase's citation chip the user clicked last; null uses the newest non-empty turn. */
	const [evidenceSource, setEvidenceSource] = useState<EvidenceSelectionSource | null>(null);
	chatIdRef.current = chatId;
	const [historyOpen, setHistoryOpen] = useState(false);
	useEffect(() => onHistoryOpen?.(historyOpen), [historyOpen, onHistoryOpen]);
	const [historyQuery, setHistoryQuery] = useState("");
	const [history, setHistory] = useState<readonly ChatSummary[]>([]);
	const [attachments, setAttachments] = useState<readonly ChatAttachment[]>([]);
	/** Corrections sent while the current run streamed, in send order. */
	const [steers, setSteers] = useState<readonly SteerItem[]>([]);
	/** Questions queued with ⌥Enter during a run, asked one by one once it ends. */
	const [queued, setQueued] = useState<readonly string[]>([]);
	/** The hint picked in the empty tab; cleared once the conversation starts. */
	const [capability, setCapability] = useState<Capability | null>(null);
	/** The automation this turn's answer suggests under it, and how far the person took it. */
	const [suggestion, setSuggestion] = useState<{ readonly id: SuggestableTemplate; readonly phase: NudgePhase | "gone" } | null>(null);
	// "자동화 만들어줘" asked here: the person's words, the reply, and the empty 새 자동화 card, as the 자동화 sidebar
	// answers its 새 자동화 button. Each keeps its place after the turns asked before it (`after`) and is not a search.
	const [starters, setStarters] = useState<readonly { readonly key: string; readonly ask: string; readonly after: number; readonly added: boolean }[]>([]);
	const automationsShell = useContext(AutomationsContext);
	const queuedRef = useRef(queued);
	queuedRef.current = queued;
	/** The current run already showed its Quick answer (read by steer timing). */
	const quickShownRef = useRef(false);
	const [deepElapsed, setDeepElapsed] = useState<number | null>(null);
	const [dragActive, setDragActive] = useState(false);
	const [dragName, setDragName] = useState<string | null>(null);
	const lastDragAtRef = useRef(0);
	const inputRef = useRef<HTMLTextAreaElement | null>(null);
	const composeBoxRef = useRef<HTMLDivElement | null>(null);
	const lastIdleHeightRef = useRef<number | null>(null);
	const prevVoiceActiveRef = useRef(false);
	/** What went wrong with dictation (not signed in, microphone refused, nothing heard): a line by the composer, never the run's error card. */
	const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
	const voice = useVoiceInput({
		voice: autorag.voice,
		language,
		onTranscript: (text, submitImmediately) => {
			const merged = appendTranscript(query, text);
			setVoiceNotice(null);
			if (submitImmediately === true) {
				sendDraft(merged, false);
				return;
			}
			setQuery(merged);
		},
		onError: setVoiceNotice,
	});
	const voiceActive = voice.phase === "listening" || voice.phase === "transcribing";

	useEffect(() => {
		if (voiceActive) return;
		const box = composeBoxRef.current;
		if (box === null) return;
		const recordHeight = (): void => {
			const h = box.getBoundingClientRect().height;
			if (h > 0) lastIdleHeightRef.current = h;
		};
		recordHeight();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(recordHeight);
		observer.observe(box);
		return () => observer.disconnect();
	}, [voiceActive]);

	useLayoutEffect(() => {
		if (prevVoiceActiveRef.current === voiceActive) return;
		prevVoiceActiveRef.current = voiceActive;
		const box = composeBoxRef.current;
		const fromHeight = voiceActive ? lastIdleHeightRef.current : 48;
		if (box !== null && fromHeight !== null) {
			const toHeight = box.getBoundingClientRect().height;
			const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
			if (!reduced && toHeight > 0 && Math.abs(fromHeight - toHeight) > 2 && typeof box.animate === "function") {
				box.animate(
					[
						{ height: `${fromHeight}px`, overflow: "hidden" },
						{ height: `${toHeight}px`, overflow: "hidden" },
					],
					{ duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" },
				);
			}
		}
		if (!voiceActive) {
			const field = inputRef.current;
			if (field !== null) {
				field.focus();
				const end = field.value.length;
				field.setSelectionRange(end, end);
			}
		}
	}, [voiceActive]);
	/** The request the dock shows right now; the submit guard and Escape read it. */
	const visibleRequestRef = useRef<InteractionRequest | null>(null);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	/** The chat follows its newest line only while the person is at the bottom; scrolling up lets go, and the floating button brings it back. */
	const followRef = useRef(true);
	const [awayFromBottom, setAwayFromBottom] = useState(false);
	const historySeq = useRef(0);
	const historyDebounce = useRef<number | null>(null);
	const startedAtRef = useRef(0);
	const pendingFocusRef = useRef(false);
	const activeRef = useRef(active);
	activeRef.current = active;
	const attachmentsRef = useRef(attachments);
	attachmentsRef.current = attachments;

	const submittedQueryRef = useRef(submittedQuery);
	submittedQueryRef.current = submittedQuery;
	const submittedAttachmentsRef = useRef(submittedAttachments);
	submittedAttachmentsRef.current = submittedAttachments;
	const steersRef = useRef(steers);
	steersRef.current = steers;
	const quickRef = useRef(quick);
	quickRef.current = quick;
	const deepRef = useRef(deep);
	deepRef.current = deep;
	const quickDraftRef = useRef(quickDraft);
	quickDraftRef.current = quickDraft;
	const deepDraftRef = useRef(deepDraft);
	deepDraftRef.current = deepDraft;
	const stoppedRef = useRef(stopped);
	stoppedRef.current = stopped;
	const errorRef = useRef(error);
	errorRef.current = error;
	const errorActionRef = useRef(errorAction);
	errorActionRef.current = errorAction;
	const deepElapsedRef = useRef(deepElapsed);
	deepElapsedRef.current = deepElapsed;
	const contextNoticesRef = useRef(contextNotices);
	contextNoticesRef.current = contextNotices;
	const revisionsRef = useRef(revisions);
	revisionsRef.current = revisions;

	useEffect(() => {
		if (!active) {
			setHistoryOpen(false);
			return;
		}
		if (!pendingFocusRef.current) return;
		pendingFocusRef.current = false;
		inputRef.current?.focus();
	}, [active]);

	useEffect(
		() => () => {
			if (historyDebounce.current !== null) window.clearTimeout(historyDebounce.current);
		},
		[],
	);

	/** The run is over: corrections never sent leave the chat and, with `requeue`, wait as next questions. */
	function releaseHeld(requeue: boolean): void {
		const held = steersRef.current.filter((steer) => steer.status === "held");
		if (held.length === 0) return;
		steersRef.current = steersRef.current.filter((steer) => steer.status !== "held");
		setSteers((current) => current.filter((steer) => steer.status !== "held"));
		if (requeue) setQueued((current) => [...current, ...held.map((steer) => steer.text)]);
	}

	useEffect(() => {
		const unsubscribe = autorag.search.onEvent?.((event: SearchStreamEvent) => {
			// The title comes after the run is over, for whichever chat it names.
			if (event.type === "title") {
				if (event.chatId === chatIdRef.current) setChatTitle(event.title);
				return;
			}
			if (event.searchId !== searchIdRef.current) return;
			switch (event.type) {
				case "progress":
					setProgress(event.text);
					break;
				case "index-notice":
					setIndexNotice(event.notice);
					break;
				case "thinking":
					// The reasoning text never crosses IPC; the panel's own pending
					// state drives the water-wave row, so the signal needs no state.
					break;
				case "quick-draft":
					setQuickDraft(event.text);
					break;
				case "deep-draft":
					setDeepDraft(event.text);
					break;
				case "quick":
					setQuick(event.phase);
					setQuickDraft(event.phase.answer);
					if (deepRef.current === null) setDeepDraft("");
					setProgress("");
					quickShownRef.current = true;
					break;
				case "deep":
					setDeep(event.phase);
					setEvidenceSource(null);
					setDeepDraft(event.phase.answer);
					setDeepElapsed(startedAtRef.current === 0 ? null : Date.now() - startedAtRef.current);
					setProgress("");
					break;
				case "steer-delivered":
					setSteers(deliverSteers);
					break;
				case "compacting":
					setCompacting(event.active);
					break;
				case "context-notice":
					setContextNotices((current) => [...current, event.notice]);
					break;
				case "revision":
					setRevisions((current) => [...current, event.revision]);
					setRevisionsMove(true);
					break;
				case "error":
					releaseHeld(true);
					setError(event.message);
					setErrorAction(event.action === undefined ? null : { message: event.message, action: event.action });
					setProgress("");
					setCompacting(false);
					setSteers(settleSteers);
					setSearchId(null);
					break;
				case "cancelled":
					releaseHeld(false);
					setStopped(true);
					setProgress("");
					setCompacting(false);
					setSteers(settleSteers);
					setSearchId(null);
					break;
				case "done":
					releaseHeld(true);
					setProgress("");
					setCompacting(false);
					setSteers(settleSteers);
					setSearchId(null);
					break;
			}
		});
		return unsubscribe;
	}, []);

	// A question queued with ⌥Enter is asked as soon as the run it waited on ends.
	useEffect(() => {
		const [next, ...rest] = queued;
		if (searchId !== null || next === undefined) return;
		setQueued(rest);
		void runSearch(next, attachmentsRef.current);
	}, [searchId, queued]);

	const allTurnPhases = useMemo(
		() => [...pastTurns.map((turn) => ({ quick: turn.quick, deep: turn.deep })), { quick, deep }],
		[pastTurns, quick, deep],
	);
	const evidence = useMemo(
		() => accumulateEvidence(allTurnPhases, evidenceSource),
		[allTurnPhases, evidenceSource],
	);
	const sessionEvidence = useMemo(() => {
		const phases: (AnswerPhase | null)[] = [];
		for (const turn of pastTurns) {
			phases.push(turn.quick, turn.deep);
		}
		phases.push(quick, deep);
		return collectSessionEvidence(phases);
	}, [pastTurns, quick, deep]);

	// The sources the corrections just brought in, until the person has opened them: their chips in the answer and their
	// tabs in the inspector wear the sun colour meanwhile. A chat read back from history shows none of them as new.
	const [seenFresh, setSeenFresh] = useState<readonly number[]>([]);
	const quickFresh = useMemo(() => (revisionsMove ? (drawQuickAnswer(quick, deep, revisions)?.fresh ?? []) : []), [revisionsMove, quick, deep, revisions]);
	const unseenFresh = useMemo(() => quickFresh.filter((number) => !seenFresh.includes(number)), [quickFresh, seenFresh]);
	useEffect(() => {
		if (revisions.length === 0) setSeenFresh([]);
	}, [revisions]);
	useEffect(() => {
		if (active && selectedEvidence !== null && quickFresh.includes(selectedEvidence)) {
			setSeenFresh((current) => (current.includes(selectedEvidence) ? current : [...current, selectedEvidence]));
		}
	}, [active, selectedEvidence, quickFresh]);

	// Only the visible tab's chat feeds the inspector; it keeps that evidence
	// while the user browses folders in other tabs.
	useEffect(() => {
		if (active) onPublish(evidence, sessionEvidence, unseenFresh);
	}, [active, evidence, sessionEvidence, unseenFresh, onPublish]);

	function selectPhaseCitation(turnIndex: number, phase: "quick" | "deep", number: number): void {
		const nextSource: EvidenceSelectionSource = { turnIndex, phase };
		setEvidenceSource(nextSource);
		const nextEvidence = accumulateEvidence(allTurnPhases, nextSource);
		if (active) onPublish(nextEvidence, sessionEvidence, unseenFresh.filter((fresh) => fresh !== number));
		onSelectEvidence(number);
		onCitation?.(number);
	}

	// A source picked in the Inspector's evidence tabs: show where the text cites it, whichever turn that is.
	const handledJumpRef = useRef<number | null>(null);
	useEffect(() => {
		if (evidenceJump === null || !active || handledJumpRef.current === evidenceJump.nonce) return;
		handledJumpRef.current = evidenceJump.nonce;
		const source = citationSource(allTurnPhases, evidenceJump.number);
		if (source === null) return;
		setEvidenceSource(source);
		const scope = bodyRef.current?.querySelector(`[data-cite-scope="${source.turnIndex}:${source.phase}"]`);
		const target = scope?.querySelector(`[data-cite="${evidenceJump.number}"]`) ?? scope;
		target?.scrollIntoView({ block: "center", behavior: "smooth" });
	}, [evidenceJump, active, allTurnPhases]);

	const historyGroups = useMemo(() => groupChatHistory(history, new Date()), [history]);

	useEffect(() => {
		syncChatScrollToBottom(bodyRef.current, followRef.current);
	}, [quick, deep, quickDraft, deepDraft, submittedQuery, progress, attachments, steers, queued, pastTurns, compacting, contextNotices, revisions, starters]);

	useEffect(() => {
		followRef.current = true;
		setAwayFromBottom(false);
	}, [submittedQuery]);
	const onBodyScroll = (): void => {
		const away = handleChatBodyScroll(bodyRef.current);
		followRef.current = !away;
		setAwayFromBottom(away);
	};
	const scrollToBottom = (): void => {
		followRef.current = true;
		setAwayFromBottom(false);
		smoothScrollChatToBottom(bodyRef.current);
	};

	const shortcutSettings = useShortcutSettings();
	const historyShortcutLabel = useFormattedShortcut("aiToggleHistory");
	const newChatShortcutLabel = useFormattedShortcut("aiNewChat");
	useEffect(() => {
		if (!active) return;
		const onKeyDown = (event: globalThis.KeyboardEvent): void => {
			if (event.isComposing) return;
			const recorded = chordFromKeyEvent(event, hostPlatform());
			const effectiveShortcuts = resolveEffectiveShortcuts(shortcutSettings);
			if (recorded.kind === "valid" && recorded.chord === effectiveShortcuts.aiToggleHistory) {
				event.preventDefault();
				toggleHistory();
				return;
			}
			if (historyOpen && event.key === "Escape") {
				event.preventDefault();
				setHistoryOpen(false);
				return;
			}
			if (historyOpen) return;
			if (event.key === "Escape" && voice.phase === "listening") {
				event.preventDefault();
				voice.cancel();
				return;
			}
			if (event.key === "Escape" && searchIdRef.current !== null) {
				// The dock owns Escape while it is open: it dismisses the request (cancel
				// or deny), not the run.
				if (visibleRequestRef.current !== null) return;
				event.preventDefault();
				void stop();
				return;
			}
			if (recorded.kind === "valid" && recorded.chord === effectiveShortcuts.aiNewChat) {
				event.preventDefault();
				newChat();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	});

	useEffect(() => {
		if (!visible) return;
		const onDragOver = (event: globalThis.DragEvent): void => {
			if (event.dataTransfer === null || !isAttachmentDrag(event.dataTransfer.types)) return;
			if (event.clientX <= 0 && event.clientY <= 0) {
				lastDragAtRef.current = 0;
				setDragActive(false);
				setDragName(null);
				return;
			}
			lastDragAtRef.current = Date.now();
			setDragActive(true);
		};
		const reset = (): void => {
			lastDragAtRef.current = 0;
			setDragActive(false);
			setDragName(null);
		};
		window.addEventListener("dragover", onDragOver);
		window.addEventListener("drop", reset);
		window.addEventListener("dragend", reset);
		const watchdog = window.setInterval(() => {
			if (lastDragAtRef.current !== 0 && Date.now() - lastDragAtRef.current > 1000) reset();
		}, 250);
		return () => {
			window.removeEventListener("dragover", onDragOver);
			window.removeEventListener("drop", reset);
			window.removeEventListener("dragend", reset);
			window.clearInterval(watchdog);
			reset();
		};
	}, [visible]);

	async function runSearch(text: string, sent: readonly ChatAttachment[], routeOverride?: SearchRouteOverride): Promise<void> {
		if (searchIdRef.current !== null) return;
		// Only New chat starts a new chat; any other question continues the current one.
		const nextChatId = chatIdRef.current ?? crypto.randomUUID();
		const nextSearchId = crypto.randomUUID();
		if (submittedQueryRef.current !== null) {
			const finished: PastTurn = {
				question: submittedQueryRef.current,
				attachments: submittedAttachmentsRef.current,
				steers: steersRef.current,
				quick: quickRef.current,
				deep: deepRef.current,
				quickText: quickRef.current?.answer ?? quickDraftRef.current,
				deepText: deepRef.current?.answer ?? deepDraftRef.current,
				stopped: stoppedRef.current,
				error: errorRef.current,
				errorAction: errorRef.current !== null && errorActionRef.current?.message === errorRef.current ? errorActionRef.current.action : null,
				deepElapsed: deepElapsedRef.current,
				contextNotices: contextNoticesRef.current,
				revisions: revisionsRef.current,
			};
			setPastTurns((current) => [...current, finished]);
		}
		setSearchId(nextSearchId);
		setQuick(null);
		setEvidenceSource(null);
		setDeep(null);
		setQuickDraft("");
		setDeepDraft("");
		setError(null);
		setIndexNotice(null);
		setCompacting(false);
		setContextNotices([]);
		setRevisions([]);
		setRevisionsMove(false);
		setStopped(false);
		setSubmittedQuery(text);
		setSubmittedAttachments(sent);
		setSteers([]);
		quickShownRef.current = false;
		setDeepElapsed(null);
		setProgress(t("aiSearch.reviewing"));
		setChatId(nextChatId);
		// A new chat is headed by its question until the model names it.
		if (chatIdRef.current === null) setChatTitle(text.replace(/s+/gu, " ").trim());
		startedAtRef.current = Date.now();
		setAttachments([]);
		setQuery("");
		try {
			// Resolves when the run ends; the answer itself arrives as events.
			if (routeOverride === undefined) {
				await autorag.search.start(nextSearchId, nextChatId, text, sent);
			} else {
				await autorag.search.start(nextSearchId, nextChatId, text, sent, undefined, routeOverride);
			}
		} catch (startError) {
			if (searchIdRef.current !== nextSearchId) return;
			setError(errorReason(startError));
			setProgress("");
			setSearchId(null);
		}
	}

	function submit(event: FormEvent<HTMLFormElement>): void {
		event.preventDefault();
		// The dock replaces the composer while the agent waits; a stray Enter there
		// must never send the drafted text as a steer.
		if (visibleRequestRef.current !== null) return;
		send(false);
	}

	/**
	 * Send the composer. Idle: a new question. During a run: Enter steers it
	 * (the text corrects the search in flight) and ⌥Enter queues the text as
	 * the next question. Steers carry text only; drafted attachments stay in
	 * the tray for the next question.
	 */
	function sendDraft(rawDraft: string, altKey: boolean): void {
		const text = rawDraft.trim();
		const runId = searchIdRef.current;
		const action = composerAction({ searching: runId !== null, altKey });
		if (action === "ask") {
			if (text.length === 0) return;
			if (automationsShell !== null && !phone && capability === null && attachments.length === 0 && isAutomationRequest(text)) {
				setQuery("");
				followRef.current = true;
				setStarters((current) => [...current, { key: crypto.randomUUID(), ask: text, after: pastTurns.length + (submittedQueryRef.current === null ? 0 : 1), added: false }]);
				return;
			}
			void runSearch(text, attachments, capabilityRouteOverride(capability));
			return;
		}
		if (text.length === 0 || runId === null) return;
		setQuery("");
		if (action === "queue") {
			setQueued((current) => [...current, text]);
			return;
		}
		const id = crypto.randomUUID();
		setSteers((current) => [...current, { id, text, timing: quickShownRef.current ? "after-quick" : "before-quick", status: "held" }]);
		void sortFollowUp(() => autorag.search.classifyFollowUp?.(runId, text) ?? Promise.resolve("next")).then((kind) => {
			// Postponed, cancelled, or released when the run ended: nothing is left to do.
			if (heldText(id) === undefined) return;
			if (kind === "next") {
				postponeSteer(id);
				return;
			}
			const timing = quickShownRef.current ? "after-quick" : "before-quick";
			setSteers((current) => current.map((steer) => (steer.id === id ? { ...steer, timing, status: "pending" } : steer)));
			deliverSteer(runId, id, text);
		});
	}

	/** The text of the correction `id` while it is still held in the app. */
	function heldText(id: string): string | undefined {
		return steersRef.current.find((steer) => steer.id === id && steer.status === "held")?.text;
	}

	/** Sends a correction; a run past its last model request does not take it, and it is asked as the next question. */
	function deliverSteer(runId: string, id: string, text: string): void {
		const refused = (): void => {
			setSteers((current) => current.filter((steer) => steer.id !== id));
			setQueued((current) => [...current, text]);
		};
		void autorag.search.steer(runId, text).then((accepted) => {
			if (!accepted) refused();
		}, refused);
	}

	/** A held correction waits as the next question instead. */
	function postponeSteer(id: string): void {
		const text = heldText(id);
		if (text === undefined) return;
		setSteers((current) => current.filter((steer) => steer.id !== id));
		setQueued((current) => [...current, text]);
	}

	function cancelSteer(id: string): void {
		setSteers((current) => current.filter((steer) => !(steer.id === id && steer.status === "held")));
	}

	function unqueue(index: number): void {
		setQueued((current) => current.filter((_, position) => position !== index));
	}

	/** Work a waiting question into the answer in flight, now. */
	function sendQueuedNow(index: number): void {
		const runId = searchIdRef.current;
		const text = queuedRef.current[index];
		if (runId === null || text === undefined) return;
		const id = crypto.randomUUID();
		unqueue(index);
		setSteers((current) => [...current, { id, text, timing: quickShownRef.current ? "after-quick" : "before-quick", status: "pending" }]);
		deliverSteer(runId, id, text);
	}

	/** A waiting question back into the composer, after what is typed there. */
	function editQueued(index: number): void {
		const text = queuedRef.current[index];
		if (text === undefined) return;
		unqueue(index);
		setQuery((current) => [current.trim(), text].filter((part) => part !== "").join(" "));
		inputRef.current?.focus();
	}

	function send(altKey: boolean): void {
		sendDraft(query, altKey);
	}

	function clearHistoryDebounce(): void {
		if (historyDebounce.current === null) return;
		window.clearTimeout(historyDebounce.current);
		historyDebounce.current = null;
	}

	async function openHistory(): Promise<void> {
		clearHistoryDebounce();
		historySeq.current += 1;
		const seq = historySeq.current;
		const items = await autorag.search.historyList();
		if (seq !== historySeq.current) return;
		setHistory(items);
		setHistoryQuery("");
		setHistoryOpen(true);
	}

	function closeHistory(): void {
		clearHistoryDebounce();
		setHistoryOpen(false);
	}

	function toggleHistory(): void {
		if (historyOpen) {
			closeHistory();
			return;
		}
		void openHistory();
	}

	/** The store owns the matching (every question and answer body); a stale reply never lands after a newer keystroke. */
	async function searchHistory(value: string): Promise<readonly ChatSummary[]> {
		setHistoryQuery(value);
		historySeq.current += 1;
		const seq = historySeq.current;
		const items = await autorag.search.historySearch(value);
		if (seq !== historySeq.current) return [];
		setHistory(items);
		return items;
	}

	/** Coalesce keystrokes so one query reaches the store per 300ms burst of typing. */
	function onHistoryQueryChange(value: string): void {
		setHistoryQuery(value);
		clearHistoryDebounce();
		historyDebounce.current = window.setTimeout(() => {
			historyDebounce.current = null;
			void searchHistory(value);
		}, HISTORY_SEARCH_DEBOUNCE_MS);
	}

	function newChat(): void {
		clearHistoryDebounce();
		setQuick(null);
		setDeep(null);
		setQuickDraft("");
		setDeepDraft("");
		setError(null);
		setIndexNotice(null);
		setCompacting(false);
		setContextNotices([]);
		setRevisions([]);
		setRevisionsMove(false);
		setStopped(false);
		setProgress("");
		setEvidenceSource(null);
		setQuery("");
		setSubmittedQuery(null);
		setSubmittedAttachments([]);
		setAttachments([]);
		setSteers([]);
		setQueued([]);
		setChatId(null);
		setChatTitle(null);
		setPastTurns([]);
		setStarters([]);
		setHistoryOpen(false);
		setDeepElapsed(null);
	}

	async function loadHistory(id: string): Promise<void> {
		clearHistoryDebounce();
		const record = await autorag.search.historyGet(id);
		if (record === null) return;
		const turns = restoreChat(record.messages);
		const latest = turns[turns.length - 1];
		if (latest === undefined) return;
		setStarters([]);
		const assistant = latest.assistant;
		setPastTurns(
			turns.slice(0, -1).map((turn) => ({
				question: turn.question.text,
				attachments: turn.question.attachments,
				steers: turn.steers,
				quick: turn.assistant?.quick ?? null,
				deep: turn.assistant?.deep ?? null,
				quickText: turn.assistant?.quick?.answer ?? "",
				deepText: turn.assistant?.deep?.answer ?? "",
				stopped: turn.assistant?.stopped ?? false,
				error: null,
				errorAction: null,
				deepElapsed: null,
				contextNotices: turn.assistant?.context ?? [],
				revisions: turn.assistant?.revisions ?? [],
			})),
		);
		setQuick(assistant?.quick ?? null);
		setDeep(assistant?.deep ?? null);
		setQuickDraft(assistant?.quick?.answer ?? "");
		setDeepDraft(assistant?.deep?.answer ?? "");
		setSubmittedQuery(latest.question.text);
		setSubmittedAttachments(latest.question.attachments);
		setSteers(latest.steers);
		setEvidenceSource(null);
		setQueued([]);
		setStopped(assistant?.stopped ?? false);
		setError(null);
		setIndexNotice(null);
		setCompacting(false);
		setContextNotices(assistant?.context ?? []);
		setRevisions(assistant?.revisions ?? []);
		setRevisionsMove(false);
		setProgress("");
		setChatId(id);
		setChatTitle(record.title);
		setHistoryOpen(false);
		// The store keeps no timing, so a restored chat shows its deep answer
		// without a "Worked for Ns" label rather than inventing a duration.
		setDeepElapsed(null);
	}

	async function stop(): Promise<void> {
		const id = searchIdRef.current;
		if (id === null) return;
		// Drop the generating look before the IPC round trip: Stop is instant and
		// no pending shimmer or Thinking row survives the cancel, whatever the
		// backend was still doing.
		setSearchId(null);
		setProgress("");
		setCompacting(false);
		setStopped(true);
		const held = steersRef.current.filter((steer) => steer.status === "held").map((steer) => steer.text);
		setSteers((current) => settleSteers(current.filter((steer) => steer.status !== "held")));
		// Stop ends the whole turn: what waited behind it goes back to the composer, unasked.
		const unasked = [...held, ...queuedRef.current];
		if (unasked.length > 0) {
			setQuery((current) => [current.trim(), ...unasked].filter((text) => text !== "").join(" "));
			setQueued([]);
		}
		await autorag.search.cancel(id);
	}

	/** Images pasted into the field become draft attachments; with a model that takes none the paste does nothing. */
	function pasteImages(files: readonly File[]): void {
		void attachPastedImages(files, autorag.search.pasteImage).then((pasted) => {
			if (pasted.length > 0) setAttachments((current) => mergeAttachments(current, pasted));
		});
	}

	function removeAttachment(index: number): void {
		setAttachments((current) => current.filter((_, position) => position !== index));
	}

	function ensureFocus(): void {
		if (activeRef.current) {
			inputRef.current?.focus();
			return;
		}
		// The effect above focuses the input once this tab is the visible one.
		pendingFocusRef.current = true;
	}

	/** Leaves `text` in the composer unsent and focuses it: the person finishes or edits it and sends it themselves. */
	function prefill(text: string, options?: { readonly focus?: boolean }): void {
		setQuery(text);
		if (options?.focus !== false) ensureFocus();
	}

	useImperativeHandle(ref, () => ({
		sendQuery(text: string, atts: readonly ChatAttachment[] = []): void {
			const trimmed = text.trim();
			if (trimmed.length === 0 || searchIdRef.current !== null) return;
			setQuery(trimmed);
			void runSearch(trimmed, mergeAttachments(attachmentsRef.current, atts));
		},
		prefill,
		attach(atts: readonly ChatAttachment[], options?: { readonly focus?: boolean }): void {
			setAttachments((current) => mergeAttachments(current, atts));
			if (options?.focus !== false) ensureFocus();
		},
		detach(ids: readonly string[]): void {
			if (ids.length > 0) setAttachments((current) => current.filter((attachment) => !ids.includes(attachment.id)));
		},
		summarize(atts: readonly ChatAttachment[]): void {
			if (searchIdRef.current !== null) return;
			const request = summaryRequest(language, attachmentsRef.current, atts);
			void runSearch(request.prompt, request.attachments);
		},
		focusComposer(): void {
			ensureFocus();
		},
		toggleHistory,
		newChat,
		openChat(id: string): void {
			if (searchIdRef.current !== null) return;
			void loadHistory(id);
		},
		showHistory(): void {
			if (!historyOpen) void openHistory();
		},
		currentChatId: () => chatIdRef.current,
	}));

	function onDockDragEnter(event: ReactDragEvent): void {
		if (!isAttachmentDrag(event.dataTransfer.types)) return;
		lastDragAtRef.current = Date.now();
		event.preventDefault();
		setDragActive(true);
	}

	function onDockDragOver(event: ReactDragEvent): void {
		if (!isAttachmentDrag(event.dataTransfer.types)) return;
		lastDragAtRef.current = Date.now();
		event.preventDefault();
		event.dataTransfer.dropEffect = "copy";
		setDragActive(true);
		const item = event.dataTransfer.items?.[0];
		const file = item?.kind === "file" ? item.getAsFile() : null;
		setDragName(file?.name ?? null);
	}

	function onDockDragLeave(event: ReactDragEvent): void {
		const next = event.relatedTarget;
		if (next instanceof Node && event.currentTarget.contains(next)) return;
		setDragName(null);
	}

	function onDockDrop(event: ReactDragEvent): void {
		if (!isAttachmentDrag(event.dataTransfer.types)) return;
		event.preventDefault();
		const dropped = attachmentsFromDrop(event.dataTransfer, autorag.pathForFile);
		setDragActive(false);
		setDragName(null);
		if (dropped.length === 0) return;
		setAttachments((current) => mergeAttachments(current, dropped));
		ensureFocus();
	}

	const quickText = quick !== null ? quick.answer : quickDraft;
	const deepText = deep !== null ? deep.answer : deepDraft;
	// A phase's citations resolve against that phase's own evidence: the
	// librarian numbers quick and deep independently, and the verification
	// phase can cite fast-answer units that never reach its `results`, leaving
	// some chips with nothing to open.
	const quickUnresolved = useMemo(() => unresolvedCitationNumbers(quickText, quick?.evidence ?? []), [quickText, quick]);
	// A Quick answer the librarian corrected is drawn with the corrections in place, not as it first stood.
	const quickDraw = useMemo(() => drawQuickAnswer(quick, deep, revisions), [quick, deep, revisions]);
	const deepUnresolved = useMemo(() => unresolvedCitationNumbers(deepText, deep?.evidence ?? []), [deepText, deep]);
	const quickReady = quickText !== "";
	const deepReady = deepText !== "";
	const searching = searchId !== null;
	// While the agent waits on a request, the dock replaces the composer. Only the
	// panel of that run shows it: another tab's panel has a different run id.
	const interactionRequest = searchId === null ? null : frontRequest(interactionQueue, searchId);
	visibleRequestRef.current = interactionRequest;
	const showEmpty = submittedQuery === null && error === null && !quickReady && !deepReady && starters.length === 0;
	// A fresh conversation puts the composer in the middle with the hints under it;
	// the first question sends it back to the bottom.
	const fresh = showEmpty && pastTurns.length === 0 && interactionRequest === null && queued.length === 0;
	const centered = fresh && !phone;
	// The phone starts the same way (Figma 785:1553): the mark and the heading over the composer, a little above the
	// middle, and the first question sends the composer down to the bottom.
	const phoneStart = fresh && phone && phoneSheet === undefined;
	const composerRef = useRef<HTMLFormElement>(null);
	const composerStartTop = useRef<number | null>(null);
	useLayoutEffect(() => {
		const form = composerRef.current;
		if (form === null) return;
		const top = form.getBoundingClientRect().top;
		if (phoneStart) {
			composerStartTop.current = top;
			return;
		}
		const from = composerStartTop.current;
		composerStartTop.current = null;
		// In the chat sheet the whole sheet rises from the bottom edge; a composer sliding down inside it at the same
		// time reads as the sheet opening from its middle.
		if (from === null || from === top || phoneSheet !== undefined || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		// It was in the middle on the last paint: slide it from there to where it now sits.
		form.animate([{ transform: `translateY(${from - top}px)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
	});
	// One row (Figma 672:3638, 672:3658): the mode, the field, the button; thumbnails and a dictation note need the taller box.
	const hintsHidden = capability === null && query.trim().length > 0;
	const pickedCapability = CAPABILITIES.find((item) => item.id === capability) ?? null;
	const steersBeforeQuick = steers.filter((steer) => steer.timing === "before-quick");
	const steersAfterQuick = steers.filter((steer) => steer.timing === "after-quick");
	const contextBeforeQuick = contextNotices.filter((notice) => notice.timing === "before-quick");
	const contextAfterQuick = contextNotices.filter((notice) => notice.timing === "after-quick");
	useEffect(() => {
		if (!centered) setCapability(null);
	}, [centered]);
	// A new question drops the last answer's suggestion; a finished answer may offer one (Figma 672:3658).
	useEffect(() => {
		setSuggestion(null);
	}, [submittedQuery]);
	const answered = !searching && submittedQuery !== null && (quickReady || deepReady);
	useEffect(() => {
		if (!answered || phone || automationsShell === null || submittedQuery === null) return;
		const sources = [...(quick?.evidence ?? []), ...(deep?.evidence ?? [])].map((item) => `${item.title} ${item.source ?? ""}`).join(" ");
		const rules = automationsShell.props.state.rules;
		const id = suggestTemplate(`${submittedQuery} ${sources}`, (template) => templateTaken(rules, template), readPutOff());
		if (id !== null) setSuggestion((current) => current ?? { id, phase: "nudge" });
	}, [answered]);
	/** The 새 자동화 starters asked after `after` turns: the person's words, the reply, and the card, rising one after another. */
	const startersAt = (after: number): ReactElement[] =>
		starters
			.filter((starter) => starter.after === after)
			.map((starter) => (
				<div key={starter.key} className="flex flex-col gap-14" data-automation-starter>
					<div className="message user-msg flex justify-end animate-rise [animation-fill-mode:both]">
						<div className="bubble max-w-bubble-max min-w-0 rounded-[16px] bg-ink-body px-16 py-10 text-body leading-[21px] text-window [overflow-wrap:anywhere] whitespace-pre-wrap">{starter.ask}</div>
					</div>
					<p className="m-0 text-body leading-[1.55] text-ink animate-rise [animation-delay:140ms] [animation-fill-mode:both]">{t("automations.starter.reply")}</p>
					<div className="max-w-[480px] animate-rise [animation-delay:280ms] [animation-fill-mode:both]">
						{starter.added || automationsShell === null ? (
							<AutomationNudge template="pdf" phase="created" onPhase={() => undefined} onLater={() => undefined} onCreate={async () => false} onView={() => onShowAutomations?.()} />
						) : (
							<AutomationDraftCard
								initial={null}
								onCancel={() => setStarters((current) => current.filter((item) => item.key !== starter.key))}
								onCreate={async (draft) => {
									const folder = draft.paths[0] ?? "";
									const kindText = draft.include.length === 0 ? t("automations.kinds.all") : draft.include.join(", ");
									const eventsText = draft.events.join(", ");
									const taskText = draft.agent?.task ?? (draft.run ?? []).join(" ");
									const prompt = `${t("automations.starter.ask")}: ${folder} (${kindText}, ${eventsText}) — ${taskText}`;
									setStarters((current) => current.filter((item) => item.key !== starter.key));
									void runSearch(prompt, [], "config");
									return true;
								}}
								onCreateMagicAction={async (action) => {
									const taskText = action.execution.kind === "agent" ? action.execution.prompt : action.execution.command;
									const target = rightClickSentence(t, action);
									const prompt = `${t("automations.starter.ask")}: ${target} — ${taskText}`;
									setStarters((current) => current.filter((item) => item.key !== starter.key));
									void runSearch(prompt, [], "extra");
									return true;
								}}
							/>
						)}
					</div>
				</div>
			));
	const composerActions = (
		<div className="composer-actions flex items-center gap-7">
			{searching && query.trim().length > 0 ? (
				<button
					type="submit"
					className="send steer-send flex size-32 flex-none items-center justify-center rounded-full border-0 bg-accent text-on-accent cursor-pointer transition-colors duration-(--dur-color) ease-out hover:bg-accent-hover"
					title={t("inspector.chat.send")}
					aria-label={t("inspector.chat.send")}
				>
					<ArrowUpIcon />
				</button>
			) : null}
			{searching ? (
				<button
					type="button"
					className="send flex size-32 flex-none items-center justify-center rounded-full border-0 bg-ink text-window cursor-pointer"
					title={t("aiSearch.stop")}
					aria-label={t("aiSearch.stop")}
					onClick={() => void stop()}
				>
					<Square size={10} strokeWidth={3} fill="currentColor" />
				</button>
														) : query.trim().length === 0 && attachments.length === 0 ? (
				<button
					type="button"
					className="voice-button flex size-32 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-accent text-on-accent transition-colors duration-(--dur-color) ease-out hover:bg-accent-hover"
					title={t("aiSearch.voiceStart")}
					aria-label={t("aiSearch.voiceStart")}
					aria-pressed="false"
					onClick={() => {
						setVoiceNotice(null);
						voice.toggle();
					}}
				>
					<MicIcon size={17} />
				</button>
			) : (
				<button
					type="submit"
					className="send flex size-32 flex-none items-center justify-center rounded-full border-0 bg-accent text-on-accent cursor-pointer transition-colors duration-(--dur-color) ease-out hover:bg-accent-hover"
					title={t("aiSearch.askDazzi")}
					aria-label={t("aiSearch.askDazzi")}
				>
					<ArrowUpIcon />
				</button>
			)}
	</div>
	);

	// On a phone 대화 기록 is a sheet over the whole frame, not a card inside the panel. Inside the chat sheet it drops
	// from the sheet's head instead: a second sheet would stand over the first.
	const historyFrame = historyOpen && phone && phoneSheet === undefined ? phoneFrameOf(bodyRef.current) : null;
	// The first question over when it was asked, no marks.
	const phoneHistoryBody = !historyOpen || !phone ? null : (
		<>
			<input
				value={historyQuery}
				onChange={(event) => onHistoryQueryChange(event.target.value)}
				placeholder={t("aiSearch.searchHistory")}
				aria-label={t("aiSearch.searchHistory")}
				enterKeyHint="search"
				className="phone-sheet-search"
			/>
			{historyGroups.length === 0 ? (
				<div className="phone-empty"><span>{historyEmptyText(historyQuery)}</span></div>
			) : (
				historyGroups.map((group) => (
					<div key={group.label}>
						<div className="phone-menu-label">{t(HISTORY_BUCKET_KEYS[group.label])}</div>
						{group.items.map((item) => (
							<button type="button" key={item.id} className={cn("phone-mi phone-history-item", item.id === chatId && "is-current")} aria-current={item.id === chatId ? "true" : undefined} onClick={() => void loadHistory(item.id)}>
								<span className="phone-mi-main">
									<span className="phone-history-title">{item.title}</span>
									<small>{item.time}</small>
								</span>
							</button>
						))}
					</div>
				))
			)}
		</>
	);
	return (
		<section
			className={cn("ai relative min-h-0 flex-1 flex-col overflow-hidden bg-subtle-alt", visible ? "flex" : "hidden")}
			aria-label={t("aiSearch.title")}
			aria-hidden={visible ? undefined : true}
			data-focused={active ? "true" : undefined}
			onDragEnter={onDockDragEnter}
			onDragOver={onDockDragOver}
			onDragLeave={onDockDragLeave}
			onDrop={onDockDrop}
		>
			<div className="ai-head relative flex flex-none items-center gap-8 h-48 overflow-hidden px-12 select-none">
				{/* The chat's title (no mark), cut before the 채팅 | 자동화 segment in the middle; a new chat shows none. */}
				{chatTitle === null ? null : (
					<strong className="min-w-0 max-w-[calc(50%-144px)] truncate text-sm font-medium leading-[19.5px] text-ink" title={chatTitle} data-chat-title>
						{chatTitle}
					</strong>
				)}
				<span className="flex-1" />
				{/* 채팅 | 자동화 sits at the very middle of the head, whatever the two sides hold; the head draws no line under it.
				    A head narrower than the segment cuts it at both edges rather than moving or shrinking it. */}
				{onShowAutomations === undefined ? null : (
					<span className="pointer-events-none absolute inset-0 flex items-center justify-center">
						<span className="pointer-events-auto">
							<AgentSegment value="chat" onChange={(side) => (side === "automations" ? onShowAutomations() : undefined)} />
						</span>
					</span>
				)}
				<button
					type="button"
					className={cn(iconButtonClass({ size: "size-icon-sm", tone: "text-ink-muted" }), historyOpen && "bg-selected-nav text-ink")}
					title={t("aiSearch.historyShortcut", { shortcut: historyShortcutLabel })}
					aria-label={t("aiSearch.history")}
					onClick={() => toggleHistory()}
				>
					<HistoryIcon size={15} />
				</button>
				<button
					type="button"
					className={iconButtonClass({ size: "size-icon-sm", tone: "text-ink-muted" })}
					title={t("aiSearch.newChatShortcut", { shortcut: newChatShortcutLabel })}
					aria-label={t("aiSearch.newChat")}
					onClick={() => newChat()}
				>
					<NewChatIcon />
				</button>
			</div>

			{historyOpen && phone && phoneSheet !== undefined ? (
				<>
					<button type="button" className="phone-sheet-history-scrim" aria-label={t("common.close")} onClick={closeHistory} />
					<div className="phone-sheet-history" role="menu" aria-label={t("aiSearch.history")} data-testid="phone-sheet-history">{phoneHistoryBody}</div>
				</>
			) : historyFrame !== null ? (
				// A phone lists the chats in a sheet from the bottom edge.
				<PhoneSheet frame={historyFrame} title={t("aiSearch.history")} closeLabel={t("common.close")} onClose={closeHistory} testId="phone-history-sheet">
					{phoneHistoryBody}
				</PhoneSheet>
			) : historyOpen ? (
				<>
					<div className="absolute inset-0 z-20" aria-hidden="true" onClick={closeHistory} />
					<div className="history absolute right-16 top-36 z-30 flex max-h-[72%] w-358 flex-col overflow-hidden rounded-[16px] border border-divider bg-window py-12 shadow-[0_0_10px_rgba(0,0,0,0.2)]" aria-label={t("aiSearch.history")}>
						<input
							autoFocus
							value={historyQuery}
							onChange={(event) => onHistoryQueryChange(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Escape") {
									event.preventDefault();
									event.stopPropagation();
									closeHistory();
									return;
								}
								if (event.key !== "Enter") return;
								event.preventDefault();
								// Flush the debounce so Enter opens the first hit of what is typed right now.
								clearHistoryDebounce();
								const value = event.currentTarget.value;
								void searchHistory(value).then((items) => {
									const first = items[0];
									if (first !== undefined) void loadHistory(first.id);
								});
							}}
							placeholder={t("aiSearch.searchHistory")}
							aria-label={t("aiSearch.searchHistory")}
							className="w-full flex-none border-0 bg-transparent px-16 pt-4 pb-12 text-body font-medium leading-[19px] text-ink outline-none placeholder:text-ink-faint"
						/>
						<div className="history-list min-h-0 flex-1 overflow-auto">
							{historyGroups.length === 0 ? (
								<span className="block px-16 py-24 text-center text-meta text-ink-muted">{historyEmptyText(historyQuery)}</span>
							) : (
								historyGroups.map((group, index) => (
									<div key={group.label}>
										{/* A hairline above each period after the first (어제, 지난 7일, …) so where one ends is easy to see. */}
										<div className={cn("history-group text-badge font-bold leading-[15px] text-ink-muted", index === 0 ? "px-16 pt-4 pb-2" : "mx-16 mt-6 border-t-[0.5px] border-divider pt-10 pb-2")}>
											{t(HISTORY_BUCKET_KEYS[group.label])}
										</div>
										{group.items.map((item) => (
											<button
												type="button"
												key={item.id}
												className={cn(
													"history-item flex w-full items-start gap-8 border-0 px-16 py-8 text-left cursor-pointer transition-colors duration-(--dur-color) ease-out hover:bg-accent-history-current",
													item.id === chatId ? "current bg-accent-history-current" : "bg-transparent",
												)}
												onClick={() => void loadHistory(item.id)}
											>
												
												<span className="hist-copy flex min-w-0 flex-1 flex-col gap-1">
													<b className="block truncate text-sm font-medium leading-[19.5px] text-ink">{item.title}</b>
													<small className="block truncate text-caption leading-[16.5px] text-ink-muted">{item.snippet}</small>
												</span>
												<span className="hist-time flex-none text-badge font-medium leading-[14px] text-ink-faint">{item.time}</span>
											</button>
										))}
									</div>
								))
							)}
						</div>
					</div>
				</>
			) : null}

			<div className="relative flex min-h-0 flex-1 flex-col">
			<div ref={bodyRef} className="ai-body min-h-0 flex-1 overflow-auto overscroll-none [overflow-anchor:none] px-20 py-16" onScroll={onBodyScroll}>
				<div className={cn(MESSAGES, "flex flex-col space-y-16")}>
					{showEmpty ? (
						phoneStart ? null : phoneSheet !== undefined ? (
						// The chat sheet opens on the same mark and greeting as the AI 에이전트 tab, so the sheet is not a blank white panel.
						<div className="ai-start-phone" data-testid="phone-sheet-start">
							<img src={dazziMark} alt="" />
							<h2>{t("aiSearch.startHeading")}</h2>
						</div>
					) : phone ? (
							<div className="ai-empty ai-empty-phone">
								<img className="ai-empty-logo" src={dazziMark} alt="" />
								<strong>{t("aiSearch.emptyPromptTitle")}</strong>
								<p>{t("aiSearch.emptyPromptDesc")}</p>
								<div className="ai-suggest" role="list" aria-label={t("mobile.ai.suggestions")}>
									{(["mobile.ai.suggest1", "mobile.ai.suggest2", "mobile.ai.suggest3"] as const).map((key) => (
										<button key={key} type="button" role="listitem" onClick={() => prefill(t(key))}>
											<SparklesIcon />
											<span>{t(key)}</span>
										</button>
									))}
								</div>
							</div>
						) : centered ? null : (
							<div className="ai-empty my-28 text-center">
								<strong className="block text-title font-medium leading-[27px] text-ink">{t("aiSearch.emptyPromptTitle")}</strong>
								<p className="mt-8 text-body leading-[21px] text-ink-muted break-keep">{t("aiSearch.emptyPromptDesc")}</p>
							</div>
						)
					) : null}

					{startersAt(0)}
					{pastTurns.map((turn, index) => (
						<Fragment key={index}>
						<PastTurnView
							turn={turn}
							turnIndex={index}
							activeSource={evidenceSource}
							selectedEvidence={selectedEvidence}
							onCitation={selectPhaseCitation}
							imageActions={imageActions}
							onOpenSettings={onOpenSettings}
							onOpenSource={onOpenSource}
							onNewChat={newChat}
							onRephrase={prefill}
							phone={phone}
						/>
						{startersAt(index + 1)}
						</Fragment>
					))}

					{submittedQuery === null ? null : (
						<div className="message user-msg flex justify-end">
							<div className="user-bubble-wrap group/bubble flex max-w-bubble-max flex-col items-end gap-6">
								{submittedAttachments.length > 0 ? (
									<div className="ref-attachments flex flex-wrap justify-end gap-6">
										{submittedAttachments.map((att) => (
											<RefFileChip key={`${att.id}:${att.name}`} att={att} />
										))}
									</div>
								) : null}
								<div className="bubble max-w-full min-w-0 rounded-[16px] bg-ink-body px-16 py-10 text-body leading-[21px] text-window [overflow-wrap:anywhere] whitespace-pre-wrap">{submittedQuery}</div>
								<SentActions text={submittedQuery} className="-mt-4" />
							</div>
						</div>
					)}

					{contextBeforeQuick.map((notice, index) => (
						<ContextNoticeView key={`${notice.kind}:${index}`} notice={notice} />
					))}

					{error === null ? null : (
						<RunErrorNotice
							message={error}
							action={errorAction?.message === error ? errorAction.action : null}
							onOpenSettings={onOpenSettings}
							onOpenSource={onOpenSource}
							onNewChat={newChat}
							onRephrase={() => prefill(submittedQuery ?? "")}
							fix
						/>
					)}

					{indexNotice === null ? null : <IndexNoticeBanner notice={indexNotice} onOpenIndexing={() => onOpenSettings("indexing")} onClose={() => setIndexNotice(null)} />}

					{steersBeforeQuick.map((steer) => (
						<SteerBubble key={steer.id} steer={steer} onPostpone={postponeSteer} onCancel={cancelSteer} />
					))}

					{submittedQuery === null ? null : (
						<div className="message assistant-msg flex flex-col gap-14">
							{quickReady ? (
								<div className="assistant-prose flex flex-col gap-8 text-body leading-[1.55] text-ink" data-cite-scope={`${pastTurns.length}:quick`}>
									<ProseBlocks
										text={quickDraw?.text ?? quickText}
										selected={
											evidenceSource === null ||
											(evidenceSource.turnIndex === pastTurns.length && evidenceSource.phase === "quick")
												? selectedEvidence
												: null
										}
										unresolved={quickDraw?.unresolved ?? quickUnresolved}
										onCitation={(number) => selectPhaseCitation(pastTurns.length, "quick", number)}
										imageActions={imageActions}
										{...(quickDraw === null ? {} : { revisions: { changes: quickDraw.changes, animate: revisionsMove, fresh: quickDraw.fresh.filter((number) => !seenFresh.includes(number)) } })}
									/>
								</div>
							) : null}

							{steersAfterQuick.map((steer) => (
								<SteerBubble key={steer.id} steer={steer} onPostpone={postponeSteer} onCancel={cancelSteer} />
							))}
							{contextAfterQuick.map((notice, index) => (
								<ContextNoticeView key={`${notice.kind}:${index}`} notice={notice} />
							))}

							{deepReady ? (
								<div className="flex flex-col gap-6">
									{deepElapsed === null ? null : (
										<div className="thinking-header flex items-center gap-5 text-body leading-[1.55] font-medium text-ink-muted">
											<span>{t("aiSearch.workedFor", { time: formatElapsed(deepElapsed) })}</span>
										</div>
									)}
																			<div className="assistant-prose flex flex-col gap-8 text-body leading-[1.55] text-ink" data-cite-scope={`${pastTurns.length}:deep`}>
										<ProseBlocks
											text={deepText}
											selected={
												evidenceSource === null ||
												(evidenceSource.turnIndex === pastTurns.length && evidenceSource.phase === "deep")
													? selectedEvidence
													: null
											}
											unresolved={deepUnresolved}
											onCitation={(number) => selectPhaseCitation(pastTurns.length, "deep", number)}
											imageActions={imageActions}
										/>
									</div>
								</div>
							) : null}
							{answered && suggestion !== null && suggestion.phase !== "gone" && automationsShell !== null ? (
								<AutomationNudge
									template={suggestion.id}
									phase={suggestion.phase}
									onPhase={(phase) => setSuggestion({ id: suggestion.id, phase })}
									onLater={() => {
										putOff(suggestion.id);
										setSuggestion({ id: suggestion.id, phase: "gone" });
									}}
									onCreate={automationsShell.props.onCreate}
									onView={() => onShowAutomations?.()}
								/>
							) : null}
							{phone && (deepReady || quickReady) ? <SourceCards evidence={(deepReady ? deep : quick)?.evidence ?? []} onSelect={(number) => selectPhaseCitation(pastTurns.length, deepReady ? "deep" : "quick", number)} /> : null}
							{searching && compacting ? (
								<CompactingStatus />
							) : searching ? (
								<div className="water-wave-thinking my-6 flex items-center gap-6 text-body leading-[1.55] text-ink-muted" role="status">
									<SeedLoader />
									<span className="shimmer min-w-0 truncate" title={progress === "" ? undefined : progress}>
										{progress === "" ? t("aiSearch.thinking") : progress}
									</span>
								</div>
							) : null}
						</div>
					)}

					{stopped ? <div className="text-body text-ink-muted">{t("aiSearch.stopped")}</div> : null}

					{submittedQuery === null ? null : startersAt(pastTurns.length + 1)}

					{queued.length > 0 ? (
						<div className="queued-questions flex flex-col items-end gap-12" aria-label={t("aiSearch.queuedLabel")}>
							{queued.map((text, index) => (
								<QueuedBubble key={`${index}:${text}`} text={text} onSendNow={searching ? () => sendQueuedNow(index) : undefined} onEdit={() => editQueued(index)} onRemove={() => unqueue(index)} />
							))}
						</div>
					) : null}
				</div>
			</div>
			{awayFromBottom ? <ScrollToBottomButton answering={searching} onClick={scrollToBottom} /> : null}
			</div>

			<form ref={composerRef} className={cn("composer flex-none px-20 pt-8 pb-14", phoneStart && "is-start")} onSubmit={submit}>
				{interactionRequest !== null ? (
					<div className={CENTERED}>
						<InteractionDock key={interactionRequest.id} request={interactionRequest} onStop={() => void stop()} />
					</div>
				) : (
				<div className={CENTERED}>
					{centered ? <h2 className="m-0 mb-20 text-center text-[24px] font-bold leading-[32px] text-ink" data-chat-start-heading>{t("aiSearch.startHeading")}</h2> : null}
					{phoneStart ? (
						<div className="ai-start-phone" data-chat-start-heading>
							<img src={dazziMark} alt="" />
							<h2>{t("aiSearch.startHeading")}</h2>
						</div>
					) : null}
					{phoneSheet === undefined || phoneSheet.suggestions.length === 0 ? null : (
						<div className="phone-sugs" data-testid="phone-sheet-suggestions">
							{phoneSheet.suggestions.map((text) => (
								<button key={text} type="button" disabled={searchIdRef.current !== null} onClick={() => void runSearch(text, attachmentsRef.current)}>{text}</button>
							))}
						</div>
					)}
					{attachments.some((att) => !isThumbnailAttachment(att)) ? (
						<div className="composer-attach-tray flex flex-wrap items-center gap-6 pb-6">
							{attachments.map((att, index) => (isThumbnailAttachment(att) ? null : <DraftPill key={`${att.id}:${att.name}`} att={att} onRemove={() => removeAttachment(index)} />))}
						</div>
					) : null}
					<div
						ref={composeBoxRef}
						className={cn(
															"compose-box border border-divider bg-window shadow-[0_2px_5px_rgba(20,20,41,0.07)] transition-[border-color,border-radius] duration-(--dur-color) ease-out",
							voiceActive
									? "voice-bar flex h-48 flex-row items-center gap-10 rounded-full px-8"
									: "flex flex-col gap-8 rounded-[16px] px-16 py-12",
						)}
						onMouseDown={(event) => {
							if (voiceActive) return;
							// A click on the box's own padding or toolbar gap lands in the field, like any chat composer.
							if (!(event.target instanceof HTMLElement) || event.target.closest("button, textarea") !== null) return;
							event.preventDefault();
							inputRef.current?.focus();
						}}
					>
						{voice.phase === "listening" ? (
							<>
								<button
									type="button"
									className="voice-cancel flex size-32 flex-none cursor-pointer items-center justify-center rounded-full border border-border bg-transparent p-0 text-ink-body transition-colors duration-(--dur-color) ease-out hover:bg-hover-strong hover:text-ink"
									title={t("aiSearch.voiceCancel")}
									aria-label={t("aiSearch.voiceCancel")}
									onClick={voice.cancel}
								>
									<TabCloseIcon size={13} />
								</button>
								<div className="flex min-w-0 flex-1 items-center px-4">
									<VoiceWaveform stream={voice.stream} />
								</div>
								<div className="flex flex-none items-center gap-7">
									<button
										type="button"
										className="voice-button voice-stop flex size-32 flex-none cursor-pointer items-center justify-center rounded-full border border-border bg-transparent p-0 text-ink transition-colors duration-(--dur-color) ease-out hover:bg-hover-strong"
										title={t("aiSearch.voiceStop")}
										aria-label={t("aiSearch.voiceStop")}
										aria-pressed="true"
										onClick={voice.toggle}
									>
										<Square size={10} strokeWidth={0} fill="currentColor" className="rounded-[2px]" />
									</button>
									<button
										type="button"
										className="voice-send flex size-32 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-ink p-0 text-window transition-opacity duration-(--dur-color) ease-out hover:opacity-85"
										title={t("aiSearch.voiceSend")}
										aria-label={t("aiSearch.voiceSend")}
										onClick={voice.stopAndSend}
									>
										<ArrowUpIcon />
									</button>
								</div>
							</>
						) : voice.phase === "transcribing" ? (
							<div
								className="voice-transcribing flex w-full items-center justify-center gap-8 text-body text-ink-muted select-none"
								role="status"
								aria-live="polite"
							>
								<span
									className="size-12 flex-none rounded-full border-[1.75px] border-border border-t-ink-body animate-spin"
									aria-hidden="true"
								/>
								<span>{t("aiSearch.voiceTranscribing")}</span>
							</div>
						) : (
							<>
								{attachments.some(isThumbnailAttachment) ? (
									<div className="composer-attach-thumbs flex flex-wrap items-start gap-10 pt-6">
										{attachments.map((att, index) =>
											isThumbnailAttachment(att) ? (
												<AttachmentThumb
													key={`${att.id}:${att.name}`}
													att={att}
													size="composer"
													removeLabel={t("finderComponents.removeAttachment")}
													onRemove={() => removeAttachment(index)}
													fallback={<DraftPill att={att} onRemove={() => removeAttachment(index)} />}
												/>
											) : null,
										)}
									</div>
								) : null}
								<ComposerField
									fieldRef={inputRef}
									value={query}
									onChange={setQuery}
									onAltEnter={() => send(true)}
									onPasteImages={pasteImages}
									placeholder={
										phoneSheet !== undefined
											? phoneSheet.placeholder
											: pickedCapability === null
												? t("aiSearch.askPlaceholder")
												: t(`aiSearch.capability.${pickedCapability.id}Placeholder`)
									}
									ariaLabel={t("aiSearch.askDazzi")}
								/>
								{voiceNotice === null ? null : (
									<p className="voice-notice m-0 select-text text-meta leading-normal text-ink-muted" role="alert">
										{voiceNotice}
									</p>
								)}
								{/* The words on their own row; the mode and the send button share the row under them. */}
								<div className="composer-toolbar flex items-center justify-between gap-8">
									<ApprovalModeMenu mode={approvalMode} onChange={changeMode} phone={phone} />
									{composerActions}
								</div>
							</>
						)}
					</div>
					{centered ? (
						<div
							className={cn("capability-hints mt-10 flex flex-wrap justify-center gap-2 transition-opacity duration-(--dur-color) ease-out", hintsHidden && "pointer-events-none opacity-0")}
							role="group"
							aria-label={t("aiSearch.capability.hints")}
							aria-hidden={hintsHidden ? true : undefined}
						>
							{CAPABILITIES.map((item) => (
								<button
									key={item.id}
									type="button"
									tabIndex={hintsHidden ? -1 : undefined}
									aria-pressed={item.id === capability}
									className={cn(
										"inline-flex h-26 cursor-pointer items-center gap-4 rounded-6 border-0 px-8 text-meta transition-colors duration-(--dur-color) ease-out",
										item.id === capability ? "bg-selected-nav font-medium text-ink" : "bg-transparent text-ink-muted hover:bg-hover-strong hover:text-ink-body",
									)}
									onClick={() => {
										setCapability((was) => (was === item.id ? null : item.id));
										inputRef.current?.focus();
									}}
								>
									<item.Icon size={13} />
									{t(`aiSearch.capability.${item.id}`)}
								</button>
							))}
						</div>
					) : (
						<p className="mt-12 text-center text-[10.5px] leading-[15.75px] text-ink-muted select-none">{t("aiSearch.aiNotice")}</p>
					)}
				</div>
				)}
			</form>
			{centered ? <div className="flex-[1.2]" aria-hidden="true" /> : null}
			{phoneStart ? <div className="ai-start-rest" aria-hidden="true" /> : null}

			{/* One drop screen, over the panel or over the field alike (Figma 603:6785): the words and the file's name. */}
			{dragActive ? (
				<div className="pointer-events-none absolute inset-8 z-20 flex flex-col items-center justify-center gap-10 rounded-14 border-[1.5px] border-dashed border-accent bg-accent-drop-hover backdrop-blur-[2px]" data-testid="ai-drop-overlay">
					<span className="text-[13px] font-medium text-ink">{t("aiSearch.dropHere")}</span>
					{dragName === null ? null : <span className="text-badge text-ink-muted">{dragName}</span>}
				</div>
			) : null}
			{voice.permission === null ? null : (
				<MicrophonePermissionDialog state={voice.permission} platform={autorag.platform} onOpenSettings={voice.openSettings} onClose={voice.dismissPermission} />
			)}
		</section>
	);
});

/** The 16px glyph of an attachment chip: the file-kind tile, the folder glyph, or a link badge. */
function AttachmentGlyph({ att, size = 16 }: { readonly att: ChatAttachment; readonly size?: 16 | 18 }): ReactElement {
	switch (att.kind) {
		case "url":
			return (
				<span className={cn("flex flex-none items-center justify-center bg-accent-soft text-accent", size === 18 ? "size-18 rounded-5" : "size-16 rounded-4")} aria-hidden="true">
					<LinkIcon size={11} />
				</span>
			);
		case "folder":
			return <FileTile kind="folder" size={size} />;
		case "file":
			return <FileTile kind={evidenceKind(att.name)} size={size} />;
	}
}

/** A draft attachment as a pill with its ✕: files, folders and links, and an image the page cannot draw. */
function DraftPill({ att, onRemove }: { readonly att: ChatAttachment; readonly onRemove: () => void }): ReactElement {
	const { t } = useTranslation();
	return (
		<span className="composer-attach-pill inline-flex h-chip-draft items-center gap-5 rounded-5 bg-selected-nav px-8 text-badge text-ink" title={att.id}>
			<AttachmentGlyph att={att} />
			<span className="max-w-[180px] truncate">{att.name}</span>
			<button
				type="button"
				className="flex size-16 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-ink-muted transition-[background,color] duration-(--dur-color) ease-out hover:bg-hover-strong hover:text-danger-text"
				aria-label={t("finderComponents.removeAttachment")}
				title={t("finderComponents.removeAttachment")}
				onClick={onRemove}
			>
				<CloseIcon size={10} />
			</button>
		</span>
	);
}

/** A referenced file badge above the user bubble (v7 `.ref-file-chip`). */
function RefFileChip({ att }: { readonly att: ChatAttachment }): ReactElement {
	const chip = (
		<span className="ref-file-chip inline-flex items-center gap-6 rounded-8 border border-divider bg-window px-8 py-5 text-ink" title={att.id}>
			<AttachmentGlyph att={att} size={18} />
			<span className="ref-chip-name text-meta leading-[1.4] text-ink">{att.name}</span>
		</span>
	);
	return <AttachmentThumb att={att} size="message" fallback={chip} />;
}

/** A finished earlier turn of the chat, kept so the conversation reads top to bottom. */
interface PastTurn {
	readonly question: string;
	readonly attachments: readonly ChatAttachment[];
	readonly steers: readonly SteerItem[];
	readonly quick: AnswerPhase | null;
	readonly deep: AnswerPhase | null;
	readonly quickText: string;
	readonly deepText: string;
	readonly stopped: boolean;
	readonly error: string | null;
	readonly errorAction: SearchErrorAction | null;
	readonly deepElapsed: number | null;
	/** What the turn's run did to the model's view of the chat (issue #389). */
	readonly contextNotices: readonly ContextNotice[];
	/** The corrections the verification made to the Quick answer. */
	readonly revisions: readonly AnswerRevision[];
}

function PastTurnView({
	turn,
	turnIndex,
	activeSource,
	selectedEvidence,
	onCitation,
	imageActions,
	onOpenSettings,
	onOpenSource,
	onNewChat,
	onRephrase,
	phone,
}: {
	readonly turn: PastTurn;
	readonly turnIndex: number;
	readonly activeSource: EvidenceSelectionSource | null;
	readonly selectedEvidence: number | null;
	readonly onCitation: (turnIndex: number, phase: "quick" | "deep", number: number) => void;
	readonly imageActions: ImageActions;
	readonly onOpenSettings: (page: ErrorFixSettingsPage) => void;
	readonly onOpenSource: (alias: string) => void;
	readonly onNewChat: () => void;
	/** Puts a question back in the composer. */
	readonly onRephrase: (question: string) => void;
	/** Phone layout: the answer ends with its sources as tappable cards. */
	readonly phone: boolean;
}): ReactElement {
	const { t } = useTranslation();
	const before = turn.steers.filter((steer) => steer.timing === "before-quick");
	const after = turn.steers.filter((steer) => steer.timing === "after-quick");
	const contextBefore = turn.contextNotices.filter((notice) => notice.timing === "before-quick");
	const contextAfter = turn.contextNotices.filter((notice) => notice.timing === "after-quick");
	const quickDraw = drawQuickAnswer(turn.quick, turn.deep, turn.revisions);
	const prose = (text: string, phase: AnswerPhase | null, phaseKind: "quick" | "deep"): ReactElement => {
		const drawn = phaseKind === "quick" ? quickDraw : null;
		return (
			<div className="assistant-prose flex flex-col gap-8 text-body leading-[1.55] text-ink-body" data-cite-scope={`${turnIndex}:${phaseKind}`}>
				<ProseBlocks
					text={drawn?.text ?? text}
					selected={
						activeSource?.turnIndex === turnIndex && activeSource.phase === phaseKind
							? selectedEvidence
							: null
					}
					unresolved={drawn?.unresolved ?? unresolvedCitationNumbers(text, phase?.evidence ?? [])}
					onCitation={(number) => onCitation(turnIndex, phaseKind, number)}
					imageActions={imageActions}
					{...(drawn === null ? {} : { revisions: { changes: drawn.changes, animate: false, fresh: [] } })}
				/>
			</div>
		);
	};
	return (
		<>
			<div className="message user-msg flex justify-end">
				<div className="user-bubble-wrap group/bubble flex max-w-bubble-max flex-col items-end gap-6">
					{turn.attachments.length > 0 ? (
						<div className="ref-attachments flex flex-wrap justify-end gap-6">
							{turn.attachments.map((att) => (
								<RefFileChip key={`${att.id}:${att.name}`} att={att} />
							))}
						</div>
					) : null}
					<div className="bubble max-w-full min-w-0 rounded-[16px] bg-ink-body px-16 py-10 text-body leading-[21px] text-window [overflow-wrap:anywhere] whitespace-pre-wrap">{turn.question}</div>
					<SentActions text={turn.question} className="-mt-4" />
				</div>
			</div>
			{contextBefore.map((notice, index) => (
				<ContextNoticeView key={`${notice.kind}:${index}`} notice={notice} />
			))}
			{turn.error === null ? null : (
				<RunErrorNotice
					message={turn.error}
					action={turn.errorAction}
					onOpenSettings={onOpenSettings}
					onOpenSource={onOpenSource}
					onNewChat={onNewChat}
					onRephrase={() => onRephrase(turn.question)}
					fix={false}
				/>
			)}
			{before.map((steer) => (
				<SteerBubble key={steer.id} steer={steer} />
			))}
			<div className="message assistant-msg flex flex-col gap-14">
				{turn.quickText === "" ? null : prose(turn.quickText, turn.quick, "quick")}
				{after.map((steer) => (
					<SteerBubble key={steer.id} steer={steer} />
				))}
				{contextAfter.map((notice, index) => (
					<ContextNoticeView key={`${notice.kind}:${index}`} notice={notice} />
				))}
				{turn.deepText === "" ? null : (
					<div className="flex flex-col gap-6">
						{turn.deepElapsed === null ? null : (
							<div className="thinking-header flex items-center gap-5 text-body leading-[1.55] font-medium text-ink-muted">
								<span>{t("aiSearch.workedFor", { time: formatElapsed(turn.deepElapsed) })}</span>
							</div>
						)}
						{prose(turn.deepText, turn.deep, "deep")}
					</div>
				)}
				{phone ? <SourceCards evidence={(turn.deep ?? turn.quick)?.evidence ?? []} onSelect={(number) => onCitation(turnIndex, turn.deep === null ? "quick" : "deep", number)} /> : null}
			</div>
			{turn.stopped ? <div className="text-body text-ink-muted">{t("aiSearch.stopped")}</div> : null}
		</>
	);
}

/**
 * The phone layout's sources row under an answer: one card per cited source,
 * scrolled sideways, each opening that source's evidence. The desktop does not
 * render it; its inspector lists the sources beside the chat.
 */
function SourceCards({ evidence, onSelect }: { readonly evidence: readonly CitationEvidence[]; readonly onSelect: (number: number) => void }): ReactElement | null {
	const { t } = useTranslation();
	if (evidence.length === 0) return null;
	return (
		<div className="ai-sources" role="list" aria-label={t("mobile.ai.sources", { count: evidence.length })}>
			{evidence.map((item) => {
				const detail = evidenceDetail(item.confidence);
				return (
					<button key={item.number} type="button" role="listitem" className="ai-source" onClick={() => onSelect(item.number)}>
						<span className="ai-source-n">{item.number}</span>
						<span className="ai-source-main">
							<b>{evidenceHeading(item.title, item.source)}</b>
							{detail === null ? null : <small>{detail}</small>}
						</span>
					</button>
				);
			})}
		</div>
	);
}

export function ProseBlocks({
	text,
	selected,
	unresolved,
	onCitation,
	imageActions,
	revisions,
}: {
	readonly text: string;
	readonly selected: number | null;
	/** Citation numbers with no matching evidence entry; their markers are dropped. */
	readonly unresolved: readonly number[];
	readonly onCitation: (number: number) => void;
	readonly imageActions: ImageActions;
	/** The corrections whose marks `text` holds (see `state/answer-revisions.ts`); absent for an answer that was not corrected. */
	readonly revisions?: RevisionDraw;
}): ReactElement {
	return (
		<>
			{parseAnswerBlocks(text).map((block, index) => (
				<AnswerBlockView key={`${index}`} block={block} selected={selected} unresolved={unresolved} onCitation={onCitation} imageActions={imageActions} revisions={revisions} />
			))}
		</>
	);
}

/**
 * The corrections an answer's text holds a mark for, whether they arrived just now (they move) or are read back (they are
 * settled), and the sources they brought in that the person has not opened yet (their chips wear the sun colour).
 */
export interface RevisionDraw {
	readonly changes: readonly AnswerChange[];
	readonly animate: boolean;
	readonly fresh: readonly number[];
}

/** Inline segments of one answer line: bold, code, image paths as written, citation chips, and web links. */
function AnswerInline({
	segments: parsed,
	selected,
	unresolved,
	onCitation,
	onOpenUrl,
	revisions,
}: {
	readonly segments: readonly InlineSegment[];
	readonly selected: number | null;
	readonly unresolved: readonly number[];
	readonly onCitation: (number: number) => void;
	readonly onOpenUrl: (url: string) => void;
	readonly revisions?: RevisionDraw | undefined;
}): ReactElement {
	return (
		<>
			{parsed.map((segment, index) => {
				switch (segment.kind) {
					case "bold":
						return (
							<strong key={`${index}`} className="font-semibold text-ink">
								{segment.text}
							</strong>
						);
					case "code":
						return (
							<code key={`${index}`} className="rounded-4 bg-code px-4 py-1 font-mono text-caption text-ink-body">
								{segment.text}
							</code>
						);
					case "image":
						// A markdown image is the picture below the line; a path the model
						// wrote in the sentence stays readable where it was written.
						if (segment.source === "markdown") return null;
						return segment.source === "code" ? (
							<code key={`${index}`} className="rounded-4 bg-code px-4 py-1 font-mono text-caption text-ink-body break-all">
								{segment.target}
							</code>
						) : (
							<span key={`${index}`} className="break-all">
								{segment.target}
							</span>
						);
					case "citation": {
						// A citation whose number has no matching evidence entry (a real
						// library behavior: see Marker-Inc-Korea/AutoRAG#1788) is dropped
						// from the rendered answer. There is nothing to open, so leaving a
						// dead marker would only mislead; the run's real evidence list is
						// unaffected.
						if (unresolved.includes(segment.number)) {
							return null;
						}
						// A source the correction brought in wears the sun colour (and pops in) until the person has opened it.
						const fresh = revisions?.fresh.includes(segment.number) === true && segment.number !== selected;
						return (
							<button
								type="button"
								key={`${index}`}
								className={cn(
									"cite mx-2 inline-flex h-18 min-w-18 items-center justify-center rounded-5 border-0 px-5 align-[1.5px] text-badge font-semibold cursor-pointer transition-[background,color] duration-(--dur-revision-mark) ease-[ease]",
									segment.number === selected ? "active bg-accent text-on-accent" : fresh ? "bg-source-new text-source-new-text hover:brightness-110" : "bg-accent-wash text-accent-text hover:bg-accent-soft",
									fresh && revisions?.animate === true && "animate-source-pop",
								)}
								data-cite={segment.number}
								data-fresh={fresh ? "true" : undefined}
								onClick={() => onCitation(segment.number)}
							>
								{segment.number}
							</button>
						);
					}
					case "file":
						return <FileMention key={`${index}`} path={segment.path} onOpen={onOpenUrl} />;
					case "link":
						return (
							<AnswerLink key={`${index}`} url={segment.url} onOpenUrl={onOpenUrl}>
								<AnswerInline segments={segment.children} selected={selected} unresolved={unresolved} onCitation={onCitation} onOpenUrl={onOpenUrl} />
							</AnswerLink>
						);
					default:
						return <AnswerText key={`${index}`} text={segment.text} selected={selected} unresolved={unresolved} onCitation={onCitation} onOpenUrl={onOpenUrl} revisions={revisions} />;
				}
			})}
		</>
	);
}

/** Plain words of a line; a correction's mark in them is drawn as the struck and the new words, the new ones with their own citation chips. */
function AnswerText({
	text,
	selected,
	unresolved,
	onCitation,
	onOpenUrl,
	revisions,
}: {
	readonly text: string;
	readonly selected: number | null;
	readonly unresolved: readonly number[];
	readonly onCitation: (number: number) => void;
	readonly onOpenUrl: (url: string) => void;
	readonly revisions: RevisionDraw | undefined;
}): ReactElement {
	if (revisions === undefined || !text.includes(REVISION_MARK)) return <span>{text}</span>;
	return (
		<>
			{splitRevisionMarks(text).map((piece, index) => {
				if ("text" in piece) return <span key={`${index}`}>{piece.text}</span>;
				const change = revisions.changes[piece.change];
				if (change === undefined) return null;
				return (
					<AnswerRevisionMark key={`${index}`} change={change} animate={revisions.animate}>
						<AnswerInline segments={parseInline(change.inserted)} selected={selected} unresolved={unresolved} onCitation={onCitation} onOpenUrl={onOpenUrl} revisions={revisions} />
					</AnswerRevisionMark>
				);
			})}
		</>
	);
}

function AnswerBlockView({
	block,
	selected,
	unresolved,
	onCitation,
	imageActions,
	revisions,
}: {
	readonly block: AnswerBlock;
	readonly selected: number | null;
	readonly unresolved: readonly number[];
	readonly onCitation: (number: number) => void;
	readonly imageActions: ImageActions;
	readonly revisions: RevisionDraw | undefined;
}): ReactElement {
	if (block.kind === "code") {
		return <CodeBlock text={block.text} language={block.language} className="m-0 overflow-auto whitespace-pre rounded-6 border border-border bg-code px-10 py-8 font-mono text-caption text-ink-body" />;
	}
	if (block.kind === "table") {
		return (
			<PipeTable
				table={block}
				tableClassName="text-caption"
				renderLine={(line) => <AnswerInline segments={parseInline(line)} selected={selected} unresolved={unresolved} onCitation={onCitation} onOpenUrl={imageActions.onOpenUrl} />}
			/>
		);
	}
	const parsed = parseInline(block.text);
	const segments = <AnswerInline segments={parsed} selected={selected} unresolved={unresolved} onCitation={onCitation} onOpenUrl={imageActions.onOpenUrl} revisions={revisions} />;
	const images = lineImages(parsed);
	let line: ReactElement;
	switch (block.kind) {
		case "heading":
			line = <div className="text-body font-semibold text-ink">{segments}</div>;
			break;
		case "list":
			line = (
				<div className="flex gap-8">
					<span className="text-ink-muted">–</span>
					<span>{segments}</span>
				</div>
			);
			break;
		case "quote":
			line = <div className="pl-10 text-ink-muted shadow-[inset_2px_0_0_var(--border)]">{segments}</div>;
			break;
		default:
			line = <p className="m-0 whitespace-pre-wrap break-keep">{segments}</p>;
	}
	if (images.length === 0) return line;
	return (
		<div className="flex flex-col gap-8">
			{isImageOnlyLine(parsed) ? null : line}
			<ImageRow images={images} folder={null} actions={imageActions} />
		</div>
	);
}
