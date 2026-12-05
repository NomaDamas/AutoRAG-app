/**
 * One QA run: pick the VM path or the host path, then run the lanes.
 *
 * VM path: take a slot, clone the golden image, boot it headless, mirror this
 * checkout into it, run `run-all.mjs` there over ssh, pull the evidence back,
 * and destroy the VM, whatever happened. The VM has its own display, input
 * session, home, and Trash, so the developer's mouse and keyboard stay theirs
 * and several checkouts can run side by side.
 *
 * Sidecars (`sidecars` in `~/.autorag-qa/config.json`) add capacity: when this
 * machine's two VM slots are full the run takes a VM slot on a sidecar Mac, and
 * after that, in `auto` mode only, the sidecar's own desktop. With one sidecar
 * that is five places to run at once: 2 local VMs, 2 sidecar VMs, 1 sidecar desktop.
 *
 * Host path: `run-all.mjs` on this machine, exactly as before. It drives the
 * real desktop, so a window will take focus. Nothing falls back to it silently
 * except when every slot is full: that is announced, then it runs.
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { GOLDEN, GUEST_REPO, MAX_VMS, RUNS_DIR, RUN_PREFIX, SLOTS_DIR, VM_CPU, VM_DISPLAY, VM_MEMORY_MB, applyConfig } from "./config.mjs";
import { GUEST_ENV, guestAddress, pullTree, pushFile, pushTree, pushTreeFromSidecar, shellQuote, sshOk, sshRun, waitForReady, waitForSsh } from "./guest.mjs";
import { embeddingCacheExcludes, guestScriptPath, needsDenseEmbeddingModel, needsEmbeddingAssets, orphanVmNames, planTiers, runVmName, vmCapacity, vmExitCode } from "./plan.mjs";
import { loadSidecars, openSidecarPools, runOnSidecarHost, sidecarGc, sidecarStatus, sidecarUnavailableReason, stageCheckout, takeSidecarHostSlot, takeSidecarVmSlot } from "./sidecar.mjs";
import { remoteRun } from "./ssh.mjs";
import { createSlotPool } from "./slots.mjs";
import { createTart, destroyVm, listVms, tartAvailable, vmExists } from "./tart.mjs";

const log = (message) => process.stdout.write(`[qa:vm] ${message}\n`);

const EFFECTIVE_VM_CPU = Number(process.env.QA_VM_CPU) > 0 ? Number(process.env.QA_VM_CPU) : VM_CPU;
const EFFECTIVE_VM_MEMORY_MB = Number(process.env.QA_VM_MEMORY_MB) > 0 ? Number(process.env.QA_VM_MEMORY_MB) : VM_MEMORY_MB;

/** What the checkout sync leaves out: release artifacts, evidence, and raw upstream clones (keeping built ieumoffice-runtime). */
const SYNC_EXCLUDES = [
	"/.upstream/autorag",
	"/.upstream/librarian-package",
	"/.upstream/ieumoffice",
	"/.omo/evidence",
	"/.autorag",
	"/build/stage",
	"/build/.cache",
	"/dist",
	".DS_Store",
];

function git(root, ...args) {
	try {
		return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return "";
	}
}

/**
 * The slot pool. A reclaimed slot's VM name is collected, and `destroyReaped`
 * (always awaited by the caller) deletes those VMs, so none outlives the
 * command that found it.
 */
function openPool() {
	const reaped = [];
	const pool = createSlotPool({
		dir: SLOTS_DIR,
		onReap: (owner) => {
			if (owner?.vm) reaped.push(owner.vm);
		},
	});
	async function destroyReaped() {
		for (let name = reaped.shift(); name !== undefined; name = reaped.shift()) {
			log(`reclaimed the slot of a dead run; destroying ${name}`);
			await destroyVm(name);
		}
	}
	return { pool, destroyReaped };
}

