import { errorReason } from "../../../../shared/error-reason";
import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { AppSettings } from "../../../../shared/settings-contract";
import { PlainRow, Section, SettingsPageHead } from "./SettingsKit";
import { Switch } from "../primitives/Switch";
import { RemoteRelaySection } from "./RemoteRelaySection";

export function maskAccessToken(address: string): string {
	return address.replace(/([?&]token=)[^&#]+/, "$1••••••••");
}

export function RemoteAccessPage({
	appSettings,
	onAppSettingsChanged,
	onSettingsError,
}: {
	readonly appSettings: AppSettings;
	readonly onAppSettingsChanged: (settings: AppSettings) => void;
	readonly onSettingsError: (message: string) => void;
}): ReactElement {
	const { t } = useTranslation();
	const setApp = async (patch: Partial<AppSettings>): Promise<void> => {
		try {
			onAppSettingsChanged(await window.autorag.settings.set(patch));
		} catch (cause) {
			onSettingsError(t("settingsCore.remote.settingsError", { error: errorReason(cause) }));
		}
	};

	return (
		<>
			<SettingsPageHead title={t("settingsCore.nav.remote")} description={t("settingsCore.remote.relay.description")} />
			<RemoteRelaySection onError={onSettingsError} />
			<Section anchor="remote-keep-awake" title={t("settingsCore.remote.keepAwake")} description={t("settingsCore.remote.keepAwakeHint")}>
				<div className="settings-plain">
					<PlainRow anchor="remote-keep-awake-toggle" name={t("settingsCore.remote.keepAwake")} hint={t("settingsCore.remote.keepAwakeHint")}>
						<Switch
							checked={appSettings.remoteKeepAwake}
							onChange={() => void setApp({ remoteKeepAwake: !appSettings.remoteKeepAwake })}
							ariaLabel={t("settingsCore.remote.keepAwake")}
						/>
					</PlainRow>
				</div>
			</Section>
		</>
	);
}
