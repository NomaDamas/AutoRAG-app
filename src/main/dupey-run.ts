import { spawn as nodeSpawn } from "node:child_process";
import { constants, setPriority as osSetPriority } from "node:os";

const DUPEY_TIMEOUT_MS = 120_000;

/**
 * Folder names every duplicate scan skips, on top of dupey's own (`node_modules`, `.git`, `target`, …).
 *
 * `.jikji` is the index the bundled `jikji` tool writes inside every folder it prepares (Documents, Downloads, Desktop):
 * thousands of `doc_meta/*.json` and map files that are Dazzi's own output, never the person's documents. Measured on
 * one Mac (Documents: 42 GB, 454k files; its `.jikji` 4.4 GB): `dupey scan ~/Documents --json` took 227 s and printed
 * 928 MB, of which `.jikji` alone was 215 s, 231,655 of 246,071 files, and 2,335 of 4,206 families. With
 * `--exclude-dir .jikji` the same scan took 29 s and printed 48 MB, well inside the 120 s limit.
 */
export const DUPEY_EXCLUDE_DIRS: readonly string[] = [".jikji"];

/**
 * Removes the top-level `"files"` array from `dupey scan --json` while it streams in, leaving `"files": []`.
 *
 * That array holds one fingerprint record (content hash plus a fuzzy hash) per file read, and nothing in the app uses
 * it: version stacks come from `families`. It is also most of the output (640 MB of the 928 MB above). Buffered whole,
 * output that large cannot even become a string (Node caps strings at 2^29 - 24 characters: `ERR_STRING_TOO_LONG`), so a
 * big enough folder fails however long the scan is allowed to run. The JSON is walked byte by byte; UTF-8 continuation
 * bytes never equal `"`, `\`, `{`, `}`, `[`, `]`, `:`, or `,`, so multi-byte paths cannot confuse it.
 */
class RawOutput {
	private readonly chunks: Buffer[] = [];
	push(chunk: Buffer): void {
		this.chunks.push(chunk);
	}
	toString(): string {
		return Buffer.concat(this.chunks).toString("utf8");
	}
}

export class DupeyFileListDropper {
	private readonly kept: Buffer[] = [];
	private depth = 0;
	private inString = false;
	private escaped = false;
	private expectKey = false;
	private key: number[] | null = null;
	private lastKey = "";
	/** 0: copying; 1: after `"files":`, before its value; 2: inside the dropped value. */
	private skip: 0 | 1 | 2 = 0;
	private skipDepth = 0;

	push(chunk: Buffer): void {
		let keepFrom = 0;
		for (let i = 0; i < chunk.length; i += 1) {
			const byte = chunk[i] as number;
			if (this.skip === 2) {
				if (this.inString) {
					if (this.escaped) this.escaped = false;
					else if (byte === 0x5c) this.escaped = true;
					else if (byte === 0x22) this.inString = false;
					continue;
				}
				if (byte === 0x22) this.inString = true;
				else if (byte === 0x5b || byte === 0x7b) this.skipDepth += 1;
				else if (byte === 0x5d || byte === 0x7d) {
					this.skipDepth -= 1;
					if (this.skipDepth === 0) {
						this.skip = 0;
						keepFrom = i + 1;
					}
				}
				continue;
			}
			if (this.skip === 1) {
				if (byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09) continue;
				if (byte === 0x5b || byte === 0x7b) {
					this.kept.push(Buffer.from("[]"));
					this.skip = 2;
					this.skipDepth = 1;
					continue;
				}
				// Not an array or object: leave the value as it is.
				this.skip = 0;
				keepFrom = i;
			}
			if (this.inString) {
				if (this.escaped) this.escaped = false;
				else if (byte === 0x5c) this.escaped = true;
				else if (byte === 0x22) {
					this.inString = false;
					if (this.key !== null) {
						this.lastKey = Buffer.from(this.key).toString("utf8");
						this.key = null;
					}
				}
				if (this.key !== null && this.inString) this.key.push(byte);
				continue;
			}
			if (byte === 0x22) {
				this.inString = true;
				if (this.depth === 1 && this.expectKey) {
					this.key = [];
					this.expectKey = false;
				}
			} else if (byte === 0x7b || byte === 0x5b) {
				this.depth += 1;
				if (this.depth === 1 && byte === 0x7b) this.expectKey = true;
			} else if (byte === 0x7d || byte === 0x5d) {
				this.depth -= 1;
			} else if (byte === 0x2c && this.depth === 1) {
				this.expectKey = true;
			} else if (byte === 0x3a && this.depth === 1 && this.lastKey === "files") {
				this.lastKey = "";
				this.kept.push(chunk.subarray(keepFrom, i + 1));
				this.skip = 1;
			}
		}
		if (this.skip === 0 && keepFrom < chunk.length) this.kept.push(chunk.subarray(keepFrom));
	}

	toString(): string {
		return Buffer.concat(this.kept).toString("utf8");
	}
}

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
			// Only `scan --json` prints the file list; any other command's output is passed through untouched.
			const stdout = args[0] === "scan" && args.includes("--json") ? new DupeyFileListDropper() : new RawOutput();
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
					resolve(stdout.toString());
					return;
				}
				const message = Buffer.concat(stderr).toString("utf8").trim();
				reject(new Error(`dupey failed with exit code ${code ?? "unknown"}${message.length > 0 ? `: ${message}` : ""}`));
			});
		});
}
