/**
 * The interaction dock: what the AI Search panel shows in place of its composer
 * while the librarian's agent waits for the person (librarian v2.12).
 *
 * Three cards share the frame:
 *
 * - a **question** from `ask_user` — one question, or 2–4 shown as a stepper;
 *   options (single or multiple choice) and a "write your own answer" row;
 * - an **approval** from the file-change gate — the call, what it changes and
 *   why, with allow once / allow for the session / skip (deny);
 * - an **automation** the agent is about to save — the rule filled in, to change
 *   and 추가하기, or 취소 (Figma 672:3740).
 *
 * The person's answer goes back through the preload bridge; the dock never
 * touches run state. Stop is the panel's own handler, still reachable from the
 * dock's footer, and Escape dismisses the request (a question: `cancel`; an
 * approval: `deny`) instead of stopping the run.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Copy, Info, Send, ShieldCheck } from "lucide-react";
import type {
	ApprovalRequest,
	AutomationRequest,
	InteractionAnswer,
	InteractionBridge,
	InteractionRequest,
	MagicActionRequest,
	Question,
	QuestionRequest,
	SendRequest,
} from "../../../shared/interaction-contract";
import {
	allowOnceAnswer,
	allowSessionAnswer,
	approvalHeadlineKey,
	approvalNoteKey,
	approvalReasonVisible,
	buildAnswer,
	canSubmit,
	cancelAnswer,
	categoryKey,
	denyAnswer,
	draftAnswer,
	draftAt,
	initialQuestionState,
	selectOption,
	sendAnswer,
	sessionAllowKey,
	setFreeform,
	setFreeformOpen,
	setStep,
	type QuestionState,
} from "../state/interaction";
import { CheckIcon } from "./icons";
import { AutomationDraftCard } from "./AutomationsView";

/** A context longer than this (or more than three lines) starts collapsed with a Show more toggle. */
const CONTEXT_COLLAPSE_LIMIT = 200;

/** The preload bridge; undefined only where a unit test renders the dock without one. */
function interactionBridge(): InteractionBridge | undefined {
	return window.autorag?.interaction;
}

function answerRequest(id: string, answer: InteractionAnswer): void {
	void interactionBridge()?.answer(id, answer);
}

/** Whether the question's found-so-far context is long enough to hide behind "Show more". */
function contextIsLong(context: string): boolean {
	return context.length > CONTEXT_COLLAPSE_LIMIT || context.split("\n").length > 3;
}

/** Both cards (Figma 625:6871, 625:7022): a white tile with a 14px radius, 16px padding and 14px between its parts. */
const DOCK_CARD =
	"flex min-w-(--dock-card-min-width) max-w-full flex-col gap-14 rounded-12 border border-divider bg-window p-16 shadow-[0_2px_6px_rgba(0,0,0,0.12)] [overflow-wrap:anywhere]";
const BUTTON = "inline-flex h-28 items-center justify-center gap-4 rounded-6 px-10 text-meta font-medium leading-[16px] cursor-pointer transition-opacity duration-(--dur-color) ease-out";
const PRIMARY_BUTTON = `${BUTTON} flex-none border-0 bg-accent text-on-accent enabled:hover:opacity-80 disabled:cursor-default disabled:opacity-50`;
const SECONDARY_BUTTON = `${BUTTON} border border-border bg-window text-ink-body enabled:hover:opacity-80`;
/** The send card's two answers: taller than the dock's other buttons, so the one that cannot be undone is easy to hit and to read. */
const DECISION_BUTTON =
	"inline-flex h-32 min-w-[88px] items-center justify-center rounded-6 px-16 text-[13px] font-medium leading-[16px] cursor-pointer transition-opacity duration-(--dur-color) ease-out hover:opacity-80";
const DECISION_PRIMARY = `${DECISION_BUTTON} border-0 bg-accent text-on-accent`;
const DECISION_SECONDARY = `${DECISION_BUTTON} border border-border bg-window text-ink-body`;
/** A clear keyboard focus: a 2px ring set off from the control, so it never doubles the control's own border. */
const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
/** 건너뛰기 and 중단: muted text, no box. */
const LINK_BUTTON =
	"inline-flex h-28 flex-none items-center border-0 bg-transparent p-0 text-meta font-medium leading-[16px] text-ink-muted whitespace-nowrap cursor-pointer hover:text-ink";
