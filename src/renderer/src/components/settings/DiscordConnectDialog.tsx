/**
 * The Discord channel picker: Settings → 연결된 앱 → Discord → 연결, and 채널 선택 on a Discord connection's page.
 * It asks the main process for the channels the Discord app on this computer holds, and hands back the allowlist the
 * ticked ones become (`discordAllowlist`). Nothing here talks to Discord.
 *
 * Servers come first, folded: ticking a server takes every channel in it and opens it, so single channels can be
 * left out; its box shows "some" when only part of it is ticked.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Loader2 } from "lucide-react";
import { discordAllowlist, discordSelectionFromAllowlist, type DiscordChannelOption, type DiscordChannelsResult, type DiscordServerOption } from "../../../../shared/discord-channels";
import { t } from "../../../../shared/i18n/core";
import { ModalActions, ModalShell } from "./SettingsKit";

const settings = window.autorag.settings;

function serverTitle(server: DiscordServerOption): string {
	if (server.dm) return t("settingsSources.discord.directMessages");
	if (server.name !== null) return server.name;
	const named = server.channels.filter((channel) => channel.kind === "channel" && channel.name !== null).slice(0, 3);
	if (named.length === 0) return t("settingsSources.discord.unnamedServerEmpty");
	return t("settingsSources.discord.unnamedServer", { channels: named.map((channel) => `#${channel.name ?? ""}`).join(", ") });
}

function channelLabel(channel: DiscordChannelOption): string {
	if (channel.name === null) return t("settingsSources.discord.unnamedChannel");
	return channel.kind === "channel" ? `#${channel.name}` : channel.name;
}

/** A checkbox whose "some of it" state is set on the element, since React has no attribute for it. */
function TriStateBox({ checked, mixed, onChange }: { readonly checked: boolean; readonly mixed: boolean; readonly onChange: () => void }): ReactElement {
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (ref.current !== null) ref.current.indeterminate = mixed;
	}, [mixed]);
	return <input ref={ref} type="checkbox" checked={checked} onChange={onChange} />;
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
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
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
				if (!next.ok) return;
				const ticked = discordSelectionFromAllowlist(next.servers, initialIds);
				setSelected(ticked);
				// A server that already has ticked channels opens, so a change of mind starts where it left off.
				setExpanded(new Set(next.servers.filter((server) => server.channels.some((channel) => ticked.has(channel.id))).map((server) => server.id)));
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
	const matches = (server: DiscordServerOption, channel: DiscordChannelOption): boolean =>
		needle === "" || serverTitle(server).toLowerCase().includes(needle) || [channel.name ?? "", channel.preview ?? ""].some((text) => text.toLowerCase().includes(needle));
	const visible = servers
		.map((server) => ({ server, channels: server.channels.filter((channel) => matches(server, channel)) }))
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

	function setOpen(serverId: string, open: boolean): void {
		setExpanded((previous) => {
			const next = new Set(previous);
			if (open) next.add(serverId);
			else next.delete(serverId);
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
			{result === null ? (
				<div className="settings-discord-status settings-discord-loading" role="status">
					<Loader2 size={16} className="animate-spin" aria-hidden="true" focusable="false" />
					<span>{t("settingsSources.discord.loading")}</span>
				</div>
			) : null}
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
							const tickedCount = ids.filter((id) => selected.has(id)).length;
							const serverChecked = tickedCount === ids.length;
							const open = needle !== "" || expanded.has(server.id);
							const title = serverTitle(server);
							return (
								<section key={server.id} className="settings-discord-group">
									<div className="settings-discord-server">
										<button
											type="button"
											className={open ? "settings-discord-expand is-open" : "settings-discord-expand"}
											aria-expanded={open}
											aria-label={t(open ? "settingsSources.discord.collapse" : "settingsSources.discord.expand", { name: title })}
											onClick={() => setOpen(server.id, !open)}
										>
											<ChevronRight size={14} aria-hidden="true" focusable="false" />
										</button>
										<label className="settings-list-row">
											<TriStateBox
												checked={serverChecked}
												mixed={tickedCount > 0 && !serverChecked}
												onChange={() => {
													toggle(ids, !serverChecked);
													if (!serverChecked) setOpen(server.id, true);
												}}
											/>
											<span className="settings-discord-name">{title}</span>
											<span className="settings-list-meta">
												{tickedCount > 0
													? t("settingsSources.discord.channelsPicked", { picked: tickedCount, count: ids.length })
													: t("settingsSources.discord.channelCount", { count: ids.length })}
											</span>
										</label>
									</div>
									{open
										? channels.map((channel) => (
												<label key={channel.id} className="settings-list-row settings-discord-channel">
													<input type="checkbox" checked={selected.has(channel.id)} onChange={() => toggle([channel.id], !selected.has(channel.id))} />
													<span className="settings-discord-name">
														<span className={channel.name === null ? "settings-discord-unnamed" : undefined}>{channelLabel(channel)}</span>
														{channel.preview !== null ? <small className="settings-discord-preview">“{channel.preview}”</small> : null}
													</span>
													{channel.kind === "thread" ? <span className="settings-discord-tag">{t("settingsSources.discord.thread")}</span> : null}
													<span className="settings-list-meta">{t("settingsSources.discord.messages", { count: channel.messages.toLocaleString() })}</span>
												</label>
											))
										: null}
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
