import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Highlighter, Loader2, PenLine, RotateCcw, Trash2, X } from "lucide-react";
import { MAX_INSTRUCTION } from "../../../preview/shared/annotation";
import type { LocaleKey } from "../../../shared/i18n/core";
import dazziMarkMono from "../assets/dazzi-mark-mono.png";
import dazziMarkMonoDark from "../assets/dazzi-mark-mono-dark.png";
import { cn } from "../lib/cn";
import { useDocumentEditorSidebar } from "./DocumentEditorSidebarContext";
import { ArrowUpIcon } from "./icons";
import { iconButtonClass } from "./primitives/icon-button";

/** The head's icon buttons, as the AI chat's head (`InspectorChatHead`). */
const HEAD_BUTTON = cn(iconButtonClass({ size: "size-icon-sm", tone: "text-ink-body" }), "size-28 rounded-6 disabled:cursor-default");

/** The composer's blue round button, as the AI chat's composer. */
const SEND_BUTTON =
	"flex size-24 flex-none items-center justify-center rounded-full border-0 bg-accent p-0 text-on-accent cursor-pointer transition-colors duration-(--dur-color) ease-out enabled:hover:bg-accent-hover disabled:cursor-default disabled:opacity-35";

/** Requests the chat suggests for the whole document, and for a selection in it. Sent as they read, at a click. */
const DOCUMENT_SUGGESTIONS: readonly LocaleKey[] = [
	"documentEditor.ai.suggestions.spelling",
	"documentEditor.ai.suggestions.concise",
	"documentEditor.ai.suggestions.summary",
	"documentEditor.ai.suggestions.natural",
];
const SELECTION_SUGGESTIONS: readonly LocaleKey[] = [
	"documentEditor.ai.suggestions.selectionShorter",
	"documentEditor.ai.suggestions.selectionTable",
	"documentEditor.ai.suggestions.selectionPolite",
];

/** What the next instruction is about (marks or a selection): a small outlined card above the words, as the chat's attachments. */
const CONTEXT_CARD = "inline-flex items-center gap-5 rounded-8 border border-divider bg-window px-8 py-4 text-badge leading-[14px] text-ink-body";

/**
 * Right-sidebar AI Editing Chat for the active Document Editor tab.
 * Receives live marks (pen/box/underline) and text selections drawn on the
 * document editor stage, runs the `document-edit` agent, streams progress and
 * replies, and lets the user undo any AI edit turn in place.
 *
 * It wears the AI chat sidebar's tone (`InspectorChat`): the grey head with one line of title, the dark question
 * bubble, the answer as plain text, and the white composer card with the small blue send button. Its empty state is the
 * settings assistant's welcome (`AppCustomizerPanel`): the faded mark, a title, a line and suggestion cards that send at
 * once. The toolbar's AI 편집 brings the suggestions up again: in the empty chat they rise anew, in a conversation they
 * come up above the composer until one is sent or they are closed.
 */
