/**
 * The phone's own settings pages: 내 계정, 요금제, 일반, AI and 인덱싱 as plain rows.
 *
 * A phone changes the few settings a person reaches for away from the desk, one row each: a value that is read, a
 * switch, a choice that rises as a sheet, or a line of text that is edited in an alert. Each row writes the same
 * store the desktop page does (the app preferences or the shared config), so the two never disagree. Everything else
 * a desktop page holds stays on the desktop.
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { AccountStatus } from "../../../shared/account-contract";
import { useTranslation } from "../../../shared/i18n";
import { modelConfigUpdates } from "../../../shared/model-config";
import { readScheduleSettings, scheduleUpdates } from "../../../shared/refresh-schedule-settings";
import type { AppSettings, ProviderSummary } from "../../../shared/settings-contract";
import { PhoneChoiceSheet, phoneFrameOf, type PhoneChoice } from "../components/primitives/PhoneSheet";
import { asRecord, boolOf, getAt, listOf, listUpdate, stringOf, useConfigWriter } from "../components/settings/configSupport";
import { useSettingsData } from "../components/SettingsView";
import { Alert } from "./overlays";
import { Cell, Section, Switch } from "./parts";

/** The settings pages the phone draws itself. Any other page a link names is the desktop's, hosted. */
export const PHONE_SETTINGS_PAGES = ["account", "plan", "general", "ai", "indexing"] as const;
export type PhoneSettingsPageId = (typeof PHONE_SETTINGS_PAGES)[number];

export function isPhoneSettingsPage(id: string): id is PhoneSettingsPageId {
	return (PHONE_SETTINGS_PAGES as readonly string[]).includes(id);
}

/** Each interface language in its own name, so it can be found whatever language the app is in. */
const LANGUAGES: readonly PhoneChoice[] = [
	{ value: "ko", label: "한국어" },
	{ value: "en", label: "English" },
	{ value: "ja", label: "日本語" },
	{ value: "zh", label: "简体中文" },
];

const PLAN_LABEL: Readonly<Record<string, string>> = { free: "Free", air: "Air", pro: "Pro", max: "Max" };

/** The two windows the 인덱싱 시간 sheet offers by name; any other window the desktop set is listed as its hours. */
const NIGHT = { start: "00:00", end: "06:00" };
const OFF_HOURS = { start: "18:00", end: "09:00" };

interface Choice {
	readonly title: string;
	readonly value: string;
	readonly options: readonly PhoneChoice[];
	readonly onChoose: (value: string) => void;
}

interface TextEdit {
	readonly title: string;
	readonly text: string;
	readonly value: string;
	readonly onSave: (value: string) => void;
}

