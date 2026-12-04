/**
 * Settings → 일반.
 *
 * App-level preferences write through `window.autorag.settings.set` (the same
 * store the Finder reads). The document languages (문서 언어) sit between 화면 and
 * 파일 and write the shared AutoRAG config; remote access has its own page
 * (`RemoteAccessPage`).
 */

import { errorReason } from "../../../../shared/error-reason";
import { useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { AppUpdateSnapshot } from "../../../../shared/update-contract";
import type { AppSettings, AutoRagConfigSnapshot } from "../../../../shared/settings-contract";
import { isAppLanguage } from "../../../../shared/language-contract";
import { LanguageSettings } from "./LanguageSettings";
import { ComponentVersionsRow } from "./ToolVersions";
import { QuickSearchSettingsSection } from "./QuickSearchSettings";
import { PlainDivider, PlainRow, PlainSection, SettingsPageHead } from "./SettingsKit";
import { SelectField } from "./SelectField";
import { Switch } from "../primitives/Switch";
import { hostPlatform } from "../../lib/shortcuts";

/** Each interface language in its own name, so it can be found whatever language the app is in. */
const APP_LANGUAGE_OPTIONS = [
	{ value: "ko", label: "한국어" },
	{ value: "en", label: "English" },
	{ value: "ja", label: "日本語" },
	{ value: "zh", label: "简体中文" },
] as const;

const autorag = window.autorag;
export function GeneralPage({
	appSettings,
	onAppSettingsChanged,
	onSettingsError,
	snapshot,
	onSaved,
}: {
	readonly appSettings: AppSettings;
	readonly onAppSettingsChanged: (settings: AppSettings) => void;
	readonly onSettingsError: (message: string) => void;
	readonly snapshot: AutoRagConfigSnapshot;
	readonly onSaved: (snapshot: AutoRagConfigSnapshot) => void;
}): ReactElement {
	const { t } = useTranslation();
	async function setApp(patch: Partial<AppSettings>): Promise<void> {
		try {
			onAppSettingsChanged(await autorag.settings.set(patch));
		} catch (cause) {
			// A rejected change (OS menu or default file manager registration failed) leaves the stored setting as it was.
			const message = cause instanceof Error ? cause.message : String(cause);
			const key = patch.defaultFileManager !== undefined || patch.defaultFileManagerInterceptReveal !== undefined
				? "settingsCore.general.defaultFileManagerError"
				: "settingsCore.general.osMenuError";
			onSettingsError(t(key, { error: errorReason(message) }));
		}
	}
	const quickSearch = typeof autorag.quickSearch?.status === "function";
	const platform = hostPlatform();
	const osMenu = platform === "darwin" || platform === "win32";
	const defaultFileManagerHint =
		platform === "win32" ? t("settingsCore.general.defaultFileManagerHintWin") : t("settingsCore.general.defaultFileManagerHintMac");
	const interceptName =
		platform === "win32"
			? t("settingsCore.general.defaultFileManagerInterceptReveal")
			: t("settingsCore.general.defaultFileManagerInterceptMac");
	const interceptHint =
		platform === "win32"
			? t("settingsCore.general.defaultFileManagerInterceptRevealHint")
			: t("settingsCore.general.defaultFileManagerInterceptMacHint");
	return (
		<>
			<SettingsPageHead title={t("settingsCore.nav.general")} />
			{/* Figma 416:12228: 기본 파일 관리자, 화면, 파일, 빠른 검색, 시작 및 업데이트, 개인정보; each a titled group of plain rows, ruled apart. */}
			<div className="plain-sections">
				{osMenu ? (
					<>
						<PlainSection title={t("settingsCore.general.defaultFileManagerSection")}>
							<PlainRow name={t("settingsCore.general.defaultFileManager")} hint={defaultFileManagerHint} anchor="default-file-manager">
								<Switch
									checked={appSettings.defaultFileManager}
									onChange={() => void setApp({ defaultFileManager: !appSettings.defaultFileManager })}
									ariaLabel={t("settingsCore.general.defaultFileManager")}
								/>
							</PlainRow>
							{appSettings.defaultFileManager ? (
								<PlainRow name={interceptName} hint={interceptHint} anchor="default-file-manager-intercept">
									<Switch
										checked={appSettings.defaultFileManagerInterceptReveal}
										onChange={() => void setApp({ defaultFileManagerInterceptReveal: !appSettings.defaultFileManagerInterceptReveal })}
										ariaLabel={interceptName}
									/>
								</PlainRow>
							) : null}
						</PlainSection>
						<PlainDivider />
					</>
				) : null}
				<PlainSection title={t("settingsCore.general.screenTitle")} alignTop>
					<PlainRow name={t("settingsCore.general.appearanceName")} hint={t("settingsCore.general.appearanceHint")}>
						<SelectField className="linear-select settings-plain-select" aria-label={t("settingsCore.general.appearanceName")} value={appSettings.appearance} options={[{ value: "light", label: t("settingsCore.general.appearanceLight") }, { value: "dark", label: t("settingsCore.general.appearanceDark") }]} onValueChange={(appearance) => {
							if (appearance === "light" || appearance === "dark") void setApp({ appearance });
						}} />
					</PlainRow>
					<PlainRow name={t("settingsCore.general.appLanguage")} hint={t("settingsCore.general.appLanguageHint")}>
						<SelectField className="linear-select settings-plain-select" aria-label={t("settingsCore.general.appLanguage")} value={appSettings.language} options={APP_LANGUAGE_OPTIONS} onValueChange={(language) => {
							if (isAppLanguage(language)) void setApp({ language });
						}} />
					</PlainRow>
				</PlainSection>
				<PlainDivider />
				{/* 문서 언어, once a page of its own: the languages Dazzi reads and searches documents in. */}
				<PlainSection title={t("settingsSources.reading.title")}>
					<LanguageSettings snapshot={snapshot} path={["languages"]} name={t("settingsSources.fields.docLanguages")} hint={t("settingsSources.reading.langHint")} onSaved={onSaved} fallback={["ko", "en"]} />
				</PlainSection>
				<PlainDivider />
				<PlainSection title={t("settingsCore.general.finderTitle")}>
					<PlainRow name={t("settingsCore.general.showHiddenFiles")} hint={t("settingsCore.general.showHiddenFilesHint")}>
						<Switch checked={appSettings.showHiddenFiles} onChange={() => void setApp({ showHiddenFiles: !appSettings.showHiddenFiles })} ariaLabel={t("settingsCore.general.showHiddenFiles")} />
					</PlainRow>
				</PlainSection>
				{quickSearch ? (
					<>
						<PlainDivider />
						<QuickSearchSettingsSection settings={appSettings.quickSearch} setApp={setApp} />
					</>
				) : null}
				<PlainDivider />
				<PlainSection title={t("settingsCore.general.launchTitle")}>
					<PlainRow name={t("settingsCore.general.launchAtLogin")} hint={t("settingsCore.general.launchAtLoginHint")}>
						<Switch checked={appSettings.launchAtLogin} onChange={() => void setApp({ launchAtLogin: !appSettings.launchAtLogin })} ariaLabel={t("settingsCore.general.launchAtLogin")} />
					</PlainRow>
					{osMenu ? (
						<PlainRow name={t("settingsCore.general.osMenu")} hint={t("settingsCore.general.osMenuHint")}>
							<Switch checked={appSettings.osMenuIntegration} onChange={() => void setApp({ osMenuIntegration: !appSettings.osMenuIntegration })} ariaLabel={t("settingsCore.general.osMenu")} />
						</PlainRow>
					) : null}
					<PlainRow name={t("settingsCore.general.autoUpdates")} hint={t("settingsCore.general.autoUpdatesHint")}>
						<Switch checked={appSettings.autoInstallUpdates} onChange={() => void setApp({ autoInstallUpdates: !appSettings.autoInstallUpdates })} ariaLabel={t("settingsCore.general.autoUpdates")} />
					</PlainRow>
					<AppUpdateRow />
					{/* Once Settings → 정보: the librarian's and the tools' versions, folded under Dazzi's own. */}
					<ComponentVersionsRow />
				</PlainSection>
				<PlainDivider />
				<PlainSection title={t("settingsCore.general.privacyTitle")}>
					<PlainRow name={t("settingsCore.general.errorReporting")} hint={t("settingsCore.general.errorReportingHint")}>
						<Switch checked={appSettings.errorReporting} onChange={() => void setApp({ errorReporting: !appSettings.errorReporting })} ariaLabel={t("settingsCore.general.errorReporting")} />
					</PlainRow>
					<PlainRow name={t("settingsCore.general.usageAnalytics")} hint={t("settingsCore.general.usageAnalyticsHint")}>
						<Switch checked={appSettings.usageAnalytics} onChange={() => void setApp({ usageAnalytics: !appSettings.usageAnalytics })} ariaLabel={t("settingsCore.general.usageAnalytics")} />
					</PlainRow>
				</PlainSection>
			</div>
		</>
	);
}

/** "앱 업데이트": the running version, what the updater is doing, and the one action that fits. */
function AppUpdateRow(): ReactElement | null {
	const { t } = useTranslation();
	const bridge = autorag.appUpdate;
	const [update, setUpdate] = useState<AppUpdateSnapshot | null>(null);
	useEffect(() => {
		let live = true;
		void bridge.get().then((snapshot) => {
			if (live) setUpdate(snapshot);
		});
		const unsubscribe = bridge.onChange(setUpdate);
		return () => {
			live = false;
			unsubscribe();
		};
	}, [bridge]);
	if (update === null) return null;
	const { state, currentVersion } = update;
	let hint: string;
	switch (state.kind) {
		case "unsupported":
			hint = t("settingsCore.general.appUpdateUnsupported", { version: currentVersion });
			break;
		case "checking":
			hint = t("settingsCore.general.appUpdateChecking");
			break;
		case "available":
			hint = t(update.mode === "notify" ? "settingsCore.general.appUpdateAvailableManual" : "settingsCore.general.appUpdateAvailable", { version: state.version });
			break;
		case "downloading":
			hint = t("settingsCore.general.appUpdateDownloading", { version: state.version, percent: state.percent });
			break;
		case "ready":
			hint = t("settingsCore.general.appUpdateReady", { version: state.version });
			break;
		case "error":
			hint = t("settingsCore.general.appUpdateError", { message: errorReason(state.message) });
			break;
		case "idle":
			hint = t(state.checkedAt === null ? "settingsCore.general.appUpdateCurrent" : "settingsCore.general.appUpdateLatest", { version: currentVersion });
			break;
	}
	const action =
		state.kind === "ready" ? (
			<button type="button" className="linear-btn settings-btn-primary" onClick={() => void bridge.install()}>
				{t("settingsCore.general.appUpdateRestart")}
			</button>
		) : state.kind === "available" ? (
			<button type="button" className="linear-btn settings-btn-primary" onClick={() => void bridge.download()}>
				{t(update.mode === "notify" ? "settingsCore.general.appUpdateDownloadInstaller" : "settingsCore.general.appUpdateDownload")}
			</button>
		) : state.kind === "unsupported" ? null : (
			<button type="button" className="linear-btn" disabled={state.kind === "checking" || state.kind === "downloading"} onClick={() => void bridge.check()}>
				{t("settingsCore.general.appUpdateCheck")}
			</button>
		);
	return (
		<PlainRow name={t("settingsCore.general.appUpdate")} hint={hint}>
			{action}
		</PlainRow>
	);
}
