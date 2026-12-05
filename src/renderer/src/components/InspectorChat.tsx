/**
 * The inspector's AI chat (see `state/inspector-chat.ts`): AI Search in the
 * right column, beside the file it is about.
 *
 *   InspectorChatDock  the Info view's foot: "이어서 대화" (back to the tab's
 *                      chat, with a dot when an answer landed unseen) or
 *                      "AI 요약", and the composer, which only types and always
 *                      starts a new chat about the selection.
 *   InspectorChatView  the chat itself, in place of the Info view: the title
 *                      opens the recent AI Search history, questions (each with
 *                      the file it brought in), answers whose numbered
 *                      citations show their source on hover, and the composer.
 *                      ⛶ opens the same chat in an AI Search tab; × goes back
 *                      to the Info view (Figma 328:3991, 328:5742).
 */

import { Fragment, useCallback, useContext, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactElement } from "react";
import { isAppLanguage } from "../../../shared/language-contract";
import { appendTranscript, type VoiceBridge } from "../../../shared/voice-contract";
import { useTranslation } from "react-i18next";
import type { LocaleKey } from "../../../shared/i18n/core";
import type { ChatAttachment, CitationEvidence } from "../../../shared/search-contract";
import type { InteractionRequest } from "../../../shared/interaction-contract";
import { groupChatHistory, HISTORY_BUCKET_KEYS, HISTORY_SEARCH_DEBOUNCE_MS, historyEmptyText, type ChatHistoryGroup } from "../state/history";
import { cn } from "../lib/cn";
import { buttonClass } from "./primitives/button";
import { evidenceHeading, evidenceKind, evidenceSourceUrl, isLocalEvidenceSource, unresolvedCitationNumbers } from "../state/evidence";
import { deepTextOf, hasUnreadAnswer, quickTextOf, relativeAge, type InspectorChatTab, type InspectorTurn } from "../state/inspector-chat";
import { drawQuickAnswer } from "../state/answer-revisions";
import { useVoiceInput } from "../state/useVoiceInput";
import { MicrophonePermissionDialog } from "./MicrophonePermissionDialog";
import { ProseBlocks, formatElapsed, type RevisionDraw } from "./AiSearchPanel";
import { ImageGenerationCard } from "./ImageGenerationCard";
import { QueuedBubble, SentActions, SteerBubble } from "./FollowUpBubbles";
import { ScrollToBottomButton } from "./ScrollToBottomButton";
import { SeedLoader } from "./SeedLoader";
import { handleChatBodyScroll, smoothScrollChatToBottom, syncChatScrollToBottom } from "../state/chat-scroll";
import { InteractionDock } from "./InteractionDock";
import { AutomationNudge, type NudgePhase } from "./AutomationNudge";
import { AutomationsContext } from "./AutomationsTab";
import { AutomationDraftCard, templateTaken } from "./AutomationsView";
import { rightClickSentence } from "./RightClickWhen";
import { putOff, readPutOff, suggestTemplate, type SuggestableTemplate } from "../state/automation-suggest";
import { ApprovalModeMenu, useApprovalMode } from "./ApprovalModeMenu";
import type { ImageActions } from "./AnswerImage";
import {
	ArrowUpIcon,
	CloseIcon,
	ExpandIcon,
	FileIcon,
	HistoryIcon,
	LinkIcon,
	MaximizeIcon,
	MicIcon,
	ChatNewIcon,
	PanelCloseIcon,
	SparklesIcon,
	TitleChevronIcon,
} from "./icons";
import { iconButtonClass } from "./primitives/icon-button";
import { FileTile } from "./primitives/FileTile";
import { EvidenceExcerpt } from "./EvidenceBlocks";
import { ComposerField } from "./ComposerField";
import { AttachmentThumb } from "./AttachmentThumb";
import { mergeAttachments } from "../state/attachments";
import { attachPastedImages } from "../state/pasted-images";
import type { SteerItem } from "../state/steering";
import { dirname } from "../state/paths";

/** Time since `at`, worded short in its largest unit: "방금", "5분 전", "2시간 전", "3일 전", "1달 전", "1년 전". */
function useAgo(): (at: number, now: number) => string {
	const { t } = useTranslation();
	return (at, now) => {
		const { unit, count } = relativeAge(at, now);
		switch (unit) {
			case "now":
				return t("inspector.chat.justNow");
			case "minutes":
				return t("inspector.chat.minutesAgo", { count });
			case "hours":
				return t("inspector.chat.hoursAgo", { count });
			case "days":
				return t("inspector.chat.daysAgo", { count });
			case "months":
				return t("inspector.chat.monthsAgo", { count });
			case "years":
				return t("inspector.chat.yearsAgo", { count });
		}
	};
}

function AttachmentCard({
	att,
	onRemove,
	small = false,
}: {
	readonly att: ChatAttachment;
	readonly onRemove?: (() => void) | undefined;
	/** The composer's card: a 10.5px name instead of the conversation's 12px. */
	readonly small?: boolean;
}): ReactElement {
	const { t } = useTranslation();
	const card = (
		<span className="inspector-chat-att relative inline-flex max-w-full min-w-0 items-center gap-6 rounded-8 border border-divider bg-window px-8 py-5" title={att.id}>
			<FileTile kind={att.kind === "folder" ? "folder" : evidenceKind(att.name)} size={18} />
			<span className={cn("min-w-0 truncate text-ink", small ? "text-badge leading-[16px]" : "text-meta leading-[1.4]")}>{att.name}</span>
			{onRemove === undefined ? null : (
				<button
					type="button"
					className="absolute -top-7 -right-7 flex size-16 items-center justify-center rounded-full border border-border-strong bg-window p-0 text-ink-muted cursor-pointer hover:text-ink"
					aria-label={t("inspector.chat.removeAttachment")}
					title={t("inspector.chat.removeAttachment")}
					onClick={onRemove}
				>
					<CloseIcon size={8} />
				</button>
			)}
		</span>
	);
	return (
		<AttachmentThumb
			att={att}
			size={onRemove === undefined ? "message" : "compact"}
			removeLabel={t("inspector.chat.removeAttachment")}
			{...(onRemove === undefined ? {} : { onRemove })}
			fallback={card}
		/>
	);
}