export function PhoneSettingsPage({ page, account, machine, onSignOut, onError }: {
	readonly page: PhoneSettingsPageId;
	readonly account: AccountStatus | null;
	readonly machine: string;
	readonly onSignOut: () => void;
	readonly onError: (message: string) => void;
}): ReactElement {
	const { t, i18n } = useTranslation();
	const data = useSettingsData();
	const { run, error } = useConfigWriter(data.saveSnapshot);
	const root = useRef<HTMLDivElement>(null);
	const [choice, setChoice] = useState<Choice | null>(null);
	const [edit, setEdit] = useState<TextEdit | null>(null);
	const [confirmSignOut, setConfirmSignOut] = useState(false);
	const [providers, setProviders] = useState<readonly ProviderSummary[]>([]);

	useEffect(() => {
		if (error !== null) onError(error);
	}, [error, onError]);
	useEffect(() => {
		if (data.error !== null) onError(data.error);
	}, [data.error, onError]);
	useEffect(() => {
		if (page !== "ai") return;
		void window.autorag.settings.providersList().then(setProviders, () => undefined);
	}, [page]);

	const app = data.appSettings;
	const config = data.snapshot?.config ?? null;
	const setApp = (patch: Partial<AppSettings>): void => {
		void window.autorag.settings.set(patch).then(data.changeAppSettings, (cause: unknown) => onError(cause instanceof Error ? cause.message : String(cause)));
	};
	const models = useMemo(() => providers.filter((provider) => provider.authConfigured).flatMap((provider) => provider.models.map((model) => ({ provider, model }))), [providers]);

	if (data.loading || app === null || config === null) return <p className="phone-empty">{t("mobile.set.loading")}</p>;

	const pick = (title: string, value: string, options: readonly PhoneChoice[], onChoose: (value: string) => void): ReactElement => (
		<Cell key={title} title={title} value={options.find((option) => option.value === value)?.label ?? t("settingsCore.common.notSet")} onClick={() => setChoice({ title, value, options, onChoose })} testId="phone-set-pick" />
	);
	const toggle = (title: string, checked: boolean, onChange: (next: boolean) => void, hint?: string): ReactElement => (
		<Cell key={title} title={title} subtitle={hint} chevron={false} tail={<Switch checked={checked} label={title} onChange={onChange} />} testId="phone-set-switch" />
	);
	const info = (title: string, value: string): ReactElement => <Cell key={title} title={title} value={value} testId="phone-set-info" />;

	let rows: ReactElement[] = [];
	if (page === "account") {
		const snapshot = account?.account ?? null;
		rows = [
			info(t("mobile.set.email"), snapshot?.email ?? t("mobile.settingsHub.signedOut")),
			info(t("mobile.set.machine", { machine }), location.host),
			...(account?.state === "signedIn" ? [<Cell key="signOut" title={t("settingsCore.account.signOut")} tone="danger" chevron={false} onClick={() => setConfirmSignOut(true)} testId="phone-set-signout" />] : []),
		];
	} else if (page === "plan") {
		const snapshot = account?.account ?? null;
		const percent = snapshot === null || snapshot.creditsLimitCents <= 0 ? null : Math.min(100, Math.round((snapshot.creditsUsedCents / snapshot.creditsLimitCents) * 100));
		rows = [
			info(t("mobile.set.currentPlan"), snapshot === null ? t("mobile.settingsHub.signedOut") : (PLAN_LABEL[snapshot.plan] ?? snapshot.plan)),
			...(percent === null ? [] : [info(t("mobile.set.usage"), `${percent}%`)]),
			...(snapshot?.periodEnd == null ? [] : [info(t(snapshot.cancelScheduled ? "mobile.set.endsOn" : "mobile.set.renewsOn"), new Date(snapshot.periodEnd).toLocaleDateString(i18n.language, { year: "numeric", month: "long", day: "numeric" }))]),
		];
	} else if (page === "general") {
		rows = [
			pick(t("mobile.set.language"), app.language, LANGUAGES, (language) => setApp({ language: language as AppSettings["language"] })),
			pick(t("settingsCore.general.appearanceName"), app.appearance, [
				{ value: "light", label: t("settingsCore.general.appearanceLight") },
				{ value: "dark", label: t("settingsCore.general.appearanceDark") },
			], (appearance) => setApp({ appearance: appearance as AppSettings["appearance"] })),
			toggle(t("mobile.set.hiddenFiles"), app.showHiddenFiles, (showHiddenFiles) => setApp({ showHiddenFiles })),
		];
	} else if (page === "ai") {
		const model = asRecord(getAt(config, ["model"]));
		const current = `${stringOf(model?.provider)}\u0000${stringOf(model?.id)}`;
		const currentName = stringOf(model?.name) || stringOf(model?.id);
		const options: PhoneChoice[] = models.map(({ provider, model: entry }) => ({ value: `${provider.id}\u0000${entry.id}`, label: entry.name.trim() || entry.id, description: provider.name }));
		// A model set on the desktop from a service that is not connected now is still what answers: it stays listed.
		if (currentName.length > 0 && !options.some((option) => option.value === current)) options.unshift({ value: current, label: currentName });
		const web = getAt(config, ["webSearch"]);
		const webObject = asRecord(web) ?? {};
		const webOn = web === undefined ? true : web !== false && boolOf(webObject.enabled) !== false;
		rows = [
			pick(t("mobile.set.answerModel"), current, options, (value) => {
				const found = models.find(({ provider, model: entry }) => `${provider.id}\u0000${entry.id}` === value);
				if (found !== undefined) void run(modelConfigUpdates(found.model));
			}),
			toggle(t("mobile.set.webSearch"), webOn, (next) => void run([{ path: ["webSearch"], value: { ...webObject, enabled: next } }]), t("mobile.set.webSearchHint")),
		];
	} else {
		const schedule = readScheduleSettings(config);
		const windowKey = `${schedule.start}-${schedule.end}`;
		const named = [NIGHT, OFF_HOURS].some((window) => `${window.start}-${window.end}` === windowKey);
		const timeOptions: PhoneChoice[] = [
			{ value: "always", label: t("mobile.set.timeAlways") },
			{ value: `${NIGHT.start}-${NIGHT.end}`, label: t("mobile.set.timeNight") },
			{ value: `${OFF_HOURS.start}-${OFF_HOURS.end}`, label: t("mobile.set.timeOffHours") },
			...(schedule.windowEnabled && !named ? [{ value: windowKey, label: `${schedule.start} ~ ${schedule.end}` }] : []),
		];
		const excluded = listOf(getAt(config, ["excludePaths"]));
		const excludedText = excluded.join(", ");
		rows = [
			toggle(t("mobile.set.acOnly"), schedule.acOnly, (acOnly) => void run(scheduleUpdates({ ...schedule, acOnly }))),
			pick(t("mobile.set.indexTime"), schedule.windowEnabled ? windowKey : "always", timeOptions, (value) => {
				if (value === "always") {
					void run(scheduleUpdates({ ...schedule, windowEnabled: false }));
					return;
				}
				const [start, end] = value.split("-");
				if (start !== undefined && end !== undefined) void run(scheduleUpdates({ ...schedule, windowEnabled: true, start, end }));
			}),
			<Cell
				key="exclude"
				title={t("mobile.set.exclude")}
				subtitle={excluded.length === 0 ? t("mobile.set.excludeNone") : excludedText}
				onClick={() => setEdit({
					title: t("mobile.set.exclude"),
					text: t("mobile.set.excludeHint"),
					value: excludedText,
					onSave: (value) => void run([listUpdate("excludePaths", [...new Set(value.split(/[,\n]/u).map((item) => item.trim()).filter((item) => item.length > 0))])]),
				})}
				testId="phone-set-text"
			/>,
		];
	}

	const frame = choice === null ? null : phoneFrameOf(root.current);
	return (
		<div ref={root} className="phone-set-page" data-testid="phone-set-page" data-page={page}>
			<Section>{rows}</Section>
			{choice !== null && frame !== null ? (
				<PhoneChoiceSheet frame={frame} title={choice.title} closeLabel={t("common.cancel")} options={choice.options} value={choice.value} onChoose={choice.onChoose} onClose={() => setChoice(null)} testId="phone-set-sheet" />
			) : null}
			{edit === null ? null : (
				<Alert title={edit.title} text={edit.text} input={edit.value} okLabel={t("common.save")} cancelLabel={t("common.cancel")} onCancel={() => setEdit(null)} onOk={(value) => {
					setEdit(null);
					edit.onSave(value);
				}} />
			)}
			{confirmSignOut ? (
				<Alert title={t("mobile.set.signOutTitle")} text={t("mobile.set.signOutBody", { machine })} okLabel={t("settingsCore.account.signOut")} cancelLabel={t("common.cancel")} danger onCancel={() => setConfirmSignOut(false)} onOk={() => {
					setConfirmSignOut(false);
					onSignOut();
				}} />
			) : null}
		</div>
	);
}
