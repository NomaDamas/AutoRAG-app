/**
 * ssh to a sidecar: another Mac that lends this run its VM slots (and, when it
 * opts in, its own desktop). The sidecar is reached with the developer's normal
 * ssh configuration (aliases, ProxyJump, Tailscale hostnames), never with the
 * key baked into the golden image; that key only opens the VMs.
 */

import { spawn } from "node:child_process";

export const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

/** Options for every connection to a sidecar: no prompts, and a dead link fails fast instead of hanging a run. */
export const CONTROL_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=6"];

/**
 * What a non-interactive ssh shell on the sidecar needs before it can find
 * `tart`, `bun`, and the rest (it skips the login profile, so brew is not on PATH).
 */
export function remotePrelude(sidecar) {
	const tartHome = sidecar.tartHome ? `; export TART_HOME=${shellQuote(sidecar.tartHome)}` : "";
	return `export PATH=/opt/homebrew/bin:/usr/local/bin:$HOME/.bun/bin:$HOME/bin:$HOME/tools/node/bin:$PATH${tartHome}`;
}

/**
 * Run a shell command on the sidecar. Resolves with the exit code (255 means
 * the connection itself failed) and the combined output. `tty` makes the remote
 * command die with the connection (Ctrl-C here ends the remote run too), at the
 * price of CRLF line endings.
 */
export function remoteRun(sidecar, command, { onData, signal, tty = false } = {}) {
	return new Promise((resolve, reject) => {
		const args = [...CONTROL_OPTIONS, tty ? "-tt" : "-T", sidecar.ssh, `${remotePrelude(sidecar)}; ${command}`];
		const child = spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"], signal });
		let output = "";
		const collect = (chunk) => {
			const text = String(chunk);
			output += text;
			onData?.(text);
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		child.once("error", (error) => (error.name === "AbortError" ? resolve({ code: null, output, aborted: true }) : reject(error)));
		child.once("close", (code) => resolve({ code, output }));
	});
}

/** `rsync` arguments that make the remote end ssh with the sidecar-control options. */
export const sidecarRsh = () => `ssh ${CONTROL_OPTIONS.map(shellQuote).join(" ")}`;
