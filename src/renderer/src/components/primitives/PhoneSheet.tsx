/**
 * Bottom sheets for the desktop components the phone shell hosts (the AI 에이전트 panel, the Settings pages).
 *
 * On a phone a list to choose from rises from the bottom edge instead of dropping from its field. The hosted
 * components live inside the phone frame (`.phone-app`), which is also what the sheet covers, so the sheet is
 * portalled into that frame and wears the shell's own menu classes (styles/mobile.css).
 */

import { useEffect, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { cn } from "../../lib/cn";

/** The phone frame an element is drawn in, or null in the desktop window. */
export function phoneFrameOf(element: Element | null): HTMLElement | null {
	return element?.closest<HTMLElement>(".phone-app") ?? null;
}

/** A sheet from the bottom edge of the phone frame, over a dimmed screen that closes it. */
export function PhoneSheet({ frame, title, closeLabel, onClose, children, testId }: {
	readonly frame: HTMLElement;
	readonly title: string;
	readonly closeLabel: string;
	readonly onClose: () => void;
	readonly children: ReactNode;
	readonly testId?: string | undefined;
}): ReactElement {
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.stopPropagation();
			onClose();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [onClose]);
	return createPortal(
		<div className="phone-over-all">
			<button type="button" className="phone-scrim" aria-label={closeLabel} onClick={onClose} />
			<div className="phone-menu" role="dialog" aria-modal="true" aria-label={title} data-testid={testId}>
				<span className="phone-grabber" aria-hidden="true" />
				<div className="phone-sheet-title">{title}</div>
				<div className="phone-menu-body">{children}</div>
			</div>
		</div>,
		frame,
	);
}

export interface PhoneChoice {
	readonly value: string;
	readonly label: string;
	/** A line under the label saying what choosing it does. */
	readonly description?: string | undefined;
	readonly disabled?: boolean | undefined;
}

/** One of a few: the options as rows, a check on the chosen one. Choosing closes the sheet. */
export function PhoneChoiceSheet({ frame, title, closeLabel, options, value, onChoose, onClose, testId }: {
	readonly frame: HTMLElement;
	readonly title: string;
	readonly closeLabel: string;
	readonly options: readonly PhoneChoice[];
	readonly value: string;
	readonly onChoose: (value: string) => void;
	readonly onClose: () => void;
	readonly testId?: string | undefined;
}): ReactElement {
	return (
		<PhoneSheet frame={frame} title={title} closeLabel={closeLabel} onClose={onClose} testId={testId}>
			<div role="radiogroup" aria-label={title}>
				{options.map((option) => {
					const on = option.value === value;
					return (
						<button
							key={option.value}
							type="button"
							role="radio"
							aria-checked={on}
							disabled={option.disabled}
							className={cn("phone-mi", on && "is-check")}
							data-value={option.value}
							onClick={() => {
								onClose();
								if (!on) onChoose(option.value);
							}}
						>
							{on ? <Check size={18} strokeWidth={2.6} /> : <span className="phone-mi-icon" />}
							<span className="phone-mi-main">
								{option.label}
								{option.description === undefined ? null : <small>{option.description}</small>}
							</span>
						</button>
					);
				})}
			</div>
		</PhoneSheet>
	);
}
