/**
 * Sidecars: other Apple Silicon Macs, reached over ssh, that add capacity when
 * this machine's two VM slots are full.
 *
 * A sidecar offers up to three places to run, each with its own slot pool kept
 * here (this machine is the only coordinator of its sidecars):
 *   - two VM slots: tart on the sidecar boots a clone of the golden image there;
 *     the run talks to the guest by hopping through the sidecar (see guest.mjs);
 *   - one desktop slot, only when the sidecar declares `"host": true`: the job
 *     runs on the sidecar's own desktop and takes focus on that Mac.
 *
 * The checkout is staged on the sidecar (`~/.autorag-qa/stage/<slot>`) and then
 * copied from there into the guest, so the 2+ GB of node_modules crosses the link
 * between the Macs once and only its changes after that.
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { GOLDEN, KEY_FILE, MAX_VMS, QA_HOME, RUN_PREFIX } from "./config.mjs";
import { orphanVmNames, parseSidecars, sidecarCapacity, vmExitCode } from "./plan.mjs";
import { remoteRun, shellQuote, sidecarRsh } from "./ssh.mjs";
import { createSlotPool } from "./slots.mjs";
import { createTart } from "./tart.mjs";

const SIDECAR_SLOTS_DIR = join(QA_HOME, "sidecar-slots");
const REMOTE_HOME_QA = ".autorag-qa";

const log = (message) => process.stdout.write(`[qa:vm] ${message}\n`);

export const loadSidecars = (config) => parseSidecars(config);

const firstLine = (text) => text.trim().split("\n")[0] ?? "";

/** Why a sidecar cannot run VMs right now (unreachable, not Apple Silicon, no tart, no golden image), or null. */
export async function sidecarUnavailableReason(sidecar) {
	const probe = await remoteRun(sidecar, "uname -sm");
	if (probe.code !== 0) return `cannot ssh to ${sidecar.ssh} (${firstLine(probe.output) || `exit ${probe.code}`})`;
	if (!probe.output.includes("Darwin arm64")) return `${sidecar.name} is not an Apple Silicon Mac (${firstLine(probe.output)})`;
	const tart = createTart(sidecar);
	try {
		if (!tart.vmExists(GOLDEN)) return `${GOLDEN} is missing on ${sidecar.name} (run: bun run qa sidecar-setup ${sidecar.name})`;
	} catch {
		return `tart is not installed on ${sidecar.name}`;
	}
	// The guest key is what opens the VMs, and the sidecar copies the checkout into the guest itself.
	const key = await remoteRun(sidecar, `test -f "$HOME/${REMOTE_HOME_QA}/id_ed25519" && command -v rsync >/dev/null`);
	if (key.code !== 0) return `${sidecar.name} has no guest key or rsync (run: bun run qa sidecar-setup ${sidecar.name})`;
	return null;
}

/** The sidecar's VM and desktop slot pools. A reclaimed VM slot's VM is destroyed on the sidecar by `destroyReaped`. */
export function openSidecarPools(sidecar) {
	const tart = createTart(sidecar);
	const reaped = [];
	const vmPool = createSlotPool({
		dir: join(SIDECAR_SLOTS_DIR, sidecar.name),
		onReap: (owner) => {
			if (owner?.vm) reaped.push(owner.vm);
		},
	});
	const hostPool = createSlotPool({ dir: join(SIDECAR_SLOTS_DIR, `${sidecar.name}-host`) });
	async function destroyReaped() {
		for (let name = reaped.shift(); name !== undefined; name = reaped.shift()) {
			log(`reclaimed the ${sidecar.name} slot of a dead run; destroying ${name} there`);
			await tart.destroyVm(name);
		}
	}
	return { sidecar, tart, vmPool, hostPool, destroyReaped };
}

/** Take a VM slot on the sidecar, or null when it already runs as many VMs as macOS allows. */
export async function takeSidecarVmSlot(pools, vmName) {
	const { sidecar, tart, vmPool, destroyReaped } = pools;
	vmPool.reapStale();
	await destroyReaped();
	const held = vmPool.holders().flatMap((holder) => (holder.owner?.vm ? [holder.owner.vm] : []));
	const capacity = Math.min(sidecar.maxVms, sidecarCapacity(tart.listVms(), held, { max: MAX_VMS }));
	const slot = vmPool.acquire({ capacity, owner: { vm: vmName, sidecar: sidecar.name } });
	await destroyReaped();
	return slot;
}

/** Take the sidecar's single desktop slot (null while another run holds it). */
export function takeSidecarHostSlot(pools, runName) {
	pools.hostPool.reapStale();
	return pools.hostPool.acquire({ capacity: 1, owner: { host: true, run: runName, sidecar: pools.sidecar.name } });
}

function rsyncToSidecar(sidecar, source, destination, { excludes = [], signal } = {}) {
	return new Promise((resolve, reject) => {
		const args = ["-a", "--delete", "-e", sidecarRsh(), ...excludes.flatMap((pattern) => ["--exclude", pattern]), `${source}/`, `${sidecar.ssh}:${destination}/`];
		const child = spawn("rsync", args, { stdio: ["ignore", "inherit", "inherit"], signal });
		child.once("error", reject);
		child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(signal?.aborted ? "interrupted" : `rsync to ${sidecar.name} exited with ${code}`))));
	});
}

