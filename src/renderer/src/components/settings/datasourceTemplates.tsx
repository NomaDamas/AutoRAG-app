/**
 * Datasource template catalogue and connector field editors.
 *
 * The template metadata (`TEMPLATES` / `TEMPLATE_BY_ID`) describes every
 * built-in source's name, summary, polling and the few fields a person sets; the
 * `ConnectorFieldInput` family renders those field specs. Extracted from the
 * retired full `DatasourceSettings` panel so the new Settings IA can reuse the
 * catalogue and editors without the legacy management UI.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { LocaleKey } from "../../../../shared/i18n/core";
import { canonicalDatasourceTemplate, isImpliedConnectionAlias } from "../../../../shared/datasource-template";
import { t as translate } from "../../../../shared/i18n/core";
import { isJsonObject } from "../../../../shared/settings-contract";

/* ------------------------------------------------------------- field schema -- */

export type FieldKind = "text" | "boolean" | "stringList" | "pathList" | "feeds";

export interface FieldSpec {
	readonly key: string;
	readonly label: LocaleKey;
	readonly kind: FieldKind;
	readonly hint?: LocaleKey;
	readonly placeholder?: string;
	/** Effective factory default for a boolean leaf when the key is absent. */
	readonly defaultValue?: boolean;
}

export interface TemplateMeta {
	readonly id: string;
	/** The name shown when `labelKey` is absent: a product or program name that is not translated. */
	readonly label: string;
	/** A translated name, for a source a person knows by what it is rather than by a program name. */
	readonly labelKey?: LocaleKey;
	readonly summary: LocaleKey;
	/** Whether the factory forwards `pollingIntervalMs`. */
	readonly polling: boolean;
	/**
	 * What a person sets on the connection's page: only what tells the connection what to read (a folder, repos, feeds).
	 * Runtime knobs (binary paths, timeouts, buffers, environment) and what a messenger finds on its own stay at their
	 * defaults; the Settings assistant can still set any connector field.
	 */
	readonly fields: readonly FieldSpec[];
}

export const TEMPLATES: readonly TemplateMeta[] = [
	{ id: "telegram", label: "Telegram", summary: "settingsSources.templates.telegram.summary", polling: true, fields: [] },
	{ id: "whatsapp", label: "WhatsApp", summary: "settingsSources.templates.whatsapp.summary", polling: true, fields: [] },
	{ id: "slack", label: "Slack", summary: "settingsSources.templates.slack.summary", polling: true, fields: [] },
	{ id: "teams", label: "Microsoft Teams", summary: "settingsSources.templates.teams.summary", polling: true, fields: [] },
	{ id: "discord", label: "Discord", summary: "settingsSources.templates.discord.summary", polling: true, fields: [] },
	{ id: "clawgallery", label: "ClawGallery", summary: "settingsSources.templates.clawgallery.summary", polling: true, fields: [{ key: "path", label: "settingsSources.fields.vaultPath", kind: "text" }] },
	{ id: "notion", label: "Notion", summary: "settingsSources.templates.notion.summary", polling: true, fields: [] },
	{ id: "lark", label: "Lark", summary: "settingsSources.templates.lark.summary", polling: false, fields: [] },
	{ id: "kakao", label: "KakaoTalk", summary: "settingsSources.templates.kakao.summary", polling: true, fields: [] },
	{ id: "github", label: "GitHub", summary: "settingsSources.templates.github.summary", polling: true, fields: [{ key: "repos", label: "settingsSources.fields.repos", kind: "stringList", placeholder: "owner/repo" }] },
	{ id: "github-gist", label: "GitHub Gist", summary: "settingsSources.templates.githubGist.summary", polling: true, fields: [] },
	{ id: "cloud-drive", label: "Cloud Drive", summary: "settingsSources.templates.cloudDrive.summary", polling: true, fields: [] },
	{ id: "mailcrawl", label: "Mail", summary: "settingsSources.templates.mailcrawl.summary", polling: true, fields: [{ key: "paths", label: "settingsSources.fields.mailPaths", kind: "pathList" }] },
	{ id: "obsidian", label: "Obsidian", summary: "settingsSources.templates.obsidian.summary", polling: true, fields: [{ key: "vaultPath", label: "settingsSources.fields.vaultPath", kind: "text" }] },
	{ id: "rss", label: "RSS / News", summary: "settingsSources.templates.rss.summary", polling: true, fields: [{ key: "feeds", label: "settingsSources.fields.feeds", kind: "feeds" }] },
	{ id: "nogon", label: "Browser history", labelKey: "settingsSources.templates.nogon.name", summary: "settingsSources.templates.nogon.summary", polling: false, fields: [] },
	// The product name the user sees; "wombat" is the CLI behind it.
	{ id: "wombat", label: "AI Sessions", summary: "settingsSources.templates.wombat.summary", polling: true, fields: [{ key: "agents", label: "settingsSources.fields.agents", kind: "stringList", placeholder: "claude-code", hint: "settingsSources.fields.hint.agents" }] },
	{ id: "calendar", label: "Apple Calendar & Reminders", summary: "settingsSources.templates.calendar.summary", polling: false, fields: [{ key: "requireWriteConfirmation", label: "settingsSources.fields.requireWriteConfirmation", kind: "boolean", defaultValue: true, hint: "settingsSources.fields.hint.requireWriteConfirmation" }] },
	{ id: "spotlight", label: "Spotlight", summary: "settingsSources.templates.spotlight.summary", polling: false, fields: [] },
];