/** The composer's blue round button. */
const composerButton =
	"flex size-24 flex-none items-center justify-center rounded-full border-0 bg-accent p-0 text-on-accent cursor-pointer transition-colors duration-(--dur-color) ease-out enabled:hover:bg-accent-hover disabled:cursor-default";

/**
 * The empty composer's mic: dictation into the draft, as in AI Search. Clicking it again stops listening and the
 * transcript is added to whatever is typed.
 */
export function VoiceButton({
	voice,
	onTranscript,
	onError,
}: {
	readonly voice: VoiceBridge;
	readonly onTranscript: (text: string) => void;
	readonly onError: (message: string | null) => void;
}): ReactElement {
	const { t, i18n } = useTranslation();
	const dictation = useVoiceInput({
		voice,
		language: isAppLanguage(i18n.language) ? i18n.language : "ko",
		onTranscript: (text) => {
			onError(null);
			onTranscript(text);
		},
		onError,
	});
	const label =
		dictation.phase === "listening" ? t("aiSearch.voiceStop") : dictation.phase === "transcribing" ? t("aiSearch.voiceTranscribing") : t("aiSearch.voiceStart");
	return (
		<>
			<button
				type="button"
				className={cn("inspector-chat-voice", composerButton)}
				aria-label={label}
				title={label}
				aria-pressed={dictation.phase === "listening"}
				disabled={dictation.phase === "transcribing"}
				onClick={() => {
					onError(null);
					dictation.toggle();
				}}
			>
				{dictation.phase === "listening" ? (
					<span className="size-8 rounded-2 bg-current" aria-hidden="true" />
				) : dictation.phase === "transcribing" ? (
					<span className="size-10 rounded-full border-[1.5px] border-on-accent/40 border-t-on-accent animate-spin" aria-hidden="true" />
				) : (
					<MicIcon size={13} />
				)}
			</button>
			{dictation.permission === null ? null : (
				<MicrophonePermissionDialog
					state={dictation.permission}
					platform={window.autorag?.platform ?? ""}
					onOpenSettings={dictation.openSettings}
					onClose={dictation.dismissPermission}
				/>
			)}
		</>
	);
}

function Composer({
	pending,
	placeholder,
	running,
	onSend,
	onSteer,
	onQueue,
	onStop,
	onDismiss,
	returned = null,
}: {
	/** The cards above the input, each with its ×; empty for the Info view's composer, which only types. */
	readonly pending: readonly ChatAttachment[];
	readonly placeholder: string;
	readonly running: boolean;
	/** False when the question was not sent (another inspector answer is still coming): the draft stays. */
	readonly onSend: (text: string, pasted: readonly ChatAttachment[]) => boolean;
	/**
	 * Enter during a run corrects it, as in an AI Search tab. False when the run no longer takes it. Absent for a composer
	 * that cannot reach the run (the Info view's): there the draft waits for the answer.
	 */
	readonly onSteer?: (text: string) => boolean;
	/** ⌥Enter during a run: the text is asked as the next question once the run ends. */
	readonly onQueue?: (text: string) => void;
	readonly onStop: () => void;
	readonly onDismiss: (id: string) => void;
	/** A waiting question taken back to be edited; a new `key` adds its text to the draft once. */
	readonly returned?: { readonly key: number; readonly text: string } | null;
}): ReactElement {
	const { t } = useTranslation();
	const [draft, setDraft] = useState("");
	useEffect(() => {
		if (returned !== null) setDraft((current) => [current.trim(), returned.text].filter((part) => part !== "").join(" "));
	}, [returned?.key]);
	/** Images pasted into the field: cards of their own, sent with the next question. */
	const [pasted, setPasted] = useState<readonly ChatAttachment[]>([]);
	const [busyNotice, setBusyNotice] = useState(false);
	const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
	const voice = window.autorag?.voice;
	const approval = useApprovalMode();
	const send = (altKey = false): void => {
		const text = draft.trim();
		if (text.length === 0) return;
		if (running) {
			const handled = altKey ? (onQueue === undefined ? false : (onQueue(text), true)) : (onSteer?.(text) ?? false);
			if (!handled) {
				// The draft stays: the person sends it once the answer lands.
				setBusyNotice(true);
				return;
			}
			setBusyNotice(false);
			setDraft("");
			return;
		}
		if (!onSend(text, pasted)) {
			setBusyNotice(true);
			return;
		}
		setBusyNotice(false);
		setDraft("");
		setPasted([]);
	};
	const pasteImages = (files: readonly File[]): void => {
		void attachPastedImages(files, window.autorag.search.pasteImage).then((kept) => {
			if (kept.length > 0) setPasted((current) => mergeAttachments(current, kept));
		});
	};
	return (
		<div className="inspector-chat-composer block">
			<div className="flex flex-col gap-10 rounded-12 border border-divider bg-window py-8 pl-11 pr-12 shadow-[0_2px_5px_rgba(20,20,41,0.07)]">
				{pending.length === 0 && pasted.length === 0 ? null : (
					<div className="flex flex-wrap gap-x-10 gap-y-8 pt-2 pr-6">
						{pending.map((att) => (
							<AttachmentCard key={att.id} att={att} small onRemove={() => onDismiss(att.id)} />
						))}
						{pasted.map((att) => (
							<AttachmentCard key={att.id} att={att} small onRemove={() => setPasted((current) => current.filter((item) => item.id !== att.id))} />
						))}
					</div>
				)}
				{/* The words on their own row; the mode and the send button share the row under them, as in the AI 에이전트 chat. */}
				<form
					className="flex flex-col gap-6"
					onSubmit={(event) => {
						event.preventDefault();
						send();
					}}
				>
					<ComposerField
						className="py-4 text-meta leading-[16px] text-ink placeholder:text-ink-faint"
						value={draft}
						placeholder={placeholder}
						ariaLabel={placeholder}
						onChange={(next) => {
							setDraft(next);
							setBusyNotice(false);
						}}
						onAltEnter={() => send(true)}
						onPasteImages={pasteImages}
					/>
					<div className="flex items-center gap-8">
						<ApprovalModeMenu mode={approval.mode} onChange={approval.setMode} compact />
						<span className="flex-1" />
						{running && onSteer !== undefined && draft.trim().length > 0 ? (
							<button
								type="submit"
								className={composerButton}
								aria-label={t("inspector.chat.send")}
								title={t("inspector.chat.send")}
							>
								<ArrowUpIcon size={12} />
							</button>
						) : null}
						{running ? (
							<button
								type="button"
								className="flex size-24 flex-none items-center justify-center rounded-full border-0 bg-selected-nav p-0 text-ink cursor-pointer"
								aria-label={t("inspector.chat.stop")}
								title={t("inspector.chat.stop")}
								onClick={onStop}
							>
								<span className="size-8 rounded-2 bg-current" aria-hidden="true" />
							</button>
						) : draft.trim().length === 0 && voice !== undefined ? (
							<VoiceButton voice={voice} onTranscript={(text) => setDraft((current) => appendTranscript(current, text))} onError={setVoiceNotice} />
						) : (
							<button
								type="button"
								className={composerButton}
								aria-label={t("inspector.chat.send")}
								title={t("inspector.chat.send")}
								disabled={draft.trim().length === 0}
								onClick={() => send()}
							>
								<ArrowUpIcon size={12} />
							</button>
						)}
					</div>
				</form>
			</div>
			{busyNotice ? (
				<p className="block m-0 mt-4 text-tile text-ink-muted" role="status">
					{t("inspector.chat.busy")}
				</p>
			) : null}
			{voiceNotice === null ? null : (
				<p className="block m-0 mt-4 text-tile text-ink-muted" role="alert">
					{voiceNotice}
				</p>
			)}
		</div>
	);
}

