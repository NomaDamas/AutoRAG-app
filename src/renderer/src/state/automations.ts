/**
 * What a person reads about a file-automation rule. The librarian stores a rule as
 * machine fields (absolute folders, globs, an argv); every function here turns them
 * into the plain sentence the 자동화 view, its inspector, Quick Look, and the AI Search
 * draft show, in the interface language.
 */

import { errorReason } from "../../../shared/error-reason";
import type { AutomationEventType, AutomationRule, AutomationRun } from "../../../shared/automation-contract";
import { i18n, t } from "../../../shared/i18n/core";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** An instruction longer than this is cut where a narrow list or the inspector has no room. */
const SHORT_INSTRUCTION = 22;
/** Kinds named in a sentence before the rest collapse into "외 N종". */
const KINDS_SHOWN = 3;

/* ------------------------------------------------------------------ folders -- */

const HOME_FOLDERS: Readonly<Record<string, "downloads" | "documents" | "desktop" | "pictures" | "movies" | "music">> = {
	Downloads: "downloads",
	Documents: "documents",
	Desktop: "desktop",
	Pictures: "pictures",
	Movies: "movies",
	Videos: "movies",
	Music: "music",
};

/** `/Users/<me>/<folder>`, `/home/<me>/<folder>`, `C:\Users\<me>\<folder>`: the user's own standard folders. */
const HOME_CHILD = /^(?:~|\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)\/([^/]+)$/;

/** Forward slashes, no trailing slash: the form every path comparison here uses. */
function normalizePath(path: string): string {
	const slashed = path.replaceAll("\\", "/");
	const trimmed = slashed.length > 1 ? slashed.replace(/\/+$/, "") : slashed;
	// Windows paths ignore case; a POSIX path keeps it.
	return /^[A-Za-z]:\//.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

/** A folder as the sidebar names it: the user's standard folders localized, any other folder by its own name. */
export function folderLabel(path: string): string {
	const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
	const standard = HOME_CHILD.exec(normalized)?.[1];
	const key = standard === undefined ? undefined : HOME_FOLDERS[standard];
	if (key !== undefined) return t(`places.${key}`);
	return normalized.split("/").pop() || path;
}

export function foldersText(paths: readonly string[]): string {
	const [first, ...rest] = paths;
	if (first === undefined) return "";
	return rest.length === 0 ? folderLabel(first) : t("automations.foldersMore", { first: folderLabel(first), count: rest.length });
}

/** The rules whose recursive watch covers `folder`: the watched folder itself or anything inside it. */
export function rulesWatching(rules: readonly AutomationRule[], folder: string): readonly AutomationRule[] {
	const target = normalizePath(folder);
	return rules.filter((rule) =>
		rule.paths.some((watched) => {
			const root = normalizePath(watched);
			return target === root || target.startsWith(root === "/" ? "/" : `${root}/`);
		}),
	);
}

/* -------------------------------------------------------------- file kinds -- */

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "jpe", "heic", "heif", "tif", "tiff", "bmp", "gif", "webp", "avif", "jp2"]);
const KIND_NAMES: Readonly<Record<string, string>> = {
	pdf: "PDF",
	md: "Markdown",
	markdown: "Markdown",
	hwp: "HWP",
	hwpx: "HWP",
	doc: "Word",
	docx: "Word",
	xls: "Excel",
	xlsx: "Excel",
	csv: "CSV",
	ppt: "PowerPoint",
	pptx: "PowerPoint",
	json: "JSON",
	zip: "ZIP",
	mp3: "MP3",
	mp4: "MP4",
};
const TEXT_EXTENSIONS = new Set(["txt", "text"]);

const SCREENSHOT = /screen ?shot|스크린샷|スクリーンショット|截屏|截图/i;
const EVERY_FILE = new Set(["**", "**/*", "*"]);

function kindOfPattern(pattern: string): string {
	if (SCREENSHOT.test(pattern)) return t("automations.kinds.screenshot");
	const extension = /\*\.([A-Za-z0-9]+)$/.exec(pattern)?.[1]?.toLowerCase();
	if (extension === undefined) return pattern;
	if (IMAGE_EXTENSIONS.has(extension)) return t("automations.kinds.image");
	if (TEXT_EXTENSIONS.has(extension)) return t("automations.kinds.text");
	return KIND_NAMES[extension] ?? `.${extension}`;
}