const OPTION_BUTTON =
	"flex w-full items-start gap-10 rounded-6 border px-12 py-10 text-left cursor-pointer transition-colors duration-(--dur-color) ease-out";
const FIELD =
	"w-full rounded-6 border border-border bg-window px-12 py-8 text-meta leading-[16px] text-ink-body outline-none placeholder:text-ink-muted focus:border-accent";

/** The card's head: a 20px icon tile, then the title in bold and an optional muted line under it. */
function CardHead({
	icon,
	title,
	titleId,
	sub,
	trailing,
}: {
	readonly icon: ReactElement;
	readonly title: string;
	readonly titleId: string;
	readonly sub?: ReactNode;
	readonly trailing?: ReactNode;
}): ReactElement {
	return (
		<div className={`flex gap-10 ${sub === undefined || sub === null ? "items-center" : "items-start"}`}>
			<span className="grid size-20 flex-none place-items-center">{icon}</span>
			<div className="flex min-w-0 flex-1 flex-col gap-2">
				<strong id={titleId} className="text-[13px] font-bold leading-[17px] text-ink">
					{title}
				</strong>
				{sub}
			</div>
			{trailing}
		</div>
	);
}

export interface InteractionDockProps {
	readonly request: InteractionRequest;
	/** Stop the run; the dock's footer Stop keeps it reachable while a request is open. */
	readonly onStop: () => void;
}