/** The composer's prompt for what the question is about: nothing in particular, a folder, a file, or several items. */
function askPlaceholder(about: readonly ChatAttachment[], none: LocaleKey): LocaleKey {
	if (about.length === 0) return none;
	if (about.length > 1) return "inspector.chat.placeholderItems";
	return about[0]?.kind === "folder" ? "inspector.chat.placeholderFolder" : "inspector.chat.placeholderFile";
}

/** The dock's round chips ("이어서 대화", "AI 요약"). */
const DOCK_CHIP =
	"inline-flex max-w-full items-center gap-6 rounded-full border border-divider bg-window py-8 pl-9 pr-10 text-meta leading-[16px] text-ink shadow-[0_2px_5px_rgba(20,20,41,0.07)] cursor-pointer enabled:hover:bg-hover disabled:text-ink-muted disabled:cursor-default";

export interface InspectorChatDockProps {
	readonly tab: InspectorChatTab;
	readonly now: number;
	/** The selection as chat attachments; empty when nothing can be asked about. */
	readonly targets: readonly ChatAttachment[];
	readonly running: boolean;
	/** The question or approval the running chat waits on: it replaces the composer, wherever the run was asked. */
	readonly request: InteractionRequest | null;
	/** A question typed here: it starts a new chat about the selection. */
	readonly onAsk: (text: string, pasted: readonly ChatAttachment[]) => boolean;
	/** "AI 요약" about the selection, in a new chat. */
	readonly onSummarize: () => void;
	readonly onStop: () => void;
	/** "이어서 대화": the tab's chat, as it was. */
	readonly onResume: () => void;
	/** The 자동화 tab's own chat: the ask box alone, with no 이어서 대화. */
	readonly standalone?: boolean;
}

export function InspectorChatDock({ tab, now, targets, running, request, onAsk, onSummarize, onStop, onResume, standalone = false }: InspectorChatDockProps): ReactElement {
	const { t } = useTranslation();
	const ago = useAgo();
	const chat = tab.chat;
	const placeholder = t(askPlaceholder(targets, "inspector.chat.placeholderAny"));
	return (
		// With nothing selected the dock is the panel's foot on its own: no divider above it, and the chat footer's padding.
		<div className={cn("inspector-chat-dock flex flex-col gap-4", targets.length === 0 ? "px-12 pt-12 pb-12" : "px-12 pb-12")}>
			{targets.length === 0 ? null : <div className="mb-4 h-px bg-divider" aria-hidden="true" />}
			{standalone ? null : chat !== null ? (
				<div className="flex">
					<button type="button" className={cn("inspector-chat-continue", DOCK_CHIP)} onClick={onResume}>
						<span className="flex text-ink-muted" aria-hidden="true">
							<HistoryIcon size={13} />
						</span>
						<span className="truncate">{t("inspector.chat.continue")}</span>
						<span className="flex-none text-ink-faint">· {ago(chat.updatedAt, now)}</span>
						{hasUnreadAnswer(tab) ? <span className="size-5 flex-none rounded-full bg-accent" role="img" aria-label={t("inspector.chat.unread")} /> : null}
					</button>
				</div>
			) : targets.length === 0 ? null : (
				<div className="flex">
					<button type="button" className={DOCK_CHIP} disabled={running} onClick={onSummarize}>
						<span className="flex text-accent-text" aria-hidden="true">
							<SparklesIcon size={13} />
						</span>
						{t("inspector.actions.askAi")}
					</button>
				</div>
			)}
			{request === null ? (
				<Composer pending={[]} placeholder={placeholder} running={running} onSend={onAsk} onStop={onStop} onDismiss={() => {}} />
			) : (
				<InteractionDock key={request.id} request={request} onStop={onStop} />
			)}
		</div>
	);
}


