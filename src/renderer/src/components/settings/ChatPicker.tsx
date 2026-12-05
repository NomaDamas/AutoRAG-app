/**
 * The chat picker, inline on a messenger's connect page and on its connection's page. It asks the main process for the
 * chats the messenger's app on this computer holds, and reports the allowlist the ticked ones become (`chatAllowlist`)
 * to the page, which owns the one button that saves it. Nothing here talks to the messenger.
 *
 * Discord servers and Slack workspaces come first, folded: ticking one takes every channel in it and opens it, so single
 * channels can be left out; its box shows "some" when only part of it is ticked. Telegram, WhatsApp and KakaoTalk have
 * no such level, so their rooms are one list.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Loader2 } from "lucide-react";
import { chatAllowlist, chatSelectionFromAllowlist, UNGROUPED, type ChatGroup, type ChatListResult, type ChatOption } from "../../../../shared/chat-channels";
import { t } from "../../../../shared/i18n/core";
import { templateLabel } from "./datasourceTemplates";

const settings = window.autorag.settings;
/** One empty list for every render before the chats arrive, so the report below runs only when they change. */
const NO_GROUPS: readonly ChatGroup[] = [];

export function chatNoun(type: string): "channels" | "chats" {
	return type === "discord" || type === "slack" ? "channels" : "chats";
}

function groupTitle(type: string, group: ChatGroup): string {
	if (group.dm) return t("settingsSources.chats.directMessages");
	if (group.name !== null) return group.name;
	const workspace = type === "slack";
	const named = group.channels.filter((chat) => chat.kind === "channel" && chat.name !== null).slice(0, 3);
	if (named.length === 0) return t(workspace ? "settingsSources.chats.unnamedWorkspaceEmpty" : "settingsSources.chats.unnamedServerEmpty");
	const channels = named.map((chat) => `#${chat.name ?? ""}`).join(", ");
	return t(workspace ? "settingsSources.chats.unnamedWorkspace" : "settingsSources.chats.unnamedServer", { channels });
}

function chatLabel(chat: ChatOption): string {
	if (chat.name === null) return t(chat.kind === "chat" ? "settingsSources.chats.unnamedChat" : "settingsSources.chats.unnamedChannel");
	return chat.kind === "channel" ? `#${chat.name}` : chat.name;
}

/** A checkbox whose "some of it" state is set on the element, since React has no attribute for it. */
function TriStateBox({ checked, mixed, onChange }: { readonly checked: boolean; readonly mixed: boolean; readonly onChange: () => void }): ReactElement {
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (ref.current !== null) ref.current.indeterminate = mixed;
	}, [mixed]);
	return <input ref={ref} type="checkbox" checked={checked} onChange={onChange} />;
}

function ChatRow({ chat, checked, onToggle }: { readonly chat: ChatOption; readonly checked: boolean; readonly onToggle: () => void }): ReactElement {
	return (
		<label className="settings-list-row settings-chat-row">
			<input type="checkbox" checked={checked} onChange={onToggle} />
			<span className="settings-chat-name">
				<span className={chat.name === null ? "settings-chat-unnamed" : undefined}>{chatLabel(chat)}</span>
				{chat.preview !== null ? <small className="settings-chat-preview">“{chat.preview}”</small> : null}
			</span>
			{chat.kind === "thread" ? <span className="settings-chat-tag">{t("settingsSources.chats.thread")}</span> : null}
			<span className="settings-list-meta">{t("settingsSources.chats.messages", { count: chat.messages.toLocaleString() })}</span>
		</label>
	);
}