export function InteractionDock({ request, onStop }: InteractionDockProps): ReactElement {
	// Escape dismisses the request, never the run. Capture phase at the window so
	// it runs before the panel's own keydown listener whatever the focus is.
	useEffect(() => {
		const onKeyDown = (event: globalThis.KeyboardEvent): void => {
			if (event.key !== "Escape" || event.isComposing) return;
			event.preventDefault();
			event.stopPropagation();
			answerRequest(request.id, request.kind === "approval" ? denyAnswer() : request.kind === "send" ? sendAnswer("deny") : cancelAnswer());
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [request]);

	if (request.kind === "automation") return <AutomationRequestCard request={request} />;
	if (request.kind === "magic-action") return <MagicActionRequestCard request={request} />;
	if (request.kind === "send") return <SendCard request={request} onStop={onStop} />;
	return request.kind === "approval" ? (
		<ApprovalCard request={request} />
	) : (
		<QuestionCard request={request} onStop={onStop} />
	);
}

/**
 * A question from `ask_user` (Figma 625:7022, 625:7171): an info icon and the question (a batch: its heading with
 * ‹ n / N › and a bar per question, the question under it), the options as radio rows, a dashed 직접 입력하기 row,
 * then 건너뛰기 · 중단 on the left and 보내기 (a batch's earlier questions: 다음) on the right.
 */
function QuestionCard({ request, onStop }: { readonly request: QuestionRequest; readonly onStop: () => void }): ReactElement {
	const { t } = useTranslation();
	const [state, setState] = useState<QuestionState>(() => initialQuestionState(request));
	const [showContext, setShowContext] = useState(false);
	const listRef = useRef<HTMLDivElement>(null);
	const headingId = useId();
	const total = request.questions.length;
	const step = state.step;
	const question: Question | undefined = request.questions[step];
	const draft = draftAt(state, step);
	const batch = total > 1;

	useEffect(() => setShowContext(false), [step]);
	// Keyboard users start inside the list: number keys and the arrows work without a click first.
	useEffect(() => {
		if ((request.questions[step]?.options.length ?? 0) > 0) listRef.current?.focus();
	}, [request, step]);

	const answer = (next: QuestionState): void => {
		answerRequest(request.id, buildAnswer(request, next));
	};

	// Picking marks the option; 보내기 sends it, so a slip of the mouse can still be changed.
	const pick = (title: string): void => {
		if (question === undefined) return;
		setState(selectOption(state, question, step, title));
	};

	const onFreeformKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
		if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
		event.preventDefault();
		const next = setFreeform(state, step, event.currentTarget.value);
		setState(next);
		// A single question submits on Enter, but an empty (or blank) answer is not an answer.
		if (total === 1 && question !== undefined && draftAnswer(question, draftAt(next, step)) !== null) answer(next);
	};

	/** Number keys pick, Arrow keys move focus; Space/Enter reach the focused option as a click. */
	const onListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
		const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button[role]") ?? [])];
		if (buttons.length === 0) return;
		if (/^[1-9]$/u.test(event.key)) {
			const index = Number(event.key) - 1;
			const option = question?.options[index];
			if (option === undefined) return;
			event.preventDefault();
			buttons[index]?.focus();
			pick(option.title);
			return;
		}
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
		event.preventDefault();
		const next = current < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1) : (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
		buttons[next]?.focus();
	};

	const context = question?.context?.trim() ?? "";
	const freeformOpen = draft.freeformOpen || (question?.options.length ?? 0) === 0;
	const askingFreeform = question !== undefined && (question.allowFreeform || question.options.length === 0);
	const last = step >= total - 1;

	const contextBlock =
		context === "" ? null : (
			<div className="text-[11px] leading-[16px] text-ink-muted">
				<p className={`m-0 whitespace-pre-wrap ${showContext ? "" : "line-clamp-3"}`}>{context}</p>
				{contextIsLong(context) ? (
					<button
						type="button"
						className="mt-2 cursor-pointer border-0 bg-transparent p-0 text-[11px] font-medium text-accent-text"
						onClick={() => setShowContext((open) => !open)}
					>
						{showContext ? t("interaction.showLess") : t("interaction.showMore")}
					</button>
				) : null}
			</div>
		);

	const pager = batch ? (
		<div className="flex flex-none items-center gap-4 text-ink-muted">
			<button
				type="button"
				aria-label={t("interaction.prevQuestion")}
				title={t("interaction.prevQuestion")}
				disabled={step === 0}
				className="grid size-16 place-items-center rounded-4 border-0 bg-transparent p-0 text-ink-muted cursor-pointer enabled:hover:text-ink disabled:cursor-default disabled:opacity-40"
				onClick={() => setState(setStep(state, step - 1, total))}
			>
				<ChevronLeft size={13} strokeWidth={1.6} />
			</button>
			<span className="text-[11px] font-medium leading-[14px] tabular-nums">{t("interaction.step", { current: step + 1, total })}</span>
			<button
				type="button"
				aria-label={t("interaction.nextQuestion")}
				title={t("interaction.nextQuestion")}
				disabled={last}
				className="grid size-16 place-items-center rounded-4 border-0 bg-transparent p-0 text-ink-muted cursor-pointer enabled:hover:text-ink disabled:cursor-default disabled:opacity-40"
				onClick={() => setState(setStep(state, step + 1, total))}
			>
				<ChevronRight size={13} strokeWidth={1.6} />
			</button>
		</div>
	) : null;

	return (
		<div className={DOCK_CARD} role="dialog" aria-labelledby={headingId}>
			<CardHead
				icon={<Info size={16} strokeWidth={1.6} className="text-accent" aria-hidden="true" />}
				titleId={headingId}
				// One question is the card's title; a batch is titled by its heading and steps through its questions below.
				title={batch ? (request.heading ?? t("interaction.questionAria")) : (question?.question ?? request.heading ?? t("interaction.questionAria"))}
				sub={batch ? undefined : contextBlock}
				trailing={pager}
			/>

			{batch ? (
				<div className="flex gap-4" aria-hidden="true">
					{request.questions.map((_, index) => (
						<span key={index} className={`h-3 min-w-0 flex-1 rounded-2 ${index <= step ? "bg-accent" : "bg-border"}`} />
					))}
				</div>
			) : null}

			{batch && question !== undefined ? (
				<div className="flex flex-col gap-4">
					<p className="m-0 text-meta leading-[16px] text-ink">{question.question}</p>
					{contextBlock}
				</div>
			) : null}

			{question === undefined || question.options.length === 0 ? null : (
				<div
					ref={listRef}
					role={question.allowMultiple ? "group" : "radiogroup"}
					aria-label={question.question}
					className="flex flex-col gap-8 outline-none"
					tabIndex={-1}
					onKeyDown={onListKeyDown}
				>
					{question.options.map((option) => {
						const checked = draft.selections.includes(option.title);
						return (
							<button
								key={option.title}
								type="button"
								role={question.allowMultiple ? "checkbox" : "radio"}
								aria-checked={checked}
								className={`${OPTION_BUTTON} ${checked ? "border-accent bg-subtle-alt" : "border-border bg-window hover:bg-hover"}`}
								onClick={() => pick(option.title)}
							>
								<span
									className={`grid size-16 flex-none place-items-center border ${question.allowMultiple ? "rounded-4" : "rounded-full"} ${checked ? "border-accent bg-accent text-on-accent" : "border-border-strong bg-window"}`}
								>
									{checked ? question.allowMultiple ? <CheckIcon size={10} /> : <span className="size-6 rounded-full bg-on-accent" /> : null}
								</span>
								<span className="flex min-w-0 flex-1 flex-col gap-3 leading-[16px]">
									<span className="text-meta font-medium text-ink">{option.title}</span>
									{option.description === undefined ? null : <span className="text-[11px] text-ink-muted">{option.description}</span>}
								</span>
							</button>
						);
					})}
				</div>
			)}

			{askingFreeform ? (
				freeformOpen ? (
					<textarea
						autoFocus
						value={draft.freeform}
						onChange={(event) => setState(setFreeform(state, step, event.target.value))}
						onKeyDown={onFreeformKeyDown}
						rows={2}
						placeholder={t("interaction.answerPlaceholder")}
						aria-label={t("interaction.writeOwn")}
						className={`${FIELD} resize-none`}
					/>
				) : (
					<button
						type="button"
						className="flex w-full items-center rounded-6 border border-dashed border-border bg-window px-12 py-8 text-left text-meta leading-[16px] text-ink-muted cursor-pointer hover:bg-hover"
						onClick={() => setState(setFreeformOpen(state, step, true))}
					>
						{t("interaction.writeOwn")}
					</button>
				)
			) : null}

			<div className="flex flex-wrap items-center gap-8">
				<div className="flex items-center gap-16">
					<button type="button" className={LINK_BUTTON} onClick={() => answerRequest(request.id, cancelAnswer())}>
						{t("interaction.skip")}
					</button>
					<button type="button" className={LINK_BUTTON} onClick={onStop}>
						{t("interaction.stop")}
					</button>
				</div>
				<span className="flex-1" />
				{batch && !last ? (
					<button type="button" className={PRIMARY_BUTTON} onClick={() => setState(setStep(state, step + 1, total))}>
						{t("interaction.next")}
					</button>
				) : (
					<button
						type="button"
						className={PRIMARY_BUTTON}
						disabled={batch ? !canSubmit(request, state) : question === undefined || draftAnswer(question, draft) === null}
						onClick={() => answer(state)}
					>
						{t("interaction.submit")}
					</button>
				)}
			</div>
		</div>
	);
}

