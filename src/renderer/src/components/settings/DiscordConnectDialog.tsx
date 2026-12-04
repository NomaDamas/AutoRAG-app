/**
 * The Discord channel picker: Settings → 연결된 앱 → Discord → 연결, and 채널 선택 on a Discord connection's page.
 * It asks the main process for the channels the Discord app on this computer holds, and hands back the allowlist the
 * ticked ones become (`discordAllowlist`). Nothing here talks to Discord.
 */

import { useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { discordAllowlist, discordSelectionFromAllowlist, type DiscordChannelOption, type DiscordChannelsResult, type DiscordServerOption } from "../../../../shared/discord-channels";
import { t } from "../../../../shared/i18n/core";
import { ModalActions, ModalShell } from "./SettingsKit";

const settings = window.autorag.settings;

function serverTitle(server: DiscordServerOption): string {
	if (server.dm) return t("settingsSources.discord.directMessages");
	if (server.name !== null) return server.name;
	const named = server.channels.filter((channel) => channel.kind === "channel").slice(0, 3);
	return t("settingsSources.discord.unnamedServer", { channels: (named.length > 0 ? named : server.channels.slice(0, 3)).map((channel) => `#${channel.name}`).join(", ") });
}

function channelLabel(channel: DiscordChannelOption): string {
	return channel.kind === "channel" ? `#${channel.name}` : channel.name;
}

export function DiscordConnectDialog({
	initialIds,
	editing,
	onCancel,
	onConfirm,
}: {
	/** The connection's current `channels.ids`; empty for a new connection. */
	readonly initialIds: readonly string[];
	readonly editing: boolean;
	readonly onCancel: () => void;
	readonly onConfirm: (ids: string[]) => Promise<void>;
}): ReactElement {
	useTranslation();
	const [result, setResult] = useState<DiscordChannelsResult | null>(null);
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [query, setQuery] = useState("");
	const [saving, setSaving] = useState(false);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		let live = true;
		setResult(null);
		settings.discordChannels().then(
			(next) => {
				if (!live) return;
				setResult(next);
				if (next.ok) setSelected(discordSelectionFromAllowlist(next.servers, initialIds));
			},
			(cause: unknown) => {
				if (live) setResult({ ok: false, reason: "failed", detail: cause instanceof Error ? cause.message : String(cause) });
			},
		);
		return () => {
			live = false;
		};
		// `initialIds` seeds the ticks once per load; a retry reloads.
	}, [attempt]);

	const servers = result?.ok === true ? result.servers : [];
	const needle = query.trim().toLowerCase();
	const visible = servers
		.map((server) => ({ server, channels: needle === "" ? server.channels : server.channels.filter((channel) => channel.name.toLowerCase().includes(needle)) }))
		.filter((group) => group.channels.length > 0);
	const visibleIds = visible.flatMap((group) => group.channels.map((channel) => channel.id));

	function toggle(ids: readonly string[], on: boolean): void {
		setSelected((previous) => {
			const next = new Set(previous);
			for (const id of ids) {
				if (on) next.add(id);
				else next.delete(id);
			}
			return next;
		});
	}

	async function confirm(): Promise<void> {
		setSaving(true);
		try {
			await onConfirm(discordAllowlist(servers, selected));
		} finally {
			setSaving(false);
		}
	}

	const allChecked = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
	return (
		<ModalShell className="settings-discord-picker" onClose={onCancel} label={t("settingsSources.discord.title")}>
			<h2>{t("settingsSources.discord.title")}</h2>
			<p>{t("settingsSources.discord.desc")}</p>
			{result === null ? <p className="settings-discord-status">{t("settingsSources.discord.loading")}</p> : null}
			{result !== null && !result.ok ? (
				<div className="settings-discord-status" role="alert">
					<p>
						{result.reason === "app-missing"
							? t("settingsSources.discord.errorAppMissing")
							: result.reason === "tool-missing"
								? t("settingsSources.discord.errorToolMissing")
								: t("settingsSources.discord.errorFailed", { detail: result.detail })}
					</p>
					<button type="button" className="linear-btn" onClick={() => setAttempt((value) => value + 1)}>{t("settingsSources.discord.retry")}</button>
				</div>
			) : null}
			{result?.ok === true && servers.length === 0 ? (
				<div className="settings-discord-status">
					<p>{t("settingsSources.discord.empty")}</p>
					<button type="button" className="linear-btn" onClick={() => setAttempt((value) => value + 1)}>{t("settingsSources.discord.retry")}</button>
				</div>
			) : null}
			{servers.length > 0 ? (
				<>
					<input
						type="search"
						className="settings-discord-search"
						value={query}
						placeholder={t("settingsSources.discord.search")}
						aria-label={t("settingsSources.discord.search")}
						onChange={(event) => setQuery(event.target.value)}
					/>
					<label className="settings-list-row settings-discord-all">
						<input type="checkbox" checked={allChecked} onChange={() => toggle(visibleIds, !allChecked)} />
						<span>{t("settingsSources.discord.selectAll")}</span>
					</label>
					<div className="settings-discord-list">
						{visible.map(({ server, channels }) => {
							const ids = channels.map((channel) => channel.id);
							const serverChecked = ids.every((id) => selected.has(id));
							return (
								<section key={server.id} className="settings-discord-group">
									<label className="settings-list-row settings-discord-server">
										<input type="checkbox" checked={serverChecked} onChange={() => toggle(ids, !serverChecked)} />
										<span>{serverTitle(server)}</span>
									</label>
									{channels.map((channel) => (
										<label key={channel.id} className="settings-list-row settings-discord-channel">
											<input type="checkbox" checked={selected.has(channel.id)} onChange={() => toggle([channel.id], !selected.has(channel.id))} />
											<span className="settings-discord-name">{channelLabel(channel)}</span>
											{channel.kind === "thread" ? <span className="settings-discord-tag">{t("settingsSources.discord.thread")}</span> : null}
											<span className="settings-list-meta">{t("settingsSources.discord.messages", { count: channel.messages.toLocaleString() })}</span>
										</label>
									))}
								</section>
							);
						})}
					</div>
				</>
			) : null}
			<ModalActions>
				<button type="button" className="linear-btn" onClick={onCancel}>{t("common.cancel")}</button>
				<button type="button" className="linear-btn settings-btn-primary" disabled={saving || selected.size === 0} onClick={() => void confirm()}>
					{editing ? t("settingsSources.discord.save") : t("settingsSources.discord.connect", { count: selected.size })}
				</button>
			</ModalActions>
		</ModalShell>
	);
}