/** The citation card's actions (Figma 328:4543 / 328:4549): 12px body text, the icon in the faint grey. */
const SOURCE_ACTION = cn(
	buttonClass({ size: "sm" }),
	"rounded-8 border border-divider bg-transparent text-ink-body cursor-pointer hover:bg-hover [&_svg]:text-ink-faint",
);

/**
 * What a citation number stands for, shown over the answer while the number is hovered (Figma 328:3841). A web source
 * shows its address and opens in the browser; a local one can be found in the list or previewed.
 */
function SourceCard({
	item,
	imageActions,
	onReveal,
	onPreview,
}: {
	readonly item: CitationEvidence;
	readonly imageActions: ImageActions;
	readonly onReveal: (path: string) => void;
	readonly onPreview: (path: string, excerpts: readonly string[]) => void;
}): ReactElement {
	const { t } = useTranslation();
	const local = isLocalEvidenceSource(item.source) ? item.source : null;
	const url = item.source === null ? null : evidenceSourceUrl(item.source);
	const excerpts = item.excerpts.length > 0 ? item.excerpts.slice(0, 1) : item.summary.length > 0 ? [item.summary] : [];
	const images = { folder: local === null ? null : dirname(local), actions: imageActions };
	return (
		<div className="inspector-chat-source overflow-hidden rounded-8 border border-divider bg-window shadow-[0_0_4px_rgba(20,20,41,0.07)]" role="tooltip">
			<div className="flex items-center gap-6 px-10 py-8">
				<span className="flex size-18 flex-none items-center justify-center rounded-5 bg-accent text-badge font-medium text-on-accent">{item.number}</span>
				<span className="flex min-w-0 flex-1 flex-col gap-1">
					<span className="truncate text-meta font-normal leading-[16px] text-ink">{evidenceHeading(item.title, item.source)}</span>
					{url === null ? null : (
						<span className="inspector-chat-source-url truncate text-badge font-medium leading-[14px] text-accent-text" title={url}>
							{url}
						</span>
					)}
				</span>
			</div>
			{excerpts.length === 0 && local === null && url === null ? null : (
				<div className="flex flex-col gap-6 border-t border-border px-8 pt-8 pb-10">
					{excerpts.length === 0 ? null : (
						<div className="inspector-chat-source-body flex max-h-[260px] min-w-0 flex-col gap-6 overflow-auto text-meta leading-[1.5] text-ink-body [&_.evidence\_\_block]:text-meta [&_.evidence\_\_block]:leading-[1.5] [&_strong]:font-medium! [&_strong]:text-accent-text!">
							{excerpts.map((excerpt, index) => (
								<EvidenceExcerpt key={`${index}`} text={excerpt} images={images} />
							))}
						</div>
					)}
					{local === null && url === null ? null : (
						<div className="flex flex-wrap gap-4">
							{local === null ? null : (
								<>
									<button type="button" className={SOURCE_ACTION} onClick={() => onReveal(local)}>
										<FileIcon size={14} />
										{t("inspector.chat.showInList")}
									</button>
									<button type="button" className={SOURCE_ACTION} onClick={() => onPreview(local, item.excerpts)}>
										<ExpandIcon size={12} />
										{t("inspector.chat.preview")}
									</button>
								</>
							)}
							{url === null ? null : (
								<button type="button" className={SOURCE_ACTION} onClick={() => imageActions.onOpenUrl(url)}>
									<LinkIcon size={12} />
									{t("inspector.evidencePanel.openInBrowser")}
								</button>
							)}
						</div>
					)}
				</div>
			)}
		</div>
	);
}

/** The citation number under the pointer (or focus) and where its card goes, below the number's line. */
interface HoveredCitation {
	readonly number: number;
	readonly top: number;
}

/** The citation number button an event came from inside `root`, if any. */
function citationAt(target: EventTarget | null): HTMLElement | null {
	return target instanceof Element ? (target.closest("button.cite") as HTMLElement | null) : null;
}

/** One answer phase (Quick or Deep) of a turn, with the hover card of its citation numbers. */
function PhaseAnswer({
	text,
	evidence,
	imageActions,
	onReveal,
	onPreview,
	revisions,
	unresolved,
	suppressedImagePaths,
}: {
	readonly text: string;
	/** The sources this phase cites: a number outside it has nothing to open and is dropped, as in an AI Search tab. */
	readonly evidence: readonly CitationEvidence[];
	readonly imageActions: ImageActions;
	readonly onReveal: (path: string) => void;
	readonly onPreview: (path: string, excerpts: readonly string[]) => void;
	/** A Quick answer the librarian corrected: `text` holds the marks of these corrections, and `unresolved` is what its citations lack. */
	readonly revisions?: RevisionDraw;
	readonly unresolved?: readonly number[];
	readonly suppressedImagePaths?: ReadonlySet<string>;
}): ReactElement {
	const answerRef = useRef<HTMLDivElement>(null);
	const [hovered, setHovered] = useState<HoveredCitation | null>(null);
	const hideTimer = useRef<number | null>(null);
	const keep = (): void => {
		if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
		hideTimer.current = null;
	};
	const hideSoon = (): void => {
		keep();
		hideTimer.current = window.setTimeout(() => setHovered(null), 160);
	};
	useEffect(() => keep, []);
	const show = (cite: HTMLElement): void => {
		const root = answerRef.current;
		const number = Number(cite.textContent);
		if (root === null || !Number.isFinite(number) || !evidence.some((item) => item.number === number)) return;
		keep();
		setHovered({ number, top: cite.getBoundingClientRect().bottom - root.getBoundingClientRect().top + 4 });
	};
	const onOver = (event: ReactMouseEvent<HTMLDivElement>): void => {
		const cite = citationAt(event.target);
		if (cite !== null) show(cite);
		else if (event.target instanceof Element && event.target.closest(".inspector-chat-source") !== null) keep();
		else if (hovered !== null) hideSoon();
	};
	const card = hovered === null ? null : (evidence.find((item) => item.number === hovered.number) ?? null);
	return (
		<div
			ref={answerRef}
			className="inspector-chat-answer relative block min-w-0 text-sm font-normal leading-[1.5] text-ink-body break-words"
			onMouseOver={onOver}
			onMouseLeave={hideSoon}
			onFocus={(event) => {
				const cite = citationAt(event.target);
				if (cite !== null) show(cite);
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") setHovered(null);
			}}
		>
			<ProseBlocks
				{...(revisions === undefined ? {} : { revisions })}
				text={text}
				/* Like the AI Search tab: every number sits in the pale wash, the one being hovered fills blue. */
				selected={hovered?.number ?? null}
				unresolved={unresolved ?? unresolvedCitationNumbers(text, evidence)}
				onCitation={(number) => setHovered((current) => (current?.number === number ? null : current))}
				imageActions={imageActions}
				{...(suppressedImagePaths === undefined ? {} : { suppressedImagePaths })}
			/>
			{card === null || hovered === null ? null : (
				<div className="absolute right-0 left-0 z-20" style={{ top: hovered.top }} onMouseEnter={keep}>
					<SourceCard item={card} imageActions={imageActions} onReveal={onReveal} onPreview={onPreview} />
				</div>
			)}
		</div>
	);
}