/**
 * A message the agent wants to send out of this machine. It cannot be taken back, so the whole draft is shown (never a
 * cut of it) and the person decides: the focus starts on "don't send", so a stray Enter sends nothing, and only the
 * send button sends. Escape refuses.
 */
function SendCard({ request, onStop }: { readonly request: SendRequest; readonly onStop: () => void }): ReactElement {
	const { t } = useTranslation();
	const headlineId = useId();
	const [telling, setTelling] = useState(false);
	const [note, setNote] = useState("");
	const hasTo = request.to !== undefined && request.to.length > 0;
	const hasSubject = request.subject !== undefined && request.subject !== "";

	return (
		<div className={DOCK_CARD} role="alertdialog" aria-labelledby={headlineId}>
			<CardHead
				icon={<Send size={16} strokeWidth={1.6} className="text-warn-text" aria-hidden="true" />}
				titleId={headlineId}
				title={t("interaction.send.headline")}
				sub={<p className="m-0 text-[11px] leading-[16px] text-ink-muted">{t("interaction.send.irreversible")}</p>}
			/>

			<div className="overflow-hidden rounded-8 bg-code" data-send-draft>
				<dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-12 gap-y-4 border-b border-divider px-12 py-12 select-text">
					<dt className="text-[11px] leading-[20px] text-ink-muted">{t("interaction.send.channel")}</dt>
					<dd className="m-0 text-[11px] leading-[20px] text-ink-muted">
						{request.channel}
						{request.destination === undefined ? null : <span> · {request.destination}</span>}
					</dd>
					{hasTo ? (
						<>
							<dt className="text-[12px] leading-[20px] text-ink-muted">{t("interaction.send.to")}</dt>
							<dd className="m-0 text-[13px] leading-[20px] text-ink">{request.to?.join(", ")}</dd>
						</>
					) : null}
					{hasSubject ? (
						<>
							<dt className="text-[12px] leading-[20px] text-ink-muted">{t("interaction.send.subject")}</dt>
							<dd className="m-0 text-[13px] font-medium leading-[20px] text-ink">{request.subject}</dd>
						</>
					) : null}
				</dl>
				<pre
					className="m-0 max-h-[260px] select-text overflow-auto whitespace-pre-wrap break-words px-12 py-12 font-sans text-[13px] leading-[20px] text-ink"
					data-send-body
				>
					{request.text}
				</pre>
			</div>

			{telling ? (
				<div className="flex flex-col gap-8">
					<textarea
						autoFocus
						rows={2}
						className={`${FIELD} resize-none`}
						placeholder={t("interaction.send.notePlaceholder")}
						value={note}
						onChange={(event) => setNote(event.target.value)}
					/>
					<div className="flex items-center gap-8">
						<button
							type="button"
							className={`${PRIMARY_BUTTON} min-w-0 flex-1`}
							disabled={note.trim() === ""}
							onClick={() => answerRequest(request.id, sendAnswer("deny-with-note", note))}
						>
							{t("interaction.send.sendNote")}
						</button>
						<button type="button" className={`${LINK_BUTTON} justify-center px-6`} onClick={() => setTelling(false)}>
							{t("interaction.send.back")}
						</button>
					</div>
				</div>
			) : (
				<div className="flex flex-wrap items-center justify-between gap-x-16 gap-y-8" data-send-actions>
					<div className="flex items-center gap-16">
						<button type="button" className={`${LINK_BUTTON} ${FOCUS_RING}`} onClick={() => setTelling(true)}>
							{t("interaction.send.tellInstead")}
						</button>
						<button type="button" className={`${LINK_BUTTON} ${FOCUS_RING}`} onClick={onStop}>
							{t("interaction.stop")}
						</button>
					</div>
					<div className="ml-auto flex items-center gap-8">
						<button type="button" autoFocus className={`${DECISION_SECONDARY} ${FOCUS_RING}`} onClick={() => answerRequest(request.id, sendAnswer("deny"))}>
							{t("interaction.send.dontSend")}
						</button>
						<button type="button" className={`${DECISION_PRIMARY} ${FOCUS_RING}`} onClick={() => answerRequest(request.id, sendAnswer("send"))}>
							{t("interaction.send.send")}
						</button>
					</div>
				</div>
			)}
		</div>
	);
}