/** Why the VM path cannot run on this machine at all, or null when it can. */
export function vmUnavailableReason() {
	if (process.platform !== "darwin" || process.arch !== "arm64") return "macOS VMs need an Apple Silicon Mac";
	if (!tartAvailable()) return "tart is not installed";
	if (!vmExists(GOLDEN)) return `${GOLDEN} does not exist (run: bun scripts/qa-vm.mjs setup)`;
	return null;
}

/** Take a VM slot, or null when the machine already runs the most VMs macOS allows. */
async function takeSlot({ pool, destroyReaped }, vmName) {
	pool.reapStale();
	await destroyReaped();
	const capacity = vmCapacity(listVms(), { max: MAX_VMS, runPrefix: RUN_PREFIX });
	const slot = pool.acquire({ capacity, owner: { vm: vmName } });
	await destroyReaped();
	return slot;
}

function buildApp(root) {
	log("bun run build");
	execFileSync("bun", ["run", "build"], { cwd: root, stdio: "inherit" });
}

/** Fail loudly if the build is older than the sources the VM would test. */
function assertBuildFresh(root) {
	const stale = execFileSync("find", ["src", "-newer", "out/main/index.js", "-type", "f", "-print", "-quit"], { cwd: root, encoding: "utf8" }).trim();
	if (stale !== "") throw new Error(`out/ is older than ${stale}; run \`bun run build\` (or drop --skip-build)`);
}

/** Run a job on this machine: the sweep, or one agent-written script with `QA_OUT` as its artifact directory. */
export function runOnHost({ root, job, artifactDir }) {
	const { command, args } = hostCommand(job);
	mkdirSync(artifactDir, { recursive: true });
	return new Promise((resolve) => {
		const child = spawn(command, args, { cwd: root, stdio: "inherit", env: { ...process.env, QA_OUT: artifactDir } });
		child.once("close", (code) => resolve(code ?? 1));
	});
}

const hostCommand = (job) =>
	job.kind === "script"
		? { command: "bun", args: [job.file, ...job.args] }
		: { command: "bun", args: [join("scripts", "manual-qa", "run-all.mjs"), ...job.lanes] };

/**
 * Copy the host's native embedding model cache into the guest's
 * `~/.cache/im-not-llm/models`. Without it a real index downloads from Hugging Face
 * inside the guest. The dense on-device model is left out for jobs that only use
 * the sparse encoder (the keyword-only first run), so its ~1.2 GB weights are not
 * copied.
 */
async function pushEmbeddingAssets(ip, job, signal, sidecar = null) {
	if (sidecar !== null) {
		// The sidecar keeps its own cache (populated by running the app or `inl serve` there once); the copy runs on the sidecar.
		const present = await remoteRun(sidecar, 'test -d "$HOME/.cache/im-not-llm/models"');
		if (present.code !== 0) {
			log(`no native embedding cache on ${sidecar.name} (~/.cache/im-not-llm/models); the guest will download it on first index`);
			return;
		}
		log(`copying ${sidecar.name}'s native embedding model cache into the guest${needsDenseEmbeddingModel(job) ? "" : " (sparse only)"}`);
		await sshOk(ip, "mkdir -p \"$HOME/.cache/im-not-llm/models\"");
		await pushTreeFromSidecar(ip, ".cache/im-not-llm/models", ".cache/im-not-llm/models", { excludes: embeddingCacheExcludes(job), signal });
		return;
	}
	const modelCache = process.env.INL_CACHE_DIR?.trim() || join(homedir(), ".cache", "im-not-llm", "models");
	if (!existsSync(modelCache)) {
		log(`no native embedding cache at ${modelCache}; the guest will download it on first index`);
		return;
	}
	log(`copying native embedding model cache (.cache/im-not-llm/models) into the guest${needsDenseEmbeddingModel(job) ? "" : " (sparse only)"}`);
	await sshOk(ip, "mkdir -p \"$HOME/.cache/im-not-llm/models\"");
	await pushTree(ip, modelCache, ".cache/im-not-llm/models", { excludes: embeddingCacheExcludes(job), signal });
}

