import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AutoRagConfigService } from "../src/main/autorag-config-service";
import type { DataSourceStatusService } from "../src/main/datasource-status";
import type { ModelStatusService } from "../src/main/model-status";
import type { ProviderCredentialService } from "../src/main/provider-credentials";
import { createSettingsService } from "../src/main/settings-service";
import type {
	AutoRagConfigSnapshot,
	ConfigRefreshResult,
	ConfiguredModelSnapshot,
	DataSourcesSnapshot,
	DataSourceSyncResult,
	ProviderCredentialStatus,
} from "../src/shared/settings-contract";

const directories: string[] = [];

afterEach(async () => {
	await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const EMPTY_SNAPSHOT: DataSourcesSnapshot = {
	configPath: "/autorag/config.json",
	configExists: true,
	error: null,
	refresh: { state: "idle", phase: null, finishedAt: null },
	local: { documentCount: null, updatedAt: null },
	sources: [],
};

const EMPTY_SYNC: DataSourceSyncResult = {
	id: "team-slack",
	ok: true,
	state: "indexed",
	chunkCount: 0,
	indexedAt: null,
	durationMs: 0,
	diagnostics: [],
	error: null,
};

const noDataSources: DataSourceStatusService = {
	list: async () => EMPTY_SNAPSHOT,
	setEnabled: async () => undefined,
	setDescription: async () => undefined,
	sync: async () => EMPTY_SYNC,
};

const EMPTY_MODEL: ConfiguredModelSnapshot = {
	configPath: "/autorag/config.json",
	configExists: true,
	error: null,
	model: null,
};

const noModels: ModelStatusService = {
	resolve: async () => EMPTY_MODEL,
};

const EMPTY_CONFIG: AutoRagConfigSnapshot = { configPath: "/autorag/config.json", configExists: true, error: null, config: {} };

const noConfig: AutoRagConfigService = {
	get: async () => EMPTY_CONFIG,
	set: async () => EMPTY_CONFIG,
	remove: async () => EMPTY_CONFIG,
	patch: async () => EMPTY_CONFIG,
	rename: async () => EMPTY_CONFIG,
	modelsCatalog: async () => ({ error: null, providers: [] }),
};

const noRefresh = async (): Promise<ConfigRefreshResult> => ({
	ok: true,
	methods: [],
	scanned: 0,
	written: 0,
	deleted: 0,
	skipped: 0,
	diagnostics: [],
	error: null,
});

const noCredentials: ProviderCredentialService = {
	list: async (): Promise<readonly ProviderCredentialStatus[]> => [],
	set: async (): Promise<readonly ProviderCredentialStatus[]> => [],
	remove: async (): Promise<readonly ProviderCredentialStatus[]> => [],
	load: async (): Promise<readonly string[]> => [],
};

const baseDeps = { config: noConfig, refreshConfig: noRefresh, credentials: noCredentials };

describe("createSettingsService", () => {
	it("persists settings and permissions", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-"));
		directories.push(directory);
		const service = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });

		await service.set({ errorReporting: false });
		await service.permSet("/tmp/docs", "allow", "apply-all");
		expect((await service.permGet("/tmp/docs/readme.md")).value).toBe("allow");

		const reloaded = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await reloaded.get()).errorReporting).toBe(false);
		expect((await reloaded.permGet("/tmp/docs/readme.md")).value).toBe("allow");
	});

	it("starts in the system language until the user has stored a choice", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-language-"));
		directories.push(directory);
		const service = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps, systemLanguage: "ja" });
		expect((await service.get()).language).toBe("ja");

		await service.set({ language: "zh" });
		const reloaded = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps, systemLanguage: "ja" });
		expect((await reloaded.get()).language).toBe("zh");
	});

	it("keeps the language stored by an earlier version over the system language", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-language-stored-"));
		directories.push(directory);
		await writeFile(join(directory, "settings-state.json"), JSON.stringify({ settings: { language: "ko" }, permissions: {} }));
		const service = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps, systemLanguage: "en" });
		expect((await service.get()).language).toBe("ko");
	});

	it("defaults to Korean when no system language is supplied", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-language-default-"));
		directories.push(directory);
		const service = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await service.get()).language).toBe("ko");
	});

	it("keeps usage analytics off until the user turns it on, independent of error reporting", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-analytics-"));
		directories.push(directory);
		// A settings file written before the toggle existed.
		await mkdir(directory, { recursive: true });
		await writeFile(join(directory, "settings-state.json"), JSON.stringify({ settings: { language: "ko", errorReporting: true }, permissions: {} }));
		const service = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect(await service.get()).toMatchObject({ usageAnalytics: false, errorReporting: true });

		await service.set({ usageAnalytics: true });
		await service.set({ errorReporting: false });
		const reloaded = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect(await reloaded.get()).toMatchObject({ usageAnalytics: true, errorReporting: false });
	});

	it("defaults showHiddenFiles off and persists the toggle", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-hidden-"));
		directories.push(directory);
		const service = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });

		expect((await service.get()).showHiddenFiles).toBe(false);

		await service.set({ showHiddenFiles: true });
		const reloaded = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await reloaded.get()).showHiddenFiles).toBe(true);
	});

	it("keeps the host awake for remote access by default, persists the choice, and gives a profile saved before the setting existed the default", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-keep-awake-"));
		directories.push(directory);
		const service = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await service.get()).remoteKeepAwake).toBe(true);

		await service.set({ remoteKeepAwake: false });
		const reloaded = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await reloaded.get()).remoteKeepAwake).toBe(false);

		const legacy = await mkdtemp(join(tmpdir(), "autorag-settings-keep-awake-legacy-"));
		directories.push(legacy);
		await writeFile(join(legacy, "settings-state.json"), JSON.stringify({ settings: { remoteAccess: true }, permissions: {} }), "utf8");
		const migrated = createSettingsService({ directory: legacy, dataSources: noDataSources, models: noModels, ...baseDeps });
		const settings = await migrated.get();
		expect(settings.remoteAccess).toBe(true);
		expect(settings.remoteKeepAwake).toBe(true);
	});

	it("starts the permission mode on readonly, migrates legacy ask/auto, persists a choice, and never keeps an invalid value", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-approval-"));
		directories.push(directory);
		const service = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await service.get()).approvalMode).toBe("readonly");

		await service.set({ approvalMode: "full" });
		const reloaded = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await reloaded.get()).approvalMode).toBe("full");

		// A patch carrying anything invalid leaves the last good mode.
		await reloaded.set({ approvalMode: "yolo" as never });
		expect((await reloaded.get()).approvalMode).toBe("full");
		// Legacy `ask` / `auto` stored by earlier Dazzi versions migrate safely to `readonly`.
		await writeFile(join(directory, "settings-state.json"), JSON.stringify({ settings: { approvalMode: "auto" }, permissions: {} }));
		const migrated = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await migrated.get()).approvalMode).toBe("readonly");
		await writeFile(join(directory, "settings-state.json"), JSON.stringify({ settings: { approvalMode: "yolo" }, permissions: {} }));
		const corrupted = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await corrupted.get()).approvalMode).toBe("readonly");
	});

	it("defaults to light appearance and persists the global dark choice", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-appearance-"));
		directories.push(directory);
		const service = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });

		expect((await service.get()).appearance).toBe("light");
		await service.set({ appearance: "dark" });
		const reloaded = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await reloaded.get()).appearance).toBe("dark");
	});

	it("notifies the host when appearance changes", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-appearance-change-"));
		directories.push(directory);
		const seen: string[] = [];
		const service = createSettingsService({
			directory,
			dataSources: noDataSources,
			models: noModels,
			...baseDeps,
			onSettingsChanged: (settings) => seen.push(settings.appearance),
		});

		await service.set({ appearance: "dark" });
		expect(seen).toEqual(["dark"]);
	});

	it("defaults the dupey scan interval to 60 minutes and notifies listeners on change", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-dupey-"));
		directories.push(directory);
		const seen: number[] = [];
		const service = createSettingsService({
			directory,
			dataSources: noDataSources,
			models: noModels,
			...baseDeps,
			onSettingsChanged: (settings) => seen.push(settings.dupeyScanIntervalMinutes),
		});

		expect((await service.get()).dupeyScanIntervalMinutes).toBe(60);

		await service.set({ dupeyScanIntervalMinutes: 15 });
		expect(seen).toEqual([15]);
		const reloaded = createSettingsService({ directory, dataSources: noDataSources, models: noModels, ...baseDeps });
		expect((await reloaded.get()).dupeyScanIntervalMinutes).toBe(15);
	});

	it("serves datasources live from the shared config instead of a persisted copy", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-sources-"));
		directories.push(directory);
		const toggles: Array<{ id: string; enabled: boolean }> = [];
		let listed = 0;
		const service = createSettingsService({
			directory,
			dataSources: {
				list: async () => ({ ...EMPTY_SNAPSHOT, configPath: `/autorag/config-${++listed}.json` }),
				setEnabled: async (id, enabled) => {
					toggles.push({ id, enabled });
				},
				setDescription: async () => undefined,
				sync: async () => EMPTY_SYNC,
			},
			models: noModels,
			...baseDeps,
		});

		expect((await service.sourcesList()).configPath).toBe("/autorag/config-1.json");
		expect((await service.sourcesSetEnabled("team-slack", false)).configPath).toBe("/autorag/config-2.json");
		expect((await service.sourcesList()).configPath).toBe("/autorag/config-3.json");
		expect(toggles).toEqual([{ id: "team-slack", enabled: false }]);
	});

	it("resolves the active model live from the shared config instead of a persisted copy", async () => {
		const directory = await mkdtemp(join(tmpdir(), "autorag-settings-models-"));
		directories.push(directory);
		let resolved = 0;
		const service = createSettingsService({
			directory,
			dataSources: noDataSources,
			models: {
				resolve: async () => ({
					...EMPTY_MODEL,
					configPath: `/autorag/config-${++resolved}.json`,
					model: {
						provider: "openrouter",
						modelId: "deepseek/deepseek-v4.1-flash",
						displayName: "deepseek/deepseek-v4.1-flash",
						api: "openai-completions",
						baseUrl: "https://openrouter.ai/api/v1",
						resolutionSource: "config",
						auth: { present: true, source: "env", envName: "OPENROUTER_API_KEY" },
					},
				}),
			},
			...baseDeps,
		});

		const first = await service.modelsResolve();
		expect(first.configPath).toBe("/autorag/config-1.json");
		expect(first.model?.provider).toBe("openrouter");
		expect(first.model?.modelId).toBe("deepseek/deepseek-v4.1-flash");
		expect((await service.modelsResolve()).configPath).toBe("/autorag/config-2.json");
	});
});
