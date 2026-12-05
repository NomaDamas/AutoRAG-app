import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Check, Highlighter, RotateCcw, X } from "lucide-react";
import { MAX_INSTRUCTION } from "../../../preview/shared/annotation";
import type { LocaleKey } from "../../../shared/i18n/core";
import { cn } from "../lib/cn";
import { useDocumentEditorSidebar } from "./DocumentEditorSidebarContext";
import { ImageGenerationCard } from "./ImageGenerationCard";
import {
	SidebarChatComposer,
	SidebarChatEmpty,
	SidebarChatProgress,
	SidebarChatShell,
	SidebarReplyBody,
} from "./SidebarChat";

/** Dock chip styling matching Finder's InspectorChatDock pills. */
const EDITOR_DOCK_CHIP =
	"inline-flex max-w-full items-center gap-6 rounded-full border border-divider bg-window py-6 pl-9 pr-10 text-meta leading-[16px] text-ink shadow-[0_2px_5px_rgba(20,20,41,0.07)] cursor-pointer transition-colors hover:bg-hover";

/** Requests the chat suggests for the whole document, and for a selection in it. Sent as they read, at a click. */
const DOCUMENT_SUGGESTIONS: readonly LocaleKey[] = [
	"documentEditor.ai.suggestions.spelling",
	"documentEditor.ai.suggestions.concise",
	"documentEditor.ai.suggestions.summary",
	"documentEditor.ai.suggestions.natural",
];
/** A PDF's suggestions: things the agent does on the page itself. */
const PDF_SUGGESTIONS: readonly LocaleKey[] = [
	"documentEditor.pdf.suggestions.highlight",
	"documentEditor.pdf.suggestions.signHere",
	"documentEditor.pdf.suggestions.upright",
	"documentEditor.pdf.suggestions.summaryNote",
];
const IMAGE_SUGGESTIONS: readonly LocaleKey[] = [
	"documentEditor.image.suggestions.enhance",
	"documentEditor.image.suggestions.squareCrop",
	"documentEditor.image.suggestions.rotateRight",
	"documentEditor.image.suggestions.mosaic",
];
const SELECTION_SUGGESTIONS: readonly LocaleKey[] = [
	"documentEditor.ai.suggestions.selectionShorter",
	"documentEditor.ai.suggestions.selectionTable",
	"documentEditor.ai.suggestions.selectionPolite",
];

/**
 * Right-sidebar AI Editing Chat for the active Document Editor tab.
 * Reuses the exact same right-sidebar chat shell, empty state, user bubbles,
 * borderless prose replies, SeedLoader shimmer progress, and floating composer
 * used in Settings and Finder Inspector chats.
 */