function TurnView({
	turn,
	live,
	onPostpone,
	onCancelSteer,
	imageActions,
	onReveal,
	onPreview,
}: {
	readonly turn: InspectorTurn;
	/** The turn's run is still streaming. */
	readonly live: boolean;
	readonly onPostpone?: ((id: string) => void) | undefined;
	readonly onCancelSteer?: ((id: string) => void) | undefined;
	readonly imageActions: ImageActions;
	readonly onReveal: (path: string) => void;
	readonly onPreview: (path: string, excerpts: readonly string[]) => void;
}): ReactElement {
	const { t } = useTranslation();
	const quickText = quickTextOf(turn);
	const deepText = deepTextOf(turn);
	const quickDraw = drawQuickAnswer(turn.quick, turn.deep, turn.revisions);
	const suppressedImagePaths =
		turn.imageGenerations && turn.imageGenerations.length > 0
			? new Set(turn.imageGenerations.filter((g) => g.stage === "completed" && g.outputPath).map((g) => g.outputPath!))
			: undefined;
	return (
		<>
			<div className="group/bubble flex max-w-[90%] min-w-0 flex-col items-end gap-4 self-end">
				{turn.attachments.map((att) => (
					<AttachmentCard key={att.id} att={att} />
				))}
				<div className="inspector-chat-question block max-w-full min-w-0 rounded-[16px] bg-ink-body px-12 py-8 text-sm leading-[1.5] text-window [overflow-wrap:anywhere] whitespace-pre-wrap">{turn.question}</div>
				<SentActions text={turn.question} className="-mt-2" />
			</div>
			{turn.steers
				.filter((steer) => steer.timing === "before-quick")
				.map((steer) => (
					<SteerBubble key={steer.id} steer={steer} compact onPostpone={onPostpone} onCancel={onCancelSteer} />
				))}
			<div className="flex min-w-0 flex-col gap-8">
				{turn.imageGenerations?.map((gen) => (
					<ImageGenerationCard
						key={gen.generationId}
						generation={gen}
						onOpenPath={(path) => void window.autorag?.fs?.open?.(path)}
						onRevealPath={(path) => void window.autorag?.fs?.reveal?.(path)}
					/>
				))}
				{quickText === "" ? null : (
					<PhaseAnswer
						text={quickDraw?.text ?? quickText}
						evidence={quickDraw?.evidence ?? turn.quick?.evidence ?? []}
						imageActions={imageActions}
						onReveal={onReveal}
						onPreview={onPreview}
						{...(suppressedImagePaths === undefined ? {} : { suppressedImagePaths })}
						{...(quickDraw === null ? {} : { revisions: { changes: quickDraw.changes, animate: turn.startedAt !== 0, fresh: turn.startedAt !== 0 ? quickDraw.fresh : [] }, unresolved: quickDraw.unresolved })}
					/>
				)}
				{turn.steers
					.filter((steer) => steer.timing === "after-quick")
					.map((steer) => (
						<SteerBubble key={steer.id} steer={steer} compact onPostpone={onPostpone} onCancel={onCancelSteer} />
					))}
				{deepText === "" ? null : (
					<div className="flex min-w-0 flex-col gap-6">
						{turn.deepElapsed === null ? null : (
							<div className="thinking-header flex items-center gap-5 text-sm leading-[1.5] font-medium text-ink-muted">
								<span>{t("aiSearch.workedFor", { time: formatElapsed(turn.deepElapsed) })}</span>
							</div>
						)}
						<PhaseAnswer
							text={deepText}
							evidence={turn.deep?.evidence ?? []}
							imageActions={imageActions}
							onReveal={onReveal}
							onPreview={onPreview}
							{...(suppressedImagePaths === undefined ? {} : { suppressedImagePaths })}
						/>
					</div>
				)}
				{live ? (
					<div className="flex min-w-0 items-center gap-6 text-sm leading-[1.5] text-ink-muted" role="status">
						<SeedLoader />
						<span className="shimmer min-w-0 truncate" title={turn.progress === "" ? undefined : turn.progress}>
							{turn.progress === "" ? t("inspector.chat.thinking") : turn.progress}
						</span>
					</div>
				) : null}
				{turn.error === null ? null : <p className="block m-0 text-tile text-danger-text">{turn.error}</p>}
				{turn.stopped && turn.error === null ? <p className="block m-0 text-tile text-ink-muted">{t("inspector.chat.stopped")}</p> : null}
			</div>
		</>
	);
}

/**
 * The chat title's menu: the recent AI Search chats, grouped by day; picking one makes it the tab's chat. It is the
 * AI Search tab's history menu in a narrower column: the same search field over the list, the same day captions, and
 * the same rows (the title, its snippet, and the time on the right), so the two read as one feature.
 */
