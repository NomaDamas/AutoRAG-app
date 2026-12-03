import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { t } from "../shared/i18n/core";
import { pathKey } from "./bundled-tools";
import {
	TEST_AUTOMATION_IN_SANDBOX_TOOL_NAME,
	type AutomationSandboxRuleInput,
	type AutomationSandboxTestResult,
	type AutomationVerificationTracker,
} from "./automation-sandbox";
import {
	formatVerificationFailureMessage,
	formatVerificationPassSummary,
	verifyBeforeSave,
} from "./workflow-sandbox";
import { librarianCommand, runLibrarianCli } from "./automation-service";

/**
 * The librarian agent's `manage_automations` tool, kept off the app's own binary.
 *
 * Two of its actions start a program by asking for "this Node": `run` (a rule's command,
 * `autorag …` or `node …`, is spawned) and `install_service` (the login service is
 * written with the node that ran the install). The librarian answers with
 * `process.execPath`, and inside the app that is the Dazzi binary: a service defined that
 * way starts a second copy of the app, and a spawned `autorag search` opens another app
 * instance that never exits (observed: an edit request through AI Search hung while its
 * rule test ran). The CLI the app itself spawns has the same issue and avoids it by
 * choosing its own Node (`librarianCommand`); the agent's tool takes no such option, so
 * the app hands it one here.
 *
 * `process.execPath` is read synchronously, before the first `await`, in both actions.
 * The path is therefore swapped only for the synchronous start of that call and put back
 * before anything else can run: no other code in the app ever sees a different binary,
 * and overlapping tool calls cannot interleave. `ELECTRON_RUN_AS_NODE` is deliberately
 * not used; setting it on this process stops new windows from loading.
 */

/** The actions whose librarian code reads `process.execPath` to start something. */
const PROGRAM_ACTIONS: ReadonlySet<string> = new Set(["run", "install_service"]);

export interface NodeBinaryDeps {
	readonly resourcesPath: string;
	readonly env: NodeJS.ProcessEnv;
	readonly platform: NodeJS.Platform;
}

export interface AutomationSaveVerificationOptions {
	readonly tracker: AutomationVerificationTracker;
	readonly verifyRule: (
		rule: AutomationSandboxRuleInput,
		originalPaths: readonly string[],
	) => Promise<AutomationSandboxTestResult>;
}

/**
 * Optional standalone CLI delegate for `manage_automations` `install_service`.
 * When the app is packed into `app.asar`, the librarian's in-process `installAutomationService`
 * resolves its own `import.meta.url` inside `app.asar`, which plain Node cannot launch as a
 * background daemon. Delegating `install_service` to `<tools>/librarian/dist/cli/index.js automate install`
 * guarantees the OS login service points at the real standalone bundle on disk.
 */
