/**
 * Settings → Remote Access → Dazzi E2EE Relay.
 *
 * Three things on one relay connection: this machine's presence (toggle, relay URL, fingerprint, gateway id), the
 * same-account peer machines with an embedded Remote Machine Finder (browse folders, search), and outbound agent
 * access (an MCP / REST endpoint guarded by a scoped token that is PII-redacted or full-access).
 */
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp, File, Folder, X } from "lucide-react";
import type { DirListing, FsEntry, FsLocation, FsSearchResult } from "../../../../shared/fs-contract";
import {
	DEFAULT_RELAY_URL,
	type RelayAgentAccessMode,
	type RelayAgentTokenCreated,
	type RelayPeerInfo,
	type RemoteRelayStatus,
} from "../../../../shared/remote-relay-contract";
import { QrCode } from "./QrCode";
import { PlainRow, Section, StatusDot } from "./SettingsKit";
import { SelectField } from "./SelectField";
import { Switch } from "../primitives/Switch";

interface FinderRow {
	readonly key: string;
	readonly name: string;
	readonly path: string;
	readonly folder: boolean;
	readonly detail: string;
}

function parentOf(path: string): string {
	const trimmed = path.replace(/[\\/]+$/, "");
	const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	return cut <= 0 ? "" : trimmed.slice(0, cut);
}

const entryRow = (entry: FsEntry, detail = ""): FinderRow => ({ key: entry.path, name: entry.name, path: entry.path, folder: entry.kind === "folder", detail });

function RemoteMachineFinder({ peer, onClose, onError }: { readonly peer: RelayPeerInfo; readonly onClose: () => void; readonly onError: (message: string) => void }): ReactElement {
	const { t } = useTranslation();
	const [path, setPath] = useState("");
	const [rows, setRows] = useState<readonly FinderRow[]>([]);
	const [loading, setLoading] = useState(false);
	const [query, setQuery] = useState("");
	const [searching, setSearching] = useState(false);

	const open = useCallback(
		async (next: string): Promise<void> => {
			setLoading(true);
			setSearching(false);
			try {
				const result = await window.autorag.remoteRelay.browsePeer(peer.deviceId, next);
				if (next === "") {
					setRows((result as readonly FsLocation[]).filter((location) => location.available).map((location) => ({ key: location.path, name: location.name, path: location.path, folder: true, detail: "" })));
				} else {
					setRows((result as DirListing).entries.map((entry) => entryRow(entry)));
				}
				setPath(next);
			} catch (cause) {
				onError(t("settingsCore.remote.relay.finderError", { error: cause instanceof Error ? cause.message : String(cause) }));
			} finally {
				setLoading(false);
			}
		},
		[onError, peer.deviceId, t],
	);

	useEffect(() => {
		void open("");
	}, [open]);

	const runSearch = async (): Promise<void> => {
		const trimmed = query.trim();
		if (trimmed === "") {
			void open(path);
			return;
		}
		setLoading(true);
		try {
			const hits = (await window.autorag.remoteRelay.searchPeer(peer.deviceId, trimmed, path === "" ? undefined : path)) as readonly FsSearchResult[];
			setRows(hits.map((hit) => entryRow(hit.entry, hit.location)));
			setSearching(true);
		} catch (cause) {
			onError(t("settingsCore.remote.relay.finderError", { error: cause instanceof Error ? cause.message : String(cause) }));
		} finally {
			setLoading(false);
		}
	};

	return (
		<div className="settings-remote-card" data-testid="remote-relay-finder">
			<div className="settings-remote-devices-head">
				<span className="settings-remote-detail__name">{t("settingsCore.remote.relay.finderTitle", { name: peer.deviceName })}</span>
				<button type="button" className="settings-icon-btn" aria-label={t("settingsCore.remote.relay.finderClose")} title={t("settingsCore.remote.relay.finderClose")} onClick={onClose}>
					<X size={14} aria-hidden="true" />
				</button>
			</div>
			<div className="settings-remote-field">
				<button type="button" className="linear-btn shrink-0" disabled={path === "" || loading} aria-label={t("settingsCore.remote.relay.finderUp")} onClick={() => void open(parentOf(path))}>
					<ArrowUp size={14} aria-hidden="true" />
				</button>
				<code className="settings-remote-url-line" title={path}>
					{path === "" ? t("settingsCore.remote.relay.finderRoot") : path}
				</code>
			</div>
			<form
				className="settings-remote-field"
				onSubmit={(event) => {
					event.preventDefault();
					void runSearch();
				}}
			>
				<input
					type="search"
					className="settings-source-desc__input"
					aria-label={t("settingsCore.remote.relay.finderSearch")}
					placeholder={t("settingsCore.remote.relay.finderSearch")}
					value={query}
					onChange={(event) => setQuery(event.currentTarget.value)}
				/>
				<button type="submit" className="linear-btn shrink-0" disabled={loading}>
					{t("settingsCore.remote.relay.finderSearchButton")}
				</button>
			</form>
			{loading ? <p className="settings-remote-desc">{t("settingsCore.remote.relay.finderLoading")}</p> : null}
			{!loading && rows.length === 0 ? <p className="settings-remote-desc">{t(searching ? "settingsCore.remote.relay.finderNoResults" : "settingsCore.remote.relay.finderEmpty")}</p> : null}
			<ul className="settings-remote-device-list">
				{rows.map((row) => (
					<li key={row.key} className="settings-remote-device">
						{row.folder ? <Folder size={14} aria-hidden="true" /> : <File size={14} aria-hidden="true" />}
						<div className="settings-remote-device-info">
							{row.folder ? (
								<button type="button" className="settings-remote-device-name" onClick={() => void open(row.path)}>
									{row.name}
								</button>
							) : (
								<div className="settings-remote-device-name">{row.name}</div>
							)}
							{searching || row.detail !== "" ? <div className="settings-remote-device-seen">{row.path}</div> : null}
						</div>
					</li>
				))}
			</ul>
		</div>
	);
}

