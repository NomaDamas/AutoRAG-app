import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Ids that look like decision models; on a big server only these are asked. */
const CANDIDATE = /decision|(?:^|[/_.-])dec[-_.0-9]|jev|system[-_]?one/iu;
/** A server with this many models or fewer is asked about every model when none looks like a decision model. */
const SMALL_SERVER = 12;
const PROBE_TIMEOUT_MS = 10_000;
const STORE_FILE = "decision-models.json";

export function isDecisionModelCandidate(id: string): boolean {
	return CANDIDATE.test(id);
}

export function decisionProbeTargets(modelIds: readonly string[]): readonly string[] {
	const candidates = modelIds.filter(isDecisionModelCandidate);
	if (candidates.length > 0) return candidates;
	return modelIds.length <= SMALL_SERVER ? modelIds : [];
}

async function answersSystemOne(options: {
	readonly baseUrl: string;
	readonly apiKey: string | undefined;
	readonly model: string;
	readonly fetchImpl: typeof fetch;
	readonly timeoutMs: number;
}): Promise<boolean> {
	try {
		const response = await options.fetchImpl(`${options.baseUrl.replace(/\/+$/u, "")}/systemone`, {
			method: "POST",
			headers: { "content-type": "application/json", ...(options.apiKey === undefined ? {} : { authorization: `Bearer ${options.apiKey}` }) },
			body: JSON.stringify({ model: options.model, state: "ping", questions: { q: { type: "noul", instructions: "Is this a ping?" } } }),
			signal: AbortSignal.timeout(options.timeoutMs),
		});
		if (!response.ok) return false;
		const body = (await response.json()) as { answers?: { q?: { noul?: unknown } } };
		const noul = body.answers?.q?.noul;
		return typeof noul === "number" && noul >= 0 && noul <= 1;
	} catch {
		return false;
	}
}

/** The models of a server that answer a typed question on its `/systemone` endpoint; a 200 that is not a System One answer does not count. */
export async function detectSystemOneModels(options: {
	readonly baseUrl: string;
	readonly apiKey?: string;
	readonly modelIds: readonly string[];
	readonly fetchImpl?: typeof fetch;
	readonly timeoutMs?: number;
}): Promise<string[]> {
	const found: string[] = [];
	for (const model of decisionProbeTargets(options.modelIds)) {
		const answered = await answersSystemOne({
			baseUrl: options.baseUrl,
			apiKey: options.apiKey,
			model,
			fetchImpl: options.fetchImpl ?? globalThis.fetch,
			timeoutMs: options.timeoutMs ?? PROBE_TIMEOUT_MS,
		});
		if (answered) found.push(model);
	}
	return found;
}

/** What detection found per server, kept beside models.json; an entry only counts while the server's base URL is unchanged. */
type DetectedStore = Readonly<Record<string, { readonly baseUrl: string; readonly models: readonly string[] }>>;

export async function readDetectedDecisionModels(agentDir: string): Promise<DetectedStore> {
	try {
		const parsed: unknown = JSON.parse(await readFile(join(agentDir, STORE_FILE), "utf8"));
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as DetectedStore) : {};
	} catch {
		return {};
	}
}

async function writeStore(agentDir: string, store: DetectedStore): Promise<void> {
	await mkdir(agentDir, { recursive: true });
	await writeFile(join(agentDir, STORE_FILE), `${JSON.stringify(store, null, 2)}\n`);
}

export async function saveDetectedDecisionModels(agentDir: string, providerId: string, baseUrl: string, models: readonly string[]): Promise<void> {
	await writeStore(agentDir, { ...(await readDetectedDecisionModels(agentDir)), [providerId]: { baseUrl, models } });
}

export async function forgetDetectedDecisionModels(agentDir: string, providerId: string): Promise<void> {
	const { [providerId]: _removed, ...rest } = await readDetectedDecisionModels(agentDir);
	await writeStore(agentDir, rest);
}

/** The decision models to offer for a provider: the ones its catalog already carries, then what detection found, once each. */
export function decisionModelsField(
	store: DetectedStore,
	providerId: string,
	baseUrl: string | null,
	builtin: readonly string[] = [],
): { readonly decisionModels?: readonly string[] } {
	const entry = store[providerId];
	const detected = entry !== undefined && entry.baseUrl === baseUrl ? entry.models : [];
	const merged = [...new Set([...builtin, ...detected])];
	return merged.length > 0 ? { decisionModels: merged } : {};
}

/** OpenRouter says which of its models output decisions; no probing is needed there. */
export async function listOpenRouterDecisionModels(options: {
	readonly baseUrl: string;
	readonly apiKey?: string;
	readonly fetchImpl?: typeof fetch;
	readonly timeoutMs?: number;
}): Promise<string[]> {
	try {
		const response = await (options.fetchImpl ?? globalThis.fetch)(`${options.baseUrl.replace(/\/+$/u, "")}/models?output_modalities=decisions`, {
			headers: options.apiKey === undefined ? {} : { authorization: `Bearer ${options.apiKey}` },
			signal: AbortSignal.timeout(options.timeoutMs ?? PROBE_TIMEOUT_MS),
		});
		if (!response.ok) return [];
		const body = (await response.json()) as { data?: ReadonlyArray<{ id?: unknown; architecture?: { output_modalities?: unknown } }> };
		return (body.data ?? []).flatMap((entry) =>
			typeof entry.id === "string" && Array.isArray(entry.architecture?.output_modalities) && entry.architecture.output_modalities.includes("decisions") ? [entry.id] : [],
		);
	} catch {
		return [];
	}
}
