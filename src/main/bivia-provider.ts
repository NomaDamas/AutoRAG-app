import {
	type ClassifierModel,
	createProvider,
	envApiKeyAuth,
	type Provider,
} from "@earendil-works/pi-ai";
import { typesafeSystemOneApi } from "@earendil-works/pi-ai/api/typesafe-system-one.lazy";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

export const BIVIA_PROVIDER_ID = "bivia";
export const BIVIA_BASE_URL = "https://api.articul8.ai/bivia/v1";
export const BIVIA_DEFAULT_MODEL = "dec-1";
export const BIVIA_API_KEY_ENV = "BIVIA_API_KEY";
export const BIVIA_API_KEY_ENV_VARS: readonly string[] = [BIVIA_API_KEY_ENV, "A8_API_KEY"];

export function getBiviaEnvApiKey(env: Record<string, string | undefined> = process.env): string | undefined {
	for (const key of BIVIA_API_KEY_ENV_VARS) {
		const value = env[key];
		if (value !== undefined && value.length > 0) return value;
	}
	return undefined;
}

export function biviaProvider(): Provider {
	const models: ClassifierModel<"typesafe-system-one">[] = [
		{
			type: "classifier",
			id: BIVIA_DEFAULT_MODEL,
			name: "Bivia (dec-1)",
			api: "typesafe-system-one",
			provider: BIVIA_PROVIDER_ID,
			baseUrl: BIVIA_BASE_URL,
			input: ["text", "image"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 64000,
			compat: { imageInput: "assets", sendImageOptInHeader: false },
		},
	];
	return createProvider({
		id: BIVIA_PROVIDER_ID,
		name: "Bivia",
		baseUrl: BIVIA_BASE_URL,
		auth: {
			apiKey: envApiKeyAuth("Bivia API key", BIVIA_API_KEY_ENV_VARS),
		},
		models,
		classifiers: {
			"typesafe-system-one": typesafeSystemOneApi(),
		},
	});
}

export function registerBiviaProvider(runtime: ModelRuntime): void {
	if (runtime.getModelsOfType("classifier", BIVIA_PROVIDER_ID).length === 0) {
		runtime.registerNativeProvider(biviaProvider());
	}
}
