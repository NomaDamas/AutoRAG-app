/**
 * An app's own page before it is connected (Settings → 연결된 앱 → a card), laid out like an integration page: a
 * breadcrumb back to the gallery, the app's icon, name and what it brings into search, what it needs, and exactly one
 * action. Nothing is typed: the connection takes the template's own name (a free one when that is taken), and a
 * messenger picks the chats it reads right here.
 */

import { useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, ExternalLink } from "lucide-react";
import type { AutoRagConfigSnapshot, JsonValue } from "../../../../shared/settings-contract";
import { CHAT_PICKER_TYPES, type ChatAppProbe } from "../../../../shared/chat-channels";
import { newDatasourceEntry } from "../../../../shared/datasource-defaults";
import { canonicalDatasourceTemplate, defaultConnectionAlias } from "../../../../shared/datasource-template";
import { datasourceSupported } from "../../../../shared/messenger-platform";
import { t } from "../../../../shared/i18n/core";
import { hostPlatform } from "../../lib/shortcuts";
import { cn } from "../../lib/cn";
import { buttonClass } from "../primitives/button";
import { appDownloadUrl, templateLabel, templateMeta } from "./datasourceTemplates";
import { ChatPicker, chatNoun } from "./ChatPicker";
import { SourceIcon } from "./SourceIcon";
import { asRecord } from "./configSupport";

const settings = window.autorag.settings;

/** The template's own connection name, or `<name>-2`, `-3`, … when a connection already uses it. */
function freeAlias(snapshot: AutoRagConfigSnapshot, template: string): string {
	const taken = new Set(Object.keys(asRecord(snapshot.config.datasources) ?? {}));
	const base = defaultConnectionAlias(template);
	if (!taken.has(base)) return base;
	let n = 2;
	while (taken.has(`${base}-${n}`)) n += 1;
	return `${base}-${n}`;
}

function openUrl(url: string): void {
	const open = window.autorag?.fs?.openUrl;
	if (typeof open === "function") void open(url);
}

export function ConnectAppPage({
	snapshot,
	onSaved,
	template,
	onConnected,
	onBack,
}: {
	readonly snapshot: AutoRagConfigSnapshot;
	readonly onSaved: (next: AutoRagConfigSnapshot) => void;
	readonly template: string;
	readonly onConnected: (alias: string) => void;
	readonly onBack: () => void;
}): ReactElement {
	useTranslation();
	const kind = canonicalDatasourceTemplate(template);
	const name = templateLabel(kind);
	const meta = templateMeta(kind);
	const platform = hostPlatform();
	const supported = datasourceSupported(kind, platform);
	const downloadUrl = appDownloadUrl(kind, platform);
	const isChat = CHAT_PICKER_TYPES.has(kind);
	const noun = chatNoun(kind);
	const [probe, setProbe] = useState<ChatAppProbe | null>(null);
	const [chats, setChats] = useState<{ readonly ids: string[]; readonly picked: number; readonly listed: number | null }>({ ids: [], picked: 0, listed: null });
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);

	useEffect(() => {
		if (!isChat) return;
		let live = true;
		void settings.chatProbe(kind).then(
			(next) => {
				if (live) setProbe(next);
			},
			() => {
				if (live) setProbe({ appInstalled: null });
			},
		);
		return () => {
			live = false;
		};
	}, [isChat, kind]);

	const appMissing = isChat && probe?.appInstalled === false;
	const pickerShown = isChat && probe !== null && !appMissing;
	/** A list that came back empty (nothing archived yet) connects every chat; a list with chats needs a pick. */
	const pickReady = !isChat || (pickerShown && chats.listed !== null && (chats.listed === 0 || chats.picked > 0));

	async function connect(): Promise<void> {
		setBusy(true);
		setProblem(null);
		try {
			const alias = freeAlias(snapshot, kind);
			const entry: Record<string, JsonValue> = { ...newDatasourceEntry(kind, alias), ...(chats.ids.length > 0 ? { channels: { ids: chats.ids } } : {}) };
			onSaved(await settings.configSet(["datasources", alias], entry));
			onConnected(alias);
		} catch (cause) {
			setProblem(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	}

	const primary = appMissing ? (
		<button type="button" className={cn("linear-btn settings-btn-primary settings-connect-primary", buttonClass({ size: "md" }))} disabled={downloadUrl === undefined} onClick={() => downloadUrl !== undefined && openUrl(downloadUrl)}>
			{t("settingsSources.connect.install", { name })}
			<ExternalLink size={13} aria-hidden="true" focusable="false" />
		</button>
	) : (
		<button
			type="button"
			className={cn("linear-btn settings-btn-primary settings-connect-primary", buttonClass({ size: "md" }))}
			disabled={!supported || busy || !pickReady}
			onClick={() => void connect()}
		>
			{chats.picked > 0
				? t(noun === "channels" ? "settingsSources.chats.connectChannels" : "settingsSources.chats.connectChats", { count: chats.picked })
				: t("settingsSources.connect.connect")}
		</button>
	);

	return (
		<div className="settings-connect" data-template={kind}>
			<nav className="settings-connect-crumb" aria-label={t("settingsSources.connect.crumbAria")}>
				<button type="button" onClick={onBack}>{t("settingsSources.apps.title")}</button>
				<ChevronRight size={13} aria-hidden="true" focusable="false" />
				<span aria-current="page">{name}</span>
			</nav>
			<header className="settings-connect-head">
				<SourceIcon type={kind} label={name} large />
				<div className="settings-connect-title">
					<h1 className="linear-title">{name}</h1>
					{meta !== undefined ? <p className="linear-desc">{t(meta.summary)}</p> : null}
				</div>
				{primary}
			</header>
			{problem !== null ? <div className="settings-error" role="alert">{problem}</div> : null}
			<dl className="settings-connect-facts">
				{downloadUrl !== undefined ? (
					<div>
						<dt>{t("settingsSources.connect.needsName")}</dt>
						<dd>
							{t("settingsSources.connect.needsApp", { name })}
							{isChat && probe?.appInstalled === true ? <span className="settings-connect-ok"> · {t("settingsSources.connect.appInstalled")}</span> : null}
							{appMissing ? <span className="settings-connect-warn"> · {t("settingsSources.connect.appMissing")}</span> : null}
						</dd>
					</div>
				) : null}
				<div>
					<dt>{t("settingsSources.connect.readName")}</dt>
					<dd>{t("settingsSources.connect.readOnly")}</dd>
				</div>
				{!supported ? (
					<div>
						<dt>{t("settingsSources.connect.availabilityName")}</dt>
						<dd className="settings-connect-warn">{t("settingsSources.connect.notHere")}</dd>
					</div>
				) : null}
			</dl>
			{pickerShown ? (
				<section className="settings-connect-section">
					<h2 className="settings-connect-section-title">{t(noun === "channels" ? "settingsSources.chats.channelsRow" : "settingsSources.chats.chatsRow")}</h2>
					<p className="linear-section-desc">
						{t(kind === "discord" ? "settingsSources.chats.descServers" : kind === "slack" ? "settingsSources.chats.descWorkspaces" : "settingsSources.chats.descChats")}
					</p>
					<ChatPicker type={kind} initialIds={[]} onChange={(ids, picked, listed) => setChats({ ids, picked, listed })} />
				</section>
			) : null}
		</div>
	);
}