/**
 * The file-change approval (Figma 625:6871): a shield, the question and under it what the gate flagged and why; the
 * call in a grey box headed 실행할 명령 with a copy button; then 한 번만 허용 across the card, and 이 세션에서 항상 허용 with
 * 건너뛰기 (deny) under it. Escape denies too.
 */
function ApprovalCard({ request }: { readonly request: ApprovalRequest }): ReactElement {
	const { t } = useTranslation();
	const headlineId = useId();
	const reasonVisible = useMemo(() => approvalReasonVisible(request), [request]);
	const noteKey = approvalNoteKey(request);
	// The line under the headline: what the gate flagged, then why (the judgement's reason, or the app's own note).
	const categories = request.categories.map((category) => t(categoryKey(category))).join(" · ");
	const why = reasonVisible ? request.reason : noteKey === null ? "" : t(noteKey);
	const detail = [categories, why].filter((part) => part !== "").join(" — ");

	return (
		<div className={DOCK_CARD} role="alertdialog" aria-labelledby={headlineId}>
			<CardHead
				icon={<ShieldCheck size={16} strokeWidth={1.6} className="text-warn-text" aria-hidden="true" />}
				titleId={headlineId}
				title={t(approvalHeadlineKey(request))}
				sub={detail === "" ? undefined : <p className="m-0 text-[11px] leading-[16px] text-ink-muted">{detail}</p>}
			/>

			<div className="flex flex-col gap-6 rounded-6 bg-code px-12 py-10">
				<div className="flex items-center gap-8">
					<span className="min-w-0 flex-1 text-[11px] font-medium leading-[14px] text-ink-muted">{t("interaction.approval.command")}</span>
					<button
						type="button"
						data-action="copy-approval-call"
						aria-label={t("interaction.approval.copy")}
						title={t("interaction.approval.copy")}
						className="grid size-16 flex-none place-items-center rounded-4 border-0 bg-transparent p-0 text-ink-muted cursor-pointer hover:text-ink"
						onClick={() => void navigator.clipboard?.writeText(request.call)}
					>
						<Copy size={13} strokeWidth={1.4} />
					</button>
				</div>
				<pre className="m-0 max-h-[180px] select-text overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-ink">{request.call}</pre>
			</div>

			<div className="flex flex-col gap-8">
				<button type="button" className={`${PRIMARY_BUTTON} w-full`} onClick={() => answerRequest(request.id, allowOnceAnswer())}>
					{t("interaction.allowOnce")}
				</button>
				<div className="flex items-center gap-8">
					<button type="button" className={`${SECONDARY_BUTTON} min-w-0 flex-1`} onClick={() => answerRequest(request.id, allowSessionAnswer())}>
						{t(sessionAllowKey(request))}
					</button>
					<button type="button" autoFocus className={`${LINK_BUTTON} justify-center px-6`} onClick={() => answerRequest(request.id, denyAnswer())}>
						{t("interaction.skip")}
					</button>
				</div>
			</div>
		</div>
	);
}

