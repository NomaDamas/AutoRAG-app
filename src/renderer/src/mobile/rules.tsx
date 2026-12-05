/**
 * 자동화 on a phone (the second half of the AI 에이전트 tab): the background switch, then one row per
 * automation with its own switch. A phone only turns them on and off; making, changing and reading the
 * runs of one is the desktop's job, and the foot says so. Every word about a rule comes from the same
 * `state/automations.ts` helpers the desktop surfaces use, and both switches go through the shared
 * `useAutomationsShell`.
 */

import { errorReason } from "../../../shared/error-reason";
import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { AutomationsSnapshot } from "../../../shared/automation-contract";
import { foldersText, ruleTitle, triggerText } from "../state/automations";
import { Cell, Section, Switch } from "./parts";

export function RulesBody({ state, daemonBusy, machine, onSetDaemon, onToggleRule }: {
	readonly state: AutomationsSnapshot;
	readonly daemonBusy: boolean;
	/** What the host computer is called ("Mac" or "PC"). */
	readonly machine: string;
	readonly onSetDaemon: (enabled: boolean) => void;
	/** Absent when the host cannot pause a single rule: the rows then only show their state. */
	readonly onToggleRule?: ((id: string) => void) | undefined;
}): ReactElement {
	const { t } = useTranslation();
	const running = state.daemon?.running === true;
	const daemonText = state.daemon === null ? t("automations.daemon.unknown") : running ? t("automations.daemon.on") : t("automations.daemon.off");
	return (
		<>
			{state.rules.length === 0 && state.daemon === null ? null : (
				<div className="phone-daemon" data-testid="phone-daemon">
					<div>
						<b>{daemonBusy ? t("automations.daemon.busy") : daemonText}</b>
						<small>{t("mobile.rules.daemonHint")}</small>
					</div>
					<Switch checked={running} label={t("mobile.rules.daemonToggle")} disabled={daemonBusy || state.daemon === null} onChange={onSetDaemon} />
				</div>
			)}
			{state.error === null ? null : <div className="phone-notice is-warn" role="alert">{errorReason(state.error)}</div>}
			{state.configError !== null ? (
				<div className="phone-empty">
					<b>{t("automations.errors.config")}</b>
					<span className="phone-selectable">{state.configError}</span>
					<span>{t("automations.errors.configHint")}</span>
				</div>
			) : !state.ready ? (
				<div className="phone-empty">{t("mobile.loading")}</div>
			) : state.rules.length === 0 ? (
				<div className="phone-empty">
					<b>{t("automations.empty.title")}</b>
					<span>{t("mobile.rules.foot", { machine })}</span>
				</div>
			) : (
				<Section title={t("mobile.rules.section", { count: state.rules.length })} foot={t("mobile.rules.foot", { machine })}>
					{state.rules.map((rule) => (
						<Cell
							key={rule.id}
							title={ruleTitle(rule)}
							subtitle={`${foldersText(rule.paths)} · ${triggerText(rule)}`}
							tail={<Switch checked={rule.enabled !== false} label={ruleTitle(rule)} disabled={!running || onToggleRule === undefined} onChange={() => onToggleRule?.(rule.id)} />}
							testId="phone-rule"
						/>
					))}
				</Section>
			)}
		</>
	);
}
