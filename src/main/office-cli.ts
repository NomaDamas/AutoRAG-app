import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export interface OfficeCliWarning {
	readonly code: string;
	readonly message: string;
	readonly suggestion?: string;
}

export interface OfficeCliResult {
	readonly status: "ok" | "error";
	readonly command?: string;
	readonly summary?: string;
	readonly output_path?: string;
	readonly warnings?: readonly OfficeCliWarning[];
	readonly detail?: unknown;
	readonly error?: string;
	readonly message?: string;
	readonly suggestion?: string;
	readonly code?: number;
}

export class OfficeCliError extends Error {
	readonly code: string;
	readonly exitCode: number;
	readonly suggestion: string | undefined;
	readonly detail: unknown;

	constructor(message: string, options: { readonly code: string; readonly exitCode: number; readonly suggestion?: string; readonly detail?: unknown }) {
		super(message);
		this.name = "OfficeCliError";
		this.code = options.code;
		this.exitCode = options.exitCode;
		this.suggestion = options.suggestion;
		this.detail = options.detail;
	}
}

export function resolveOfficeRuntimeDir(env: NodeJS.ProcessEnv = process.env): string | null {
	const override = env.DAZZI_OFFICE_RUNTIME_DIR?.trim();
	if (override && existsSync(override)) return resolve(override);

	const candidates: string[] = [];
	const resourcesPath = (process as NodeJS.Process & { readonly resourcesPath?: string }).resourcesPath;
	if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
		candidates.push(join(resourcesPath, "ieumoffice-runtime"));
	}
	const here = dirname(fileURLToPath(import.meta.url));
	candidates.push(resolve(here, "..", "..", ".upstream", "ieumoffice-runtime"));
	candidates.push(resolve(process.cwd(), ".upstream", "ieumoffice-runtime"));

	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

export function parseOfficeCliJson(stdout: string): OfficeCliResult {
	const trimmed = stdout.trim();
	if (trimmed.length === 0) {
		throw new OfficeCliError("Office CLI returned empty output (expected JSON).", { code: "empty_output", exitCode: 1 });
	}
	try {
		const direct = JSON.parse(trimmed) as unknown;
		if (typeof direct === "object" && direct !== null && !Array.isArray(direct)) {
			return direct as OfficeCliResult;
		}
	} catch {
		return parseTrailingJsonLine(trimmed);
	}
	return parseTrailingJsonLine(trimmed);
}

function parseTrailingJsonLine(trimmed: string): OfficeCliResult {

	const lines = trimmed.split(/\r?\n/u);
	for (let i = lines.length - 1; i >= 0; i -= 1) {
		const line = lines[i]?.trim() ?? "";
		if (!line.startsWith("{")) continue;
		try {
			const parsed = JSON.parse(line) as unknown;
			if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
				return parsed as OfficeCliResult;
			}
		} catch {
			continue;
		}
	}

	throw new OfficeCliError(`Office CLI output did not contain valid JSON: ${trimmed.slice(0, 240)}`, {
		code: "invalid_json",
		exitCode: 1,
	});
}

export interface OfficeCliOptions {
	readonly runtimeDir?: string | null;
	readonly nodeExecutable?: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly timeoutMs?: number;
}

export interface OfficeCli {
	isAvailable(): boolean;
	runtimeDir(): string | null;
	withLock<T>(filePath: string, fn: () => Promise<T>): Promise<T>;
	run(args: readonly string[], options?: { readonly signal?: AbortSignal; readonly timeoutMs?: number; readonly cwd?: string }): Promise<OfficeCliResult>;
}

function resolveNodeLaunch(env: NodeJS.ProcessEnv, override?: string): { readonly command: string; readonly extraEnv: Record<string, string> } {
	if (override) return { command: override, extraEnv: {} };
	if (typeof process.versions.electron === "string") {
		return { command: process.execPath, extraEnv: { ELECTRON_RUN_AS_NODE: "1" } };
	}
	const bundled = env.AUTORAG_TOOLS_DIR ? join(env.AUTORAG_TOOLS_DIR, "node", process.platform === "win32" ? "node.exe" : "bin/node") : "";
	if (bundled && existsSync(bundled)) {
		return { command: bundled, extraEnv: {} };
	}
	return { command: "node", extraEnv: {} };
}