/** The file kinds an `include` list matches, as a person says them: "PDF", "이미지", "PDF·Word". */
export function kindsText(include: readonly string[]): string {
	if (include.length === 0 || include.some((pattern) => EVERY_FILE.has(pattern))) return t("automations.kinds.all");
	const names = [...new Set(include.map(kindOfPattern))];
	if (names.length <= KINDS_SHOWN) return names.join("·");
	return t("automations.kinds.more", { kinds: names.slice(0, KINDS_SHOWN).join("·"), count: names.length - KINDS_SHOWN });
}

function isEveryFile(rule: AutomationRule): boolean {
	return kindsText(rule.include) === t("automations.kinds.all");
}

/** "PDF 파일", or just "파일" when the rule takes every file. */
function kindNoun(rule: AutomationRule): string {
	return isEveryFile(rule) ? t("automations.kinds.allNoun") : t("automations.kinds.noun", { kinds: kindsText(rule.include) });
}

/* -------------------------------------------------------------- the sentence -- */

type TriggerKey = "create" | "createUpdate" | "any" | "update" | "delete" | "createDelete" | "updateDelete";

function triggerKey(events: readonly AutomationEventType[]): TriggerKey {
	const on = (event: AutomationEventType): boolean => events.includes(event);
	if (on("create") && on("update") && on("delete")) return "any";
	if (on("create") && on("update")) return "createUpdate";
	if (on("create") && on("delete")) return "createDelete";
	if (on("update") && on("delete")) return "updateDelete";
	if (on("update")) return "update";
	if (on("delete")) return "delete";
	return "create";
}

/** The command's own name: the script a runtime starts, else the program itself ("to-png.mjs", "hwp5"). */
const RUNTIMES = new Set(["node", "bun", "deno", "python", "python3", "ruby"]);

function leafName(path: string): string {
	return path.replaceAll("\\", "/").split("/").pop() ?? path;
}

function commandName(rule: AutomationRule): string {
	const [program = "", second] = rule.run;

	const name = leafName(program).replace(/\.exe$/i, "");
	if (RUNTIMES.has(name.toLowerCase()) && second !== undefined && !second.startsWith("-")) return leafName(second);
	return name;
}

function isAutorag(rule: AutomationRule, subcommand: string): boolean {
	return rule.run[0] === "autorag" && rule.run[1] === subcommand;
}

export function actionShort(rule: AutomationRule): string {
	if (rule.agent !== undefined) return t("automations.action.agent");
	if (isAutorag(rule, "refresh")) return t("automations.action.refresh");
	if (isAutorag(rule, "search")) return t("automations.action.search");
	return t("automations.action.run", { name: commandName(rule) });
}

/** Names people gave their rules (app settings, by rule id); App keeps this in step with the settings. */
let ruleNames: Readonly<Record<string, string>> = {};

export function setRuleNames(names: Readonly<Record<string, string>>): void {
	ruleNames = names;
}

export function ruleNamesNow(): Readonly<Record<string, string>> {
	return ruleNames;
}

/** Auto-generated ids from the card (`rule-abc123`) have no human meaning; explicit ids (`jonyenyeo-photo-sorter`) do. */
const GENERATED_RULE_ID = /^rule-[a-z0-9]+(?:-\d+)?$/i;

/** Whether `id` is a meaningful user/agent-chosen name rather than a random `rule-<base36>` slug. */
export function hasMeaningfulRuleId(id: string): boolean {
	const trimmed = id.trim();
	return trimmed.length > 0 && !GENERATED_RULE_ID.test(trimmed);
}

/** The name a person gave the rule, or null when it goes by its id or derived title. */
export function customRuleName(rule: AutomationRule): string | null {
	return ruleNames[rule.id] ?? null;
}

/**
 * The rule's title shown in lists, details, breadcrumbs, and Quick Look:
 * 1. An explicit rename saved in app settings (`automationNames[rule.id]`)
 * 2. The rule's own meaningful `id` (e.g. `jonyenyeo-photo-sorter`, `receipt-inbox-sorter`)
 * 3. Fallback sentence derived from its trigger and action (for auto-generated `rule-<ts>` ids).
 */
export function ruleTitle(rule: AutomationRule): string {
	return customRuleName(rule) ?? (hasMeaningfulRuleId(rule.id) ? rule.id : derivedTitle(rule));
}

/** "새 PDF → Dazzi에게 맡기기": the title a rule goes by until a person names it. */
export function derivedTitle(rule: AutomationRule): string {
	const everyFile = isEveryFile(rule);
	const kinds = kindsText(rule.include);
	const createdOnly = rule.events.length === 1 && rule.events[0] === "create";
	const trigger = createdOnly
		? everyFile ? t("automations.title.createdAll") : t("automations.title.created", { kinds })
		: everyFile ? t("automations.title.changedAll") : t("automations.title.changed", { kinds });
	return t("automations.title.rule", { trigger, action: actionShort(rule) });
}