export const TEMPLATE_BY_ID: Readonly<Record<string, TemplateMeta>> = Object.fromEntries(TEMPLATES.map((template) => [template.id, template]));

/** The template a stored `type` resolves to; a type written before a rename (`hister`) finds its renamed template. */
export function templateMeta(type: string): TemplateMeta | undefined {
	return TEMPLATE_BY_ID[canonicalDatasourceTemplate(type)];
}

/** The template's product name ("Slack"); the bare type when no template carries it. */
export function templateLabel(type: string): string {
	const meta = templateMeta(type);
	if (meta === undefined) return type;
	return meta.labelKey === undefined ? meta.label : translate(meta.labelKey);
}

/** The connection's kind ("Slack"); the alias only joins it when it tells two connections of one kind apart. */
export function sourceTitle(row: { readonly id: string; readonly type: string }): string {
	const label = templateLabel(row.type);
	return isImpliedConnectionAlias(row.type, row.id) ? label : `${label} · ${row.id}`;
}

/* -------------------------------------------------------- shared constants -- */

const ROW_STACK: React.CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-6)" };

/* ---------------------------------------------------------------- helpers -- */

function clone<T>(value: T): T {
	return structuredClone(value);
}

function asStringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/* -------------------------------------------------------------- editors -- */

export function ConnectorFieldInput({ field, value, onChange }: { readonly field: FieldSpec; readonly value: unknown; readonly onChange: (value: unknown) => void }): ReactElement {
	const { t } = useTranslation();
	switch (field.kind) {
		case "stringList":
		case "pathList":
			return (
				<ListEditor
					value={asStringArray(value)}
					onChange={(next) => onChange(next.length === 0 ? undefined : next)}
					ariaLabel={t(field.label)}
					{...(field.placeholder === undefined ? {} : { placeholder: field.placeholder })}
				/>
			);
		case "feeds":
			return <FeedsEditor value={value} onChange={onChange} />;
		default:
			return (
				<input
					className="settings-source-desc__input"
					aria-label={t(field.label)}
					value={typeof value === "string" ? value : ""}
					placeholder={field.placeholder}
					onChange={(event) => onChange(event.target.value.length === 0 ? undefined : event.target.value)}
				/>
			);
	}
}

function ListEditor({
	value,
	onChange,
	placeholder,
	ariaLabel,
}: {
	readonly value: readonly string[];
	readonly onChange: (next: string[]) => void;
	readonly placeholder?: string;
	readonly ariaLabel?: string;
}): ReactElement {
	const { t } = useTranslation();
	return (
		<div style={ROW_STACK}>
			{value.map((item, index) => (
				<div key={index} style={{ display: "flex", gap: "var(--space-6)" }}>
					<input
						className="settings-source-desc__input"
						aria-label={ariaLabel === undefined ? undefined : t("settingsSources.fields.list.itemAt", { label: ariaLabel, index: index + 1 })}
						value={item}
						{...(placeholder === undefined ? {} : { placeholder })}
						onChange={(event) => {
							const next = value.slice();
							next[index] = event.target.value;
							onChange(next);
						}}
					/>
					<button
						type="button"
						className="linear-btn"
						aria-label={ariaLabel === undefined ? t("settingsSources.fields.list.removeItem") : t("settingsSources.fields.list.removeItemAt", { label: ariaLabel, index: index + 1 })}
						onClick={() => onChange(value.filter((_, i) => i !== index))}
					>
						–
					</button>
				</div>
			))}
			<button type="button" className="linear-btn" aria-label={ariaLabel === undefined ? t("settingsSources.fields.list.addItem") : t("settingsSources.fields.list.addItemWith", { label: ariaLabel })} onClick={() => onChange([...value, ""])}>
				{t("settingsSources.fields.list.addLabel")}
			</button>
		</div>
	);
}

