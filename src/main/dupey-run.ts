import { spawn as nodeSpawn } from "node:child_process";
import { constants, setPriority as osSetPriority } from "node:os";

const DUPEY_TIMEOUT_MS = 120_000;

export interface DupeyRunOptions {
	readonly executable?: string;
	readonly timeoutMs?: number;
	readonly spawn?: typeof nodeSpawn;
	readonly setPriority?: (pid: number, priority: number) => void;
}

/**
 * A dupey runner for the librarian's `scanWithDupey({ run })` that starts the CLI below normal OS priority.
 * dupey has no thread or job flag and fans out over every core, so on a busy machine (a refresh is parsing) the only
 * lever is to let the scheduler favor Dazzi and the foreground apps. The priority change is best effort: a platform
 * or sandbox that refuses it still gets its scan.
 */
export function createLowPriorityDupeyRun(options: DupeyRunOptions = {}): (args: readonly string[]) => Promise<string> {
	const spawn = options.spawn ?? nodeSpawn;
	const setPriority = options.setPriority ?? osSetPriority;
	const executable = options.executable ?? "dupey";
	const timeoutMs = options.timeoutMs ?? DUPEY_TIMEOUT_MS;
	return (args) =>
		new Promise((resolve, reject) => {
			const child = spawn(executable, [...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
			if (child.pid !== undefined) {
				try {
					setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
				} catch {
					// best effort: the scan matters more than its priority
				}
			}
			// Bytes decoded once: a chunk boundary can cut a multi-byte (Korean) path.
			const stdout: Buffer[] = [];
			const stderr: Buffer[] = [];
			let settled = false;
			const timeout = setTimeout(() => {
				child.kill("SIGTERM");
				if (!settled) {
					settled = true;
					reject(new Error("dupey timed out."));
				}
			}, timeoutMs);
			child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
			child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
			child.once("error", (error) => {
				clearTimeout(timeout);
				if (!settled) {
					settled = true;
					reject(new Error(`Unable to run dupey: ${error.message}`));
				}
			});
			child.once("close", (code) => {
				clearTimeout(timeout);
				if (settled) return;
				settled = true;
				if (code === 0) {
					resolve(Buffer.concat(stdout).toString("utf8"));
					return;
				}
				const message = Buffer.concat(stderr).toString("utf8").trim();
				reject(new Error(`dupey failed with exit code ${code ?? "unknown"}${message.length > 0 ? `: ${message}` : ""}`));
			});
		});
}
