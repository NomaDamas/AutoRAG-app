/**
 * The permission-mode pill inside the composer (librarian v2.15). It shows the
 * mode now in force — Read-only / Full — and opens a small menu to change it.
 * Nothing runs through it: the panel reads the initial mode with
 * `interaction.getMode()`, changes it with `setMode()`, and keeps every window's
 * pill in sync through `onMode`.
 *
 * Reuses the repo's existing popover pattern — the same `.menu` marker surface,
 * `menuPlacement` math, and `menuitemradio` rows as `ToolbarMenu` — rather than
 * inventing a second one.
 */

import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ShieldCheck } from "lucide-react";
import type { LocaleKey } from "../../../shared/i18n/core";
import { APPROVAL_MODES, DEFAULT_APPROVAL_MODE, type ApprovalMode } from "../../../shared/interaction-contract";
import { cn } from "../lib/cn";
import { menuPlacement } from "../state/context-menu";
import { modeDescriptionKey, modeLabelKey } from "../state/interaction";
import { CheckIcon } from "./icons";
import { PhoneChoiceSheet, phoneFrameOf } from "./primitives/PhoneSheet";

/** Mirrors --w-interaction-menu (w-context-menu is too narrow for the mode descriptions); the placement math needs the number. */
const MENU_WIDTH = 316;
/** A mode row: the label line plus its description. */
const MENU_ROW_HEIGHT = 64;
/** Space between the pill and its menu. */
const MENU_GAP = 4;
/** Smallest distance the menu keeps from the window edge; matches `menuPlacement`. */
const MENU_VIEWPORT_MARGIN = 8;

function triggerTone(mode: ApprovalMode): string {
	return mode === "full" ? "bg-warn-bg text-warn-text hover:bg-warn-bg-strong" : "bg-selected-nav text-ink-body hover:bg-hover-strong";
}

export interface ApprovalModeMenuProps {
	readonly mode: ApprovalMode;
	/** Persists the mode; the panel shows the mode `setMode` resolves to. */
	readonly onChange: (mode: ApprovalMode) => void;
	/** Icon and chevron only (the inspector chat's narrow composer); the label stays the button's name. */
	readonly compact?: boolean;
	/** Phone layout: the pill is the shield alone and the two modes rise as a bottom sheet instead of a menu over the pill. */
	readonly phone?: boolean;
}

/**
 * The mode a pill reads and writes: the stored value via `getMode`, every change
 * another window or the main process makes via `onMode`, and a `setMode` that
 * adopts the mode the main process resolved to rather than the one requested.
 * `readonly` shows until the first read answers.
 */
export function useApprovalMode(): { readonly mode: ApprovalMode; readonly setMode: (mode: ApprovalMode) => void } {
	const [mode, setModeState] = useState<ApprovalMode>(DEFAULT_APPROVAL_MODE);
	useEffect(() => {
		const bridge = window.autorag?.interaction;
		if (bridge === undefined) return;
		let alive = true;
		void bridge.getMode().then((value) => {
			if (alive) setModeState(value);
		});
		const unsubscribe = bridge.onMode((value) => setModeState(value));
		return () => {
			alive = false;
			unsubscribe();
		};
	}, []);
	const setMode = (next: ApprovalMode): void => {
		const bridge = window.autorag?.interaction;
		if (bridge === undefined) {
			setModeState(next);
			return;
		}
		void bridge.setMode(next).then((applied) => setModeState(applied));
	};
	return { mode, setMode };
}