export function DocumentEditorAiSidebar({ filePath }: { readonly filePath: string }): ReactElement {
	const { t } = useTranslation();
	const sidebar = useDocumentEditorSidebar();
	const [draft, setDraft] = useState("");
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
		if (turnCountRef.current > 0) setFollowUpAt(turnCountRef.current);
	}, [suggestionRequest]);

	useEffect(() => {
		if (followUpAt !== null && turnCount !== followUpAt) setFollowUpAt(null);
	}, [followUpAt, turnCount]);

	const isPdf = reg?.surface === "pdf";
	const isImage = reg?.surface === "image";
	const selecting = reg !== null && reg.marks.length === 0 && reg.selectedText !== "";
	const suggestions = isPdf ? PDF_SUGGESTIONS : isImage ? IMAGE_SUGGESTIONS : selecting ? SELECTION_SUGGESTIONS : DOCUMENT_SUGGESTIONS;

	const handleSend = (): void => {
		const trimmed = draft.trim();
		if (trimmed === "" || running || sidebar === null) return;
		setDraft("");
		void sidebar.sendInstruction(filePath, trimmed);
	};

	/** A suggestion goes out at once, as the AI chat sidebar's suggestions do. */
	const sendSuggestion = (text: string): void => {
		if (running || sidebar === null) return;
		void sidebar.sendInstruction(filePath, text);
	};

	const placeholder = isPdf
		? t("documentEditor.pdf.aiPlaceholder")
		: isImage
			? t("documentEditor.image.aiPlaceholder")
			: reg?.surface === "package"
				? t("documentEditor.package.hint")
				: t("documentEditor.ai.placeholder");

	const latestTurn = turns.at(-1);
	const followKey = `${turns.length}:${latestTurn?.status ?? ""}:${latestTurn?.progress ?? ""}:${latestTurn?.draft.length ?? 0}:${latestTurn?.reply.length ?? 0}`;

	const aboveComposer =
		reg === null ? null : (
			<div className="flex flex-col gap-8">
				{followUpAt !== null && turns.length > 0 ? (
					<div key={suggestionRequest} className="flex flex-none flex-col gap-8 border-t border-divider pt-8" data-document-editor-followup>
						<div className="flex items-center justify-between gap-8 text-badge font-medium text-ink-muted">
							<span>{t(selecting ? "documentEditor.ai.followUpSelectionTitle" : "documentEditor.ai.followUpTitle")}</span>
							<button
								type="button"
								className="border-0 bg-transparent p-0 text-badge text-ink-muted cursor-pointer hover:text-ink"
								onClick={() => setFollowUpAt(null)}
							>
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
				<div className="flex flex-wrap items-center gap-6">
					<button
						type="button"
						aria-pressed={reg.markupActive}
						className={cn(
							EDITOR_DOCK_CHIP,
							reg.markupActive && "border-accent bg-accent-soft text-accent hover:bg-accent-soft",
						)}
						onClick={() => reg.setMarkupActive(!reg.markupActive)}
					>
						<Highlighter size={13} className={reg.markupActive ? "text-accent" : "text-ink-muted"} />
						<span>{t("documentEditor.toolbar.markupToggle")}</span>
					</button>
					{reg.marks.length > 0 ? (
						<span className="inline-flex items-center gap-5 rounded-full bg-accent-soft px-8 py-4 text-badge font-medium text-accent">
							<Highlighter size={11} />
							{t("documentEditor.ai.marksBadge", { count: reg.marks.length })}
							<button
								type="button"
								aria-label={t("quickLook.markup.clear")}
								className="flex size-14 items-center justify-center rounded-full border-0 bg-transparent p-0 text-accent hover:bg-accent/15"
								onClick={() => reg.clearMarks()}
							>
								<X size={10} />
							</button>
						</span>
					) : null}
					{reg.marks.length === 0 && reg.selectedText !== "" ? (
						<span className="inline-flex items-center gap-4 rounded-full bg-accent-soft px-8 py-4 text-badge font-medium text-accent">
							{t("documentEditor.ai.selectionBadge", { chars: reg.selectedText.length })}
						</span>
					) : null}
				</div>
			</div>
		);

	return (
		<SidebarChatShell
			className="doc-editor-sidebar"
			data-document-editor-sidebar={filePath}
			aria-label={t("documentEditor.ai.title")}
			running={running}
			followKey={followKey}
			footer={
				<SidebarChatComposer
					value={draft}
					onChange={setDraft}
					onSend={handleSend}
					onStop={() => void sidebar?.cancelRun(filePath)}
					onReset={sidebar !== null ? () => sidebar.clearTurns(filePath) : undefined}
					showReset={turns.length > 0 && sidebar !== null}
					running={running}
					disabled={reg === null}
					placeholder={placeholder}
					inputAriaLabel={t("documentEditor.ai.title")}
					sendLabel={t("documentEditor.ai.send")}
					stopLabel={t("common.cancel")}
					resetLabel={t("quickLook.markup.clear")}
					maxLength={MAX_INSTRUCTION}
					textareaRef={inputRef}
					above={aboveComposer}
				/>
			}
		>
			{turns.length === 0 ? (
				<div className="flex flex-1 flex-col" data-document-editor-welcome>
				<SidebarChatEmpty
					key={suggestionRequest}
					rise={suggestionRequest > 0}
					title={
						isPdf
							? t("documentEditor.pdf.aiEmptyTitle")
							: isImage
								? t("documentEditor.image.aiEmptyTitle")
								: t(selecting ? "documentEditor.ai.selectionTitle" : "documentEditor.ai.welcomeTitle")
					}
					description={
						isPdf
							? t("documentEditor.pdf.aiEmptyDesc")
							: isImage
								? t("documentEditor.image.aiEmptyDesc")
								: t(selecting ? "documentEditor.ai.selectionDesc" : "documentEditor.ai.welcomeDesc")
					}
				>
					{(
						<div className="customizer-panel__suggestions">
							{suggestions.map((key, index) => (
								<button
									key={key}
									type="button"
									className={cn("customizer-suggestion-chip", suggestionRequest > 0 && "doc-editor-rise")}
									style={suggestionRequest > 0 ? ({ "--rise-i": index + 1 } as CSSProperties) : undefined}
									data-action="document-editor-suggestion"
									disabled={running}
									onClick={() => sendSuggestion(t(key))}
								>
									<span>{t(key)}</span>
								</button>
							))}
						</div>
					)}
				</SidebarChatEmpty>
				</div>
			) : (
				<div className="customizer-panel__turns">
					{turns.map((turn) => (
						<div key={turn.id} className="customizer-turn">
							{/* User bubble — identical dark 16px pill to Finder & Settings right sidebar */}
							<div className="customizer-turn__user-row">
								<div className="flex max-w-[82%] flex-col items-end gap-4">
									{turn.marksCount > 0 ? (
										<span className="inline-flex items-center gap-4 rounded-full bg-accent-soft px-7 py-2 text-badge font-medium text-accent">
											<Highlighter size={10} />
											{t("documentEditor.ai.marksBadge", { count: turn.marksCount })}
										</span>
									) : turn.selectionChars > 0 ? (
										<span className="inline-flex items-center gap-4 rounded-full bg-accent-soft px-7 py-2 text-badge font-medium text-accent">
											{t("documentEditor.ai.selectionBadge", { chars: turn.selectionChars })}
										</span>
									) : null}
									<div className="customizer-turn__user-bubble max-w-full">{turn.instruction}</div>
								</div>
							</div>

							{/* Assistant reply — borderless prose + change pill + SeedLoader progress */}
							<div
								className="customizer-turn__assistant-row"
								data-edit-state={turn.status === "done" ? (turn.changed ? "changed" : "unchanged") : turn.status}
								role="status"
							>
								{turn.imageGenerations?.map((gen) => (
									<ImageGenerationCard
										key={gen.generationId}
										generation={gen}
										onOpenPath={(path) => void window.autorag?.fs?.open?.(path)}
										onRevealPath={(path) => void window.autorag?.fs?.reveal?.(path)}
									/>
								))}
								{turn.status === "running" ? (
									<>
										{turn.draft !== "" ? <SidebarReplyBody text={turn.draft} /> : null}
										<SidebarChatProgress text={turn.progress !== "" ? turn.progress : t("documentEditor.ai.working")} />
									</>
								) : turn.status === "done" ? (
									<>
										{turn.changed ? (
											<div className="flex w-full flex-wrap items-center justify-between gap-8">
												<span className="customizer-change-pill">
													<Check size={14} strokeWidth={1.8} aria-hidden="true" />
													<span>{t("documentEditor.ai.changed")}</span>
												</span>
												{sidebar !== null ? (
													<button
														type="button"
														className="inline-flex h-22 items-center gap-4 rounded-6 border border-divider bg-window px-8 text-badge font-medium text-ink-body transition-colors hover:bg-hover hover:text-ink"
														onClick={() => void sidebar.undoTurn(filePath, turn.id)}
													>
														<RotateCcw size={11} />
														{t("documentEditor.ai.undo")}
													</button>
												) : null}
											</div>
										) : turn.reply === "" ? (
											<p className="m-0 text-meta text-ink-muted">{t("documentEditor.ai.unchanged")}</p>
										) : null}
										{turn.reply !== "" ? <SidebarReplyBody text={turn.reply} /> : null}
									</>
								) : turn.status === "error" ? (
									<div className="customizer-turn__error w-full" role="alert">
										<p className="customizer-turn__error-text break-words [overflow-wrap:anywhere]">
											{t("documentEditor.ai.failed", { message: turn.error ?? "" })}
										</p>
									</div>
								) : turn.status === "cancelled" ? (
									<p className="m-0 text-meta text-ink-muted">{t("documentEditor.ai.cancelled")}</p>
								) : (
									<p className="m-0 text-meta text-ink-muted">{t("documentEditor.ai.undone")}</p>
								)}
							</div>
						</div>
					))}
				</div>
			)}
		</SidebarChatShell>
	);
}