interface FeedRow {
	readonly id: number;
	readonly record: Record<string, unknown>;
}


function feedRows(value: unknown, counter: { current: number }): FeedRow[] {
	if (!Array.isArray(value)) return [];
	return value.filter(isJsonObject).map((feed) => {
		counter.current += 1;
		return { id: counter.current, record: clone(feed as Record<string, unknown>) };
	});
}


function FeedsEditor({ value, onChange }: { readonly value: unknown; readonly onChange: (next: unknown) => void }): ReactElement {
	const { t } = useTranslation();
	const idRef = useRef(0);
	const [rows, setRows] = useState<FeedRow[]>(() => feedRows(value, idRef));
	const lastEmitted = useRef<string | null>(null);

	useEffect(() => {
		// Re-sync only when the stored feeds differ from what we last emitted
		// (load/reset or an external edit); in-progress rows must survive.
		if (JSON.stringify(value ?? null) === lastEmitted.current) return;
		setRows(feedRows(value, idRef));
	}, [value]);

	const apply = (next: FeedRow[]): void => {
		setRows(next);
		const cleaned = next
			.map((row) => {
				const record = clone(row.record);
				const url = typeof record.url === "string" ? record.url : "";
				const category = typeof record.category === "string" ? record.category : "";
				if (url.length > 0) record.url = url;
				else delete record.url;
				if (category.length > 0) record.category = category;
				else delete record.category;
				return record;
			})
			.filter((record) => Object.keys(record).length > 0);
		const emitted = cleaned.length === 0 ? undefined : cleaned;
		lastEmitted.current = JSON.stringify(emitted ?? null);
		onChange(emitted);
	};

	const setFeedField = (index: number, key: "url" | "category", next: string): void => {
		apply(
			rows.map((row, i) => {
				if (i !== index) return row;
				const record = clone(row.record);
				if (next.length > 0) record[key] = next;
				else delete record[key];
				return { ...row, record };
			}),
		);
	};

	return (
		<div style={ROW_STACK}>
			{rows.map((row, index) => (
				<div key={row.id} style={{ display: "flex", gap: "var(--space-6)" }}>
					<input
						className="settings-source-desc__input"
						aria-label={t("settingsSources.fields.feedsAria.urlAria", { index: index + 1 })}
						placeholder="https://example.com/feed.xml"
						value={typeof row.record.url === "string" ? row.record.url : ""}
						onChange={(event) => setFeedField(index, "url", event.target.value)}
					/>
					<input
						className="settings-source-desc__input"
						aria-label={t("settingsSources.fields.feedsAria.categoryAria", { index: index + 1 })}
						placeholder="category"
						style={{ maxWidth: 140 }}
						value={typeof row.record.category === "string" ? row.record.category : ""}
						onChange={(event) => setFeedField(index, "category", event.target.value)}
					/>
					<button
						type="button"
						className="linear-btn"
						aria-label={t("settingsSources.fields.feedsAria.removeAt", { index: index + 1 })}
						onClick={() => apply(rows.filter((_, i) => i !== index))}
					>
						–
					</button>
				</div>
			))}
			<button
				type="button"
				className="linear-btn"
				aria-label={t("settingsSources.fields.feedsAria.addAria")}
				onClick={() => apply([...rows, { id: (idRef.current += 1), record: {} }])}
			>
				{t("settingsSources.fields.feedsAria.addLabel")}
			</button>
		</div>
	);
}

/** Official download pages the app links to when a connector needs a desktop app. */
const TEMPLATE_APP_URLS: Readonly<Record<string, string>> = {
	telegram: "https://macos.telegram.org/",
	whatsapp: "https://www.whatsapp.com/download/mac",
	slack: "https://slack.com/downloads/mac",
	teams: "https://www.microsoft.com/en-us/microsoft-teams/download-app",
	discord: "https://discord.com/download",
	notion: "https://www.notion.com/desktop",
	lark: "https://www.larksuite.com/download",
	kakao: "https://apps.apple.com/kr/app/kakaotalk/id869223134",
	obsidian: "https://obsidian.md/download",
};

/** The same pages for Windows where the Mac one is a different link (`slack.com/downloads/windows`). */
const WINDOWS_APP_URLS: Readonly<Record<string, string>> = {
	telegram: "https://desktop.telegram.org/",
	whatsapp: "https://www.whatsapp.com/download",
	slack: "https://slack.com/downloads/windows",
};

export function appDownloadUrl(type: string, platform: string): string | undefined {
	return (platform === "win32" ? WINDOWS_APP_URLS[type] : undefined) ?? TEMPLATE_APP_URLS[type];
}