export function ChatPicker({
	type,
	initialIds,
	onChange,
}: {
	/** The messenger: `discord`, `slack`, `telegram`, `whatsapp` or `kakao`. */
	readonly type: string;
	/** The connection's current `channels.ids`; empty for a new connection. */
	readonly initialIds: readonly string[];
	/**
	 * The allowlist the ticks make and how many chats are ticked, whenever either changes; `listed` is how many the
	 * archive offers, null until it has answered.
	 */
	readonly onChange: (ids: string[], picked: number, listed: number | null) => void;
}): ReactElement {
	useTranslation();
	const [result, setResult] = useState<ChatListResult | null>(null);
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
	const [query, setQuery] = useState("");
	const [attempt, setAttempt] = useState(0);
	const report = useRef(onChange);
	report.current = onChange;
	const noun = chatNoun(type);
	const app = templateLabel(type);

	useEffect(() => {
		let live = true;
		setResult(null);
		settings.chatList(type).then(
			(next) => {
				if (!live) return;
				setResult(next);
				if (!next.ok) return;
				const ticked = chatSelectionFromAllowlist(next.groups, initialIds);
				setSelected(ticked);
				// A group that already has ticked chats opens, so a change of mind starts where it left off.
				setExpanded(new Set(next.groups.filter((group) => group.channels.some((chat) => ticked.has(chat.id))).map((group) => group.id)));
			},
			(cause: unknown) => {
				if (live) setResult({ ok: false, reason: "failed", detail: cause instanceof Error ? cause.message : String(cause) });
			},
		);
		return () => {
			live = false;
		};
		// `initialIds` seeds the ticks once per load; a retry reloads.
	}, [type, attempt]);

	const groups = result?.ok === true ? result.groups : NO_GROUPS;
	useEffect(() => {
		report.current(chatAllowlist(groups, selected), selected.size, groups === NO_GROUPS ? null : groups.reduce((sum, group) => sum + group.channels.length, 0));
	}, [groups, selected]);
	const needle = query.trim().toLowerCase();
	const matches = (group: ChatGroup, chat: ChatOption): boolean =>
		needle === "" || (group.id !== UNGROUPED && groupTitle(type, group).toLowerCase().includes(needle)) || [chat.name ?? "", chat.preview ?? ""].some((text) => text.toLowerCase().includes(needle));
	const visible = groups.map((group) => ({ group, chats: group.channels.filter((chat) => matches(group, chat)) })).filter((entry) => entry.chats.length > 0);
	const visibleIds = visible.flatMap((entry) => entry.chats.map((chat) => chat.id));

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

	function setOpen(groupId: string, open: boolean): void {
		setExpanded((previous) => {
			const next = new Set(previous);
			if (open) next.add(groupId);
			else next.delete(groupId);
			return next;
		});
	}

	const retry = (
		<button type="button" className="linear-btn" onClick={() => setAttempt((value) => value + 1)}>
			{t("settingsSources.chats.retry")}
		</button>
	);
	const allChecked = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
	return (
		<div className="settings-chat-picker" data-chat-type={type}>
			{result === null ? (
				<div className="settings-chat-status settings-chat-loading" role="status">
					<Loader2 size={16} className="animate-spin" aria-hidden="true" focusable="false" />
					<span>{t("settingsSources.chats.loading", { name: app })}</span>
				</div>
			) : null}
			{result !== null && !result.ok ? (
				<div className="settings-chat-status" role="alert">
					<p>
						{result.reason === "app-missing"
							? t("settingsSources.chats.errorAppMissing", { name: app })
							: result.reason === "tool-missing"
								? t("settingsSources.chats.errorToolMissing", { name: app })
								: t("settingsSources.chats.errorFailed", { detail: result.detail })}
					</p>
					{retry}
				</div>
			) : null}
			{result?.ok === true && groups.length === 0 ? (
				<div className="settings-chat-status">
					<p>{t(noun === "channels" ? "settingsSources.chats.emptyChannels" : "settingsSources.chats.emptyChats", { name: app })}</p>
					{retry}
				</div>
			) : null}
			{groups.length > 0 ? (
				<>
					<input
						type="search"
						className="settings-chat-search"
						value={query}
						placeholder={t(noun === "channels" ? "settingsSources.chats.searchChannels" : "settingsSources.chats.searchChats")}
						aria-label={t(noun === "channels" ? "settingsSources.chats.searchChannels" : "settingsSources.chats.searchChats")}
						onChange={(event) => setQuery(event.target.value)}
					/>
					<label className="settings-list-row settings-chat-all">
						<input type="checkbox" checked={allChecked} onChange={() => toggle(visibleIds, !allChecked)} />
						<span>{t("settingsSources.chats.selectAll")}</span>
					</label>
					<div className="settings-chat-list">
						{visible.map(({ group, chats }) => {
							if (group.id === UNGROUPED) return chats.map((chat) => <ChatRow key={chat.id} chat={chat} checked={selected.has(chat.id)} onToggle={() => toggle([chat.id], !selected.has(chat.id))} />);
							const ids = chats.map((chat) => chat.id);
							const tickedCount = ids.filter((id) => selected.has(id)).length;
							const groupChecked = tickedCount === ids.length;
							const open = needle !== "" || expanded.has(group.id);
							const title = groupTitle(type, group);
							return (
								<section key={group.id} className="settings-chat-group">
									<div className="settings-chat-group-head">
										<button
											type="button"
											className={open ? "settings-chat-expand is-open" : "settings-chat-expand"}
											aria-expanded={open}
											aria-label={t(open ? "settingsSources.chats.collapse" : "settingsSources.chats.expand", { name: title })}
											onClick={() => setOpen(group.id, !open)}
										>
											<ChevronRight size={14} aria-hidden="true" focusable="false" />
										</button>
										<label className="settings-list-row">
											<TriStateBox
												checked={groupChecked}
												mixed={tickedCount > 0 && !groupChecked}
												onChange={() => {
													toggle(ids, !groupChecked);
													if (!groupChecked) setOpen(group.id, true);
												}}
											/>
											<span className="settings-chat-name">{title}</span>
											<span className="settings-list-meta">
												{tickedCount > 0
													? t("settingsSources.chats.channelsPicked", { picked: tickedCount, count: ids.length })
													: t("settingsSources.chats.channelCount", { count: ids.length })}
											</span>
										</label>
									</div>
									{open ? chats.map((chat) => <ChatRow key={chat.id} chat={chat} checked={selected.has(chat.id)} onToggle={() => toggle([chat.id], !selected.has(chat.id))} />) : null}
								</section>
							);
						})}
					</div>
				</>
			) : null}
		</div>
	);
}