/**
 * Ensure the guest carries the host's arm64 `minsync` and `filee-cli` binaries
 * (`~/bin/*`) so librarian 2.13.2's MinSync 0.5.1 durable stage protocol v2 and
 * offline `convert-rename` work without downloading inside the VM.
 *
 * A VM has no Apple Neural Engine, and MinSync 0.7.4 runs its SPLADE encoder on it by default: the encoder's own
 * self-test then fails there ("ANE self-test failed … cosine 0.47 … minimum 0.995") and every first index stops at
 * 87 %. The real binary is therefore installed as `minsync.real` beside a wrapper that pins `[sparse] device = "cpu"`
 * in the workspace's `.minsync/config.toml` before each call (the only switch MinSync has; it reads no environment variable).
 * The wrapper finds `minsync.real` next to itself, not under `$HOME`: lanes launch the app with their own `HOME`.
 */
const GUEST_MINSYNC_WRAPPER = `#!/bin/sh
# QA VM: no Neural Engine, so the sparse encoder runs on the CPU. MinSync runs with the workspace as its working directory.
cfg=".minsync/config.toml"
if [ -f "$cfg" ] && grep -q '^\\[sparse\\]' "$cfg"; then
  awk '
    /^\\[/ { insparse = ($0 == "[sparse]"); print; if (insparse) print "device = \\"cpu\\""; next }
    insparse && /^device *=/ { next }
    { print }
  ' "$cfg" > "$cfg.tmp" && mv "$cfg.tmp" "$cfg"
fi
exec "$(dirname "$0")/minsync.real" "$@"
`;

async function pushHostTools(ip, job, signal) {
	await sshOk(ip, 'mkdir -p "$HOME/bin"');
	try {
		const minsync = execFileSync("which", ["minsync"], { encoding: "utf8" }).trim();
		if (minsync) {
			log("copying host minsync binary into ~/bin/minsync.real in the guest (behind a CPU-encoder wrapper)");
			await pushFile(ip, minsync, "bin/minsync.real");
			await sshOk(ip, 'chmod 755 "$HOME/bin/minsync.real"');
			await sshOk(ip, `cat > "$HOME/bin/minsync" <<'WRAPPER_EOF'\n${GUEST_MINSYNC_WRAPPER}WRAPPER_EOF\nchmod 755 "$HOME/bin/minsync"`);
		}
	} catch {
		// optional
	}
	// The golden image's dupey (0.2.0) is older than the floor the librarian requires (0.3.3), so every duplicate scan in a
	// VM logs "dupey ... is older than the 0.3.3 AutoRAG requires". The host's dupey is the one this checkout was built against.
	try {
		const dupey = execFileSync("which", ["dupey"], { encoding: "utf8" }).trim();
		if (dupey) {
			log("copying host dupey binary into ~/bin/dupey in the guest");
			await pushFile(ip, dupey, "bin/dupey");
			await sshOk(ip, 'chmod 755 "$HOME/bin/dupey"');
		}
	} catch {
		// optional
	}
	const wantsFilee = job.kind === "script" || job.lanes.length === 0 || job.lanes.includes("convert-rename");
	if (!wantsFilee) return;
	try {
		const brewLibexec = "/opt/homebrew/opt/filee-cli/libexec";
		if (existsSync(join(brewLibexec, "filee-cli"))) {
			log("copying host filee-cli bundle into ~/tools/filee-cli in the guest");
			await sshOk(ip, 'mkdir -p "$HOME/tools/filee-cli"');
			await pushTree(ip, realpathSync(brewLibexec), "tools/filee-cli", { signal });
			await sshOk(ip, 'chmod 755 "$HOME/tools/filee-cli/filee-cli" && ln -sf "$HOME/tools/filee-cli/filee-cli" "$HOME/bin/filee-cli"');
		}
	} catch {
		// optional
	}
}

