import { constants } from "node:fs";
import { access, mkdir, readFile, stat } from "node:fs/promises";
import { delimiter, extname, join } from "node:path";
import {
	BUILTIN_DATASOURCE_SKILL_NAMES,
	buildDatasourceSkills,
	type DatasourceDiagnostic,
	type DatasourceIndexResult,
	type DatasourceSkill,
	type DatasourceSkillConfig,
	datasourceChunkStorePath,
	loadMirrorIndex,
	NogonClient,
	resolveConfigReadOnly,
	sanitizeIdSegment,
	writeConfigObject,
} from "@autorag/librarian";
import { readRawConfigObject, resolveConfigPath, type CliConfig } from "@autorag/librarian/core";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isCalendarDatasourceType } from "../shared/calendar-platform";
import { datasourceTemplateOf } from "../shared/datasource-template";
import { t } from "../shared/i18n/core";
import { datasourceEntrySupported, datasourceSupported } from "../shared/messenger-platform";
import { calendarMcpServerName, syncCalendarMcpConfig } from "./calendar-mcp";
import { backendIndexUnit, LIVE_QUERY_TEMPLATES, probeBackendIndex } from "./datasource-index-probe";
import { readAppIndexing } from "./app-indexing";
import { withConnectorOcrDisabled } from "./indexing-policy";
import { runWithoutSemanticIndexing, withSemanticPolicyApplied } from "./semantic-policy";
import { datasourceFailureReport, reportError } from "./error-report-core";
import { ensureEmbeddingForConfig, localEmbeddingServer } from "./embedding-daemon";
import { datasourceEmbeddingFor, resolveEmbeddingEndpoint } from "./embedding-endpoint";
import { readLibrarianFile } from "./librarian-file";
import { desktopAppInstalled } from "./desktop-apps";
import { ensureMessengerConfigsFor } from "./messenger-config";
import type {
	ConfigRefreshDiagnostic,
	DataSourceAppRequirement,
	DataSourceRow,
	DataSourcesSnapshot,
	DataSourceSyncResult,
} from "../shared/settings-contract";
import { isJsonObject } from "../shared/settings-contract";

/**
 * Settings > Data Sources reads the shared AutoRAG config — the same file the
 * CLI, TUI, serve, and every app agent resolve — on each call, and judges agent
 * reachability with the librarian's own skill factory. The
 * app never keeps a copy, so an edit from any AutoRAG surface shows up here and
 * a toggle here reaches every agent.
 */
export interface DataSourceStatusService {
	list(): Promise<DataSourcesSnapshot>;
	setEnabled(id: string, enabled: boolean): Promise<void>;
	/** Blank text removes the override so the built-in description applies again. */
	setDescription(id: string, description: string): Promise<void>;
	/**
	 * Index/refresh one configured source through its own librarian skill (the
	 * same CLI pipeline an AutoRAG refresh runs) and report the real outcome.
	 * Concurrent calls for one id share a single in-flight run.
	 */
	sync(id: string): Promise<DataSourceSyncResult>;
}

export interface DataSourceStatusDeps {
	readonly env: NodeJS.ProcessEnv;
	readonly cwd: string;
	/** The host OS; Calendar is only offered on macOS. Defaults to this process. */
	readonly platform?: NodeJS.Platform;
}

/** Backend CLI each built-in template shells out to (mirrors the librarian's `autorag setup` probe). */
const BACKEND_BINARIES: Readonly<Record<string, string>> = {
	kakao: "lazykatok",
	lark: "lark-cli",
	whatsapp: "wacrawl",
	telegram: "telecrawl",
	teams: "teamscrawl",
	slack: "slacrawl",
	discord: "discrawl",
	notion: "notcrawl",
	mailcrawl: "mailcrawl",
	"cloud-drive": "rclone",
	clawgallery: "clawgallery",
	spotlight: "mdfind",
	nogon: "nogon",
	wombat: "wombat",
};

/** Templates whose chunks AutoRAG itself persists under `.autorag/datasources/<id>/<instance>/chunks.json`. */
const CHUNK_STORE_TEMPLATES = new Set(["cloud-drive", "rss", "github", "github-gist"]);

