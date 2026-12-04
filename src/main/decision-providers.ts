import {
	type ClassifierModel,
	createProvider,
	envApiKeyAuth,
	type Provider,
} from "@earendil-works/pi-ai";
import { typesafeSystemOneApi } from "@earendil-works/pi-ai/api/typesafe-system-one.lazy";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { decisionGatewayBackend } from "../shared/ai-roles";

/**
 * A decision provider that speaks the System One dialect (`POST <baseUrl>/systemone`) but is not in pi-ai's
 * catalog. Adding another one is one entry in {@link SYSTEM_ONE_DECISION_PROVIDERS}: registration, credential
 * detection, the env bridge, the default model, and provider order all derive from the table.
 */
export interface SystemOneDecisionProvider {
	readonly id: string;
	readonly name: string;
	readonly baseUrl: string;
	/** Env var holding a workspace-specific base URL; it wins over `baseUrl` (a `models.json` override wins over both). */
	readonly baseUrlEnv?: string;
	/** API key env vars, first non-empty wins; the first is the one Dazzi stores a credential under. */
	readonly apiKeyEnvVars: readonly string[];
	readonly defaultModel: string;
	readonly modelName: string;
	readonly contextWindow: number;
}

export const SYSTEM_ONE_DECISION_PROVIDERS: readonly SystemOneDecisionProvider[] = [
	{
		id: "bivia",
		name: "Bivia",
		baseUrl: "https://api.articul8.ai/bivia/v1",
		apiKeyEnvVars: ["BIVIA_API_KEY", "A8_API_KEY"],
		defaultModel: "dec-1",
		modelName: "Bivia (dec-1)",
		contextWindow: 64000,
	},
	{
		// Alibaba Cloud Model Studio's `decision-model`; its endpoint is `<workspace gateway>/compatible-mode/v1/systemone`.
		id: "alibaba-decision",
		name: "Alibaba Decision Model",
		baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
		baseUrlEnv: "ALIBABA_BASE_URL",
		apiKeyEnvVars: ["ALIBABA_API_KEY", "DASHSCOPE_API_KEY"],
		defaultModel: "decision-model",
		modelName: "Alibaba Decision Model",
		contextWindow: 268288,
	},
];

const BIVIA = SYSTEM_ONE_DECISION_PROVIDERS[0] as SystemOneDecisionProvider;
export const BIVIA_PROVIDER_ID = BIVIA.id;
export const BIVIA_BASE_URL = BIVIA.baseUrl;
export const BIVIA_DEFAULT_MODEL = BIVIA.defaultModel;
export const BIVIA_API_KEY_ENV = BIVIA.apiKeyEnvVars[0] as string;

export const SYSTEM_ONE_DEFAULT_MODELS: Readonly<Record<string, string>> = Object.fromEntries(
	SYSTEM_ONE_DECISION_PROVIDERS.map((provider) => [provider.id, provider.defaultModel]),
);

export function systemOneDecisionProvider(id: string): SystemOneDecisionProvider | undefined {
	return SYSTEM_ONE_DECISION_PROVIDERS.find((provider) => provider.id === id);
}

export function getSystemOneEnvApiKey(
	providerId: string,
	env: Record<string, string | undefined> = process.env,
): string | undefined {
	for (const key of systemOneDecisionProvider(providerId)?.apiKeyEnvVars ?? []) {
		const value = env[key];
		if (value !== undefined && value.length > 0) return value;
	}
	return undefined;
}

export function systemOneProvider(
	spec: SystemOneDecisionProvider,
	env: Record<string, string | undefined> = process.env,
): Provider {
	const baseUrl = (spec.baseUrlEnv === undefined ? undefined : env[spec.baseUrlEnv]) || spec.baseUrl;
	const models: ClassifierModel<"typesafe-system-one">[] = [
		{
			type: "classifier",
			id: spec.defaultModel,
			name: spec.modelName,
			api: "typesafe-system-one",
			provider: spec.id,
			baseUrl,
			input: ["text", "image"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: spec.contextWindow,
			compat: { imageInput: "assets", sendImageOptInHeader: false },
		},
	];
	return createProvider({
		id: spec.id,
		name: spec.name,
		baseUrl,
		auth: {
			apiKey: envApiKeyAuth(`${spec.name} API key`, spec.apiKeyEnvVars),
		},
		models,
		classifiers: {
			"typesafe-system-one": typesafeSystemOneApi(),
		},
	});
}

export function registerDecisionProviders(runtime: ModelRuntime, env: Record<string, string | undefined> = process.env): void {
	for (const spec of SYSTEM_ONE_DECISION_PROVIDERS) {
		if (runtime.getModelsOfType("classifier", spec.id).length === 0) {
			runtime.registerNativeProvider(systemOneProvider(spec, env));
		}
	}
}

export interface DecisionGateway {
	readonly providerId: string;
	readonly baseUrl: string;
}

/** The connected provider whose endpoint also serves this decision provider (a custom server pointed at its gateway). */
export function decisionGatewayFor(runtime: ModelRuntime, decisionProviderId: string): DecisionGateway | undefined {
	for (const provider of runtime.getProviders()) {
		if (provider.id === decisionProviderId || !runtime.hasConfiguredAuth(provider.id)) continue;
		const baseUrl = runtime.getModels(provider.id)[0]?.baseUrl;
		if (baseUrl !== undefined && decisionGatewayBackend(baseUrl) === decisionProviderId) return { providerId: provider.id, baseUrl };
	}
	return undefined;
}