function ChatHistoryMenu({
	currentChatId,
	onPick,
	onClose,
}: {
	readonly currentChatId: string | null;
	readonly onPick: (chatId: string) => void;
	readonly onClose: () => void;
}): ReactElement {
	const { t } = useTranslation();
	const [groups, setGroups] = useState<readonly ChatHistoryGroup[] | null>(null);
	const [query, setQuery] = useState("");
	const menuRef = useRef<HTMLDivElement>(null);
	const seq = useRef(0);
	const debounce = useRef<number | null>(null);
	// The store owns the matching (questions and answers alike); a stale reply never lands after a newer keystroke.
	const load = useCallback((value: string): void => {
		const search = window.autorag?.search;
		seq.current += 1;
		const mine = seq.current;
		const request = value.trim().length === 0 ? search?.historyList?.() : search?.historySearch?.(value);
		if (request === undefined) {
			setGroups([]);
			return;
		}
		void request
			.then((items) => {
				if (mine === seq.current) setGroups(groupChatHistory(items, new Date()));
			})
			.catch(() => {
				if (mine === seq.current) setGroups([]);
			});
	}, []);
	useEffect(() => {
		load("");
		return () => {
			seq.current += 1;
			if (debounce.current !== null) window.clearTimeout(debounce.current);
		};
	}, [load]);
	useEffect(() => {
		const onDown = (event: MouseEvent): void => {
			if (!(event.target instanceof Node) || menuRef.current?.contains(event.target) === true) return;
			if (event.target instanceof Element && event.target.closest(".inspector-chat-title") !== null) return;
			onClose();
		};
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("mousedown", onDown);
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("mousedown", onDown);
			window.removeEventListener("keydown", onKey);
		};
	}, [onClose]);
	return (
		<div
			ref={menuRef}
			className="inspector-chat-history history absolute top-full left-8 z-30 mt-2 flex max-h-[360px] w-[min(358px,calc(100%-16px))] flex-col overflow-hidden rounded-[16px] border border-divider bg-window py-12 shadow-[0_0_10px_rgba(0,0,0,0.2)] animate-[rise_var(--dur-menu)_var(--ease-out)]"
			role="menu"
			aria-label={t("inspector.chat.history")}
		>
			<input
				autoFocus
				value={query}
				placeholder={t("aiSearch.searchHistory")}
				aria-label={t("aiSearch.searchHistory")}
				className="w-full flex-none border-0 bg-transparent px-16 pt-4 pb-12 text-body font-medium leading-[19px] text-ink outline-none placeholder:text-ink-faint"
				onChange={(event) => {
					const value = event.target.value;
					setQuery(value);
					if (debounce.current !== null) window.clearTimeout(debounce.current);
					debounce.current = window.setTimeout(() => {
						debounce.current = null;
						load(value);
					}, HISTORY_SEARCH_DEBOUNCE_MS);
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter") return;
					event.preventDefault();
					const first = groups?.[0]?.items[0];
					if (first !== undefined) onPick(first.id);
				}}
			/>
			<div className="history-list min-h-0 flex-1 overflow-auto">
				{groups === null ? null : groups.length === 0 ? (
					<span className="block px-16 py-24 text-center text-meta text-ink-muted">{historyEmptyText(query)}</span>
				) : (
					groups.map((group, index) => (
						<div key={group.label}>
							{/* A hairline above each period after the first (어제, 지난 7일, …) so where one ends is easy to see. */}
							<div className={cn("history-group text-badge font-bold leading-[15px] text-ink-muted", index === 0 ? "px-16 pt-4 pb-2" : "mx-16 mt-6 border-t-[0.5px] border-divider pt-10 pb-2")}>{t(HISTORY_BUCKET_KEYS[group.label])}</div>
							{group.items.map((item) => (
								<button
									type="button"
									role="menuitem"
									key={item.id}
									title={item.title}
									className={cn(
										"history-item flex w-full items-start gap-8 border-0 px-16 py-8 text-left cursor-pointer transition-colors duration-(--dur-color) ease-out hover:bg-accent-history-current",
										item.id === currentChatId ? "current bg-accent-history-current" : "bg-transparent",
									)}
									onClick={() => onPick(item.id)}
								>
									<span className="hist-copy flex min-w-0 flex-1 flex-col gap-1">
										<b className="block truncate text-sm font-medium leading-[19.5px] text-ink">{item.title}</b>
										{item.snippet.length === 0 ? null : <small className="block truncate text-caption leading-[16.5px] text-ink-muted">{item.snippet}</small>}
									</span>
									<span className="hist-time flex-none text-badge font-medium leading-[14px] text-ink-faint">{item.time}</span>
								</button>
							))}
						</div>
					))
				)}
			</div>
		</div>
	);
}

export interface InspectorChatViewProps {
	readonly tab: InspectorChatTab;
	/** The selection's name: the title of a chat started here (a chat opened from history shows its own). */
	readonly targetName: string;
	/** What the next question carries of the selection, as cards with their ×. */
	readonly pending: readonly ChatAttachment[];
	readonly running: boolean;
	/** The question or approval this chat's run waits on: it replaces the composer until the person answers. */
	readonly request: InteractionRequest | null;
	readonly imageActions: ImageActions;
	readonly onAsk: (text: string, pasted: readonly ChatAttachment[]) => boolean;
	/** Enter during the run: correct it. False when the run no longer takes it. */
	readonly onSteer: (text: string) => boolean;
	/** ⌥Enter during the run: ask the text next, once the run ends. */
	readonly onQueue: (text: string) => void;
	/** Cancel the queued question at `index`. */
	readonly onUnqueue: (index: number) => void;
	/** A held correction waits as the next question instead. */
	readonly onPostpone?: (id: string) => void;
	readonly onCancelSteer?: (id: string) => void;
	/** Work the queued question at `index` into the answer in flight. */
	readonly onSendNow?: (index: number) => void;
	readonly onStop: () => void;
	/** × : back to the Info view (the sidebar stays). */
	readonly onBack: () => void;
	readonly onNewChat: () => void;
	readonly onExpand: () => void;
	/** A chat picked from the title's history menu. */
	readonly onOpenChat: (chatId: string) => void;
	readonly onDismiss: (id: string) => void;
	/** Select the cited file in the file list (its folder opens first). */
	readonly onReveal: (path: string) => void;
	/** Quick Look the cited file at the cited passage. */
	readonly onPreview: (path: string, excerpts: readonly string[]) => void;
	/**
	 * The 자동화 tab's own chat: a plain title (no history menu), and only 새 대화 in its header — it does not open in
	 * the AI Agent tab and does not close back to another view, because it is the whole column.
	 */
	readonly standalone?: boolean;
	/** When 새 자동화 was last pressed: the column shows the request, the reply and an empty card at its end, anew each time. */
	readonly newAutomation?: number | null;
	/** The empty card was cancelled: the column goes back to what it showed before. */
	readonly onNewAutomationDone?: () => void;
}