/**
 * Run a job in a fresh VM. Resolves with its exit code. The sweep's evidence
 * lives under `.omo/evidence`; a script's artifacts land in `QA_OUT` (`~/qa-out`
 * in the guest), and either way they are pulled to `<runDir>/evidence`.
 *
 * `target` says whose tart boots the VM: this machine's (the default) or a
 * sidecar's, in which case the guest is reached through the sidecar and the
 * checkout is staged there first.
 */
export async function runInVm({ root, job, slot, vmName, runDir, target = { sidecar: null } }) {
	const { sidecar } = target;
	const tart = createTart(sidecar);
	const where = sidecar === null ? "" : ` on ${sidecar.name}`;
	const abort = new AbortController();
	const onSignal = (signal) => abort.abort(new Error(`interrupted by ${signal}`));
	process.once("SIGINT", onSignal);
	process.once("SIGTERM", onSignal);
	const interrupted = () => {
		if (abort.signal.aborted) throw abort.signal.reason;
	};
	try {
		mkdirSync(runDir, { recursive: true });
		log(`slot ${slot.index}${where}: cloning ${GOLDEN} -> ${vmName}`);
		tart.cloneVm(GOLDEN, vmName);
		tart.configureVm(vmName, { cpu: EFFECTIVE_VM_CPU, memoryMb: EFFECTIVE_VM_MEMORY_MB, display: VM_DISPLAY });
		tart.startVm(vmName, { logFile: join(runDir, "tart.log") });
		const guestIp = tart.waitForIp(vmName);
		const ip = guestAddress(guestIp, sidecar);
		await waitForSsh(ip, 180_000, { signal: abort.signal });
		log(`${vmName} is up at ${guestIp}${where}`);
		interrupted();
		log("syncing the checkout (node_modules and out/ included; .upstream, release artifacts, and evidence excluded)");
		if (sidecar === null) {
			await pushTree(ip, root, GUEST_REPO, { excludes: SYNC_EXCLUDES, signal: abort.signal });
		} else {
			// Stage on the sidecar (incremental), then copy into the guest from there: the big tree crosses the Macs' link once, not per run.
			const stage = await stageCheckout(sidecar, root, `slot-${slot.index}`, { excludes: SYNC_EXCLUDES, signal: abort.signal });
			await pushTreeFromSidecar(ip, stage, GUEST_REPO, { signal: abort.signal });
		}
		await waitForReady(ip, log, abort.signal);
		interrupted();
		await pushHostTools(ip, job, abort.signal);
		interrupted();
		if (needsEmbeddingAssets(job)) await pushEmbeddingAssets(ip, job, abort.signal, sidecar);
		interrupted();

		log(job.kind === "script" ? `running ${job.file}` : `running lanes${job.lanes.length > 0 ? `: ${job.lanes.join(", ")}` : " (all)"}`);
		const command =
			job.kind === "script"
				? `mkdir -p "$HOME/qa-out" && cd ${GUEST_REPO} && QA_OUT="$HOME/qa-out" bun ${[job.file, ...job.args].map(shellQuote).join(" ")}`
				: `cd ${GUEST_REPO} && bun scripts/manual-qa/run-all.mjs ${job.lanes.map(shellQuote).join(" ")}`;
		const result = await sshRun(ip, `${GUEST_ENV}; ${command}`, {
			onData: (text) => process.stdout.write(text),
			signal: abort.signal,
		});
		interrupted();
		if (result.code === 255) throw new Error("lost the ssh connection to the VM mid-run");

		const evidence = join(runDir, "evidence");
		mkdirSync(evidence, { recursive: true });
		const remote = job.kind === "script" ? "qa-out" : `${GUEST_REPO}/.omo/evidence`;
		const pulled = await pullTree(ip, remote, evidence).then(
			() => true,
			(error) => {
				log(`could not pull artifacts: ${error.message}`);
				return false;
			},
		);
		log(`artifacts: ${evidence}${pulled ? "" : " (INCOMPLETE)"}`);
		// The VM is destroyed in the finally below, so a pull that failed must
		// not be reported as success: the evidence is otherwise gone for good.
		return vmExitCode(result.code, pulled);
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		// The slot is released even when the VM could not be destroyed, so the
		// failure surfaces instead of an orphan that later runs oversubscribe.
		try {
			await tart.destroyVm(vmName);
		} finally {
			slot.release();
		}
	}
}