export function RemoteRelaySection({ onError }: { readonly onError: (message: string) => void }): ReactElement | null {
	const { t } = useTranslation();
	const bridge = window.autorag.remoteRelay;
	const available = typeof bridge?.status === "function";
	const [status, setStatus] = useState<RemoteRelayStatus | null>(null);
	const [relayUrl, setRelayUrl] = useState(DEFAULT_RELAY_URL);
	const [busy, setBusy] = useState(false);
	const [peerId, setPeerId] = useState<string | null>(null);
	const [mode, setMode] = useState<RelayAgentAccessMode>("pii-redacted");
	const [riskAccepted, setRiskAccepted] = useState(false);
	const [created, setCreated] = useState<RelayAgentTokenCreated | null>(null);
	const [copied, setCopied] = useState<string | null>(null);

	useEffect(() => {
		if (!available) return;
		let alive = true;
		void bridge.status().then(
			(next) => {
				if (!alive) return;
				setStatus(next);
				setRelayUrl(next.relayUrl);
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
		run(async () => setStatus(status.enabled ? await bridge.disconnect() : await bridge.connect({ relayUrl: relayUrl.trim() || DEFAULT_RELAY_URL })));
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

	const tone = status.state === "online" ? "ok" : status.state === "connecting" ? "run" : status.state === "error" ? "warn" : "off";
	const stateLabel = t(`settingsCore.remote.relay.state.${status.state}`);
	const errorText = status.error === null ? null : status.error === "login_required" ? t("settingsCore.remote.relay.loginRequired") : status.error;
	const peer = status.peers.find((candidate) => candidate.deviceId === peerId) ?? null;
	const modeOptions: readonly { readonly value: RelayAgentAccessMode; readonly label: string }[] = [
		{ value: "pii-redacted", label: t("settingsCore.remote.relay.modePii") },
		{ value: "full-access", label: t("settingsCore.remote.relay.modeFull") },
	];
	const modeLabel = (value: RelayAgentAccessMode): string => modeOptions.find((option) => option.value === value)?.label ?? value;

	return (
		<>
			<Section anchor="remote-relay" title={t("settingsCore.remote.relay.title")} description={t("settingsCore.remote.relay.description")}>
				<div className="settings-plain">
					<PlainRow anchor="remote-relay-toggle" name={t("settingsCore.remote.relay.connect")} hint={t("settingsCore.remote.relay.connectHint")}>
						<Switch checked={status.enabled} disabled={busy} onChange={() => void toggle()} ariaLabel={t("settingsCore.remote.relay.connect")} />
					</PlainRow>
				</div>
				<div className="settings-remote-card">
					<p className="settings-remote-sub">
						<StatusDot tone={tone} /> {stateLabel}
					</p>
					{errorText !== null ? (
						<p className="settings-remote-error" role="alert">
							{errorText}
						</p>
					) : null}
					{copyRow(t("settingsCore.remote.relay.fingerprint"), status.fingerprint)}
					{copyRow(t("settingsCore.remote.relay.gatewayId"), status.gatewayId)}
					<details className="settings-remote-advanced">
						<summary>{t("settingsCore.remote.details")}</summary>
						<div className="settings-remote-field">
							<span className="settings-remote-detail__name">{t("settingsCore.remote.relay.url")}</span>
							<input
								type="url"
								className="settings-source-desc__input"
								aria-label={t("settingsCore.remote.relay.url")}
								value={relayUrl}
								disabled={status.enabled}
								onChange={(event) => setRelayUrl(event.currentTarget.value)}
							/>
						</div>
					</details>
				</div>
			</Section>

			{status.enabled ? (
				<Section anchor="remote-relay-qr" title={t("settingsCore.remote.relay.qrTitle")} description={t("settingsCore.remote.relay.qrHint")}>
					<div className="settings-remote-card" data-testid="remote-relay-qr">
						{status.pairing !== null ? (
							<>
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
							</>
						) : (
							<button type="button" className="linear-btn settings-btn-primary shrink-0" disabled={busy} onClick={() => void run(() => bridge.startPairing())}>
								{t("settingsCore.remote.relay.qrMake")}
							</button>
						)}
					</div>
				</Section>
			) : null}

			{status.enabled ? (
				<Section anchor="remote-relay-peers" title={t("settingsCore.remote.relay.peersTitle")} description={t("settingsCore.remote.relay.peersHint")}>
					{status.peers.length === 0 ? (
						<p className="settings-remote-desc">{t("settingsCore.remote.relay.peersEmpty")}</p>
					) : (
						<ul className="settings-remote-device-list">
							{status.peers.map((candidate) => (
								<li key={candidate.deviceId} className="settings-remote-device">
									<StatusDot tone={candidate.secure ? "ok" : "run"} />
									<div className="settings-remote-device-info">
										<div className="settings-remote-device-name">
											<span>{candidate.deviceName}</span>
										</div>
										<div className="settings-remote-device-seen">
											{candidate.platform} · {candidate.fingerprint}
										</div>
									</div>
									<button type="button" className="linear-btn shrink-0" onClick={() => setPeerId(candidate.deviceId)}>
										{t("settingsCore.remote.relay.browse")}
									</button>
								</li>
							))}
						</ul>
					)}
					{peer !== null ? <RemoteMachineFinder key={peer.deviceId} peer={peer} onClose={() => setPeerId(null)} onError={onError} /> : null}
				</Section>
			) : null}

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

			<Section anchor="remote-relay-agent" title={t("settingsCore.remote.relay.agentTitle")} description={t("settingsCore.remote.relay.agentHint")}>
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