export function ApprovalModeMenu({ mode, onChange, compact = false, phone = false }: ApprovalModeMenuProps): ReactElement {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	// Figma 606:3537: one shield for every mode; the full-access pill is told apart by its amber, not its glyph.
	const CurrentIcon = ShieldCheck;

	useEffect(() => {
		// The phone sheet closes itself (its scrim, Escape, a choice); the listeners below belong to the menu over the pill.
		if (!open || phone) return;
		const node = menuRef.current;
		(node?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? node?.querySelector<HTMLButtonElement>("button"))?.focus();
		const outside = (event: PointerEvent): void => {
			if (event.target instanceof Node && (menuRef.current?.contains(event.target) || triggerRef.current?.contains(event.target))) return;
			setOpen(false);
		};
		const onResize = (): void => setOpen(false);
		window.addEventListener("pointerdown", outside);
		window.addEventListener("resize", onResize);
		return () => {
			window.removeEventListener("pointerdown", outside);
			window.removeEventListener("resize", onResize);
		};
	}, [open, phone]);

	const choose = (option: ApprovalMode): void => {
		setOpen(false);
		triggerRef.current?.focus();
		if (option !== mode) onChange(option);
	};

	if (phone) {
		const frame = open ? phoneFrameOf(triggerRef.current) : null;
		return (
			<>
				<button
					ref={triggerRef}
					type="button"
					className={cn("approval-mode-phone inline-flex size-32 flex-none items-center justify-center rounded-full border-0 p-0 cursor-pointer", triggerTone(mode))}
					aria-haspopup="dialog"
					aria-expanded={open}
					aria-label={`${t("interaction.mode.triggerAria")}: ${t(modeLabelKey(mode))}`}
					title={t(modeLabelKey(mode))}
					data-mode={mode}
					onClick={() => setOpen(true)}
				>
					<CurrentIcon size={17} strokeWidth={1.8} />
				</button>
				{frame === null ? null : (
					<PhoneChoiceSheet
						frame={frame}
						title={t("interaction.mode.menuLabel")}
						closeLabel={t("common.close")}
						value={mode}
						options={APPROVAL_MODES.map((option) => ({ value: option, label: t(`interaction.mode.${option}.option` as LocaleKey), description: t(modeDescriptionKey(option)) }))}
						onChoose={(option) => onChange(option as ApprovalMode)}
						onClose={() => setOpen(false)}
						testId="phone-approval-sheet"
					/>
				)}
			</>
		);
	}

	const rect = triggerRef.current?.getBoundingClientRect();
	const height = APPROVAL_MODES.length * MENU_ROW_HEIGHT + 8;
	const placement = menuPlacement(
		{ x: rect?.left ?? 0, y: rect === undefined ? 0 : rect.bottom + MENU_GAP },
		{ width: MENU_WIDTH, height },
		{ width: window.innerWidth, height: window.innerHeight },
	);
	// The pill sits in the composer's bottom toolbar: the menu opens above it unless the window is too short for that.
	// It hangs from its own bottom edge, so it clears the pill whatever height its rows render at.
	const position: CSSProperties =
		rect !== undefined && rect.top - MENU_GAP - height >= MENU_VIEWPORT_MARGIN
			? { left: placement.left, bottom: window.innerHeight - rect.top + MENU_GAP, maxHeight: rect.top - MENU_GAP - MENU_VIEWPORT_MARGIN }
			: { left: placement.left, top: placement.top, maxHeight: window.innerHeight - 16 };

	return (
		<>
			<button
				ref={triggerRef}
				type="button"
				className={cn(
					"inline-flex h-26 flex-none items-center gap-3 rounded-full border-0 px-8 text-badge font-medium leading-[14px] cursor-pointer transition-colors duration-(--dur-color) ease-out",
					triggerTone(mode),
				)}
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label={t("interaction.mode.triggerAria")}
				title={t("interaction.mode.triggerAria")}
				onClick={() => setOpen((current) => !current)}
				onKeyDown={(event) => {
					if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
					event.preventDefault();
					setOpen(true);
				}}
			>
				<CurrentIcon size={13} />
				{compact ? null : <span>{t(modeLabelKey(mode))}</span>}
				<ChevronDown size={11} />
			</button>

			{open ? (
				<div
					ref={menuRef}
					className="menu fixed z-60 flex w-interaction-menu flex-col overflow-y-auto rounded-10 border border-border bg-window p-4 shadow-menu animate-[rise_var(--dur-menu)_var(--ease-out)]"
					role="menu"
					aria-label={t("interaction.mode.menuLabel")}
					style={position}
					onKeyDown={(event) => {
						event.stopPropagation();
						if (event.key === "Escape") {
							event.preventDefault();
							setOpen(false);
							triggerRef.current?.focus();
							return;
						}
						if (event.key === "Tab") {
							setOpen(false);
							return;
						}
						if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
						event.preventDefault();
						const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
						const index = items.indexOf(document.activeElement as HTMLButtonElement);
						const next =
							event.key === "Home"
								? 0
								: event.key === "End"
									? items.length - 1
									: (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
						items[next]?.focus();
					}}
				>
					{APPROVAL_MODES.map((option) => {
						const selected = option === mode;
						return (
							<button
								key={option}
								type="button"
								role="menuitemradio"
								aria-checked={selected}
								tabIndex={-1}
								className={cn(
									"flex w-full items-start gap-8 rounded-6 border-0 bg-transparent px-10 py-8 text-left transition-[background] duration-(--dur-color) ease-[ease] hover:bg-hover focus:bg-hover focus:outline-none",
									option === "full" ? "text-warn-text" : "text-ink",
								)}
								onClick={() => choose(option)}
							>
								<span className="flex size-16 flex-none items-center justify-center pt-1">
									{selected ? <CheckIcon /> : null}
								</span>
								{/* Figma 606:3625: one shield for every row; the menu says what each mode does to you, the pill keeps its short name. */}
								<span className="min-w-0 flex-1">
									<span className="flex items-center gap-5 text-[13px] font-medium leading-[18px]">
										<ShieldCheck size={13} />
										{t(`interaction.mode.${option}.option` as LocaleKey)}
									</span>
									<span className="mt-2 block whitespace-pre-line text-badge font-normal leading-[16px] text-ink-muted">{t(modeDescriptionKey(option))}</span>
								</span>
							</button>
						);
					})}
				</div>
			) : null}
		</>
	);
}
