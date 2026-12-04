import { useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Check, Pencil, Trash2, X } from "lucide-react";
import { DEFAULT_RELAY_URL, type RemoteRelayStatus } from "../../../../shared/remote-relay-contract";
import { QrCode } from "./QrCode";
import { PlainRow, Section, StatusDot } from "./SettingsKit";
import { Switch } from "../primitives/Switch";

export function RemoteRelaySection({ onError }: { readonly onError: (message: string) => void }): ReactElement | null {
	const { t } = useTranslation();
	const bridge = window.autorag.remoteRelay;
	const available = typeof bridge?.status === "function";
	const [status, setStatus] = useState<RemoteRelayStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const [copied, setCopied] = useState<string | null>(null);
	const [editingPeerId, setEditingPeerId] = useState<string | null>(null);
	const [aliasDraft, setAliasDraft] = useState("");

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
	const toggle = (): Promise<void> =>
		run(async () => setStatus(status.enabled ? await bridge.disconnect() : await bridge.connect({ relayUrl: status.relayUrl || DEFAULT_RELAY_URL })));
	const copy = async (value: string): Promise<void> => {
		try {
			await navigator.clipboard.writeText(value);
			setCopied(value);
		} catch {
			onError(t("settingsCore.remote.copyError"));
		}
	};
	const startEditAlias = (deviceId: string, currentAlias: string): void => {
		setEditingPeerId(deviceId);
		setAliasDraft(currentAlias);
	};
	const saveAlias = (deviceId: string): Promise<void> =>
		run(async () => {
			setStatus(await bridge.renamePeer(deviceId, aliasDraft));
			setEditingPeerId(null);
		});
	const removeMachine = (deviceId: string): Promise<void> =>
		run(async () => {
			setStatus(await bridge.removePeer(deviceId));
			if (editingPeerId === deviceId) setEditingPeerId(null);
		});

	const tone = status.state === "online" ? "ok" : status.state === "connecting" ? "run" : status.state === "error" ? "warn" : "off";
	const stateLabel = t(`settingsCore.remote.relay.state.${status.state}`);
	const errorText = status.error === null ? null : status.error === "login_required" ? t("settingsCore.remote.relay.loginRequired") : status.error;

	return (
		<>
			<Section anchor="remote-relay">
				<div className="settings-plain">
					<PlainRow
						anchor="remote-relay-toggle"
						name={t("settingsCore.remote.relay.connect")}
						hint={
							<span className="inline-flex items-center gap-6" data-testid="remote-relay-status-indicator">
								<StatusDot tone={tone} />
								<span>{stateLabel}</span>
							</span>
						}
					>
						<Switch checked={status.enabled} disabled={busy} onChange={() => void toggle()} ariaLabel={t("settingsCore.remote.relay.connect")} />
					</PlainRow>
				</div>
				{errorText !== null ? (
					<p className="settings-remote-error" role="alert">
						{errorText}
					</p>
				) : null}
			</Section>

			{status.enabled ? (
				<Section anchor="remote-relay-peers" title={t("settingsCore.remote.relay.peersTitle")}>
					{status.peers.length === 0 ? (
						<p className="settings-remote-desc">{t("settingsCore.remote.relay.peersEmpty")}</p>
					) : (
						<ul className="settings-remote-device-list" data-testid="remote-relay-peer-list">
							{status.peers.map((candidate) => {
								const isEditing = editingPeerId === candidate.deviceId;
								const displayName = candidate.alias?.trim() || candidate.deviceName;
								return (
									<li key={candidate.deviceId} className="settings-remote-device" data-testid={`remote-peer-${candidate.deviceId}`}>
										<StatusDot tone={candidate.secure ? "ok" : "run"} />
										<div className="settings-remote-device-info">
											{isEditing ? (
												<form
													className="settings-remote-field"
													onSubmit={(event) => {
														event.preventDefault();
														void saveAlias(candidate.deviceId);
													}}
												>
													<input
														type="text"
														className="settings-source-desc__input"
														aria-label={t("settingsCore.remote.relay.aliasPlaceholder")}
														placeholder={candidate.deviceName}
														value={aliasDraft}
														onChange={(event) => setAliasDraft(event.currentTarget.value)}
														autoFocus
													/>
													<button type="submit" className="settings-icon-btn" disabled={busy} aria-label={t("settingsCore.remote.relay.aliasSave")} title={t("settingsCore.remote.relay.aliasSave")}>
														<Check size={14} aria-hidden="true" />
													</button>
													<button type="button" className="settings-icon-btn" onClick={() => setEditingPeerId(null)} aria-label={t("settingsCore.remote.relay.aliasCancel")} title={t("settingsCore.remote.relay.aliasCancel")}>
														<X size={14} aria-hidden="true" />
													</button>
												</form>
											) : (
												<>
													<div className="settings-remote-device-name">
														<span>{displayName}</span>
													</div>
													{candidate.alias ? <div className="settings-remote-device-seen">{candidate.deviceName}</div> : null}
												</>
											)}
										</div>
										{!isEditing ? (
											<div className="settings-remote-field">
												<button
													type="button"
													className="settings-icon-btn"
													disabled={busy}
													aria-label={t("settingsCore.remote.relay.aliasEdit")}
													title={t("settingsCore.remote.relay.aliasEdit")}
													onClick={() => startEditAlias(candidate.deviceId, candidate.alias ?? "")}
												>
													<Pencil size={14} aria-hidden="true" />
												</button>
												<button
													type="button"
													className="settings-icon-btn"
													disabled={busy}
													aria-label={t("settingsCore.remote.relay.removePeer")}
													title={t("settingsCore.remote.relay.removePeer")}
													onClick={() => void removeMachine(candidate.deviceId)}
												>
													<Trash2 size={14} aria-hidden="true" />
												</button>
											</div>
										) : null}
									</li>
								);
							})}
						</ul>
					)}
				</Section>
			) : null}

			{status.enabled ? (
				<Section anchor="remote-relay-qr" title={t("settingsCore.remote.relay.qrTitle")}>
					<div className="settings-remote-card" data-testid="remote-relay-qr">
						{status.pairing !== null ? (
							<div className="settings-remote-field">
								<QrCode value={status.pairing.url} size={148} label={t("settingsCore.remote.relay.qrTitle")} />
								<div className="settings-remote-device-info">
									<div className="settings-remote-device-name">{status.pairing.code}</div>
									<p className="settings-remote-sub">
										{t("settingsCore.remote.relay.qrExpires", { time: new Date(status.pairing.expiresAt).toLocaleTimeString() })}
									</p>
									<div className="settings-remote-field">
										<button type="button" className="linear-btn shrink-0" onClick={() => void copy(status.pairing!.url)}>
											{copied === status.pairing.url ? t("settingsCore.remote.relay.copied") : t("settingsCore.remote.relay.qrCopyLink")}
										</button>
										<button type="button" className="linear-btn shrink-0" disabled={busy} onClick={() => void run(() => bridge.startPairing())}>
											{t("settingsCore.remote.relay.qrRefresh")}
										</button>
									</div>
								</div>
							</div>
						) : (
							<button type="button" className="linear-btn settings-btn-primary shrink-0" disabled={busy} onClick={() => void run(() => bridge.startPairing())}>
								{t("settingsCore.remote.relay.qrMake")}
							</button>
						)}
					</div>
				</Section>
			) : null}
		</>
	);
}
