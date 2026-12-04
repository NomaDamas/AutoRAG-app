/**
 * Settings → AI 모델 / 웹 검색 toolkit (`createAiCustomizerToolkit`), composed by `settings-customizer`.
 *
 * Edits the shared AutoRAG config through the same service the pages write through, so a
 * model/role change is byte-identical to a click in `AiPage` and a web-search change matches
 * `WebPage`.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { JEV_SLLM_BACKEND, jevModelsFor, ocrModelsFor, rerankModelsFor } from "../../../shared/ai-roles";
import { maskSecret } from "../../../shared/secret-guard";
import {
	catalogModelEntry,
	connectedProviders,
	defaultEnvName,
	roleSelectionFromConfig,
	staticCatalogEntry,
	thinkingLevelOf,
	webSearchStateOf,
	webSearchUpdates,
	type RoleId,
} from "../../../shared/ai-role-state";
import { readImportableSource, scanCodingAgents, type CodingAgentScanInputs } from "../../coding-agent-credentials";
import { createGuardedBashTool } from "../guarded-bash";
import { readOmpProviders, resolveOmpProviderKey, type OmpInputs, type OmpProviderDefinition } from "../../omp-config";
import { isAllowedAgentApi, ALLOWED_AGENT_APIS } from "../../../shared/model-config";
import type { CustomProviderImport } from "../../provider-auth-service";
import {
	decompositionConfigUpdates,
	jevConfigUpdates,
	jevSllmConfigUpdates,
	modelConfigUpdates,
	rerankConfigUpdates,
	visualParseOcrLocalConfigUpdates,
	visualParseOcrOffConfigUpdates,
	visualParseOcrRemoteConfigUpdates,
	visualParseVlmConfigUpdates,
	visualParseVlmOffConfigUpdates,
} from "../../../shared/model-config";
import { THINKING_LEVELS, WEBSEARCH_PROVIDERS } from "../../../shared/settings-options";
import type { AutoRagConfigUpdate, ModelCatalogEntry, ProviderSummary } from "../../../shared/settings-contract";
import {
	createCustomizerKit,
	textResult,
	type ConfigCustomizerDeps,
	type CustomizerToolkit,
	type Localized,
} from "./customizer-kit";

export interface AiCustomizerToolkitDeps extends ConfigCustomizerDeps {
	readonly platform?: NodeJS.Platform;
	/**
	 * Adds a provider definition (protocol, address, models, key reference) taken from another agent. Main-process only, so the service
	 * injects it; without it `import_omp_provider` is not offered.
	 */
	readonly importCustomProvider?: (input: CustomProviderImport) => Promise<{ readonly id: string; readonly providers: readonly ProviderSummary[] }>;
	/**
	 * Where the `bash` tool runs and where the coding-agent scan looks. The service passes it from the app's own home folder;
	 * when absent the `bash` tool is not offered and the scan falls back to this process.
	 */
	readonly shell?: {
		readonly homeDir?: string;
		readonly cwd: string;
		readonly env: NodeJS.ProcessEnv;
	};
}

function localized(ko: string, en: string, ja: string, zh: string): Localized {
	return { ko, en, ja, zh };
}