/**
 * An automation the agent is about to save (Figma 672:3678, 672:3740): the lead line, then the rule filled in. 추가하기
 * saves it as the card shows it; 취소 (or Escape) saves nothing.
 */
function AutomationRequestCard({ request }: { readonly request: AutomationRequest }): ReactElement {
	const { t } = useTranslation();
	return (
		<div className="flex flex-col gap-8" data-interaction="automation">
			<p className="m-0 text-meta leading-[18px] text-ink-body">{t("automations.nudge.lead")}</p>
			<AutomationDraftCard
				initial={request.rule}
				onCancel={() => answerRequest(request.id, cancelAnswer())}
				onCreate={async (rule) => {
					answerRequest(request.id, { kind: "automation", rule });
					return true;
				}}
			/>
		</div>
	);
}

/**
 * A verified right-click automation the agent is about to save: the exact same unified card as a folder automation,
 * prefilled in right-click mode so the person reviews the trigger and task and clicks 추가하기/저장 or 취소.
 */
function MagicActionRequestCard({ request }: { readonly request: MagicActionRequest }): ReactElement {
	const { t } = useTranslation();
	return (
		<div className="flex flex-col gap-8" data-interaction="magic-action">
			<p className="m-0 text-meta leading-[18px] text-ink-body">{t("automations.nudge.lead")}</p>
			<AutomationDraftCard
				initial={null}
				initialMagicAction={request.action}
				rightClickOnly
				submitLabel={request.isUpdate ? t("settingsCore.contextMenu.editor.save") : t("automations.recs.add")}
				onCancel={() => answerRequest(request.id, cancelAnswer())}
				onCreate={async () => false}
				onCreateMagicAction={async (action) => {
					answerRequest(request.id, { kind: "magic-action", action });
					return true;
				}}
			/>
		</div>
	);
}
