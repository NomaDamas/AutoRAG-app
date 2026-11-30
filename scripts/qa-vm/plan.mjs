/**
 * Pure decisions for the QA runner: command-line parsing, VM naming, and how
 * many VM slots the machine has left. No process, disk, or tart access, so the
 * rules that choose between the VM path and the host path are unit-testable.
 */

import { relative, resolve } from "node:path";

const COMMANDS = new Set(["setup", "status", "gc", "script", "sidecar-setup"]);

/**
 * `qa script <file> [args...]` runs one agent-written script; everything after
 * the file belongs to that script, so its own flags are never read as qa options.
 * Options for qa itself (`--vm`, `--host`, `--skip-build`) go before the file.
 * `qa sidecar-setup <name> [--no-image]` prepares a sidecar Mac; the name arrives in `lanes`.
 *
 * @param {string[]} argv Arguments after the script name.
 * @returns {{ command: "run" | "setup" | "status" | "gc" | "script" | "sidecar-setup", mode: "auto" | "vm" | "host", skipBuild: boolean, rebuild: boolean, noSidecar: boolean, noImage: boolean, lanes: string[], script: string | null, scriptArgs: string[] }}
 */
export function parseArgs(argv) {
	const rest = [...argv];
	const options = { command: "run", mode: "auto", skipBuild: false, rebuild: false, noSidecar: false, noImage: false, lanes: [], script: null, scriptArgs: [] };
	if (rest[0] !== undefined && COMMANDS.has(rest[0])) options.command = rest.shift();
	while (rest.length > 0) {
		const arg = rest.shift();
		if (options.command === "script" && !arg.startsWith("--")) {
			options.script = arg;
			options.scriptArgs = rest.splice(0);
			break;
		}
		if (arg === "--vm" || arg === "--host") {
			const mode = arg.slice(2);
			if (options.mode !== "auto" && options.mode !== mode) throw new Error("--vm and --host are mutually exclusive");
			options.mode = mode;
		} else if (arg === "--skip-build") options.skipBuild = true;
		else if (arg === "--rebuild") options.rebuild = true;
		else if (arg === "--no-sidecar") options.noSidecar = true;
		else if (arg === "--no-image") options.noImage = true;
		else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`);
		else options.lanes.push(arg);
	}
	if (options.command === "script" && options.script === null) throw new Error("usage: qa script [--vm|--host] [--skip-build] <file> [script args...]");
	if (options.command === "sidecar-setup" && options.lanes.length !== 1) throw new Error("usage: qa sidecar-setup <sidecar name> [--no-image]");
	return options;
}

/**
 * The sidecars declared in `~/.autorag-qa/config.json`:
 *
 *   { "sidecars": [{ "name": "air", "ssh": "my-air", "tartHome": "/Volumes/X/tart", "host": true, "maxVms": 2 }] }
 *
 * `ssh` is anything `ssh` accepts as a destination (an alias from ~/.ssh/config,
 * `user@host`). `host` lets a run use that Mac's own desktop once its VM slots
 * are full, which takes focus on that Mac. A malformed entry fails loudly: a
 * silently ignored sidecar would only show up as fewer parallel runs.
 *
 * @returns {{ name: string, ssh: string, tartHome: string | null, host: boolean, maxVms: number }[]}
 */
export function parseSidecars(config) {
	const entries = config?.sidecars ?? [];
	if (!Array.isArray(entries)) throw new Error("config.json: sidecars must be an array");
	const names = new Set();
	return entries
		.filter((entry) => entry?.enabled !== false)
		.map((entry, index) => {
			const where = `config.json: sidecars[${index}]`;
			if (entry === null || typeof entry !== "object") throw new Error(`${where} must be an object`);
			if (typeof entry.name !== "string" || !/^[a-z0-9][a-z0-9-]*$/i.test(entry.name)) throw new Error(`${where}.name must be letters, digits and dashes`);
			// A destination starting with "-" would be read as an ssh option, and it is also pasted into a ProxyCommand (run by a shell), so only host-name characters are allowed.
			if (typeof entry.ssh !== "string" || !/^[A-Za-z0-9_.@:%+[\]][A-Za-z0-9_.@:%+[\]-]*$/.test(entry.ssh)) throw new Error(`${where}.ssh must be an ssh destination such as "user@host" or an alias`);
			if (names.has(entry.name)) throw new Error(`${where}.name "${entry.name}" is declared twice`);
			names.add(entry.name);
			const maxVms = entry.maxVms ?? 2;
			if (!Number.isInteger(maxVms) || maxVms < 0 || maxVms > 2) throw new Error(`${where}.maxVms must be 0, 1 or 2 (macOS runs two VMs per host)`);
			if (entry.tartHome !== undefined && (typeof entry.tartHome !== "string" || !entry.tartHome.startsWith("/"))) throw new Error(`${where}.tartHome must be an absolute path`);
			return { name: entry.name, ssh: entry.ssh, tartHome: entry.tartHome ?? null, host: entry.host === true, maxVms };
		});
}

/**
 * Where a run may go, best first:
 *   1. a VM on this machine,
 *   2. a VM on each sidecar,
 *   3. a sidecar's own desktop (`auto` only: `--vm` promises that no real desktop is driven).
 * `--host` runs on this machine and uses none of them. With every tier busy the
 * caller falls back to this machine's desktop (`auto`) or exits 2 (`--vm`).
 *
 * @param {{ mode: "auto" | "vm" | "host", localVm: boolean, sidecars: ReturnType<typeof parseSidecars> }} input
 * @returns {({ kind: "local-vm" } | { kind: "sidecar-vm", sidecar: ReturnType<typeof parseSidecars>[number] } | { kind: "sidecar-host", sidecar: ReturnType<typeof parseSidecars>[number] })[]}
 */
export function planTiers({ mode, localVm, sidecars }) {
	if (mode === "host") return [];
	const tiers = [];
	if (localVm) tiers.push({ kind: "local-vm" });
	for (const sidecar of sidecars) if (sidecar.maxVms > 0) tiers.push({ kind: "sidecar-vm", sidecar });
	if (mode !== "vm") for (const sidecar of sidecars) if (sidecar.host) tiers.push({ kind: "sidecar-host", sidecar });
	return tiers;
}

/**
 * How many more VMs a sidecar can start. Unlike this machine, a sidecar's other
 * users are invisible to our slot pool, so every running VM that the pool does
 * not hold counts against the allowance of two.
 *
 * @param {{ Name: string, Running: boolean }[]} vms `tart list` entries on the sidecar.
 * @param {string[]} heldNames VM names held by this machine's slots for that sidecar.
 */
export function sidecarCapacity(vms, heldNames, { max }) {
	const held = new Set(heldNames);
	const outside = vms.filter((vm) => vm.Running && !held.has(vm.Name)).length;
	return Math.max(0, max - outside);
}

/**
 * The script path as the guest runs it. Only the checkout is synced (to
 * `~/<repo>` in the guest's home), so a host-absolute path would not exist
 * there; the path the user typed becomes one relative to the checkout root.
 * `assertScriptExists` has already rejected paths outside the checkout.
 */
export function guestScriptPath(root, file) {
	return relative(root, resolve(root, file));
}

/**
 * A VM job's exit code: the job's own, except 75 when the job passed but its
 * artifacts could not be pulled back before the VM was destroyed (they are
 * unrecoverable then, so success must not be reported).
 */
export function vmExitCode(code, pulled) {
	if (code === 0 && !pulled) return 75;
	return code ?? 1;
}

/** A VM name for one run: the branch is in the name so `tart list` shows whose VM it is. */
export function runVmName({ prefix, branch, suffix }) {
	const slug =
		branch
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 32)
			.replace(/-+$/, "") || "detached";
	return `${prefix}${slug}-${suffix}`;
}

/**
 * How many more pool VMs may start. macOS allows `max` VMs on one host, and a
 * running VM that is not a pool VM (the golden image being built, or one the
 * developer started by hand) uses up part of that allowance.
 *
 * @param {{ Name: string, Running: boolean }[]} vms `tart list` entries.
 */
export function vmCapacity(vms, { max, runPrefix }) {
	const outside = vms.filter((vm) => vm.Running && !vm.Name.startsWith(runPrefix)).length;
	return Math.max(0, max - outside);
}

/** The pool VMs on disk that no live slot names, i.e. leftovers of a crashed run. */
export function orphanVmNames(vms, holders, runPrefix) {
	if (holders.some((holder) => holder.owner === null)) return [];
	const named = new Set(holders.map((holder) => holder.owner.vm));
	return vms.filter((vm) => vm.Name.startsWith(runPrefix) && !named.has(vm.Name)).map((vm) => vm.Name);
}

/**
 * The cache directory entry of the dense on-device embedding model MinSync
 * downloads on demand (`models--Qwen--Qwen3-Embedding-0.6B`); the sparse SPLADE
 * encoder the app bundles is a sibling entry.
 */
export const DENSE_EMBEDDING_CACHE_DIR = "models--Qwen--Qwen3-Embedding-0.6B";

/**
 * Lanes that refresh a real index through the app (not a stub) and so need the host's model cache,
 * dense weights included: the app refuses to index until the on-device model is cached.
 */
export const REAL_INDEX_LANES = ["quick-search", "ai-search-index-notice"];

/** Lanes that really index but only with the sparse encoder, so the dense weights stay out of their guest cache. */
export const SPARSE_INDEX_LANES = ["index-map", "index-progress-map"];

/**
 * Whether a job indexes for real and so needs the host's shared embedding model
 * cache (`~/.cache/im-not-llm/models`) in the guest. A fresh VM has none, so a real
 * index would download from Hugging Face inside the VM. Only the onboarding lane
 * performs a real first index; the settings-redesign lane applies the "This
 * computer" embedding profile, whose model gate needs the cached model before
 * Apply unlocks. A sweep that runs every lane covers both; a script may index
 * for real, so it gets the cache too.
 */
export function needsEmbeddingAssets(job) {
	if (job.kind === "script") return true;
	return job.lanes.length === 0 || job.lanes.includes("onboarding") || job.lanes.includes("settings-redesign") || job.lanes.some((lane) => REAL_INDEX_LANES.includes(lane) || SPARSE_INDEX_LANES.includes(lane));
}

/**
 * Whether a job needs the dense on-device model (Qwen3), not just the SPLADE
 * encoder. The first run is keyword-only — parsed mirror + MinSync's bundled
 * SPLADE, no dense embedding — so the onboarding lane needs only the sparse
 * entry. The settings-redesign lane applies the "This computer" embedding
 * profile, whose model gate needs the dense model cached before Apply unlocks.
 * A sweep that runs every lane, and a script that may index for real, get both.
 */
export function needsDenseEmbeddingModel(job) {
	if (job.kind === "script") return true;
	return job.lanes.length === 0 || job.lanes.includes("settings-redesign") || job.lanes.some((lane) => REAL_INDEX_LANES.includes(lane));
}

/**
 * The `rsync` exclude patterns that keep a job's guest cache to what it needs:
 * the dense model is left out for jobs that only use the sparse encoder, so the
 * ~1.2 GB dense weights are never copied for a keyword-only first run.
 */
export function embeddingCacheExcludes(job) {
	return needsDenseEmbeddingModel(job) ? [] : [`/${DENSE_EMBEDDING_CACHE_DIR}/`];
}
