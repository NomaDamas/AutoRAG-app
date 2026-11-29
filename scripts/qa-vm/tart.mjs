/**
 * Thin wrappers over the `tart` CLI. `createTart()` drives this machine's tart
 * (storage follows `TART_HOME`, which `applyConfig()` sets); `createTart(sidecar)`
 * drives the same commands on a sidecar Mac over ssh, so the run code is the same
 * for both. The module-level exports are the local instance.
 */

import { execFileSync, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { CONTROL_OPTIONS, remotePrelude, shellQuote } from "./ssh.mjs";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createTart(sidecar = null) {
	const tart = (args) =>
		sidecar === null
			? execFileSync("tart", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
			: execFileSync("ssh", [...CONTROL_OPTIONS, "-T", sidecar.ssh, `${remotePrelude(sidecar)}; tart ${args.map(shellQuote).join(" ")}`], {
					encoding: "utf8",
					stdio: ["ignore", "pipe", "pipe"],
					maxBuffer: 16 * 1024 * 1024,
				});

	/** `tart list` entries: `{ Name, Running, Source, ... }`. */
	const listVms = () => JSON.parse(tart(["list", "--format", "json"]));
	const vmRunning = (name) => listVms().some((vm) => vm.Name === name && vm.Running);

	function stopVm(name) {
		try {
			tart(["stop", name]);
		} catch {
			// Already stopped.
		}
	}

	async function waitUntilStopped(name, timeoutMs = 90_000) {
		const deadline = Date.now() + timeoutMs;
		while (vmRunning(name)) {
			if (Date.now() > deadline) throw new Error(`${name} did not stop within ${timeoutMs / 1000}s`);
			await sleep(1000);
		}
	}

	return {
		sidecar,
		available() {
			try {
				tart(["--version"]);
				return true;
			} catch {
				return false;
			}
		},
		listVms,
		vmExists: (name) => listVms().some((vm) => vm.Name === name && vm.Source === "local"),
		vmRunning,
		/** Name match across every source: a pulled OCI image is listed by its full reference, not as "local". */
		anyVmExists: (name) => listVms().some((vm) => vm.Name === name),
		cloneVm: (from, to) => tart(["clone", from, to]),
		renameVm: (from, to) => tart(["rename", from, to]),
		configureVm(name, { cpu, memoryMb, display }) {
			const args = ["set", name, "--cpu", String(cpu), "--memory", String(memoryMb)];
			if (display !== undefined) args.push("--display", display);
			tart(args);
		},
		/**
		 * Boot a VM as a detached process, headless. Locally it logs to `logFile`; on a
		 * sidecar the log stays beside the VM, under `~/.autorag-qa/<name>.log` there.
		 * Callers stop the VM through `stopVm`, never by killing the process.
		 */
		startVm(name, { logFile, args = ["--no-graphics"] }) {
			if (sidecar === null) {
				const log = openSync(logFile, "a");
				const child = spawn("tart", ["run", name, ...args], { detached: true, stdio: ["ignore", log, log] });
				closeSync(log);
				child.unref();
				return child;
			}
			const remoteLog = `$HOME/.autorag-qa/${name}.log`;
			const run = `mkdir -p "$HOME/.autorag-qa" && nohup tart run ${[name, ...args].map(shellQuote).join(" ")} >> "${remoteLog}" 2>&1 < /dev/null &`;
			execFileSync("ssh", [...CONTROL_OPTIONS, "-n", sidecar.ssh, `${remotePrelude(sidecar)}; ${run}`], { stdio: "ignore" });
			return null;
		},
		/** The guest's IP once it has DHCP-leased one. On a sidecar the address is only reachable from the sidecar. */
		waitForIp: (name, seconds = 120) => tart(["ip", name, "--wait", String(seconds)]).trim(),
		stopVm,
		waitUntilStopped,
		/** `tart export`/`tart import`, for moving the golden image onto a sidecar. */
		exportVm: (name, path) => tart(["export", name, path]),
		importVm: (path, name) => tart(["import", path, name]),
		/**
		 * Stop and delete a VM. Safe on one that is missing, half-created, or already
		 * stopped. A VM that is still listed after the delete failed is rethrown:
		 * callers must not release their slot (or report success) around an orphan.
		 */
		async destroyVm(name) {
			if (!listVms().some((vm) => vm.Name === name)) return;
			stopVm(name);
			try {
				await waitUntilStopped(name);
				tart(["delete", name]);
			} catch (error) {
				// A concurrent destroy of the same VM may have won; that is success.
				if (!listVms().some((vm) => vm.Name === name)) return;
				process.stderr.write(`[qa:vm] could not delete ${name}${sidecar === null ? "" : ` on ${sidecar.name}`}: ${error.message}\n`);
				throw error;
			}
		},
	};
}

const local = createTart();

export const tartAvailable = local.available;
export const listVms = local.listVms;
export const vmExists = local.vmExists;
export const vmRunning = local.vmRunning;
export const anyVmExists = local.anyVmExists;
export const cloneVm = local.cloneVm;
export const renameVm = local.renameVm;
export const configureVm = local.configureVm;
export const startVm = local.startVm;
export const waitForIp = local.waitForIp;
export const stopVm = local.stopVm;
export const waitUntilStopped = local.waitUntilStopped;
export const destroyVm = local.destroyVm;

export const pullImage = (image) => execFileSync("tart", ["pull", image], { stdio: "inherit" });

/** Boot into macOS Recovery with the VNC server on; resolves with the endpoint tart prints. */
export function startRecovery(name) {
	const child = spawn("tart", ["run", name, "--recovery", "--vnc-experimental", "--no-clipboard", "--no-graphics"], { stdio: ["ignore", "pipe", "pipe"] });
	const endpoint = new Promise((resolve, reject) => {
		let seen = "";
		const onData = (chunk) => {
			seen += String(chunk);
			const match = /vnc:\/\/:(\S+)@127\.0\.0\.1:(\d+)/.exec(seen);
			if (match !== null) resolve({ password: match[1], port: match[2] });
		};
		child.stdout.on("data", onData);
		child.stderr.on("data", onData);
		child.once("close", () => reject(new Error("tart exited before printing a VNC endpoint")));
	});
	return { child, endpoint };
}