/** Why a sidecar's own desktop cannot take a job (unreachable, or no bun/rsync there), or null. */
async function sidecarHostReason(sidecar) {
	const probe = await remoteRun(sidecar, "command -v bun >/dev/null && command -v rsync >/dev/null");
	if (probe.code === 255) return `cannot ssh to ${sidecar.ssh}`;
	return probe.code === 0 ? null : `bun or rsync is missing on ${sidecar.name}`;
}

/**
 * Walk the tiers (see `planTiers`) and take the first free slot. Resolves with
 * `{ slot, vmName?, target }` or, when every tier is busy or unavailable, with the
 * reasons so the caller can say why. A sidecar is probed at most once per run.
 */
async function acquireTarget({ tiers, vmName, probes }) {
	const unavailable = [];
	const pools = new Map();
	const poolsFor = (sidecar) => {
		if (!pools.has(sidecar.name)) pools.set(sidecar.name, openSidecarPools(sidecar));
		return pools.get(sidecar.name);
	};
	for (const tier of tiers) {
		if (tier.kind === "local-vm") {
			const handle = openPool();
			const slot = await takeSlot(handle, vmName);
			if (slot !== null) return { kind: tier.kind, slot, target: { sidecar: null } };
			const holders = handle.pool.holders().map((holder) => holder.owner?.vm ?? "(starting)").join(", ");
			unavailable.push(`this machine's ${MAX_VMS} VM slots are busy (${holders})`);
			continue;
		}
		const { sidecar } = tier;
		const probeKey = `${tier.kind}:${sidecar.name}`;
		if (!probes.has(probeKey)) probes.set(probeKey, tier.kind === "sidecar-vm" ? sidecarUnavailableReason(sidecar) : sidecarHostReason(sidecar));
		const reason = await probes.get(probeKey);
		if (reason !== null) {
			unavailable.push(`${sidecar.name}${tier.kind === "sidecar-host" ? " desktop" : ""}: ${reason}`);
			continue;
		}
		if (tier.kind === "sidecar-vm") {
			const slot = await takeSidecarVmSlot(poolsFor(sidecar), vmName);
			if (slot !== null) return { kind: tier.kind, slot, target: { sidecar } };
			unavailable.push(`${sidecar.name}'s VM slots are busy`);
		} else {
			const slot = takeSidecarHostSlot(poolsFor(sidecar), vmName);
			if (slot !== null) return { kind: tier.kind, slot, target: { sidecar } };
			unavailable.push(`${sidecar.name}'s desktop slot is busy`);
		}
	}
	return { slot: null, unavailable };
}

/**
 * Decide the path and run. Exit codes: the job's own; 2 when `--vm` was
 * demanded and cannot be served; 75 when a VM job passed but its artifacts
 * could not be pulled back before the VM was destroyed.
 */
