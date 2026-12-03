/**
 * Settings → AI 모델 → 문서 이해 모델.
 *
 * Drives the global corpus embedder through the embedding bridge:
 * `embeddingGet` reads the current profile and `embeddingApply` writes the shared config and reports the
 * rebuilds/reindex results. The row shows the current choice with a 변경 button that opens the modal (it is a
 * modal, not a dropdown, so there is no chevron). In the modal each choice is one name and one sentence; a choice
 * that sends documents off this computer says so in its sentence, and applying it is the consent (the note under
 * the list says so), so there is no separate checkbox.
 */

import { useCallback, useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { EmbeddingChangeRequest, EmbeddingChangeResult, EmbeddingSettingsSnapshot } from "../../../../shared/settings-contract";
import { platformKey } from "../../lib/platform-copy";
import { localModelNeeded, useModelDownload } from "../../state/model-download";
import { ModelDownloadPanel, type Translate } from "../ModelDownloadPanel";
import { ModalActions, ModalShell, Note, Row } from "./SettingsKit";
import { SelectField } from "./SelectField";

const settings = window.autorag.settings;

interface ByokFields {
	readonly baseUrl: string;
	readonly protocol: "openai" | "tei";
	readonly apiKey: string;
}

/** Profiles whose document text leaves this computer unless the server the user typed is on it. */
function sendsOffComputer(profileId: string, byok: ByokFields): boolean {
	if (profileId === "dazzi") return true;
	if (profileId !== "byok") return false;
	try {
		return !["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(byok.baseUrl.trim()).hostname.toLowerCase());
	} catch {
		return true;
	}
}

/** Build the apply/plan request. The model is fixed, so the user's own server is only an address, a type and a key. */
function buildRequest(profileId: string, byok: ByokFields, acknowledgeRemote: boolean): EmbeddingChangeRequest {
	return {
		profileId,
		...(acknowledgeRemote ? { acknowledgeRemote: true } : {}),
		...(profileId === "byok" ? { byok: { baseUrl: byok.baseUrl.trim(), protocol: byok.protocol, ...(byok.apiKey.length > 0 ? { apiKey: byok.apiKey } : {}) } } : {}),
	};
}

export function EmbeddingPicker({ name, hint }: { readonly name?: string; readonly hint?: string } = {}): ReactElement {
	const { t } = useTranslation();
	const [state, setState] = useState<EmbeddingSettingsSnapshot | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [open, setOpen] = useState(false);
	const [profileId, setProfileId] = useState<string>("");
	const [result, setResult] = useState<EmbeddingChangeResult | null>(null);
	const [busy, setBusy] = useState(false);
	const [byok, setByok] = useState<ByokFields>({ baseUrl: "", protocol: "openai", apiKey: "" });
	const modelDownload = useModelDownload();

	const load = useCallback(async (): Promise<void> => {
		try {
			const next = await settings.embeddingGet();
			setState(next);
			setError(next.error);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}, []);
	useEffect(() => {
		void load();
	}, [load]);

	const current = state?.current.profileId ?? null;
	const profiles = state?.profiles ?? [];
	const currentProfile = profiles.find((profile) => profile.id === current) ?? null;
	const rawEmbedderId = typeof state?.current.embedder.id === "string" && state.current.embedder.id.length > 0 ? state.current.embedder.id : null;
	const currentLabel = currentProfile?.label ?? rawEmbedderId;

	function openModal(): void {
		setOpen(true);
		setProfileId(current ?? profiles[0]?.id ?? "");
		setResult(null);
		setError(null);
		const stored = state?.current.embedder;
		// Opening on the user's own server shows its address, never a key.
		if (current === "byok" && stored !== undefined && typeof stored.baseUrl === "string") {
			setByok({ baseUrl: stored.baseUrl, protocol: typeof stored.id === "string" && stored.id.startsWith("tei:") ? "tei" : "openai", apiKey: "" });
		}
	}

	async function apply(): Promise<void> {
		// Applying a choice that sends documents off this computer is the consent; the note above the buttons says so.
		const request = buildRequest(profileId, byok, sendsOffComputer(profileId, byok));
		setBusy(true);
		setError(null);
		try {
			const change = await settings.embeddingApply(request);
			setResult(change);
			// The key lives in the keyring now; do not keep it in the form.
			if (change.applied) setByok((prev) => ({ ...prev, apiKey: "" }));
			await load();
			// After the reload: it reports the stored config's own error and would otherwise erase why this change was refused.
			setError(change.error);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	}

	const sendsOff = sendsOffComputer(profileId, byok);
	const needsModel = localModelNeeded(profileId, modelDownload.status);
	const applyBlocked = busy || profileId.length === 0 || result?.applied === true || (profileId === "byok" && byok.baseUrl.trim().length === 0) || needsModel;

	return (
		<>
			<Row name={name ?? t("settingsCore.embedding.title")} hint={hint ?? t("settingsCore.embedding.hint")}>
				<span className="embedding-current">
					<span className={`embedding-current-label${currentLabel === null ? " is-muted" : ""}`} data-testid="embedding-current">{currentLabel ?? t("settingsCore.ai.pickModel")}</span>
					<button type="button" className="linear-btn" onClick={openModal} aria-haspopup="dialog" data-action="embedding-change">
						{t("settingsCore.embedding.change")}
					</button>
				</span>
			</Row>
			{open ? (
				<ModalShell onClose={() => setOpen(false)}>
					<h2>{t("settingsCore.embedding.title")}</h2>
					<p>{t("settingsCore.embedding.body")}</p>
					<div className="settings-list embedding-list">
						{profiles.map((profile) => (
							<label key={profile.id} className="settings-list-row" style={{ cursor: "pointer" }}>
								<input
									type="radio"
									name="embedding-profile"
									checked={profileId === profile.id}
									aria-disabled={profile.unavailable !== null}
									onChange={() => {
										if (profile.unavailable !== null) {
											// Explain instead of selecting: the machine is below the minimum spec for this model.
											setError(profile.unavailable);
											return;
										}
										setProfileId(profile.id);
										setResult(null);
										setError(null);
									}}
									style={{ width: "auto", margin: 0 }}
								/>
								<span className="settings-list-body" style={profile.unavailable === null ? undefined : { opacity: 0.6 }}>
									<span className="settings-list-title">{profile.label}</span>
									<span className="settings-list-meta">{profile.description}</span>
									{profile.note ? <span className="settings-list-meta" data-role="embedding-note" style={{ whiteSpace: "normal", overflow: "visible", textOverflow: "clip" }}>{profile.note}</span> : null}
									{profile.unavailable === null ? null : <span className="settings-list-meta" data-role="embedding-unavailable" style={{ color: "var(--error, #d33)", whiteSpace: "normal", overflow: "visible", textOverflow: "clip" }}>{profile.unavailable}</span>}
								</span>
							</label>
						))}
					</div>
					{profileId === "local" ? (
						<ModelDownloadPanel status={modelDownload.status} t={t as unknown as Translate} onStart={modelDownload.start} onCancel={modelDownload.cancel} />
					) : null}
					{profileId === "byok" ? (
						<>
							<label>{t("settingsCore.embedding.serverUrl")}<input name="embedding-server-url" value={byok.baseUrl} placeholder={t("settingsCore.embedding.serverUrlPlaceholder")} onChange={(event) => setByok((prev) => ({ ...prev, baseUrl: event.target.value }))} /></label>
							<label>{t("settingsCore.embedding.serverType")}
								<SelectField name="embedding-server-type" data-testid="embedding-server-type" value={byok.protocol} options={[{ value: "openai", label: t("settingsCore.embedding.typeOpenai") }, { value: "tei", label: t("settingsCore.embedding.typeTei") }]} onValueChange={(value) => setByok((prev) => ({ ...prev, protocol: value === "tei" ? "tei" : "openai" }))} />
							</label>
							<label>{t("settingsCore.embedding.apiKey")}<input name="embedding-api-key" type="password" autoComplete="off" value={byok.apiKey} placeholder={t("settingsCore.embedding.apiKeyPlaceholder")} onChange={(event) => setByok((prev) => ({ ...prev, apiKey: event.target.value }))} /></label>
							<Note>{t(platformKey("settingsCore.embedding.apiKeyHint"))}</Note>
						</>
					) : null}
					{profileId.length > 0 ? (
						<p className="embedding-note" data-testid="embedding-note">{t(sendsOff ? "settingsCore.embedding.remoteNote" : "settingsCore.embedding.reindexNote")}</p>
					) : null}
					{result !== null ? (
						<div className="settings-note" style={{ marginTop: 12 }}>
							<span>
								{result.applied ? t("settingsCore.embedding.applied") : t("settingsCore.embedding.notApplied")} {t("settingsCore.embedding.written", { count: result.written.length })}
								{result.rebuilds.length > 0 ? ` · ${t("settingsCore.embedding.rebuild", { count: result.rebuilds.length })}` : ""}
							</span>
						</div>
					) : null}
					{error !== null ? <p className="settings-modal-error">{error}</p> : null}
					<ModalActions>
						<button type="button" className="linear-btn" onClick={() => setOpen(false)} disabled={busy}>{t("common.close")}</button>
						<button type="button" className="linear-btn settings-btn-primary" onClick={() => void apply()} disabled={applyBlocked}>{t("settingsCore.embedding.apply")}</button>
					</ModalActions>
				</ModalShell>
			) : null}
		</>
	);
}
