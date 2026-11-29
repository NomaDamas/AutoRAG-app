#!/usr/bin/env node
/**
 * Run the manual-QA lanes in an isolated macOS VM (or on this machine).
 *
 *   bun run qa                      all lanes; a VM if a slot is free, else this machine
 *   bun run qa kind live-sync       selected lanes
 *   bun run qa -- --vm              VM only: exit 2 instead of using this machine
 *   bun run qa -- --host            this machine only (a window will take focus)
 *   bun run qa -- --no-sidecar      ignore the sidecars in ~/.autorag-qa/config.json
 *   bun run qa -- --skip-build      reuse out/ (refused when src/ is newer)
 *   bun run qa:vm:setup             build the golden VM image, once per machine
 *   bun run qa:vm:status            golden image, running VMs, slot holders
 *   bun run qa:vm:gc                destroy VMs left behind by a crashed run (here and on sidecars)
 *   bun run qa sidecar-setup <name> prepare a sidecar Mac: guest key + golden image (--no-image skips the copy)
 *
 * Sidecars (`sidecars` in ~/.autorag-qa/config.json): when both local VM slots are
 * full a run takes a VM slot on a sidecar Mac over ssh, then (auto mode only, and
 * only for a sidecar with "host": true) that Mac's own desktop, and only then this
 * machine's desktop. `--vm` never uses a desktop, so it has 2 + 2 slots per sidecar.
 *
 * Exit codes: the job's own; 2 when --vm was demanded and cannot be served;
 * 75 when a VM job passed but its artifacts could not be pulled back.
 *
 * See "Running the QA lanes in a VM" in AGENTS.md.
 */

import { fileURLToPath } from "node:url";
import { CONFIG_FILE, applyConfig } from "./qa-vm/config.mjs";
import { parseArgs } from "./qa-vm/plan.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");

applyConfig();

let options;
try {
	// `bun run qa -- --vm` hands us a leading `--`; a later one belongs to a script's own arguments.
	const argv = process.argv.slice(2);
	options = parseArgs(argv[0] === "--" ? argv.slice(1) : argv);
} catch (error) {
	process.stderr.write(`[qa:vm] ${error.message}\n`);
	process.exit(64);
}

/** A bad config.json or an unreachable machine is a message, not a stack trace. */
async function reportFailure(action) {
	try {
		await action();
	} catch (error) {
		process.stderr.write(`[qa:vm] ${error.message}\n`);
		process.exitCode = 1;
	}
}

switch (options.command) {
	case "setup": {
		const { setup } = await import("./qa-vm/setup.mjs");
		await setup({ rebuild: options.rebuild });
		break;
	}
	case "status": {
		const { status } = await import("./qa-vm/run.mjs");
		await reportFailure(() => status());
		break;
	}
	case "sidecar-setup": {
		const { loadSidecars, setupSidecar } = await import("./qa-vm/sidecar.mjs");
		const name = options.lanes[0];
		const sidecar = loadSidecars(applyConfig()).find((candidate) => candidate.name === name);
		if (sidecar === undefined) {
			process.stderr.write(`[qa:vm] no sidecar named "${name}" in ${CONFIG_FILE}\n`);
			process.exit(64);
		}
		try {
			await setupSidecar(sidecar, { image: !options.noImage });
		} catch (error) {
			process.stderr.write(`[qa:vm] ${error.message}\n`);
			process.exitCode = 1;
		}
		break;
	}
	case "gc": {
		const { gc } = await import("./qa-vm/run.mjs");
		await reportFailure(() => gc());
		break;
	}
	case "script":
	default: {
		const { run } = await import("./qa-vm/run.mjs");
		try {
			process.exitCode = await run({ root: ROOT, options });
		} catch (error) {
			process.stderr.write(`[qa:vm] ${error.message}\n`);
			process.exitCode = 1;
		}
	}
}