export interface StandaloneServiceInstallOptions {
	readonly resourcesPath: string;
	readonly env: NodeJS.ProcessEnv;
	readonly platform: NodeJS.Platform;
	readonly runCli?: (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;
}

function runnableFile(path: string, platform: NodeJS.Platform): boolean {
	try {
		if (!statSync(path).isFile()) return false;
		accessSync(path, platform === "win32" ? constants.F_OK : constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * An absolute path to a real Node: the one the installer ships under `<tools>/node`, else the first
 * `node` on `PATH`. Never this process's own binary; undefined when there is none.
 */
export function resolveNodeBinary(deps: NodeBinaryDeps): string | undefined {
	const binary = deps.platform === "win32" ? "node.exe" : "node";
	const toolsRoot = deps.env.AUTORAG_TOOLS_DIR?.trim() || join(deps.resourcesPath, "tools");
	const bundled = deps.platform === "win32" ? join(toolsRoot, "node", binary) : join(toolsRoot, "node", "bin", binary);
	if (runnableFile(bundled, deps.platform)) return bundled;
	for (const directory of (deps.env[pathKey(deps.env, deps.platform)] ?? "").split(delimiter)) {
		if (directory.length === 0) continue;
		const candidate = join(directory, binary);
		if (runnableFile(candidate, deps.platform)) return candidate;
	}
	return undefined;
}

/** Run `start` with `process.execPath` set to `nodePath`, and put the real path back before returning. */
export function startOnNode<T>(nodePath: string, start: () => T): T {
	const real = process.execPath;
	process.execPath = nodePath;
	try {
		return start();
	} finally {
		process.execPath = real;
	}
}

/** A tool's `execute`, wrapped so the actions that start a program do it on Node. */
export function runOnNode<P extends { readonly action: string }, A extends readonly unknown[], R>(
	execute: (toolCallId: string, params: P, ...rest: A) => Promise<R>,
	findNode: () => string | undefined,
): (toolCallId: string, params: P, ...rest: A) => Promise<R> {
	return async (toolCallId, params, ...rest) => {
		if (!PROGRAM_ACTIONS.has(params.action)) return execute(toolCallId, params, ...rest);
		const node = findNode();
		if (node === undefined) throw new Error(t("main.automations.errors.nodeMissing"));
		return startOnNode(node, () => execute(toolCallId, params, ...rest));
	};
}

interface ManageAutomationsParams {
	readonly action: string;
	readonly id?: string;
	readonly automation?: Record<string, unknown>;
}

interface PatchableTool {
	readonly name: string;
	description?: string;
	execute: (toolCallId: string, params: ManageAutomationsParams, ...rest: unknown[]) => Promise<unknown>;
}

const SANDBOX_VERIFY_GUIDANCE =
	" IMPORTANT: Before finalizing a new or edited automation rule, ALWAYS verify it works in an isolated temporary folder using `test_automation_in_sandbox` with realistic sample fixtures matching the user's goal. Inspect `ok`, `exitCode`, `stdout`, `stderr`, `error`, `retriggerWarnings`, and `diff` (`created`/`modified`/`deleted` files and previews). If verification fails or the result does not achieve the user's goal, fix the rule (command/script/agent task/globs/events) and re-test until it passes (up to 3 retries), then save the verified rule with `manage_automations`.";

/**
 * Browsers and chat apps remember each download by the path they saved it to. A rule that moves or renames files
 * in a folder they save into (Downloads, Desktop) leaves every moved file marked "deleted" in the browser's
 * download list, and its open and show-in-folder links stop working. The files are fine, but people read it as
 * data loss (observed: a sort-by-type rule on ~/Downloads and ~/Desktop moved each file about two seconds after
 * it landed, and Chrome listed all of them as deleted). The agent writes these rules from a plain request
 * ("sort my Downloads by type"), so it is told here to say so before saving and to leave unfinished downloads alone.
 */
export const DOWNLOAD_FOLDER_GUIDANCE_MARKER = "download list";
const DOWNLOAD_FOLDER_GUIDANCE =
	" DOWNLOAD FOLDERS: browsers and chat apps track each download by its saved path. If a rule moves or renames files inside a folder they save into (e.g. ~/Downloads, ~/Desktop), every moved file then shows as deleted in the browser's download list and its open / show-in-folder links break, even though the file still exists. Before saving such a rule, tell the user this in one plain sentence and let them choose: keep it, watch only a different folder, or leave the watched folder's own top level alone. In any command or agent task that moves files, skip in-progress or temporary download files (`.crdownload`, `.download`, `.part`, `.partial`, `.opdownload`, `.tmp`, and names starting with `.` or `~$`) and only touch regular files that still exist when the run starts.";

/**
 * A rule that sorts, moves, or renames files does more than break the download list: it breaks the files themselves
 * when it reaches into places whose layout is the data. Observed on one Mac with a sort-by-type rule on ~/Downloads
 * and ~/Desktop: an installer unpacked from a zip (`Install League of Legends euw.app`) sent eleven events from inside
 * its `Contents/` folder, and the script swept that folder like any other (it moved nothing only because the files
 * were minutes old); a file saved inside a project folder on the Desktop pulled that folder's video into a new
 * `동영상/` subfolder; and every new download swept the whole folder, so a file still open in an editor could be
 * moved out from under it. The agent is told to keep such rules to the watched folder's own top level, away from
 * packages, and off recently touched files.
 */
export const FILE_MOVER_GUIDANCE_MARKER = "FILE-MOVING RULES";
const FILE_MOVER_GUIDANCE =
	" FILE-MOVING RULES: in any command or agent task that moves, renames, or sorts files, (1) act only on files directly in the watched folder's top level unless the user asked for subfolders: folders inside it are often unzipped downloads, projects, or git clones whose layout must stay as it is; (2) never move or rename anything inside an app or installer package (`.app`, `.pkg`, `.bundle`, `.framework`, `.plugin`, Safari's `.download`), which macOS treats as one file; (3) leave a file alone while it was created, renamed in, or modified recently (check both the change time and the modification time; a day is a safe default), because it may still be open in an app, being written, or listed in the browser.";

/**
 * macOS packages are folders on disk but one file to the user. The watcher reports every file inside them, so a rule
 * watching ~/Downloads sees an installer's `Contents/MacOS/…` and an app's self-update as ordinary changes. These
 * globs keep those events away from every rule the agent saves; the librarian's own defaults cover `.git`,
 * `node_modules`, and partial downloads but not packages.
 */
export const PACKAGE_BUNDLE_EXCLUDES: readonly string[] = [
	"**/*.app/**",
	"**/*.pkg/**",
	"**/*.mpkg/**",
	"**/*.bundle/**",
	"**/*.framework/**",
	"**/*.plugin/**",
	"**/*.appex/**",
	"**/*.xpc/**",
	"**/*.kext/**",
	"**/*.photoslibrary/**",
	"**/*.download/**",
];

/** The rule with the package globs added to its `exclude`; a malformed `exclude` is left for the librarian to reject. */
export function withPackageBundleExcludes(automation: Record<string, unknown>): Record<string, unknown> {
	const current = automation.exclude === undefined ? [] : stringArrayOf(automation.exclude);
	if (current === undefined) return automation;
	const missing = PACKAGE_BUNDLE_EXCLUDES.filter((glob) => !current.includes(glob));
	if (missing.length === 0) return automation;
	return { ...automation, exclude: [...current, ...missing] };
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function stringArrayOf(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const items = value.filter((item): item is string => typeof item === "string");
	return items.length === value.length ? items : undefined;
}

function extractSandboxCandidate(
	id: string | undefined,
	rawAutomation: Record<string, unknown>,
): { readonly rule: AutomationSandboxRuleInput; readonly originalPaths: readonly string[] } | null {
	const run = stringArrayOf(rawAutomation.run);
	const rawAgent = recordOf(rawAutomation.agent);
	const agent =
		rawAgent !== undefined && typeof rawAgent.profile === "string" && typeof rawAgent.task === "string"
			? {
					profile: rawAgent.profile,
					task: rawAgent.task,
					...(recordOf(rawAgent.retrieval) !== undefined
						? {
								retrieval: {
									...(typeof recordOf(rawAgent.retrieval)?.searchAll === "boolean"
										? { searchAll: recordOf(rawAgent.retrieval)?.searchAll as boolean }
										: {}),
									...(stringArrayOf(recordOf(rawAgent.retrieval)?.datasources) !== undefined
										? { datasources: stringArrayOf(recordOf(rawAgent.retrieval)?.datasources) as string[] }
										: {}),
								},
							}
						: {}),
				}
			: undefined;

	// If neither or both are present, let the librarian's own schema/config validation report the config error.
	if ((run === undefined) === (agent === undefined)) return null;

	const rawEvents = stringArrayOf(rawAutomation.events)?.filter(
		(ev): ev is "create" | "update" | "delete" => ev === "create" || ev === "update" || ev === "delete",
	);
	const include = stringArrayOf(rawAutomation.include);
	const exclude = stringArrayOf(rawAutomation.exclude);
	const originalPaths = stringArrayOf(rawAutomation.paths) ?? [];
	const timeoutMs =
		typeof rawAutomation.timeoutMs === "number" && Number.isInteger(rawAutomation.timeoutMs) && rawAutomation.timeoutMs > 0
			? rawAutomation.timeoutMs
			: undefined;

	return {
		rule: {
			...(id !== undefined ? { id } : {}),
			...(rawEvents !== undefined && rawEvents.length > 0 ? { events: rawEvents } : {}),
			...(include !== undefined && include.length > 0 ? { include } : {}),
			...(exclude !== undefined && exclude.length > 0 ? { exclude } : {}),
			...(run !== undefined ? { run } : {}),
			...(agent !== undefined ? { agent } : {}),
			...(typeof rawAutomation.appendFiles === "boolean" ? { appendFiles: rawAutomation.appendFiles } : {}),
			...(timeoutMs !== undefined ? { timeoutMs } : {}),
		},
		originalPaths,
	};
}

function isCancelledByUser(result: unknown): boolean {
	const rec = recordOf(result);
	const details = rec === undefined ? undefined : recordOf(rec.details);
	return details?.cancelledByUser === true;
}

function appendTextNote(result: unknown, note: string): unknown {
	if (result === null || typeof result !== "object") return result;
	const rec = result as { readonly content?: readonly { readonly type?: string; readonly text?: string }[] };
	if (!Array.isArray(rec.content)) return result;
	return {
		...rec,
		content: rec.content.map((part, idx) =>
			idx === 0 && part.type === "text" && typeof part.text === "string"
				? { ...part, text: `${part.text}\n${note}` }
				: part,
		),
	};
}

function formatSandboxPassNote(verification: AutomationSandboxTestResult, autoVerified: boolean): string {
	return formatVerificationPassSummary({
		result: verification,
		autoVerified,
		testToolName: TEST_AUTOMATION_IN_SANDBOX_TOOL_NAME,
	});
}

/**
 * Put the agent's `manage_automations` tool on Node and enforce temporary-sandbox verification
 * when saving new or edited automation rules. The tool object is shared by the agent's tool
 * list and every session it opens, so changing it once covers them all. Throws when the agent
 * has no such tool, so a librarian that changes where it keeps its tools fails loudly instead
 * of quietly leaving the tool on the app's own binary.
 */
export function runAutomationToolOnNode(
	agent: object,
	findNode: () => string | undefined,
	verification?: AutomationSaveVerificationOptions,
	standaloneInstall?: StandaloneServiceInstallOptions,
): void {
	const tools = (agent as { readonly tools?: readonly PatchableTool[] }).tools;
	const tool = Array.isArray(tools) ? tools.find((candidate) => candidate.name === "manage_automations") : undefined;
	if (tool === undefined) throw new Error("The librarian agent has no manage_automations tool to run on Node.");
	if (typeof tool.description === "string" && !tool.description.includes(TEST_AUTOMATION_IN_SANDBOX_TOOL_NAME)) {
		tool.description = `${tool.description}${SANDBOX_VERIFY_GUIDANCE}`;
	}
	if (typeof tool.description === "string" && !tool.description.includes(DOWNLOAD_FOLDER_GUIDANCE_MARKER)) {
		tool.description = `${tool.description}${DOWNLOAD_FOLDER_GUIDANCE}`;
	}
	if (typeof tool.description === "string" && !tool.description.includes(FILE_MOVER_GUIDANCE_MARKER)) {
		tool.description = `${tool.description}${FILE_MOVER_GUIDANCE}`;
	}
	const onNode = runOnNode(tool.execute.bind(tool), findNode);
	tool.execute = async (toolCallId: string, requested: ManageAutomationsParams, ...rest: unknown[]) => {
		const requestedAutomation = requested.action === "save" ? recordOf(requested.automation) : undefined;
		const params: ManageAutomationsParams =
			requestedAutomation === undefined ? requested : { ...requested, automation: withPackageBundleExcludes(requestedAutomation) };
		if (params.action === "install_service" && standaloneInstall !== undefined) {
			const cli = librarianCommand({
				resourcesPath: standaloneInstall.resourcesPath,
				env: standaloneInstall.env,
				platform: standaloneInstall.platform,
			});
			const cliPath = cli.args[0] ?? "";
			// Only hijack when a standalone `<tools>/librarian` bundle is actually present; in dev runs
			// (unpackaged `node_modules`) the librarian's in-process installer already points at real files.
			if (cliPath.includes(`${join("librarian", "dist", "cli", "index.js")}`)) {
				const node = findNode() ?? cli.command;
				const run = standaloneInstall.runCli ?? runLibrarianCli;
				const res = await run(node, [...cli.args, "automate", "install"], standaloneInstall.env);
				if (res.code !== 0) {
					const detail = (res.stderr || res.stdout).trim() || `exit ${res.code}`;
					throw new Error(`Failed to install daemon service: ${detail}`);
				}
				return {
					content: [{ type: "text", text: res.stdout.trim() || "Installed automation daemon service." }],
					details: { action: "install_service" },
				};
			}
		}
		if (params.action === "save" && verification !== undefined) {
			const rawAutomation = recordOf(params.automation);
			const candidate = rawAutomation === undefined ? null : extractSandboxCandidate(params.id, rawAutomation);
			if (candidate !== null) {
				const gate = await verifyBeforeSave({
					candidate: candidate.rule,
					tracker: verification.tracker,
					verify: (rule) => verification.verifyRule(rule, candidate.originalPaths),
				});
				if (!gate.ok) {
					const failureText = formatVerificationFailureMessage({
						kind: "automation",
						label: params.id ?? "",
						result: gate.verification,
						testToolName: TEST_AUTOMATION_IN_SANDBOX_TOOL_NAME,
					});
					return {
						content: [{ type: "text", text: failureText }],
						details: { action: "save", id: params.id, saved: false, verified: false, verification: gate.verification },
					};
				}
				const savedRes = await onNode(toolCallId, params, ...rest);
				if (isCancelledByUser(savedRes)) return savedRes;
				return appendTextNote(savedRes, formatSandboxPassNote(gate.verification, gate.autoVerified));
			}
		}

		const res = await onNode(toolCallId, params, ...rest);
		if (params.action === "save" && !isCancelledByUser(res)) {
			return appendTextNote(
				res,
				`[Verification required] If you have not yet verified this exact rule in a temporary sandbox, call \`${TEST_AUTOMATION_IN_SANDBOX_TOOL_NAME}\` with realistic sample fixtures now. If it fails or does not produce the intended result, fix and re-save the rule, then re-test until it passes.`,
			);
		}
		return res;
	};
}