/**
 * The chat column's head: the title (a button that opens the chat history, in the 자동화 tab's column too), 새 채팅, and, beside a file,
 * 크게 보기 and 닫기. It is also what the 자동화 column shows over its empty state, so a past chat can be picked before one is started.
 */
export function InspectorChatHead({
	title,
	standalone = false,
	running = false,
	currentChatId,
	newChatDisabled = false,
	onNewChat,
	onExpand,
	onBack,
	onOpenChat,
}: {
	readonly title: string;
	readonly standalone?: boolean;
	readonly running?: boolean;
	readonly currentChatId: string | null;
	readonly newChatDisabled?: boolean;
	readonly onNewChat: () => void;
	readonly onExpand?: () => void;
	readonly onBack?: () => void;
	readonly onOpenChat: (chatId: string) => void;
}): ReactElement {
	const { t } = useTranslation();
	const [historyOpen, setHistoryOpen] = useState(false);
	const headButton = cn(iconButtonClass({ size: "size-icon-sm", tone: "text-ink-body" }), "size-28 rounded-6 disabled:cursor-default");
	return (
		<div className="relative flex h-35 flex-none items-center gap-4 bg-subtle py-6 pl-12 pr-8">
			{/* At least 30px before the buttons (Figma 328:3802): a wider sidebar shows more of the title, and once it is whole the gap grows. */}
			<div className="flex min-w-0 flex-1 pr-26">
				<button
					type="button"
					className="inspector-chat-title flex min-w-0 max-w-full items-center gap-4 border-0 bg-transparent p-0 text-left text-sm font-normal leading-[1.5] text-ink-body cursor-pointer hover:text-ink"
					aria-haspopup="menu"
					aria-expanded={historyOpen}
					title={title}
					onClick={() => setHistoryOpen((open) => !open)}
				>
					<span className="truncate">{title}</span>
					<span className="flex flex-none text-ink-muted" aria-hidden="true">
						<TitleChevronIcon size={16} />
					</span>
				</button>
			</div>
			<button type="button" className={headButton} aria-label={t("inspector.chat.newChat")} title={t("inspector.chat.newChat")} disabled={running || newChatDisabled} onClick={onNewChat}>
				<ChatNewIcon size={16} />
			</button>
			{standalone ? null : (
				<>
					<button type="button" className={headButton} aria-label={t("inspector.chat.expand")} title={t("inspector.chat.expand")} disabled={running} onClick={onExpand}>
						<MaximizeIcon size={16} />
					</button>
					<button type="button" className={headButton} aria-label={t("inspector.chat.close")} title={t("inspector.chat.close")} onClick={onBack}>
						<PanelCloseIcon size={16} />
					</button>
				</>
			)}
			{historyOpen ? (
				<ChatHistoryMenu
					currentChatId={currentChatId}
					onClose={() => setHistoryOpen(false)}
					onPick={(chatId) => {
						setHistoryOpen(false);
						if (chatId !== currentChatId) onOpenChat(chatId);
					}}
				/>
			) : null}
		</div>
	);
}