export function DocumentEditorAiSidebar({ filePath }: { readonly filePath: string }): ReactElement {
	const { t } = useTranslation();
	const sidebar = useDocumentEditorSidebar();
	const [draft, setDraft] = useState("");
	const endRef = useRef<HTMLDivElement | null>(null);
	const inputRef = useRef<HTMLTextAreaElement | null>(null);
	/** The number of turns when AI 편집 brought the suggestions up over a conversation; null while they are not up. */
	const [followUpAt, setFollowUpAt] = useState<number | null>(null);

	const reg = sidebar?.getTab(filePath) ?? null;
	const turns = sidebar?.turnsFor(filePath) ?? [];
	const running = sidebar?.isRunning(filePath) ?? false;
	const suggestionRequest = sidebar?.suggestionRequest(filePath) ?? 0;
	const turnCount = turns.length;
	const turnCountRef = useRef(turnCount);
	turnCountRef.current = turnCount;

	// Each press of AI 편집: the caret goes to the composer, and over a conversation the suggestions come up.
	useEffect(() => {
		if (suggestionRequest === 0) return;
		inputRef.current?.focus();
		setFollowUpAt(turnCountRef.current > 0 ? turnCountRef.current : null);
	}, [suggestionRequest]);

	// A new request in the chat, from a suggestion or typed, puts the suggestions away.
	useEffect(() => {
		if (followUpAt !== null && turnCount !== followUpAt) setFollowUpAt(null);
	}, [followUpAt, turnCount]);

	useEffect(() => {
		endRef.current?.scrollIntoView({ block: "end" });
	}, [turns.length, running]);

	const fileName = reg?.fileName ?? filePath.split(/[\\/]/).at(-1) ?? filePath;
	const isPdf = reg?.surface === "pdf";

	const handleSend = (): void => {
		const trimmed = draft.trim();
		if (trimmed === "" || running || sidebar === null || isPdf) return;
		setDraft("");
		void sidebar.sendInstruction(filePath, trimmed);
	};

	/** A suggestion goes out at once, as the AI chat sidebar's suggestions do. */
	const sendSuggestion = (text: string): void => {
		if (running || sidebar === null || isPdf) return;
		void sidebar.sendInstruction(filePath, text);
	};
	const selecting = reg !== null && reg.marks.length === 0 && reg.selectedText !== "";
	const suggestions = selecting ? SELECTION_SUGGESTIONS : DOCUMENT_SUGGESTIONS;

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
		if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
			event.preventDefault();
			handleSend();
		}
	};

	return (
		<aside
			className="doc-editor-sidebar flex min-h-0 flex-1 flex-col bg-subtle-alt text-ink"
			data-document-editor-sidebar={filePath}
			aria-label={t("documentEditor.ai.title")}
		>
			{/* Head: the title and the file on one line, as the AI chat's head. */}
			<div className="flex h-35 flex-none items-center gap-4 py-6 pl-12 pr-8">
				<div className="flex min-w-0 flex-1 items-baseline gap-6 pr-26" title={filePath}>
					<span className="flex-none text-sm leading-[1.5] text-ink-body">{t("documentEditor.ai.title")}</span>
					<span className="truncate text-meta text-ink-faint">{fileName}</span>
				</div>
				{turns.length > 0 && sidebar !== null ? (
					<button
						type="button"
						disabled={running}
						title={t("quickLook.markup.clear")}
						aria-label={t("quickLook.markup.clear")}
						className={HEAD_BUTTON}
						onClick={() => sidebar.clearTurns(filePath)}
					>
						<Trash2 size={15} strokeWidth={1.8} />
					</button>
				) : null}
			</div>

			{/* Body */}
			{isPdf ? (
				<div className="flex flex-1 flex-col gap-12 overflow-y-auto px-12 py-10 text-sm leading-[1.5] text-ink-body">
					<div className="flex items-start gap-8">
						<PenLine size={14} className="mt-3 flex-none text-ink-muted" />
						<div className="flex flex-col gap-4">
							<div className="font-medium text-ink">{t("documentEditor.pdf.sidebarTitle")}</div>
							<p className="m-0 text-meta leading-[1.5] text-ink-muted">{t("documentEditor.pdf.sidebarDesc")}</p>
						</div>
					</div>
					<ul className="m-0 flex list-disc flex-col gap-6 pl-18 text-meta text-ink-muted">
						<li>{t("documentEditor.pdf.tipSignature")}</li>
						<li>{t("documentEditor.pdf.tipCrop")}</li>
						<li>{t("documentEditor.pdf.tipPages")}</li>
					</ul>
				</div>
			) : (
				<>
					{/* Chat transcript */}
					<div className="flex min-h-0 flex-1 flex-col gap-20 overflow-y-auto px-12 py-10">
						{turns.length === 0 ? (
							// Keyed by the AI 편집 presses, so each press lets the welcome rise in again.
							<div key={suggestionRequest} className="customizer-panel__empty flex-1 justify-center" data-document-editor-welcome>
								<div className="customizer-panel__empty-orb doc-editor-rise" style={{ "--rise-i": 0 } as CSSProperties} aria-hidden="true">
									<img src={dazziMarkMono} alt="" className="customizer-panel__empty-logo customizer-panel__empty-logo--light" draggable={false} />
									<img src={dazziMarkMonoDark} alt="" className="customizer-panel__empty-logo customizer-panel__empty-logo--dark" draggable={false} />
								</div>
								<h3 className="customizer-panel__empty-title doc-editor-rise" style={{ "--rise-i": 0 } as CSSProperties}>
									{t(selecting ? "documentEditor.ai.selectionTitle" : "documentEditor.ai.welcomeTitle")}
								</h3>
								<p className="customizer-panel__empty-desc doc-editor-rise" style={{ "--rise-i": 0 } as CSSProperties}>
									{t(selecting ? "documentEditor.ai.selectionDesc" : "documentEditor.ai.welcomeDesc")}
								</p>
								<div className="customizer-panel__suggestions">
									{suggestions.map((key, index) => (
										<button
											key={key}
											type="button"
											className="customizer-suggestion-chip doc-editor-rise"
											style={{ "--rise-i": index + 1 } as CSSProperties}
											data-action="document-editor-suggestion"
											disabled={reg === null}
											onClick={() => sendSuggestion(t(key))}
										>
											<span>{t(key)}</span>
										</button>
									))}
								</div>
							</div>
						) : (
							turns.map((turn) => (
								<div key={turn.id} className="flex flex-col gap-10">
									{/* The instruction: the AI chat's dark question bubble, at the right. */}
									<div className="ml-auto flex max-w-[88%] flex-col items-end gap-4">
										{turn.marksCount > 0 ? (
											<span className={CONTEXT_CARD}>
												<Highlighter size={11} className="text-ink-muted" />
												{t("documentEditor.ai.marksBadge", { count: turn.marksCount })}
											</span>
										) : turn.selectionChars > 0 ? (
											<span className={CONTEXT_CARD}>{t("documentEditor.ai.selectionBadge", { chars: turn.selectionChars })}</span>
										) : null}
										<div className="rounded-[16px] bg-ink-body px-12 py-8 text-sm leading-[1.5] text-window whitespace-pre-wrap break-words">{turn.instruction}</div>
									</div>

									{/* The reply: plain text, as the AI chat's answer. */}
									<div
										className="flex flex-col gap-6 text-sm leading-[1.5] text-ink-body"
										data-edit-state={turn.status === "done" ? (turn.changed ? "changed" : "unchanged") : turn.status}
										role="status"
									>
										{turn.status === "running" ? (
											<>
												<div className="flex items-center gap-6 text-meta text-ink-muted">
													<Loader2 size={12} className="flex-none animate-spin" />
													<span>{turn.progress !== "" ? turn.progress : t("documentEditor.ai.working")}</span>
												</div>
												{turn.draft !== "" ? <div className="max-h-140 overflow-auto whitespace-pre-wrap">{turn.draft}</div> : null}
											</>
										) : turn.status === "done" ? (
											<>
												{turn.reply !== "" ? <div className="whitespace-pre-wrap break-words">{turn.reply}</div> : null}
												<div className="flex items-center gap-8 text-meta text-ink-muted">
													<span>{turn.changed ? t("documentEditor.ai.changed") : t("documentEditor.ai.unchanged")}</span>
													{turn.changed && sidebar !== null ? (
														<button
															type="button"
															className="inline-flex h-24 items-center gap-4 rounded-8 border border-divider bg-transparent px-8 text-meta text-ink-body cursor-pointer hover:bg-hover [&_svg]:text-ink-faint"
															onClick={() => void sidebar.undoTurn(filePath, turn.id)}
														>
															<RotateCcw size={11} />
															{t("documentEditor.ai.undo")}
														</button>
													) : null}
												</div>
											</>
										) : turn.status === "error" ? (
											<div className="text-meta text-error" role="alert">
												{t("documentEditor.ai.failed", { message: turn.error ?? "" })}
											</div>
										) : turn.status === "cancelled" ? (
											<div className="text-meta text-ink-muted">{t("documentEditor.ai.cancelled")}</div>
										) : (
											<div className="text-meta text-ink-muted">{t("documentEditor.ai.undone")}</div>
										)}
									</div>
								</div>
							))
						)}
						<div ref={endRef} />
					</div>

					{/* AI 편집 over a conversation: the suggestions come up above the composer. */}
					{followUpAt !== null && turns.length > 0 ? (
						<div key={suggestionRequest} className="flex flex-none flex-col gap-8 border-t border-divider px-12 pt-12" data-document-editor-followup>
							<div className="flex items-center justify-between gap-8 text-badge font-medium text-ink-muted">
								<span>{t(selecting ? "documentEditor.ai.followUpSelectionTitle" : "documentEditor.ai.followUpTitle")}</span>
								<button type="button" className="border-0 bg-transparent p-0 text-badge text-ink-muted cursor-pointer hover:text-ink" onClick={() => setFollowUpAt(null)}>
									{t("common.close")}
								</button>
							</div>
							<div className="customizer-panel__suggestions max-w-none">
								{suggestions.map((key, index) => (
									<button
										key={key}
										type="button"
										className="customizer-suggestion-chip doc-editor-rise"
										style={{ "--rise-i": index } as CSSProperties}
										data-action="document-editor-suggestion"
										disabled={running}
										onClick={() => sendSuggestion(t(key))}
									>
										<span>{t(key)}</span>
									</button>
								))}
							</div>
						</div>
					) : null}

					{/* Composer: the AI chat's white card, with what the instruction is about above the words. */}
					<div className="flex-none px-12 pt-12 pb-12">
						<div className="flex flex-col gap-10 rounded-12 border border-divider bg-window py-8 pl-11 pr-12 shadow-[0_2px_5px_rgba(20,20,41,0.07)]">
							{reg !== null && (reg.marks.length > 0 || reg.selectedText !== "") ? (
								<div className="flex flex-wrap items-center gap-6 pt-2">
									{reg.marks.length > 0 ? (
										<span className={CONTEXT_CARD}>
											<Highlighter size={11} className="text-ink-muted" />
											{t("documentEditor.ai.marksBadge", { count: reg.marks.length })}
											<button
												type="button"
												aria-label={t("quickLook.markup.clear")}
												className="flex size-14 items-center justify-center rounded-full border-0 bg-transparent p-0 text-ink-faint hover:bg-hover hover:text-ink"
												onClick={() => reg.clearMarks()}
											>
												<X size={10} />
											</button>
										</span>
									) : null}
									{reg.marks.length === 0 && reg.selectedText !== "" ? (
										<span className={CONTEXT_CARD}>{t("documentEditor.ai.selectionBadge", { chars: reg.selectedText.length })}</span>
									) : null}
								</div>
							) : null}

							<div className="flex flex-col gap-6">
								<textarea
									ref={inputRef}
									rows={2}
									value={draft}
									maxLength={MAX_INSTRUCTION}
									disabled={running || reg === null}
									aria-label={t("documentEditor.ai.title")}
									placeholder={reg?.surface === "package" ? t("documentEditor.package.hint") : t("documentEditor.ai.placeholder")}
									className="w-full resize-none border-0 bg-transparent py-4 text-meta leading-[16px] text-ink outline-none placeholder:text-ink-faint"
									onChange={(event) => setDraft(event.target.value)}
									onKeyDown={onKeyDown}
								/>
								<div className="flex items-center gap-8">
									{reg !== null ? (
										<button
											type="button"
											aria-pressed={reg.markupActive}
											className={cn(
												"inline-flex h-24 items-center gap-4 rounded-6 border-0 px-6 text-meta transition-colors",
												reg.markupActive ? "bg-selected-nav text-ink" : "bg-transparent text-ink-muted hover:bg-hover hover:text-ink",
											)}
											onClick={() => reg.setMarkupActive(!reg.markupActive)}
										>
											<Highlighter size={12} />
											{t("documentEditor.toolbar.markupToggle")}
										</button>
									) : null}
									<span className="flex-1" />
									{running ? (
										<button
											type="button"
											aria-label={t("common.cancel")}
											title={t("common.cancel")}
											className="flex size-24 flex-none items-center justify-center rounded-full border-0 bg-selected-nav p-0 text-ink cursor-pointer"
											onClick={() => void sidebar?.cancelRun(filePath)}
										>
											<span className="size-8 rounded-2 bg-current" aria-hidden="true" />
										</button>
									) : (
										<button
											type="button"
											aria-label={t("documentEditor.ai.send")}
											title={t("documentEditor.ai.send")}
											disabled={draft.trim() === "" || reg === null}
											className={SEND_BUTTON}
											onClick={handleSend}
										>
											<ArrowUpIcon size={12} />
										</button>
									)}
								</div>
							</div>
						</div>
					</div>
				</>
			)}
		</aside>
	);
}