function rsyncFromSidecar(sidecar, source, destination) {
	return new Promise((resolve, reject) => {
		const child = spawn("rsync", ["-a", "-e", sidecarRsh(), `${sidecar.ssh}:${source}/`, `${destination}/`], { stdio: ["ignore", "inherit", "inherit"] });
		child.once("error", reject);
		child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`rsync from ${sidecar.name} exited with ${code}`))));
	});
}

/** Mirror the checkout into `~/.autorag-qa/stage/<name>` on the sidecar; returns that directory relative to its home. */
export async function stageCheckout(sidecar, root, name, { excludes, signal }) {
	const stage = `${REMOTE_HOME_QA}/stage/${name}`;
	const made = await remoteRun(sidecar, `mkdir -p "$HOME/${stage}"`, { signal });
	if (made.code !== 0) throw new Error(`could not prepare ${stage} on ${sidecar.name}: ${made.output.trim()}`);
	await rsyncToSidecar(sidecar, root, stage, { excludes, signal });
	return stage;
}

/**
 * Run a job on the sidecar's own desktop (its `host` slot): stage the checkout,
 * run the sweep or script there, pull the evidence back. The session is a tty so
 * that Ctrl-C here ends the remote run instead of leaving an Electron window
 * driving that Mac. Resolves with the job's exit code (75 when the artifacts
 * could not be pulled).
 */
export async function runOnSidecarHost({ root, job, sidecar, runName, runDir, excludes }) {
	const abort = new AbortController();
	const onSignal = (signal) => abort.abort(new Error(`interrupted by ${signal}`));
	process.once("SIGINT", onSignal);
	process.once("SIGTERM", onSignal);
	const qaOut = `${REMOTE_HOME_QA}/qa-out/${runName}`;
	try {
		mkdirSync(runDir, { recursive: true });
		log(`syncing the checkout to ${sidecar.name} (its own desktop runs this job; a window will take focus there)`);
		const stage = await stageCheckout(sidecar, root, "host", { excludes, signal: abort.signal });
		const command =
			job.kind === "script"
				? `QA_OUT="$HOME/${qaOut}" bun ${[job.file, ...job.args].map(shellQuote).join(" ")}`
				: `bun scripts/manual-qa/run-all.mjs ${job.lanes.map(shellQuote).join(" ")}`;
		// The sweep's evidence directory is excluded from the sync, so a previous run's would still be there.
		const script = `mkdir -p "$HOME/${qaOut}" && cd "$HOME/${stage}" && rm -rf .omo/evidence && ${command}`;
		log(job.kind === "script" ? `running ${job.file} on ${sidecar.name}` : `running lanes on ${sidecar.name}${job.lanes.length > 0 ? `: ${job.lanes.join(", ")}` : " (all)"}`);
		const result = await remoteRun(sidecar, script, { tty: true, signal: abort.signal, onData: (text) => process.stdout.write(text) });
		if (abort.signal.aborted) throw abort.signal.reason;
		if (result.code === 255) throw new Error(`lost the ssh connection to ${sidecar.name} mid-run`);

		const evidence = join(runDir, "evidence");
		mkdirSync(evidence, { recursive: true });
		const remote = job.kind === "script" ? qaOut : `${stage}/.omo/evidence`;
		const pulled = await rsyncFromSidecar(sidecar, remote, evidence).then(
			() => true,
			(error) => {
				log(`could not pull artifacts: ${error.message}`);
				return false;
			},
		);
		log(`artifacts: ${evidence}${pulled ? "" : " (INCOMPLETE)"}`);
		if (pulled) await remoteRun(sidecar, `rm -rf "$HOME/${qaOut}"`);
		return vmExitCode(result.code, pulled);
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
	}
}

/**
 * Prepare a sidecar: check it, install the guest key, and move the golden image
 * onto it. The image goes through `tart export` / `tart import` (one compressed
 * file, about the size of the image), so the sidecar needs neither Recovery
 * automation nor a second 30-minute provisioning. `--no-image` skips that step.
 */
