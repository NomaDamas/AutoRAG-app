/**
 * Settings → 개인정보 (privacy).
 *
 * Two switches over the shared config's `privacy` section, which the librarian reads when it resolves a config:
 * `privacy.redact` (off by default) masks API keys, passwords and one-time codes in what is indexed and what
 * goes to a model; `privacy.redactMcp` (on by default) masks them in what the MCP server returns to a remote
 * agent. An absent key means the default, so the page shows the default until a person chooses, and choosing the
 * default again removes the key (as the other pages do) so the librarian's default keeps applying.
 */

import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { AutoRagConfigSnapshot } from "../../../../shared/settings-contract";
import { Switch } from "../primitives/Switch";
import { Note, PlainRow, SettingsPageHead } from "./SettingsKit";
import { asRecord, boolOf, getAt, useConfigWriter } from "./configSupport";

/**
 * The librarian's defaults (`DEFAULT_REDACT_SECRETS`, `DEFAULT_REDACT_SECRETS_MCP`). The keys are `redact` and `redactMcp`,
 * not `redactSecrets`: the config service hides the value of any key whose name contains "secret".
 */
export const REDACT_DEFAULT = false;
export const REDACT_MCP_DEFAULT = true;

export function PrivacyPage({
	snapshot,
	onSaved,
}: {
	readonly snapshot: AutoRagConfigSnapshot;
	readonly onSaved: (next: AutoRagConfigSnapshot) => void;
}): ReactElement {
	const { t } = useTranslation();
	const { run, error } = useConfigWriter(onSaved);
	const privacy = asRecord(getAt(snapshot.config, ["privacy"])) ?? {};
	const redact = boolOf(privacy.redact) ?? REDACT_DEFAULT;
	const redactMcp = boolOf(privacy.redactMcp) ?? REDACT_MCP_DEFAULT;

	return (
		<>
			<SettingsPageHead title={t("settingsPrivacy.title")} description={t("settingsPrivacy.desc")} />
			{error !== null ? <div className="settings-error" role="alert">{error}</div> : null}
			<div className="settings-plain">
				<PlainRow name={t("settingsPrivacy.redact.name")} hint={t("settingsPrivacy.redact.hint")} anchor="privacy-redact">
					<Switch
						checked={redact}
						ariaLabel={t("settingsPrivacy.redact.name")}
						onChange={() =>
							void run([redact ? { path: ["privacy", "redact"], remove: true } : { path: ["privacy", "redact"], value: true }])
						}
					/>
				</PlainRow>
				<PlainRow name={t("settingsPrivacy.mcp.name")} hint={t("settingsPrivacy.mcp.hint")} anchor="privacy-mcp">
					<Switch
						checked={redactMcp}
						ariaLabel={t("settingsPrivacy.mcp.name")}
						onChange={() =>
							void run([redactMcp ? { path: ["privacy", "redactMcp"], value: false } : { path: ["privacy", "redactMcp"], remove: true }])
						}
					/>
				</PlainRow>
			</div>
			<Note>{t("settingsPrivacy.imageNote")}</Note>
		</>
	);
}