export function createAiCustomizerToolkit(deps: AiCustomizerToolkitDeps): CustomizerToolkit {
	const kit = createCustomizerKit(deps);

	async function apply(
		updates: readonly AutoRagConfigUpdate[],
		summary: Localized,
		fields: readonly string[],
		warnings: readonly string[] = [],
	): Promise<AgentToolResult> {
		kit.ensureLive();
		try {
			await deps.settings.configPatch(updates);
		} catch (error) {
			return textResult({ ok: false, error: error instanceof Error ? error.message : String(error), warnings });
		}
		kit.record({ kind: "ai", summary, fields, ...(warnings.length > 0 ? { warnings } : {}) });
		return textResult({ ok: true, applied: fields, warnings });
	}

	const getAiSettings = defineTool({
		name: "get_ai_settings",
		label: "Inspect AI Models & Web Search",
		description:
			"Read which providers are connected (their model ids and names), the current answer / question-decomposition / Jev / rerank selections, the answer model's thinking depth, and the web-search state. Never returns API keys or any secret.",
		parameters: Type.Object({}),
		execute: async () => {
			kit.ensureLive();
			const snapshot = await deps.settings.configGet();
			const connected = connectedProviders(await deps.settings.providersList());
			const modelChoices = connected.flatMap((provider) => provider.models.map((model) => `${provider.id}:${model.id}`));
			const visualModelChoices = connected.flatMap((provider) =>
				provider.models.filter((model) => model.supportsImage !== false).map((model) => `${provider.id}:${model.id}`),
			);
			const jevChoices = connected.flatMap((provider) => jevModelsFor(provider).map((model) => `${provider.id}:${model.id}`));
			const rerankChoices = connected.flatMap((provider) => rerankModelsFor(provider.id).map((model) => `${provider.id}:${model.id}`));
			const ocrChoices = connected.flatMap((provider) => ocrModelsFor(provider.id).map((model) => `${provider.id}:${model.id}`));
			return textResult({
				ok: true,
				providers: connected.map((provider) => ({
					id: provider.id,
					name: provider.name,
					models: provider.models.map((model) => ({ id: model.id, name: model.name })),
				})),
				roles: {
					answer: { current: roleSelectionFromConfig("answer", snapshot.config, connected), choices: modelChoices },
					decomposition: { current: roleSelectionFromConfig("decomposition", snapshot.config, connected), choices: modelChoices, specials: ["same", "default"] },
					jev: { current: roleSelectionFromConfig("jev", snapshot.config, connected), choices: jevChoices, specials: [JEV_SLLM_BACKEND] },
					rerank: { current: roleSelectionFromConfig("rerank", snapshot.config, connected), choices: rerankChoices, specials: ["off"] },
					visualParse: { current: roleSelectionFromConfig("visualParse", snapshot.config, connected), choices: visualModelChoices, specials: ["off"] },
					visualParseOcr: {
						current: roleSelectionFromConfig("visualParseOcr", snapshot.config, connected),
						choices: ocrChoices,
						specials: ["off", "auto", "kordoc", "tesseract"],
					},
				},
				thinking: { current: thinkingLevelOf(snapshot.config), levels: THINKING_LEVELS.map((level) => level.value) },
				webSearch: { ...webSearchStateOf(snapshot.config), providers: WEBSEARCH_PROVIDERS.map((provider) => provider.id) },
			});
		},
	});

	const setModelRole = defineTool({
		name: "set_model_role",
		label: "Set a Model Role",
		description:
			"Point one of the four AI roles (answer, decomposition, jev, rerank) at a model of a CONNECTED provider, or use one of its specials (decomposition `same`/`default`, jev `sllm`, rerank `off`). Model ids must come from `get_ai_settings`; unconnected providers and unknown ids are refused with the valid choices.",
		parameters: Type.Object({
			role: Type.Union(
				[
					Type.Literal("answer"),
					Type.Literal("decomposition"),
					Type.Literal("jev"),
					Type.Literal("rerank"),
					Type.Literal("visualParse"),
					Type.Literal("visualParseOcr"),
				],
				{
					description: "Which role to change.",
				},
			),
			provider: Type.Optional(
				Type.String({ description: "A connected provider id from `get_ai_settings`; the provider must actually serve the role for jev/rerank." }),
			),
			modelId: Type.Optional(Type.String({ description: "The exact model id from that provider's catalog (or its jev/rerank list)." })),
			special: Type.Optional(
				Type.Union(
					[
						Type.Literal("same"),
						Type.Literal("default"),
						Type.Literal("sllm"),
						Type.Literal("off"),
						Type.Literal("auto"),
						Type.Literal("kordoc"),
						Type.Literal("tesseract"),
					],
					{
						description:
							"A non-model choice: decomposition `same`/`default`, jev `sllm`, rerank `off`, visualParse `off`, visualParseOcr `off`/`auto`/`kordoc`/`tesseract`.",
					},
				),
			),
		}),
		execute: async (_callId, params) => {
			kit.ensureLive();
			const warnings: string[] = [];
			const snapshot = await deps.settings.configGet();
			const connected = connectedProviders(await deps.settings.providersList());
			const role: RoleId = params.role;

			if (params.special !== undefined) {
				const special = params.special;
				if (role === "decomposition" && special === "same") {
					return apply(
						[{ path: ["queryDecomposition"], value: false }],
						localized("질문 분해를 답변 모델과 동일하게 설정", "Set decomposition to the answer model", "質問分解を回答モデルと同じに設定", "已将问题分解设为与回答模型相同"),
						["queryDecomposition"],
						warnings,
					);
				}
				if (role === "decomposition" && special === "default") {
					return apply(
						[{ path: ["queryDecomposition"], remove: true }],
						localized("질문 분해 모델을 기본값으로 복원", "Reset the decomposition model to its default", "質問分解モデルを既定に戻しました", "已将问题分解模型重置为默认"),
						["queryDecomposition"],
						warnings,
					);
				}
				if (role === "jev" && special === JEV_SLLM_BACKEND) {
					return apply(
						jevSllmConfigUpdates(),
						localized("판단 모델을 소형 채팅 모델로 설정", "Set the decision model to the small chat model", "判定モデルを小型チャットモデルに設定", "已将判定模型设为小型聊天模型"),
						["jev.backend"],
						warnings,
					);
				}
				if (role === "rerank" && special === "off") {
					return apply(
						[{ path: ["rerank"], value: false }],
						localized("리랭커를 사용 안 함으로 설정", "Turned the reranker off", "リランカーをオフに設定", "已停用重排器"),
						["rerank"],
						warnings,
					);
				}
				if (role === "visualParse" && special === "off") {
					return apply(
						visualParseVlmOffConfigUpdates(snapshot.config),
						localized("시각 문서 파싱(VLM)을 사용 안 함으로 설정", "Turned visual VLM parsing off", "視覚パース (VLM) をオフに設定", "已停用视觉解析 (VLM)"),
						["visualParse"],
						warnings,
					);
				}
				if (role === "visualParseOcr" && special === "off") {
					return apply(
						visualParseOcrOffConfigUpdates(snapshot.config),
						localized("OCR 모델을 사용 안 함으로 설정", "Turned OCR model off", "OCR モデルをオフに設定", "已停用 OCR 模型"),
						["visualParse"],
						warnings,
					);
				}
				if (role === "visualParseOcr" && (special === "auto" || special === "kordoc" || special === "tesseract")) {
					return apply(
						visualParseOcrLocalConfigUpdates(special, snapshot.config),
						localized(`OCR 모델을 로컬(${special})로 설정`, `Set OCR engine to local (${special})`, `OCR モデルをローカル (${special}) に設定`, `已将 OCR 引擎设为本地 (${special})`),
						["visualParse"],
						warnings,
					);
				}
				warnings.push(`'${special}' is not a valid option for the '${role}' role.`);
				if (params.provider === undefined || params.modelId === undefined) {
					return textResult({ ok: false, error: `'${special}' is not a valid option for the '${role}' role.`, warnings });
				}
			}

			const providerId = params.provider;
			const modelId = params.modelId;
			if (providerId === undefined || modelId === undefined) {
				return textResult({ ok: false, error: "Provide either a special, or both provider and modelId.", warnings });
			}
			const provider = connected.find((item) => item.id === providerId);
			if (provider === undefined) {
				const roleChoices =
					role === "jev"
						? connected.flatMap((item) => jevModelsFor(item).map((model) => `${item.id}:${model.id}`))
						: role === "rerank"
							? connected.flatMap((item) => rerankModelsFor(item.id).map((model) => `${item.id}:${model.id}`))
							: role === "visualParseOcr"
								? connected.flatMap((item) => ocrModelsFor(item.id).map((model) => `${item.id}:${model.id}`))
								: connected.flatMap((item) => item.models.map((model) => `${item.id}:${model.id}`));
				return textResult({
					ok: false,
					error: `Provider '${providerId}' is not connected. Connect it from the AI models page, then try again.`,
					choices: roleChoices,
					warnings,
				});
			}

			let entry: ModelCatalogEntry;
			let updates: readonly AutoRagConfigUpdate[];
			let summary: Localized;
			if (role === "jev" || role === "rerank" || role === "visualParseOcr") {
				const models = role === "jev" ? jevModelsFor(provider) : role === "rerank" ? rerankModelsFor(providerId) : ocrModelsFor(providerId);
				const match = models.find((model) => model.id === modelId);
				if (match === undefined) {
					return textResult({
						ok: false,
						error: `Provider '${providerId}' does not serve ${role} model '${modelId}'.`,
						choices: models.map((model) => `${providerId}:${model.id}`),
						warnings,
					});
				}
				entry = staticCatalogEntry(provider, match.id, match.label);
				updates =
					role === "jev"
						? jevConfigUpdates(entry, provider)
						: role === "rerank"
							? rerankConfigUpdates(entry)
							: visualParseOcrRemoteConfigUpdates(entry, snapshot.config);
				summary =
					role === "jev"
						? localized(`Jev 모델을 ${match.label}로 변경`, `Changed the Jev model to ${match.label}`, `Jev モデルを ${match.label} に変更`, `已将 Jev 模型更改为 ${match.label}`)
						: role === "rerank"
							? localized(`리랭커를 ${match.label}로 설정`, `Set the reranker to ${match.label}`, `リランカーを ${match.label} に設定`, `已将重排器设为 ${match.label}`)
							: localized(`OCR 모델을 ${match.label}로 변경`, `Changed the OCR model to ${match.label}`, `OCR モデルを ${match.label} に変更`, `已将 OCR 模型更改为 ${match.label}`);
			} else {
				const match = catalogModelEntry(provider, modelId);
				if (match === null) {
					return textResult({
						ok: false,
						error: `Provider '${providerId}' does not offer model '${modelId}'.`,
						choices: provider.models.map((model) => `${providerId}:${model.id}`),
						warnings,
					});
				}
				entry = match;
				updates =
					role === "answer"
						? modelConfigUpdates(entry)
						: role === "visualParse"
							? visualParseVlmConfigUpdates(entry, snapshot.config)
							: decompositionConfigUpdates(entry);
				const name = entry.name.trim().length > 0 ? entry.name.trim() : entry.id;
				summary =
					role === "answer"
						? localized(`답변 모델을 ${name}로 변경`, `Changed the answer model to ${name}`, `回答モデルを ${name} に変更`, `已将回答模型更改为 ${name}`)
						: role === "visualParse"
							? localized(`시각 파싱(VLM) 모델을 ${name}로 변경`, `Changed the visual VLM model to ${name}`, `視覚パース (VLM) モデルを ${name} に変更`, `已将视觉解析 (VLM) 模型更改为 ${name}`)
							: localized(`질문 분해 모델을 ${name}로 변경`, `Changed the decomposition model to ${name}`, `質問分解モデルを ${name} に変更`, `已将问题分解模型更改为 ${name}`);
			}
			return apply(
				updates,
				summary,
				updates.map((update) => update.path.join(".")),
				warnings,
			);
		},
	});

	const setThinkingLevel = defineTool({
		name: "set_thinking_level",
		label: "Set the Answer Model's Thinking Depth",
		description: "Set the answer model's thinking depth (`thinking.final`) to one of the page's fixed levels.",
		parameters: Type.Object({
			level: Type.String({ description: "One of: off, low, medium, high, max." }),
		}),
		execute: async (_callId, params) => {
			kit.ensureLive();
			const level = THINKING_LEVELS.find((item) => item.value === params.level);
			if (level === undefined) {
				return textResult({ ok: false, error: `'${params.level}' is not a thinking level.`, choices: THINKING_LEVELS.map((item) => item.value) });
			}
			return apply(
				[{ path: ["thinking", "final"], value: level.value }],
				localized(`사고 깊이를 ${level.value}로 변경`, `Changed the thinking depth to ${level.value}`, `思考の深さを ${level.value} に変更`, `已将思考深度更改为 ${level.value}`),
				["thinking.final"],
			);
		},
	});

	const updateWebSearch = defineTool({
		name: "update_web_search",
		label: "Update Web Search",
		description:
			"Turn web search on or off, pin the provider (or pass `auto` to clear it), and turn web-page fetching on or off. Writes the same `webSearch` shapes as the web-search page.",
		parameters: Type.Object({
			enabled: Type.Optional(Type.Boolean({ description: "Whether web search is used at all." })),
			provider: Type.Optional(Type.String({ description: "A provider id from the page's list, or `auto` to remove the pinned provider." })),
			fetchEnabled: Type.Optional(Type.Boolean({ description: "Whether search results may be fetched and read as pages." })),
		}),
		execute: async (_callId, params) => {
			kit.ensureLive();
			if (params.enabled === undefined && params.provider === undefined && params.fetchEnabled === undefined) {
				return textResult({ ok: false, error: "Provide at least one of enabled, provider, fetchEnabled." });
			}
			const snapshot = await deps.settings.configGet();
			const fields: string[] = [];
			const fragments: Localized[] = [];
			let provider: string | undefined;
			if (params.provider !== undefined && params.provider !== "auto") {
				const known = WEBSEARCH_PROVIDERS.find((item) => item.id === params.provider);
				if (known === undefined) {
					return textResult({ ok: false, error: `'${params.provider}' is not a supported web-search provider.`, choices: WEBSEARCH_PROVIDERS.map((item) => item.id) });
				}
				provider = known.id;
				fields.push("webSearch.provider");
				fragments.push(localized(`웹 검색 공급자를 ${known.label}로 변경`, `Changed the web search provider to ${known.label}`, `ウェブ検索プロバイダーを ${known.label} に変更`, `已将网页搜索提供方更改为 ${known.label}`));
			} else if (params.provider === "auto") {
				provider = "auto";
				fields.push("webSearch.provider");
				fragments.push(localized("웹 검색 공급자를 자동으로 설정", "Reset the web search provider to automatic", "ウェブ検索プロバイダーを自動に設定", "已将网页搜索提供方设为自动"));
			}
			if (params.enabled !== undefined) {
				fields.push("webSearch.enabled");
				fragments.push(params.enabled ? localized("웹 검색을 사용하도록 설정", "Enabled web search", "ウェブ検索を有効化", "已启用网页搜索") : localized("웹 검색을 사용하지 않도록 설정", "Disabled web search", "ウェブ検索を無効化", "已停用网页搜索"));
			}
			if (params.fetchEnabled !== undefined) {
				fields.push("webSearch.fetch.enabled");
				fragments.push(params.fetchEnabled ? localized("웹 페이지 가져오기를 사용하도록 설정", "Enabled web page fetching", "ウェブページ取得を有効化", "已启用网页抓取") : localized("웹 페이지 가져오기를 사용하지 않도록 설정", "Disabled web page fetching", "ウェブページ取得を無効化", "已停用网页抓取"));
			}
			const summary: Localized = {
				ko: fragments.map((fragment) => fragment.ko).join(", "),
				en: fragments.map((fragment) => fragment.en).join(", "),
				ja: fragments.map((fragment) => fragment.ja).join(", "),
				zh: fragments.map((fragment) => fragment.zh).join(", "),
			};
			const updates = webSearchUpdates(snapshot.config, {
				...(params.enabled === undefined ? {} : { enabled: params.enabled }),
				...(provider === undefined ? {} : { provider }),
				...(params.fetchEnabled === undefined ? {} : { fetchEnabled: params.fetchEnabled }),
			});
			return apply(updates, summary, fields);
		},
	});

	async function scanInputs(): Promise<CodingAgentScanInputs> {
		const env = deps.shell?.env ?? process.env;
		const homeDir = deps.shell?.homeDir ?? env.HOME?.trim() ?? env.USERPROFILE?.trim() ?? homedir();
		// A key Dazzi saved is in `env` only because Dazzi loads its store at startup: it is not another program's key.
		const ownEnvNames = new Set((await deps.settings.credentialsList()).filter((entry) => entry.stored).map((entry) => entry.envName));
		return { homeDir, env, ownEnvNames, ...(deps.platform === undefined ? {} : { platform: deps.platform }) };
	}

	/** The error every credential tool returns when no masked field is attached to this window. */
	function noSecretField(): AgentToolResult {
		return textResult({
			ok: false,
			error: "There is no masked key field in this window. Open the AI models page and use its connect (서비스 연결) button, or sign in, instead.",
		});
	}

	const connectProviderKey = defineTool({
		name: "connect_provider_key",
		label: "Connect a Provider API Key",
		description:
			"Open a masked key field so the person can type a provider's API key. The key goes from the panel straight into the encrypted credential store; the AI only ever learns that it was saved and a masked tail. Refuses OAuth-only providers and subscriptions (use their sign-in on the page). The schema has no field for a key: never accept a key typed in chat.",
		parameters: Type.Object({
			provider: Type.String({ description: "A provider id from the AI models page that supports an API key (see get_ai_settings)." }),
		}),
		execute: async (_callId, params) => {
			kit.ensureLive();
			const providers = await deps.settings.providersList();
			const provider = providers.find((entry) => entry.id === params.provider);
			if (provider === undefined) {
				return textResult({ ok: false, error: `Provider '${params.provider}' is not one of the installed providers.`, choices: providers.map((entry) => entry.id) });
			}
			if (!provider.authKinds.includes("api_key")) {
				return textResult({
					ok: false,
					error: provider.subscription
						? `'${provider.name}' is a subscription you sign in to, not an API key. Ask the person to use the sign-in button on the page.`
						: `'${provider.name}' connects with a sign-in (OAuth), not an API key. Ask the person to use the connect button on the page.`,
				});
			}
			const secrets = deps.secrets;
			const prompter = secrets?.prompter?.();
			if (secrets === undefined || prompter === undefined) return noSecretField();
			const envName = provider.apiKeyEnv ?? defaultEnvName(provider.id);
			const answer = await prompter.askSecret({
				title: { ko: `${provider.name} API 키`, en: `API key for ${provider.name}`, ja: `${provider.name} の API キー`, zh: `${provider.name} 的 API 密钥` }[kit.lang()],
				detail: {
					ko: "이 컴퓨터에 암호화되어 저장됩니다. AI는 이 키를 볼 수 없습니다.",
					en: "Stored encrypted on this computer. The AI never sees it.",
					ja: "このコンピューターに暗号化して保存されます。AI はこのキーを見ません。",
					zh: "加密存储在此计算机上。AI 永远不会看到它。",
				}[kit.lang()],
				hint: envName,
			});
			if (answer.kind !== "secret") return textResult({ ok: false, cancelled: true });
			const value = answer.value;
			secrets.known.add(value);
			try {
				await deps.settings.credentialsSet(envName, value);
			} catch (error) {
				return textResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
			}
			kit.record({
				kind: "ai",
				summary: localized(`${provider.name} API 키를 저장했습니다`, `Saved the ${provider.name} API key`, `${provider.name} の API キーを保存しました`, `已保存 ${provider.name} 的 API 密钥`),
				fields: [`credentials.${envName}`],
			});
			return textResult({ ok: true, provider: provider.id, envName, masked: maskSecret(value) });
		},
	});

	function ompInputs(): OmpInputs {
		const env = deps.shell?.env ?? process.env;
		return { homeDir: deps.shell?.homeDir ?? env.HOME?.trim() ?? env.USERPROFILE?.trim() ?? homedir(), env, ...(deps.platform === undefined ? {} : { platform: deps.platform }) };
	}

	/** Why a provider of omp's cannot be brought over as it is, or null when it can. */
	function ompBlocker(definition: OmpProviderDefinition): string | null {
		if (!isAllowedAgentApi(definition.api)) return `its protocol '${definition.api}' is not one Dazzi speaks (${ALLOWED_AGENT_APIS.join(", ")})`;
		if (definition.models.length === 0) return "it lists no models";
		if (definition.keyKind === "command") return "its key comes from a command omp runs, which Dazzi does not run";
		return null;
	}

	/** omp's custom providers as the scan reports them: what they are and whether they can come over, never a key. */
	function ompReport(): { readonly installed: boolean; readonly providers: readonly Record<string, unknown>[] } {
		const inputs = ompInputs();
		const installed = existsSync(join(inputs.homeDir, ".omp", "agent"));
		if (!installed) return { installed: false, providers: [] };
		return {
			installed: true,
			providers: readOmpProviders(inputs).map((definition) => {
				const blocker = ompBlocker(definition);
				const keyAvailable = definition.keyKind === "none" ? true : definition.keyKind === "command" ? false : resolveOmpProviderKey(inputs, definition) !== null;
				return {
					name: definition.name,
					api: definition.api,
					baseUrl: definition.baseUrl,
					modelCount: definition.models.length,
					models: definition.models.slice(0, 8).map((model) => model.id),
					keyKind: definition.keyKind,
					...(definition.keyEnvName === null ? {} : { envName: definition.keyEnvName }),
					keyAvailable,
					importable: blocker === null,
					...(blocker === null ? {} : { why: blocker }),
					source: `omp:${definition.name}`,
				};
			}),
		};
	}

	const scanCodingAgentsTool = defineTool({
		name: "scan_coding_agents",
		label: "Scan Other Coding Agents for Keys",
		description:
			"Look for API keys and logins other coding agents on this computer already hold (Claude Code, Codex, Gemini CLI, opencode, pi, Aider) and this process's environment variables. Reports where each key lives and which Dazzi provider it maps to, never the key itself. OAuth/subscription logins are reported but cannot be imported: they belong to the product that issued them.",
		parameters: Type.Object({}),
		execute: async () => {
			kit.ensureLive();
			const providers = await deps.settings.providersList();
			const scan = scanCodingAgents(await scanInputs(), providers);
			const omp = ompReport();
			return textResult({ ok: true, ...scan, agents: [...scan.agents, { id: "omp", name: "omp (oh-my-pi)", installed: omp.installed, credentials: [], providers: omp.providers }] });
		},
	});

	const importCodingAgentKey = defineTool({
		name: "import_coding_agent_key",
		label: "Import a Coding Agent's Key",
		description:
			"Copy an API key another coding agent holds (a source id from scan_coding_agents) into Dazzi's encrypted credential store, after the person confirms. The app reads the value itself; the AI never sees it and the key is never printed. Only api_key sources can be imported — OAuth logins cannot.",
		parameters: Type.Object({
			source: Type.String({ description: "A source id returned by scan_coding_agents (e.g. codex-file, env:OPENAI_API_KEY)." }),
			provider: Type.String({ description: "The Dazzi provider id to store the key under; it must support an API key." }),
		}),
		execute: async (_callId, params) => {
			kit.ensureLive();
			const providers = await deps.settings.providersList();
			const target = providers.find((entry) => entry.id === params.provider);
			if (target === undefined) {
				return textResult({ ok: false, error: `Provider '${params.provider}' is not one of the installed providers.`, choices: providers.map((entry) => entry.id) });
			}
			if (!target.authKinds.includes("api_key")) {
				return textResult({ ok: false, error: `'${target.name}' does not take an API key. Ask the person to use its sign-in on the page.` });
			}
			const secrets = deps.secrets;
			const prompter = secrets?.prompter?.();
			if (secrets === undefined || prompter === undefined) return noSecretField();
			const found = readImportableSource(params.source, await scanInputs());
			if (!found.ok) return textResult({ ok: false, error: found.error, sources: found.sources });
			const { key } = found;
			const envName = target.apiKeyEnv ?? defaultEnvName(target.id);
			const answer = await prompter.askConfirm({
				title: {
					ko: `${target.name} 키를 ${key.agent}에서 가져올까요?`,
					en: `Import the ${target.name} key from ${key.agent}?`,
					ja: `${key.agent} から ${target.name} のキーをインポートしますか？`,
					zh: `要从 ${key.agent} 导入 ${target.name} 密钥吗？`,
				}[kit.lang()],
				lines: [`From: ${key.from}`, "Saved to: Dazzi encrypted credential store", "The key itself is not shown to the AI."],
			});
			if (answer.kind !== "confirm" || !answer.confirmed) return textResult({ ok: false, cancelled: true });
			secrets.known.add(key.value);
			try {
				await deps.settings.credentialsSet(envName, key.value);
			} catch (error) {
				return textResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
			}
			kit.record({
				kind: "ai",
				summary: localized(`${target.name} API 키를 ${key.agent}에서 가져왔습니다`, `Imported the ${target.name} API key from ${key.agent}`, `${key.agent} から ${target.name} の API キーをインポートしました`, `已从 ${key.agent} 导入 ${target.name} 的 API 密钥`),
				fields: [`credentials.${envName}`],
			});
			return textResult({ ok: true, provider: target.id, envName, masked: maskSecret(key.value), from: key.from });
		},
	});

	const importOmpProvider = defineTool({
		name: "import_omp_provider",
		label: "Import a Provider From omp",
		description:
			"Bring one of omp's custom providers (its protocol, address and model list, plus the key it uses) into Dazzi as it is, after the person confirms, so its models can be chosen for a role. The app reads the key itself; the AI never sees it. Use the name `scan_coding_agents` lists under omp.",
		parameters: Type.Object({
			provider: Type.String({ description: "The provider's name as `scan_coding_agents` lists it under omp (for example `myproxy`)." }),
		}),
		execute: async (_callId, params) => {
			kit.ensureLive();
			const importCustom = deps.importCustomProvider;
			const prompter = deps.secrets?.prompter?.();
			if (importCustom === undefined || prompter === undefined || deps.secrets === undefined) return noSecretField();
			const inputs = ompInputs();
			const definitions = readOmpProviders(inputs);
			const definition = definitions.find((entry) => entry.name === params.provider);
			if (definition === undefined) {
				return textResult({ ok: false, error: `omp has no provider '${params.provider}'.`, choices: definitions.map((entry) => entry.name) });
			}
			const blocker = ompBlocker(definition);
			if (blocker !== null) return textResult({ ok: false, error: `'${definition.name}' cannot be brought over: ${blocker}.` });
			const key = definition.keyKind === "none" ? null : resolveOmpProviderKey(inputs, definition);
			// A key written into omp's file has no variable name; Dazzi keeps keys in the environment by name, so it gets one from the provider's.
			const keyEnvName = definition.keyEnvName ?? (key === null ? null : defaultEnvName(definition.name) || null);
			const lines = [
				`From: omp, provider '${definition.name}'`,
				`Address: ${definition.baseUrl}`,
				`Protocol: ${definition.api}`,
				`Models: ${definition.models.length} (${definition.models.slice(0, 4).map((model) => model.id).join(", ")}${definition.models.length > 4 ? ", …" : ""})`,
				key === null
					? definition.keyEnvName === null
						? "Key: none"
						: `Key: ${definition.keyEnvName} was not found in this computer's environment or shell profile, so the provider is added without a key`
					: `Key: ${definition.keyEnvName === null ? "written in omp's config" : definition.keyEnvName} is read by the app and saved in the encrypted store${keyEnvName === null || keyEnvName === definition.keyEnvName ? "" : ` as ${keyEnvName}`}; the AI never sees it`,
			];
			const answer = await prompter.askConfirm({
				title: { ko: `omp의 '${definition.name}' 제공자를 가져올까요?`, en: `Import omp's '${definition.name}' provider?`, ja: `omp の '${definition.name}' プロバイダーを取り込みますか？`, zh: `要导入 omp 的“${definition.name}”提供商吗？` }[kit.lang()],
				lines,
			});
			if (answer.kind !== "confirm" || !answer.confirmed) return textResult({ ok: false, cancelled: true });
			if (key !== null) deps.secrets.known.add(key.value);
			let imported: { readonly id: string };
			try {
				imported = await importCustom({
					label: definition.name,
					api: definition.api,
					baseUrl: definition.baseUrl,
					apiKeyEnvName: keyEnvName,
					...(key === null ? {} : { apiKeyValue: key.value }),
					models: definition.models,
				});
			} catch (error) {
				return textResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
			}
			kit.record({
				kind: "ai",
				summary: localized(`omp의 ${definition.name} 제공자를 가져왔습니다 (모델 ${definition.models.length}개)`, `Imported omp's ${definition.name} provider (${definition.models.length} models)`, `omp の ${definition.name} プロバイダーを取り込みました（モデル ${definition.models.length} 個）`, `已导入 omp 的 ${definition.name} 提供商（${definition.models.length} 个模型）`),
				fields: [`providers.${imported.id}`],
			});
			return textResult({
				ok: true,
				provider: imported.id,
				models: definition.models.length,
				keyStored: key !== null,
				...(key === null && definition.keyEnvName !== null ? { note: `${definition.keyEnvName} was not found, so the provider has no key yet: use connect_provider_key for '${imported.id}' or set ${definition.keyEnvName} and import again.` } : {}),
			});
		},
	});

	const tools: ToolDefinition[] = [getAiSettings, setModelRole, setThinkingLevel, updateWebSearch, connectProviderKey, scanCodingAgentsTool, importCodingAgentKey];
	if (deps.importCustomProvider !== undefined) tools.push(importOmpProvider);
	if (deps.shell !== undefined) {
		tools.push(
			createGuardedBashTool({
				cwd: deps.shell.cwd,
				env: deps.shell.env,
			}),
		);
	}
	return kit.toolkit(tools);
}