/**
 * Desktop source app each template reads from, detected separately from the
 * CLI. A datasource can have its CLI installed but no app to import yet (or the
 * reverse); the renderer owns the official download URLs.
 */
const DESKTOP_APPS: Readonly<Record<string, string>> = {
	slack: "Slack",
	teams: "Microsoft Teams",
	discord: "Discord",
	kakao: "KakaoTalk",
	whatsapp: "WhatsApp",
	telegram: "Telegram",
	notion: "Notion",
	obsidian: "Obsidian",
};

/**
 * The desktop app each template reads from. `installed` is null where the platform has no known location for it (never a wrong "missing").
 * Not required where the template itself cannot run (WhatsApp on Windows): there is no app to install for it.
 */
async function desktopAppRequirement(type: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<DataSourceAppRequirement> {
	const name = DESKTOP_APPS[type];
	if (name === undefined || !datasourceSupported(type, platform)) return { required: false, installed: null, name: "" };
	const home = platform === "win32" ? (env.USERPROFILE ?? env.HOME ?? "") : (env.HOME ?? "");
	return { required: true, installed: await desktopAppInstalled(name, { platform, env, home }), name };
}

const DEFAULT_TOKEN_ENV = "GITHUB_TOKEN";

/**
 * Executable suffixes for CLI lookup. POSIX tries the name itself; Windows
 * appends PATHEXT unless the name already has a runnable extension. Never try
 * an extensionless npm/bun POSIX shim as a Windows executable.
 */
function executableExtensions(name: string, env: NodeJS.ProcessEnv): readonly string[] {
	const pathext = env.PATHEXT;
	if (pathext === undefined || pathext.length === 0) return [""];
	const extensions = pathext.split(";").map((extension) => extension.trim()).filter((extension) => extension.length > 0);
	const explicitExtension = extname(name).toLowerCase();
	return extensions.some((extension) => extension.toLowerCase() === explicitExtension) ? ["", ...extensions] : extensions;
}

/** `access(X_OK)` on Windows only proves existence, so a directory would pass too. */
async function isExecutableFile(candidate: string): Promise<boolean> {
	try {
		await access(candidate, constants.X_OK);
		return (await stat(candidate)).isFile();
	} catch {
		return false;
	}
}

async function findExecutable(name: string, env: NodeJS.ProcessEnv): Promise<string | null> {
	if (name.includes("/") || name.includes("\\")) {
		return (await isExecutableFile(name)) ? name : null;
	}
	const extensions = executableExtensions(name, env);
	const directories = (env.PATH ?? "").split(delimiter).filter(Boolean);
	for (const directory of directories) {
		for (const extension of extensions) {
			const candidate = join(directory, `${name}${extension}`);
			if (await isExecutableFile(candidate)) return candidate;
		}
	}
	return null;
}

const CALENDAR_UNSUPPORTED = "Apple Calendar & Reminders need macOS (EventKit)";
const KAKAO_UNSUPPORTED = "KakaoTalk needs macOS: lazykatok reads the Mac app";
const WHATSAPP_UNSUPPORTED = "WhatsApp needs macOS: wacrawl reads the Mac app's database, or the folder set as Source path";
const SPOTLIGHT_UNSUPPORTED = "Spotlight needs macOS (mdfind)";

/** Why a template cannot run off macOS, keyed by template name. */
const UNSUPPORTED_DETAIL: Readonly<Record<string, string>> = {
	kakao: KAKAO_UNSUPPORTED,
	whatsapp: WHATSAPP_UNSUPPORTED,
	spotlight: SPOTLIGHT_UNSUPPORTED,
	calendar: CALENDAR_UNSUPPORTED,
	"apple-events": CALENDAR_UNSUPPORTED,
};

/** Why this entry cannot run on `platform`, or null when it can. */
function unsupportedDetail(type: string, entry: DatasourceSkillConfig, platform: NodeJS.Platform): string | null {
	return datasourceEntrySupported(type, entry, platform) ? null : (UNSUPPORTED_DETAIL[type] ?? `${type} is not supported on ${platform}`);
}

async function installState(type: string, entry: DatasourceSkillConfig, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<DataSourceRow["install"]> {
	const app = await desktopAppRequirement(type, env, platform);
	const unsupported = unsupportedDetail(type, entry, platform);
	if (unsupported !== null) return { state: "unsupported", binary: null, path: null, detail: unsupported, app };
	if (isCalendarDatasourceType(type)) {
		const connector = isJsonObject(entry.connector) ? entry.connector : {};
		const configured = typeof connector.command === "string" && connector.command.trim().length > 0 ? connector.command.trim() : "npx";
		const path = await findExecutable(configured, env);
		return path === null
			? { state: "missing", binary: configured, path: null, detail: `${configured} was not found on PATH`, app }
			: { state: "installed", binary: configured, path, detail: `${configured} at ${path}`, app };
	}
	if (!BUILTIN_DATASOURCE_SKILL_NAMES.includes(type)) {
		return { state: "unsupported", binary: null, path: null, detail: `No built-in Dazzi datasource named "${type}"`, app };
	}
	const connector = isJsonObject(entry.connector) ? entry.connector : {};
	if (type === "github" || type === "github-gist") {
		const tokenEnv = typeof connector.tokenEnv === "string" ? connector.tokenEnv : DEFAULT_TOKEN_ENV;
		const hasToken = typeof connector.token === "string" || Boolean(env[tokenEnv]);
		const gh = type === "github-gist" ? await findExecutable("gh", env) : null;
		return hasToken || gh !== null
			? { state: "builtin", binary: null, path: gh, detail: hasToken ? `Token from ${tokenEnv}` : "Token from gh auth", app }
			: { state: "credential-missing", binary: null, path: null, detail: `Set ${tokenEnv} to let Dazzi reach GitHub`, app };
	}
	if (type === "nogon") {
		const tokenEnv = typeof connector.tokenEnv === "string" && connector.tokenEnv.trim().length > 0 ? connector.tokenEnv.trim() : undefined;
		if (tokenEnv !== undefined && !env[tokenEnv]) {
			return { state: "credential-missing", binary: "nogon", path: null, detail: t("main.datasourceStatus.browserHistory.credentialMissing", { env: tokenEnv }), app };
		}
		const configured = typeof connector.binaryPath === "string" ? connector.binaryPath : "nogon";
		// Nogon was `hister` before v0.22.0 and Homebrew keeps the old program until it relinks, so an install that has
		// not been upgraded yet still answers to the old name (unless the operator pinned a path).
		const path = (await findExecutable(configured, env)) ?? (typeof connector.binaryPath === "string" ? null : await findExecutable("hister", env));
		if (path !== null) {
			return { state: "installed", binary: "nogon", path, detail: t("main.datasourceStatus.browserHistory.programFound", { path }), app };
		}
		if (typeof connector.baseUrl === "string" && connector.baseUrl.trim().length > 0) {
			try {
				const client = new NogonClient({
					baseUrl: connector.baseUrl,
					...(tokenEnv === undefined ? {} : { tokenEnv }),
					timeoutMs: 2_000,
					env,
				});
				const cfg = await client.config();
				if (cfg.ok) {
					return { state: "installed", binary: "nogon", path: connector.baseUrl, detail: t("main.datasourceStatus.browserHistory.serverAt", { url: connector.baseUrl }), app };
				}
			} catch {
				// Fall through to missing binary report.
			}
		}
		return { state: "missing", binary: "nogon", path: null, detail: t("main.datasourceStatus.browserHistory.programMissing", { name: configured }), app };
	}
	const binary = BACKEND_BINARIES[type];
	if (binary === undefined) return { state: "builtin", binary: null, path: null, detail: "Built into Dazzi", app };
	const configured = typeof connector.binaryPath === "string" ? connector.binaryPath : binary;
	const path = await findExecutable(configured, env);
	return path === null
		? { state: "missing", binary, path: null, detail: `${configured} was not found on PATH`, app }
		: { state: "installed", binary, path, detail: `${binary} at ${path}`, app };
}

/** Build the librarian skill for one entry; disabled entries are built as if enabled to learn their descriptor. */
function buildSkill(
	id: string,
	entry: DatasourceSkillConfig,
	workspacePath: string,
	embedding?: ReturnType<typeof datasourceEmbeddingFor>,
): DatasourceSkill | undefined {
	return buildDatasourceSkills({ [id]: withConnectorOcrDisabled({ ...entry, enabled: true }) }, workspacePath, embedding).skills[0];
}

function agentState(id: string, type: string, entry: DatasourceSkillConfig, skill: DatasourceSkill | undefined, enabled: boolean, platform: NodeJS.Platform): DataSourceRow["agent"] {
	const unsupported = unsupportedDetail(type, entry, platform);
	if (unsupported !== null) return { state: "unsupported", skillName: null, tags: [], detail: unsupported };
	if (isCalendarDatasourceType(type)) {
		const skillName = `mcp-${calendarMcpServerName(id)}`;
		const tags = ["calendar", "reminders", "mcp"];
		if (!enabled) return { state: "disabled", skillName, tags, detail: "Turned off in the Dazzi config" };
		return { state: "connected", skillName, tags, detail: `Agents load ${skillName}` };
	}
	if (skill === undefined) {
		return { state: "unsupported", skillName: null, tags: [], detail: "The Dazzi agent skips unknown datasources" };
	}
	const descriptor = skill.describe();
	const skillName = skill.skillManifest().name;
	if (!enabled) return { state: "disabled", skillName, tags: descriptor.tags, detail: "Turned off in the Dazzi config" };
	return { state: "connected", skillName, tags: descriptor.tags, detail: `Agents load ${skillName}` };
}

/** Count what a backend-owned archive holds by asking its own CLI (read-only status command). */
async function backendIndexState(
	id: string,
	type: string,
	entry: DatasourceSkillConfig,
	install: DataSourceRow["install"],
	workspacePath: string,
	env: NodeJS.ProcessEnv,
): Promise<DataSourceRow["index"]> {
	const unit = backendIndexUnit(type);
	if (install.state !== "installed" || install.path === null) {
		return { state: "not-indexed", chunkCount: null, unit, indexedAt: null, detail: install.detail };
	}
	const binary = BACKEND_BINARIES[type] ?? type;
	const reading = await probeBackendIndex(
		type,
		{
			id,
			connector: isJsonObject(entry.connector) ? entry.connector : {},
			instanceId: entry.instanceId ?? "default",
			workspacePath,
		},
		install.path,
		env,
	);
	if (reading === null) {
		return { state: "not-indexed", chunkCount: null, unit, indexedAt: null, detail: `Could not read ${binary} status` };
	}
	return reading.count === 0
		? { state: "empty", chunkCount: 0, unit, indexedAt: reading.at, detail: `${binary} holds nothing yet` }
		: { state: "indexed", chunkCount: reading.count, unit, indexedAt: reading.at, detail: `${reading.count} items in ${binary}` };
}

function descriptorInstance(skill: DatasourceSkill): string {
	return skill.describe().instanceId ?? "default";
}

/**
 * An Obsidian vault is indexed by MinSync in a workspace of its own (the librarian's layout:
 * `.autorag/datasources/obsidian/<instance>/`): `staging.json` lists the notes staged for indexing and the
 * MinSync cursor appears once a sync finished.
 */
async function obsidianIndexState(workspacePath: string, instanceId: string): Promise<DataSourceRow["index"]> {
	const root = join(workspacePath, ".autorag", "datasources", "obsidian", sanitizeIdSegment(instanceId));
	const cursor = await stat(join(root, "minsync", ".minsync", "cursor.json")).catch(() => null);
	if (cursor === null) return { state: "not-indexed", chunkCount: null, unit: "document", indexedAt: null, detail: "Run `autorag refresh` to index it" };
	try {
		const parsed: unknown = JSON.parse(await readFile(join(root, "staging.json"), "utf8"));
		const notes = isJsonObject(parsed) && isJsonObject(parsed.entries) ? Object.keys(parsed.entries).length : 0;
		const indexedAt = cursor.mtime.toISOString();
		return notes === 0
			? { state: "empty", chunkCount: 0, unit: "document", indexedAt, detail: "The vault has no notes indexed" }
			: { state: "indexed", chunkCount: notes, unit: "document", indexedAt, detail: `${notes} notes` };
	} catch {
		return { state: "not-indexed", chunkCount: null, unit: "document", indexedAt: null, detail: "Run `autorag refresh` to index it" };
	}
}

async function indexState(
	id: string,
	type: string,
	entry: DatasourceSkillConfig,
	skill: DatasourceSkill | undefined,
	install: DataSourceRow["install"],
	workspacePath: string,
	env: NodeJS.ProcessEnv,
): Promise<DataSourceRow["index"]> {
	if (isCalendarDatasourceType(type)) {
		if (install.state === "unsupported") return { state: "not-indexed", chunkCount: null, unit: null, indexedAt: null, detail: install.detail };
		return { state: "live", chunkCount: null, unit: null, indexedAt: null, detail: "Queried live through EventKit MCP" };
	}
	if (skill === undefined) return { state: "not-indexed", chunkCount: null, unit: null, indexedAt: null, detail: "Not indexed" };
	if (type === "spotlight") {
		if (install.state !== "installed") {
			return { state: "not-indexed", chunkCount: null, unit: null, indexedAt: null, detail: install.detail };
		}
		const connector = isJsonObject(entry.connector) ? entry.connector : {};
		const hasQueries =
			Array.isArray(connector.queries) &&
			connector.queries.some((query) => typeof query === "string" && query.trim().length > 0);
		if (!hasQueries) {
			return { state: "not-indexed", chunkCount: null, unit: null, indexedAt: null, detail: "Configure at least one Spotlight query" };
		}
		return { state: "live", chunkCount: null, unit: null, indexedAt: null, detail: "Searched live through macOS Spotlight" };
	}
	if (LIVE_QUERY_TEMPLATES.has(type)) {
		if (install.state !== "installed" && install.state !== "builtin") {
			return { state: "not-indexed", chunkCount: null, unit: null, indexedAt: null, detail: install.detail };
		}
		return { state: "live", chunkCount: null, unit: null, indexedAt: null, detail: "Searched live through its own CLI" };
	}
	if (type === "nogon") {
		if (install.state === "missing" || install.state === "credential-missing") {
			return { state: "not-indexed", chunkCount: null, unit: "document", indexedAt: null, detail: install.detail };
		}
		const connector = isJsonObject(entry.connector) ? entry.connector : {};
		try {
			const client = new NogonClient({
				...(typeof connector.baseUrl === "string" ? { baseUrl: connector.baseUrl } : {}),
				...(typeof connector.tokenEnv === "string" ? { tokenEnv: connector.tokenEnv } : {}),
				timeoutMs: 3_000,
				env,
			});
			const cfg = await client.config();
			if (!cfg.ok || cfg.value.authenticated === false) {
				return {
					state: "not-indexed",
					chunkCount: null,
					unit: "document",
					indexedAt: null,
					detail: cfg.ok ? t("main.datasourceStatus.browserHistory.authRequired") : cfg.message,
				};
			}
			const count = await client.count("type:web");
			if (!count.ok) {
				return { state: "not-indexed", chunkCount: null, unit: "document", indexedAt: null, detail: count.message };
			}
			return count.value === 0
				? { state: "empty", chunkCount: 0, unit: "document", indexedAt: null, detail: t("main.datasourceStatus.browserHistory.empty") }
				: { state: "indexed", chunkCount: count.value, unit: "document", indexedAt: null, detail: t("main.datasourceStatus.browserHistory.pages", { count: count.value }) };
		} catch (error) {
			return {
				state: "not-indexed",
				chunkCount: null,
				unit: "document",
				indexedAt: null,
				detail: error instanceof Error ? error.message : String(error),
			};
		}
	}
	if (type === "obsidian") return obsidianIndexState(workspacePath, descriptorInstance(skill));
	if (!CHUNK_STORE_TEMPLATES.has(type)) return backendIndexState(id, type, entry, install, workspacePath, env);
	const descriptor = skill.describe();
	const storePath = datasourceChunkStorePath(workspacePath, descriptor.name, descriptor.instanceId ?? "default");
	try {
		const parsed: unknown = JSON.parse(await readFile(storePath, "utf8"));
		const chunks = isJsonObject(parsed) && Array.isArray(parsed.chunks) ? parsed.chunks.length : 0;
		const indexedAt = isJsonObject(parsed) && typeof parsed.updatedAt === "number" ? new Date(parsed.updatedAt).toISOString() : null;
		return chunks === 0
			? { state: "empty", chunkCount: 0, unit: "document", indexedAt, detail: "The last refresh found nothing to index" }
			: { state: "indexed", chunkCount: chunks, unit: "document", indexedAt, detail: `${chunks} chunks` };
	} catch {
		return { state: "not-indexed", chunkCount: null, unit: "document", indexedAt: null, detail: "Run `autorag refresh` to index it" };
	}
}

/** Documents the last local-folder refresh parsed into the shared workspace mirror. */
function localIndexState(workspacePath: string, minSyncBinaryPath?: string): DataSourcesSnapshot["local"] {
	try {
		const entries = Object.values(
			loadMirrorIndex(workspacePath, minSyncBinaryPath === undefined ? {} : { minSyncBinaryPath }).entries,
		);
		const updatedAt = entries.map((entry) => entry.updatedAt).sort().at(-1) ?? null;
		return { documentCount: entries.length, updatedAt };
	} catch {
		return { documentCount: null, updatedAt: null };
	}
}

function processAlive(pid: unknown): boolean {
	if (typeof pid !== "number") return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function refreshState(workspacePath: string): Promise<DataSourcesSnapshot["refresh"]> {
	try {
		const text = readLibrarianFile(join(workspacePath, ".autorag", "refresh-progress.json"));
		if (text === null) return { state: "idle", phase: null, finishedAt: null };
		const parsed: unknown = JSON.parse(text);
		if (!isJsonObject(parsed)) return { state: "idle", phase: null, finishedAt: null };
		const phase = typeof parsed.phase === "string" ? parsed.phase : null;
		const finishedAt = typeof parsed.finishedAt === "string" ? parsed.finishedAt : null;
		if (parsed.state === "running") {
			return processAlive(parsed.pid) ? { state: "running", phase, finishedAt } : { state: "failed", phase, finishedAt };
		}
		return parsed.state === "success" || parsed.state === "failed"
			? { state: parsed.state, phase, finishedAt }
			: { state: "idle", phase, finishedAt };
	} catch {
		return { state: "idle", phase: null, finishedAt: null };
	}
}

function overallStatus(
	row: Pick<DataSourceRow, "enabled" | "install" | "agent">,
	refresh: DataSourcesSnapshot["refresh"],
): DataSourceRow["status"] {
	if (!row.enabled) return "paused";
	if (row.agent.state !== "connected" || row.install.state === "missing" || row.install.state === "credential-missing") {
		return "attention";
	}
	return refresh.state === "running" && refresh.phase === "datasources" ? "syncing" : "ready";
}

function toDiagnostic(diagnostic: DatasourceDiagnostic): ConfigRefreshDiagnostic {
	return { code: String(diagnostic.code), severity: diagnostic.severity, message: diagnostic.message };
}

export function createDataSourceStatusService(deps: DataSourceStatusDeps): DataSourceStatusService {
	const platform = deps.platform ?? process.platform;
	const configPath = (): string => resolveConfigPath({ flags: {}, env: deps.env, cwd: deps.cwd }).configPath;
	const updateEntry = (id: string, update: (entry: unknown) => unknown): void => {
		const path = configPath();
		const raw = readRawConfigObject(path);
		const previous = structuredClone(raw);
		const datasources = raw.datasources;
		if (!isJsonObject(datasources) || !Object.hasOwn(datasources, id)) throw new Error(`Unknown datasource: ${id}`);
		datasources[id] = update(datasources[id]);
		writeConfigObject(path, raw);
		syncCalendarMcpConfig(raw, previous, deps.env.PI_CODING_AGENT_DIR ?? getAgentDir(), platform);
	};

	const listSnapshot = async (): Promise<DataSourcesSnapshot> => {
		const path = configPath();
		const empty: DataSourcesSnapshot = {
			configPath: path,
			configExists: await stat(path).then(() => true, () => false),
			error: null,
			refresh: { state: "idle", phase: null, finishedAt: null },
			local: { documentCount: null, updatedAt: null },
			sources: [],
		};
		if (!empty.configExists) return empty;
		let config: CliConfig;
		try {
			config = resolveConfigReadOnly({ flags: {}, env: deps.env, cwd: deps.cwd });
		} catch (error) {
			return { ...empty, error: error instanceof Error ? error.message : String(error) };
		}
		const refresh = await refreshState(config.workspacePath);
		const sources = await Promise.all(
			Object.entries(config.datasources ?? {}).map(async ([id, raw]): Promise<DataSourceRow> => {
				const entry: DatasourceSkillConfig = isJsonObject(raw) ? raw : {};
				const enabled = raw !== false && entry.enabled !== false;
				const type = datasourceTemplateOf(id, entry);
				const skill = BUILTIN_DATASOURCE_SKILL_NAMES.includes(type) ? buildSkill(id, entry, config.workspacePath) : undefined;
				const install = await installState(type, entry, deps.env, platform);
				const index = await indexState(id, type, entry, skill, install, config.workspacePath, deps.env);
				const agent = agentState(id, type, entry, skill, enabled, platform);
				return {
					id,
					type,
					description: entry.description ?? skill?.describe().description ?? (isCalendarDatasourceType(type) ? "Apple Calendar and Reminders via EventKit MCP" : type),
					enabled,
					status: overallStatus({ enabled, install, agent }, refresh),
					install,
					agent,
					index,
				};
			}),
		);
		const minSyncBinaryPath = (await findExecutable("minsync", deps.env)) ?? undefined;
		return { ...empty, refresh, local: localIndexState(config.workspacePath, minSyncBinaryPath), sources };
	};

	const inFlight = new Map<string, Promise<DataSourceSyncResult>>();

	const runSync = async (id: string): Promise<DataSourceSyncResult> => {
		const startedAt = Date.now();
		const base: DataSourceSyncResult = {
			id,
			ok: false,
			state: "not-configured",
			chunkCount: null,
			indexedAt: null,
			durationMs: 0,
			diagnostics: [],
			error: null,
		};
		const path = configPath();
		if (!(await stat(path).then(() => true, () => false))) return { ...base, error: "AutoRAG config not found" };
		let config: CliConfig;
		try {
			config = resolveConfigReadOnly({ flags: {}, env: deps.env, cwd: deps.cwd });
		} catch (error) {
			return { ...base, error: error instanceof Error ? error.message : String(error) };
		}
		// Keyword-only mode applies to this path too: it builds its own skill, outside the refresh the policy wraps.
		const semantic = readAppIndexing(readRawConfigObject(path)).semanticSearch;
		const configured: unknown = config.datasources?.[id];
		const configuredType = isJsonObject(configured) && typeof configured.type === "string" ? configured.type : id;
		if (!semantic && configured !== undefined && configured !== false && configuredType === "obsidian") {
			return { ...base, state: "unavailable", error: "Obsidian is indexed by MinSync, which needs an embedding model; choose one to index this vault." };
		}
		const rawEntry: unknown = withSemanticPolicyApplied(config, semantic).datasources?.[id];
		if (rawEntry === undefined) return { ...base, error: `Unknown datasource: ${id}` };
		const entry: DatasourceSkillConfig = isJsonObject(rawEntry) ? rawEntry : {};
		if (rawEntry === false || entry.enabled === false) {
			return { ...base, error: "This datasource is turned off" };
		}
		const type = datasourceTemplateOf(id, entry);
		await ensureMessengerConfigsFor({ [id]: entry }, { platform, env: deps.env, home: platform === "win32" ? (deps.env.USERPROFILE ?? "") : (deps.env.HOME ?? "") });
		if (!BUILTIN_DATASOURCE_SKILL_NAMES.includes(type) && !isCalendarDatasourceType(type)) {
			return { ...base, state: "unsupported", error: `No built-in Dazzi datasource named "${type}"` };
		}
		const install = await installState(type, entry, deps.env, platform);
		if (install.state === "unsupported") {
			return { ...base, state: "unsupported", error: install.detail, durationMs: Date.now() - startedAt };
		}
		if (install.state === "missing" || install.state === "credential-missing") {
			return { ...base, state: "unavailable", error: install.detail, durationMs: Date.now() - startedAt };
		}
		if (isCalendarDatasourceType(type)) {
			const raw = readRawConfigObject(path);
			syncCalendarMcpConfig(raw, raw, deps.env.PI_CODING_AGENT_DIR ?? getAgentDir(), platform);
			return {
				id,
				ok: true,
				state: "indexed",
				chunkCount: 0,
				indexedAt: new Date().toISOString(),
				durationMs: Date.now() - startedAt,
				diagnostics: [],
				error: null,
			};
		}
		await mkdir(config.workspacePath, { recursive: true });
		// Only a sync that ran and failed is a bug to report; a missing install, credential or config is the user's to fix.
		const failed = (error: string, diagnostics: readonly ConfigRefreshDiagnostic[] = []): DataSourceSyncResult => {
			const durationMs = Date.now() - startedAt;
			reportError(datasourceFailureReport(type, error, durationMs));
			return { ...base, state: "failed", durationMs, diagnostics, error };
		};
		let skill: DatasourceSkill | undefined;
		try {
			// A datasource that embeds needs the local embedding server up before it indexes; every embed
			// call then finds the one endpoint the config selects (the server, or the one the user configured).
			const raw = readRawConfigObject(path);
			if (semantic) await ensureEmbeddingForConfig(raw);
			skill = buildSkill(
				id,
				entry,
				config.workspacePath,
				semantic ? datasourceEmbeddingFor(() => resolveEmbeddingEndpoint(readRawConfigObject(path), { local: localEmbeddingServer }), { env: deps.env }) : undefined,
			);
		} catch (error) {
			return failed(error instanceof Error ? error.message : String(error));
		}
		if (skill === undefined) {
			return { ...base, state: "unsupported", error: `No built-in Dazzi datasource named "${type}"` };
		}
		let result: DatasourceIndexResult;
		try {
			const indexing = skill;
			result = await (semantic ? indexing.index() : runWithoutSemanticIndexing(() => indexing.index()));
		} catch (error) {
			return failed(error instanceof Error ? error.message : String(error));
		}
		const diagnostics = result.diagnostics.map(toDiagnostic);
		const durationMs = Date.now() - startedAt;
		if (result.ok) {
			return {
				id,
				ok: true,
				state: result.chunkCount > 0 ? "indexed" : "empty",
				chunkCount: result.chunkCount,
				indexedAt: new Date(result.indexedAt).toISOString(),
				durationMs,
				diagnostics,
				error: null,
			};
		}
		return failed(result.error ?? result.message ?? "The datasource CLI reported a failure", diagnostics);
	};

	return {
		list: listSnapshot,
		sync: (id) => {
			const existing = inFlight.get(id);
			if (existing !== undefined) return existing;
			const run = runSync(id).finally(() => inFlight.delete(id));
			inFlight.set(id, run);
			return run;
		},
		setEnabled: async (id, enabled) => {
			updateEntry(id, (entry) => (isJsonObject(entry) ? { ...entry, enabled } : enabled));
		},
		setDescription: async (id, description) => {
			const text = description.trim();
			updateEntry(id, (entry) => {
				const { description: _previous, ...rest } = isJsonObject(entry) ? entry : entry === false ? { enabled: false } : {};
				return text.length === 0 ? rest : { ...rest, description: text };
			});
		},
	};
}