export function InspectorChatView({
	tab,
	targetName,
	pending,
	running,
	request,
	imageActions,
	onAsk,
	onSteer,
	onQueue,
	onUnqueue,
	onPostpone,
	onCancelSteer,
	onSendNow,
	onStop,
	onBack,
	onNewChat,
	onExpand,
	onOpenChat,
	onDismiss,
	onReveal,
	onPreview,
	standalone = false,
	newAutomation = null,
	onNewAutomationDone,
}: InspectorChatViewProps): ReactElement {
	const { t } = useTranslation();
	const [returned, setReturned] = useState<{ readonly key: number; readonly text: string } | null>(null);
	const turns = tab.chat?.turns ?? [];
	// The chat follows its newest line only while the person is at the bottom; scrolling up lets go and shows the floating button.
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const followRef = useRef(true);
	const [awayFromBottom, setAwayFromBottom] = useState(false);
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
	// The automation the last answer suggests under it, as in the AI 에이전트 chat (Figma 672:3658, 672:3740).
	const automationsShell = useContext(AutomationsContext);
	const last = turns[turns.length - 1];
	const lastKey = `${tab.chat?.chatId ?? ""}:${turns.length}`;
	const lastAnswered = last !== undefined && !running && (quickTextOf(last) !== "" || deepTextOf(last) !== "");
	const [suggestion, setSuggestion] = useState<{ readonly key: string; readonly id: SuggestableTemplate; readonly phase: NudgePhase | "gone" } | null>(null);
	useEffect(() => {
		syncChatScrollToBottom(bodyRef.current, followRef.current);
	}, [turns, tab.queued, running, suggestion, newAutomation]);
	useEffect(() => {
		if (!lastAnswered || last === undefined || automationsShell === null || suggestion?.key === lastKey) return;
		const sources = [...(last.quick?.evidence ?? []), ...(last.deep?.evidence ?? [])].map((item) => `${item.title} ${item.source ?? ""}`).join(" ");
		const rules = automationsShell.props.state.rules;
		const id = suggestTemplate(`${last.question} ${sources}`, (template) => templateTaken(rules, template), readPutOff());
		setSuggestion(id === null ? null : { key: lastKey, id, phase: "nudge" });
	}, [lastAnswered, lastKey]);
	// 새 자동화 started here: the person's 새 자동화 만들기, the reply, and the card, rising one after another. It keeps
	// its place in the conversation, so a question asked after it comes below it, as in any chat.
	const starter =
		newAutomation === null || automationsShell === null ? null : (
						// Figma 672:3740: the person's 새 자동화 만들기, the reply, and the card, rising one after another.
						<div key={newAutomation} className="flex flex-col gap-10" data-automation-starter>
							<div className="flex max-w-[90%] self-end animate-rise [animation-fill-mode:both]">
								<div className="inspector-chat-question block max-w-full min-w-0 rounded-[16px] bg-ink-body px-12 py-8 text-sm leading-[1.5] text-window [overflow-wrap:anywhere]">{t("automations.starter.ask")}</div>
							</div>
							<p className="m-0 text-sm leading-[1.5] text-ink-body animate-rise [animation-delay:140ms] [animation-fill-mode:both]">{t("automations.starter.reply")}</p>
							<div className="animate-rise [animation-delay:280ms] [animation-fill-mode:both]">
								<AutomationDraftCard
									initial={null}
									onCancel={() => onNewAutomationDone?.()}
									onCreate={async (draft) => {
										const folder = draft.paths[0] ?? "";
										const kindText = draft.include.length === 0 ? t("automations.kinds.all") : draft.include.join(", ");
										const eventsText = draft.events.join(", ");
										const taskText = draft.agent?.task ?? (draft.run ?? []).join(" ");
										const prompt = `${t("automations.starter.ask")}: ${folder} (${kindText}, ${eventsText}) — ${taskText}`;
										onNewAutomationDone?.();
										onAsk(prompt, []);
										return true;
									}}
									onCreateMagicAction={async (action) => {
										const taskText = action.execution.kind === "agent" ? action.execution.prompt : action.execution.command;
										const target = rightClickSentence(t, action);
										const prompt = `${t("automations.starter.ask")}: ${target} — ${taskText}`;
										onNewAutomationDone?.();
										onAsk(prompt, []);
										return true;
									}}
								/>
							</div>
						</div>
		);
	const [starterAt, setStarterAt] = useState<{ readonly key: number; readonly at: number } | null>(null);
	useEffect(() => {
		if (newAutomation !== null) setStarterAt({ key: newAutomation, at: turns.length });
	}, [newAutomation]);
	const starterIndex = starterAt !== null && starterAt.key === newAutomation ? Math.min(starterAt.at, turns.length) : turns.length;
	/** A chat picked from history carries its own title; a chat started here is titled by the selection it is about. */
	const title = tab.chat?.title ?? targetName;
	return (
		<div className="inspector-chat flex min-h-0 flex-1 flex-col overflow-hidden" aria-label={t("inspector.chat.title")}>
			<InspectorChatHead
				title={title}
				standalone={standalone}
				running={running}
				currentChatId={tab.chat?.chatId ?? null}
				onNewChat={onNewChat}
				onExpand={onExpand}
				onBack={onBack}
				onOpenChat={onOpenChat}
			/>
			<div className="relative flex min-h-0 flex-1 flex-col">
			<div className="flex min-h-0 flex-1 flex-col gap-20 overflow-y-auto overscroll-none [overflow-anchor:none] px-12 py-10" ref={bodyRef} onScroll={onBodyScroll}>
				{turns.map((turn, index) => (
					<Fragment key={`${tab.chat?.chatId ?? ""}:${index}`}>
						{index === starterIndex ? starter : null}
						<TurnView
							turn={turn}
							live={running && index === turns.length - 1}
							onPostpone={onPostpone}
							onCancelSteer={onCancelSteer}
							imageActions={imageActions}
							onReveal={onReveal}
							onPreview={onPreview}
						/>
					</Fragment>
				))}
				{starterIndex >= turns.length ? starter : null}
				{suggestion !== null && suggestion.key === lastKey && suggestion.phase !== "gone" && lastAnswered && automationsShell !== null ? (
					<AutomationNudge
						narrow
						template={suggestion.id}
						phase={suggestion.phase}
						onPhase={(phase) => setSuggestion({ ...suggestion, phase })}
						onLater={() => {
							putOff(suggestion.id);
							setSuggestion({ ...suggestion, phase: "gone" });
						}}
						onCreate={automationsShell.props.onCreate}
					/>
				) : null}
				{tab.queued.length === 0 ? null : (
					<div className="queued-questions flex flex-col items-end gap-12" aria-label={t("aiSearch.queuedLabel")}>
						{tab.queued.map((text, index) => (
							<QueuedBubble
								key={`${index}:${text}`}
								text={text}
								compact
								onSendNow={running && onSendNow !== undefined ? () => onSendNow(index) : undefined}
								onEdit={() => {
									setReturned((current) => ({ key: (current?.key ?? 0) + 1, text }));
									onUnqueue(index);
								}}
								onRemove={() => onUnqueue(index)}
							/>
						))}
					</div>
				)}
			</div>
			{awayFromBottom ? <ScrollToBottomButton answering={running} onClick={scrollToBottom} /> : null}
			</div>
			<div className="flex-none px-12 pt-12 pb-12">
				{request === null ? (
					<Composer
						pending={pending}
						placeholder={t(askPlaceholder(pending, "inspector.chat.placeholderFollowUp"))}
						returned={returned}
						running={running}
						onSend={onAsk}
						onSteer={onSteer}
						onQueue={onQueue}
						onStop={onStop}
						onDismiss={onDismiss}
					/>
				) : (
					<InteractionDock key={request.id} request={request} onStop={onStop} />
				)}
			</div>
		</div>
	);
}