export async function run({ root, options }) {
	if (options.command === "script") assertScriptExists(root, options.script);
	const job =
		options.command === "script"
			? { kind: "script", file: guestScriptPath(root, options.script), args: options.scriptArgs }
			: { kind: "sweep", lanes: options.lanes };
	const localReason = options.mode === "host" ? "--host" : vmUnavailableReason();
	const sidecars = options.noSidecar || options.mode === "host" ? [] : loadSidecars(applyConfig());
	const tiers = planTiers({ mode: options.mode, localVm: localReason === null, sidecars });
	const probes = new Map();

	// `--vm` promises that nothing runs on a desktop, so refuse before the build
	// instead of spending minutes building for an exit code. A sidecar's VM slot
	// can still serve it when this machine cannot, so ask them first.
	if (options.mode === "vm" && tiers.length === 0) {
		process.stderr.write(`[qa:vm] cannot use a VM: ${localReason}\n`);
		return 2;
	}
	if (options.mode === "vm" && localReason !== null) {
		const reasons = await Promise.all(
			tiers.map((tier) => {
				const probe = sidecarUnavailableReason(tier.sidecar);
				probes.set(`${tier.kind}:${tier.sidecar.name}`, probe);
				return probe;
			}),
		);
		if (reasons.every((reason) => reason !== null)) {
			process.stderr.write(`[qa:vm] cannot use a VM: ${localReason}; ${reasons.join("; ")}\n`);
			return 2;
		}
	}
	const branch = git(root, "rev-parse", "--abbrev-ref", "HEAD");
	if (!options.skipBuild) buildApp(root);
	else assertBuildFresh(root);

	const vmName = runVmName({ prefix: RUN_PREFIX, branch, suffix: `${Date.now().toString(36)}-${process.pid}` });
	const runDir = join(RUNS_DIR, vmName);
	const onHost = () => runOnHost({ root, job, artifactDir: join(runDir, "evidence") });

	if (tiers.length === 0) {
		log(localReason === "--host" ? "running on this machine (--host); a window will take focus" : `running on this machine: ${localReason}`);
		return onHost();
	}

	const acquired = await acquireTarget({ tiers, vmName, probes });
	if (acquired.slot === null) {
		const why = [...(localReason === null ? [] : [localReason]), ...acquired.unavailable].join("; ");
		if (options.mode === "vm") {
			process.stderr.write(`[qa:vm] no VM slot is free (${why}); not falling back because --vm was given\n`);
			return 2;
		}
		log(`no VM slot is free (${why}); running on this machine instead. A window will take focus; avoid the keyboard and mouse until it finishes, or retry later for a VM.`);
		return onHost();
	}

	const { kind, slot, target } = acquired;
	if (kind === "sidecar-host") {
		try {
			return await runOnSidecarHost({ root, job, sidecar: target.sidecar, runName: vmName, runDir, excludes: SYNC_EXCLUDES });
		} finally {
			slot.release();
		}
	}
	if (kind === "sidecar-vm") log(`this machine's VM slots are full; using a VM slot on ${target.sidecar.name}`);
	return runInVm({ root, job, slot, vmName, runDir, target });
}

/** A script path must exist and sit inside the checkout, since only the checkout is synced to the VM. */
function assertScriptExists(root, file) {
	const absolute = resolve(root, file);
	if (!absolute.startsWith(`${root}${sep}`)) throw new Error(`${file} is outside the checkout; the VM only receives the checkout`);
	if (!existsSync(absolute)) throw new Error(`${file} does not exist`);
}

/** Print the golden image, the VMs, and who holds each slot, then the same for each sidecar. */
export async function status() {
	const reason = vmUnavailableReason();
	log(reason === null ? `${GOLDEN}: ready` : `VM path unavailable: ${reason}`);
	if (tartAvailable()) {
		const vms = listVms();
		log(`macOS VMs running: ${vms.filter((vm) => vm.Running).length}/${MAX_VMS}`);
		for (const vm of vms.filter((candidate) => candidate.Source === "local")) log(`  ${vm.Name}  ${vm.Running ? "running" : "stopped"}`);
	}
	const { pool } = openPool();
	const holders = pool.holders();
	if (holders.length === 0) log("slots: none held");
	for (const holder of holders) log(`slot ${holder.index}: ${holder.owner === null ? "(starting)" : `${holder.owner.vm} (pid ${holder.owner.pid})`}`);
	await sidecarStatus(loadSidecars(applyConfig()));
}

/** Destroy pool VMs, here and on each sidecar, that no live slot names (leftovers of a crashed run). */
export async function gc() {
	const { pool, destroyReaped } = openPool();
	pool.reapStale();
	await destroyReaped();
	const orphans = orphanVmNames(listVms(), pool.holders(), RUN_PREFIX);
	for (const name of orphans) {
		log(`destroying leftover ${name}`);
		await destroyVm(name);
	}
	if (orphans.length === 0) log("no leftover VMs");
	await sidecarGc(loadSidecars(applyConfig()));
}
