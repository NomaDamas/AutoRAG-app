/**
 * Settings → Apps → Send mail with Gmail. One row: the service, then what can be done with it. Google's own page
 * (opened in the person's browser) asks for the one permission, sending mail; this row only waits for the answer.
 */
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { GmailStatus } from "../../../../shared/gmail-contract";
import { cn } from "../../lib/cn";
import { buttonClass } from "../primitives/button";

const BUTTON = cn("linear-btn settings-apps-btn", buttonClass({ size: "md" }));

function messageOf(cause: unknown): string {
	const text = cause instanceof Error ? cause.message : String(cause);
	// Electron wraps a handler's error as "Error invoking remote method 'x': Error: <message>".
	return text.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, "");
}

export function GmailSendSection(): ReactElement {
	const { t } = useTranslation();
	const [status, setStatus] = useState<GmailStatus | null>(null);
	const [waiting, setWaiting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			setStatus(await window.autorag.gmail.status());
		} catch (cause) {
			setError(messageOf(cause));
		}
	}, []);
	useEffect(() => {
		void load();
	}, [load]);

	async function connect(): Promise<void> {
		setError(null);
		setWaiting(true);
		try {
			const result = await window.autorag.gmail.connect();
			if (result.ok) setStatus(result.status);
			else if (result.code !== "cancelled") setError(result.message);
		} catch (cause) {
			setError(messageOf(cause));
		} finally {
			setWaiting(false);
		}
	}

	async function disconnect(): Promise<void> {
		setError(null);
		try {
			setStatus(await window.autorag.gmail.disconnect());
		} catch (cause) {
			setError(messageOf(cause));
		}
	}

	const connected = status?.connected === true;
	const meta = waiting ? t("settingsSources.gmail.waiting") : connected ? status?.email : status?.canConnect === false ? t("settingsSources.gmail.noClient") : null;

	return (
		<section className="settings-apps-section" data-apps-section="gmail-send">
			<h2 className="settings-apps-section-title">{t("settingsSources.gmail.title")}</h2>
			{error !== null ? <div className="settings-error" role="alert">{error}</div> : null}
			{status === null ? null : (
				<div className="settings-list">
					<div className="settings-list-row">
						<span className="settings-list-body">
							<span className="settings-list-title">Gmail</span>
							{meta === null || meta === undefined ? null : <span className="settings-list-meta">{meta}</span>}
						</span>
						{waiting ? (
							<button type="button" className={BUTTON} onClick={() => void window.autorag.gmail.cancel()}>{t("common.cancel")}</button>
						) : connected ? (
							<button type="button" className={BUTTON} onClick={() => void disconnect()}>{t("settingsSources.gmail.disconnect")}</button>
						) : (
							<button type="button" className={BUTTON} disabled={status.canConnect === false} onClick={() => void connect()}>{t("settingsSources.gmail.connect")}</button>
						)}
					</div>
				</div>
			)}
		</section>
	);
}
