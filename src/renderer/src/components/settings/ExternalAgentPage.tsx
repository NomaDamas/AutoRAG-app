import { useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { RelayAgentAccessMode, RelayAgentTokenCreated, RemoteRelayStatus } from "../../../../shared/remote-relay-contract";
import { Switch } from "../primitives/Switch";
import { SelectField } from "./SelectField";
import { PlainRow, Section, SettingsPageHead } from "./SettingsKit";

export function ExternalAgentPage({ onError }: { readonly onError: (message: string) => void }): ReactElement | null {
	const { t } = useTranslation();
	const bridge = window.autorag.remoteRelay;
	const available = typeof bridge?.status === "function";
	const [status, setStatus] = useState<RemoteRelayStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const [mode, setMode] = useState<RelayAgentAccessMode>("pii-redacted");
	const [riskAccepted, setRiskAccepted] = useState(false);
	const [created, setCreated] = useState<RelayAgentTokenCreated | null>(null);
	const [copied, setCopied] = useState<string | null>(null);

	useEffect(() => {
		if (!available) return;
		let alive = true;
		void bridge.status().then(
			(next) => {
				if (alive) setStatus(next);
			},
			(cause: unknown) => onError(cause instanceof Error ? cause.message : String(cause)),
		);
		const unsubscribe = bridge.onChange((next) => setStatus(next));
		return () => {
			alive = false;
			unsubscribe();
		};
	}, [available, bridge, onError]);

	if (!available || status === null) return null;

	const run = async (action: () => Promise<unknown>): Promise<void> => {
		setBusy(true);
		try {
			await action();
		} catch (cause) {
			onError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};
	const copy = async (value: string): Promise<void> => {
		try {
			await navigator.clipboard.writeText(value);
			setCopied(value);
		} catch {
			onError(t("settingsCore.remote.copyError"));
		}
	};
	const copyRow = (label: string, value: string): ReactElement => (
		<div className="settings-remote-field">
			<span className="settings-remote-detail__name">{label}</span>
			<code className="settings-remote-url-line" title={value}>
				{value}
			</code>
			<button type="button" className="linear-btn shrink-0" onClick={() => void copy(value)}>
				{copied === value ? t("settingsCore.remote.relay.copied") : t("settingsCore.remote.relay.copy")}
			</button>
		</div>
	);

	const modeOptions: readonly { readonly value: RelayAgentAccessMode; readonly label: string }[] = [
		{ value: "pii-redacted", label: t("settingsCore.remote.relay.modePii") },
		{ value: "full-access", label: t("settingsCore.remote.relay.modeFull") },
	];
	const modeLabel = (value: RelayAgentAccessMode): string => modeOptions.find((option) => option.value === value)?.label ?? value;

	return (
		<>
			<SettingsPageHead title={t("settingsCore.remote.relay.agentTitle")} description={t("settingsCore.remote.relay.agentHint")} />
			<Section anchor="remote-relay-ai-apps" title={t("settingsCore.remote.relay.aiAppTitle")} description={t("settingsCore.remote.relay.aiAppHint")}>
				<div className="settings-plain">
					<PlainRow anchor="remote-relay-ai-mask" name={t("settingsCore.remote.relay.aiAppMask")} hint={t("settingsCore.remote.relay.aiAppMaskHint")}>
						<Switch
							checked={status.aiAppMode !== "full-access"}
							disabled={busy}
							onChange={() => void run(async () => setStatus(await bridge.setAiAppMode(status.aiAppMode === "full-access" ? "pii-redacted" : "full-access")))}
							ariaLabel={t("settingsCore.remote.relay.aiAppMask")}
						/>
					</PlainRow>
				</div>
				<div className="settings-remote-card">
					{copyRow(t("settingsCore.remote.relay.aiAppUrl"), status.aiAppEndpoint)}
					{status.aiAppMode === "full-access" ? (
						<p className="settings-remote-error" role="status">
							{t("settingsCore.remote.relay.aiAppUnmaskedWarning")}
						</p>
					) : null}
				</div>
			</Section>
			<Section anchor="remote-relay-agent">
				<div className="settings-remote-card">
					{copyRow(t("settingsCore.remote.relay.mcpEndpoint"), status.mcpEndpoint)}
					{copyRow(t("settingsCore.remote.relay.searchEndpoint"), status.searchEndpoint)}
					<div className="settings-remote-field">
						<span className="settings-remote-detail__name">{t("settingsCore.remote.relay.mode")}</span>
						<SelectField
							className="linear-select"
							aria-label={t("settingsCore.remote.relay.mode")}
							value={mode}
							options={modeOptions}
							onValueChange={(next) => {
								setMode(next === "full-access" ? "full-access" : "pii-redacted");
								setRiskAccepted(false);
							}}
						/>
						<button
							type="button"
							className="linear-btn settings-btn-primary shrink-0"
							disabled={busy || !riskAccepted}
							onClick={() => void run(async () => setCreated(await bridge.createAgentToken(mode)))}
						>
							{t("settingsCore.remote.relay.createToken")}
						</button>
					</div>
					<p className="settings-remote-sub">{mode === "pii-redacted" ? t("settingsCore.remote.relay.modePiiHint") : t("settingsCore.remote.relay.modeFullHint")}</p>
					<label className="settings-remote-field">
						<input type="checkbox" checked={riskAccepted} onChange={(event) => setRiskAccepted(event.currentTarget.checked)} />
						<span className="settings-remote-sub">
							{mode === "pii-redacted" ? t("settingsCore.remote.relay.piiRiskConsent") : t("settingsCore.remote.relay.fullRiskConsent")}
						</span>
					</label>
					{created !== null ? (
						<div role="status">
							<p className="settings-remote-sub">{t("settingsCore.remote.relay.tokenOnce")}</p>
							{copyRow(t("settingsCore.remote.relay.token"), created.token)}
						</div>
					) : null}
					{status.agentTokens.length > 0 ? (
						<ul className="settings-remote-device-list">
							{status.agentTokens.map((token) => (
								<li key={token.id} className="settings-remote-device">
									<div className="settings-remote-device-info">
										<div className="settings-remote-device-name">
											<span>{token.prefix}…</span>
											<span className="settings-remote-device-badge">{modeLabel(token.mode)}</span>
										</div>
										<div className="settings-remote-device-seen">{new Date(token.createdAt).toLocaleString()}</div>
									</div>
									<button
										type="button"
										className="linear-btn shrink-0"
										disabled={busy}
										onClick={() =>
											void run(async () => {
												await bridge.revokeAgentToken(token.id);
												if (created?.id === token.id) setCreated(null);
											})
										}
									>
										{t("settingsCore.remote.relay.revoke")}
									</button>
								</li>
							))}
						</ul>
					) : null}
				</div>
			</Section>
		</>
	);
}