/** "다운로드에 PDF 파일이 새로 생기면". */
export function whenText(rule: AutomationRule): string {
	return t("automations.whenIn", {
		folder: foldersText(rule.paths),
		trigger: t(`automations.trigger.${triggerKey(rule.events)}`, { kind: kindNoun(rule) }),
	});
}

/** The kind and trigger without the folder, for Quick Look, where the folder has its own row. */
export function triggerText(rule: AutomationRule): string {
	return t(`automations.trigger.${triggerKey(rule.events)}`, { kind: kindNoun(rule) });
}

function shortInstruction(text: string): string {
	return text.length > SHORT_INSTRUCTION ? `${text.slice(0, SHORT_INSTRUCTION).trimEnd()}…` : text;
}

/** What the rule does. `full` keeps the whole instruction: Quick Look and cards have room, the inspector does not. */
export function whatText(rule: AutomationRule, { full = false }: { readonly full?: boolean } = {}): string {
	if (rule.agent !== undefined) return `“${full ? rule.agent.task : shortInstruction(rule.agent.task)}”`;
	if (isAutorag(rule, "refresh")) return t("automations.what.refresh");
	const instruction = rule.run[2];
	if (isAutorag(rule, "search") && instruction !== undefined) return `“${full ? instruction : shortInstruction(instruction)}”`;
	return t("automations.what.program", { name: commandName(rule) });
}

/** Profiles the librarian registers that may change files; every other profile only reads. */
const WRITING_PROFILES: ReadonlySet<string> = new Set(["file-organizer"]);

/** What an agent rule is allowed to do to files, or null for a rule that runs a command. */
export function agentAccessText(rule: AutomationRule): string | null {
	if (rule.agent === undefined) return null;
	return t(WRITING_PROFILES.has(rule.agent.profile) ? "automations.agent.writes" : "automations.agent.reads");
}

/* ---------------------------------------------------------------- last run -- */

export type RunTone = "ok" | "fail" | "never";

export function runTone(run: AutomationRun | null): RunTone {
	if (run === null) return "never";
	return run.timedOut || run.error !== undefined || run.exitCode !== 0 ? "fail" : "ok";
}

/**
 * The run dot's four states: `never` before any run, `ok` after a clean one, `error` when the run could not
 * start or finish (a missing command, a timeout), and `fail` when it ran to the end and reported failure.
 */
export type RunDotTone = "ok" | "error" | "fail" | "never";

export function runDotTone(run: AutomationRun | null): RunDotTone {
	if (run === null) return "never";
	if (run.timedOut || run.error !== undefined) return "error";
	return run.exitCode === 0 ? "ok" : "fail";
}

export function failReason(run: AutomationRun): string {
	if (run.timedOut) return t("automations.fail.timeout");
	if (run.error !== undefined) {
		const missing = /spawn (\S+) ENOENT/.exec(run.error)?.[1];
		return missing === undefined ? errorReason(run.error) : t("automations.fail.missing", { name: missing });
	}
	if (run.signal !== null) return t("automations.fail.signal", { signal: run.signal });
	if (run.exitCode !== null) return t("automations.fail.code", { code: run.exitCode });
	return t("automations.fail.unknown");
}

/** "3분 전" / "3 minutes ago", in the interface language. */
export function relativeTime(at: number, now: number = Date.now()): string {
	const age = now - at;
	if (age < MINUTE_MS) return t("automations.time.now");
	const format = new Intl.RelativeTimeFormat(i18n.language, { numeric: "always" });
	if (age < HOUR_MS) return format.format(-Math.floor(age / MINUTE_MS), "minute");
	if (age < DAY_MS) return format.format(-Math.floor(age / HOUR_MS), "hour");
	return format.format(-Math.floor(age / DAY_MS), "day");
}

export function lastRunText(rule: AutomationRule, now: number = Date.now()): string {
	const run = rule.lastRun;
	if (run === null) return t("automations.lastRun.never");
	const time = relativeTime(run.startedAt, now);
	return runTone(run) === "ok" ? t("automations.lastRun.ok", { time }) : t("automations.lastRun.fail", { time });
}

/* -------------------------------------------------------- AI Search drafts -- */

/**
 * The draft an edit opens an AI Search tab with: it names the rule and says what it
 * does now, then stops where the person types the change. It is never sent for them.
 */
export function editPrompt(rule: AutomationRule): string {
	return t("automations.prompt.edit", { id: rule.id, when: whenText(rule) });
}

export function addPrompt(): string {
	return t("automations.prompt.add");
}
