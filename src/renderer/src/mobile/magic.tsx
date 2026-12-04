/**
 * An automation run from a file's menu, on a phone: one alert in the middle of the screen that shows the run,
 * then what it printed. It reads the same run store as the desktop dialog (`hooks/useMagicAction`), so a run
 * sent to the background keeps going and its row in the activity bar opens it here again. Opened from the ask
 * bar's mark it is the same content as a sheet from the bottom edge, where the mark is.
 */

import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MagicActionOutput } from "../components/MagicActionDialog";
import { dismissMagicActionDialog, stopMagicActionRun, useMagicActionSession } from "../hooks/useMagicAction";
import { basename } from "../state/paths";

type SaveState = "idle" | "saving" | "saved" | "failed";

export function MagicResult({ sheet = false }: { readonly sheet?: boolean }): ReactElement | null {
	const { t } = useTranslation();
	const { dialogOpen, run } = useMagicActionSession();
	const [copied, setCopied] = useState(false);
	const [saveState, setSaveState] = useState<SaveState>("idle");
	useEffect(() => {
		setCopied(false);
		setSaveState("idle");
	}, [run]);

	if (!dialogOpen || run.status === "idle") return null;

	const title = run.status === "done" ? run.result.actionLabel : run.actionLabel;
	const paths = run.status === "done" ? run.result.paths : run.paths;
	const target = paths.length === 1 ? basename(paths[0] ?? "") : t("magicAction.targetsCount", { count: paths.length });
	const close = <button type="button" className="is-primary" onClick={dismissMagicActionDialog} data-action="close-magic-action">{t("magicAction.close")}</button>;

	let body: ReactNode = null;
	let actions: ReactNode = close;
	if (run.status === "running") {
		body = (
			<div className="phone-magic-busy" role="status" data-testid="magic-action-progress">
				<span className="phone-magic-spin" aria-hidden="true" />
				<span>{run.progress ?? t("magicAction.running")}</span>
			</div>
		);
		// A run can take minutes: the phone lets go of it (it keeps running on the computer) or stops it.
		actions = (
			<>
				<button type="button" onClick={stopMagicActionRun} data-action="stop-magic-action">{t("magicAction.stop")}</button>
				<button type="button" className="is-primary" onClick={dismissMagicActionDialog} data-action="minimize-magic-action">{t("magicAction.minimize")}</button>
			</>
		);
	} else if (run.status === "done") {
		const output = run.result.output.trim();
		const bridge = window.autorag?.magicAction;
		const save = bridge?.saveToHistory;
		body = output.length === 0 ? (
			<p className="phone-magic-note" data-testid="magic-action-output">{t("magicAction.emptyOutput")}</p>
		) : (
			<div className="phone-magic-out phone-selectable">
				<MagicActionOutput text={output} script={run.result.executionKind === "script"} />
			</div>
		);
		actions = (
			<>
				{output.length === 0 ? null : (
					<button type="button" data-action="copy-magic-action-output" onClick={() => void navigator.clipboard?.writeText(output).then(() => {
						setCopied(true);
						window.setTimeout(() => setCopied(false), 1800);
					})}>{copied ? t("magicAction.copied") : t("magicAction.copyOutput")}</button>
				)}
				{output.length === 0 || save === undefined ? null : (
					<button type="button" data-action="save-magic-action-to-history" disabled={saveState === "saving" || saveState === "saved"} onClick={() => {
						setSaveState("saving");
						save({ actionLabel: run.result.actionLabel, paths: run.result.paths, output }).then(() => setSaveState("saved"), () => setSaveState("failed"));
					}}>{saveState === "saved" ? t("magicAction.savedToHistory") : t("magicAction.saveToHistory")}</button>
				)}
				{close}
			</>
		);
	} else if (run.status === "failed") {
		body = <p className="phone-magic-note is-error phone-selectable" role="alert" aria-label={t("magicAction.failedTitle")} data-testid="magic-action-error">{run.message}</p>;
	} else {
		body = <p className="phone-magic-note">{t("magicAction.stoppedTitle")}</p>;
	}

	return (
		<>
			<button type="button" className="phone-scrim is-magic" aria-label={run.status === "running" ? t("magicAction.minimize") : t("magicAction.close")} onClick={dismissMagicActionDialog} />
			<div className={sheet ? "phone-alert phone-magic is-sheet" : "phone-alert phone-magic"} role="dialog" aria-modal="true" aria-label={title} data-testid="magic-action-dialog" data-run-status={run.status}>
				{sheet ? <span className="phone-grabber" aria-hidden="true" /> : null}
				<h4>{title}</h4>
				<small className="phone-magic-file">{target}</small>
				{body}
				{saveState === "failed" ? <p className="phone-magic-note is-error" role="status">{t("magicAction.saveFailed")}</p> : null}
				<div className="phone-alert-btns">{actions}</div>
			</div>
		</>
	);
}