export async function setupSidecar(sidecar, { image }) {
	const say = (message) => process.stdout.write(`[qa:vm sidecar-setup] ${message}\n`);
	say(`checking ${sidecar.name} (${sidecar.ssh})`);
	const probe = await remoteRun(sidecar, "uname -sm; command -v tart rsync || true");
	if (probe.code !== 0) throw new Error(`cannot ssh to ${sidecar.ssh}: ${probe.output.trim()}`);
	if (!probe.output.includes("Darwin arm64")) throw new Error(`${sidecar.name} is not an Apple Silicon Mac: ${firstLine(probe.output)}`);
	if (!/\/tart$/m.test(probe.output)) throw new Error(`tart is not installed on ${sidecar.name} (brew install cirruslabs/cli/tart)`);
	if (!/\/rsync$/m.test(probe.output)) throw new Error(`rsync is not installed on ${sidecar.name}`);

	if (!existsSync(KEY_FILE)) throw new Error(`${KEY_FILE} does not exist; run: bun run qa:vm:setup (the golden image's key is created there)`);
	const made = await remoteRun(sidecar, `mkdir -p "$HOME/${REMOTE_HOME_QA}" && chmod 700 "$HOME/${REMOTE_HOME_QA}"`);
	if (made.code !== 0) throw new Error(`could not create ~/${REMOTE_HOME_QA} on ${sidecar.name}: ${made.output.trim()}`);
	execFileSync("rsync", ["-a", "-e", sidecarRsh(), KEY_FILE, `${sidecar.ssh}:${REMOTE_HOME_QA}/id_ed25519`], { stdio: "inherit" });
	await remoteRun(sidecar, `chmod 600 "$HOME/${REMOTE_HOME_QA}/id_ed25519"`);
	say("guest key installed");

	const remote = createTart(sidecar);
	if (remote.vmExists(GOLDEN)) {
		say(`${GOLDEN} is already on ${sidecar.name}`);
		return;
	}
	if (!image) {
		say(`${GOLDEN} is not on ${sidecar.name}; rerun without --no-image to copy it`);
		return;
	}
	const local = createTart();
	if (!local.vmExists(GOLDEN)) throw new Error(`${GOLDEN} does not exist on this machine; run: bun run qa:vm:setup`);
	const exported = join(QA_HOME, `${GOLDEN}.tvm`);
	const remoteFile = `${REMOTE_HOME_QA}/${GOLDEN}.tvm`;
	try {
		say(`exporting ${GOLDEN} (tens of GB; needs that much free disk here and on ${sidecar.name})`);
		local.exportVm(GOLDEN, exported);
		say(`copying to ${sidecar.name}`);
		execFileSync("rsync", ["-a", "--partial", "--progress", "-e", sidecarRsh(), exported, `${sidecar.ssh}:${remoteFile}`], { stdio: "inherit" });
		say("importing");
		// `tart` gets its arguments quoted, so `$HOME` would not expand there: resolve it first.
		remote.importVm(`${await remoteHome(sidecar)}/${remoteFile}`, GOLDEN);
	} finally {
		rmSync(exported, { force: true });
		await remoteRun(sidecar, `rm -f "$HOME/${remoteFile}"`);
	}
	say(`${GOLDEN} is ready on ${sidecar.name}`);
}

async function remoteHome(sidecar) {
	const { code, output } = await remoteRun(sidecar, 'printf %s "$HOME"');
	if (code !== 0 || !output.startsWith("/")) throw new Error(`could not read $HOME on ${sidecar.name}: ${output.trim()}`);
	return output.trim();
}

/** Print each sidecar's reachability, VMs, and who holds its slots. */
export async function sidecarStatus(sidecars) {
	for (const sidecar of sidecars) {
		const reason = await sidecarUnavailableReason(sidecar);
		log(`sidecar ${sidecar.name} (${sidecar.ssh}): ${reason === null ? "ready" : `unavailable: ${reason}`}${sidecar.host ? " [desktop slot enabled]" : ""}`);
		if (reason !== null && /cannot ssh|not installed/.test(reason)) continue;
		const pools = openSidecarPools(sidecar);
		try {
			const vms = pools.tart.listVms().filter((vm) => vm.Source === "local");
			log(`  macOS VMs running: ${vms.filter((vm) => vm.Running).length}/${MAX_VMS}`);
			for (const vm of vms) log(`    ${vm.Name}  ${vm.Running ? "running" : "stopped"}`);
		} catch (error) {
			log(`  could not list VMs: ${firstLine(error.message)}`);
		}
		const holders = pools.vmPool.holders();
		if (holders.length === 0) log("  VM slots: none held");
		for (const holder of holders) log(`  VM slot ${holder.index}: ${holder.owner === null ? "(starting)" : `${holder.owner.vm} (pid ${holder.owner.pid})`}`);
		const host = pools.hostPool.holders();
		if (sidecar.host) log(host.length === 0 ? "  desktop slot: free" : `  desktop slot: ${host[0].owner?.run ?? "(starting)"}`);
	}
}

/** Destroy pool VMs on each reachable sidecar that no live slot names (leftovers of a crashed run). */
export async function sidecarGc(sidecars) {
	for (const sidecar of sidecars) {
		const reach = await remoteRun(sidecar, "true");
		if (reach.code !== 0) {
			log(`sidecar ${sidecar.name}: unreachable, skipped`);
			continue;
		}
		const pools = openSidecarPools(sidecar);
		pools.vmPool.reapStale();
		await pools.destroyReaped();
		const orphans = orphanVmNames(pools.tart.listVms(), pools.vmPool.holders(), RUN_PREFIX);
		for (const name of orphans) {
			log(`destroying leftover ${name} on ${sidecar.name}`);
			await pools.tart.destroyVm(name);
		}
		if (orphans.length === 0) log(`sidecar ${sidecar.name}: no leftover VMs`);
	}
}