export function createOfficeCli(options: OfficeCliOptions = {}): OfficeCli {
	const baseEnv = options.env ?? process.env;
	const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const locks = new Map<string, Promise<unknown>>();

	const getRuntimeDir = (): string | null =>
		options.runtimeDir !== undefined ? options.runtimeDir : resolveOfficeRuntimeDir(baseEnv);

	const getCliPath = (): string | null => {
		const dir = getRuntimeDir();
		if (dir === null) return null;
		const bundle = join(dir, "cli", "genoffice.cjs");
		return existsSync(bundle) ? bundle : null;
	};

	const withLock = async <T>(filePath: string, fn: () => Promise<T>): Promise<T> => {
		const key = resolve(filePath);
		const prior = locks.get(key) ?? Promise.resolve();
		let release!: () => void;
		const gate = new Promise<void>((res) => {
			release = res;
		});
		const tail = prior.then(() => gate);
		locks.set(key, tail);
		await prior;
		try {
			return await fn();
		} finally {
			release();
			if (locks.get(key) === tail) locks.delete(key);
		}
	};

	const run = async (
		args: readonly string[],
		runOptions: { readonly signal?: AbortSignal; readonly timeoutMs?: number; readonly cwd?: string } = {},
	): Promise<OfficeCliResult> => {
		const cliPath = getCliPath();
		const dir = getRuntimeDir();
		if (cliPath === null || dir === null) {
			throw new OfficeCliError("IeumOffice CLI runtime is not staged. Run `node scripts/sync-ieumoffice.mjs`.", {
				code: "runtime_unavailable",
				exitCode: 4,
			});
		}

		const fullArgs = args.includes("--json") ? [cliPath, ...args] : [cliPath, ...args, "--json"];
		const sidecarName = process.platform === "win32" ? "xlsx-sidecar.exe" : "xlsx-sidecar";
		const sidecarPath = join(dir, "bin", sidecarName);
		const launch = resolveNodeLaunch(baseEnv, options.nodeExecutable);
		const cliNodeModules = join(dir, "cli", "node_modules");
		const existingNodePath = baseEnv.NODE_PATH ? [baseEnv.NODE_PATH] : [];
		const nodePath = existsSync(cliNodeModules)
			? [cliNodeModules, ...existingNodePath].join(process.platform === "win32" ? ";" : ":")
			: baseEnv.NODE_PATH;
		const childEnv: NodeJS.ProcessEnv = {
			...baseEnv,
			...launch.extraEnv,
			...(nodePath ? { NODE_PATH: nodePath } : {}),
			...(existsSync(sidecarPath) ? { GENOFFICE_SIDECAR_PATH: sidecarPath } : {}),
		};

		const timeoutMs = runOptions.timeoutMs ?? defaultTimeoutMs;
		return new Promise<OfficeCliResult>((resolvePromise, rejectPromise) => {
			const child = spawn(launch.command, fullArgs, {
				cwd: runOptions.cwd ?? dir,
				env: childEnv,
				stdio: ["ignore", "pipe", "pipe"],
			});

			let stdout = "";
			let stderr = "";
			let settled = false;

			const finish = (cb: () => void): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				runOptions.signal?.removeEventListener("abort", onAbort);
				cb();
			};

			const onAbort = (): void => {
				child.kill("SIGTERM");
				finish(() =>
					rejectPromise(new OfficeCliError("Office CLI command was cancelled.", { code: "cancelled", exitCode: 130 })),
				);
			};

			if (runOptions.signal?.aborted) {
				onAbort();
				return;
			}
			runOptions.signal?.addEventListener("abort", onAbort, { once: true });

			const timer = setTimeout(() => {
				child.kill("SIGTERM");
				finish(() =>
					rejectPromise(
						new OfficeCliError(`Office CLI timed out after ${timeoutMs}ms.`, { code: "timeout", exitCode: 124 }),
					),
				);
			}, timeoutMs);

			child.stdout.on("data", (chunk: Buffer) => {
				if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk.toString("utf8");
			});
			child.stderr.on("data", (chunk: Buffer) => {
				if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk.toString("utf8");
			});
			child.on("error", (err) => {
				finish(() =>
					rejectPromise(
						new OfficeCliError(`Failed to spawn Office CLI: ${err.message}`, { code: "spawn_error", exitCode: 1 }),
					),
				);
			});
			child.on("close", (code) => {
				const exitCode = code ?? 1;
				finish(() => {
					try {
						const parsed = parseOfficeCliJson(stdout);
						if (exitCode !== 0 || parsed.status === "error") {
							rejectPromise(
								new OfficeCliError(parsed.message ?? stderr.trim() ?? `Office CLI exited with code ${exitCode}`, {
									code: parsed.error ?? "cli_error",
									exitCode,
									...(parsed.suggestion === undefined ? {} : { suggestion: parsed.suggestion }),
									detail: parsed.detail,
								}),
							);
							return;
						}
						resolvePromise(parsed);
					} catch (parseErr) {
						if (parseErr instanceof OfficeCliError) {
							rejectPromise(
								exitCode !== 0 && stderr.trim().length > 0
									? new OfficeCliError(stderr.trim(), { code: "cli_error", exitCode })
									: parseErr,
							);
							return;
						}
						rejectPromise(parseErr);
					}
				});
			});
		});
	};

	return {
		isAvailable: () => getCliPath() !== null,
		runtimeDir: getRuntimeDir,
		withLock,
		run,
	};
}
