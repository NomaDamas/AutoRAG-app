import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DENSE_EMBEDDING_CACHE_DIR, embeddingCacheExcludes, guestScriptPath, needsDenseEmbeddingModel, needsEmbeddingAssets, orphanVmNames, parseArgs, parseSidecars, planTiers, runVmName, sidecarCapacity, vmCapacity, vmExitCode } from "../scripts/qa-vm/plan.mjs";

const PREFIX = "autorag-qa-run-";
const vm = (Name: string, Running: boolean) => ({ Name, Running });

describe("qa-vm argument parsing", () => {
	it("treats bare words as lane names and defaults to auto mode", () => {
		expect(parseArgs(["kind", "live-sync"])).toMatchObject({ command: "run", mode: "auto", lanes: ["kind", "live-sync"] });
	});

	it("reads a subcommand only in first position, so a lane can never be mistaken for one", () => {
		expect(parseArgs(["setup", "--rebuild"])).toMatchObject({ command: "setup", rebuild: true });
		expect(parseArgs(["kind", "setup"])).toMatchObject({ command: "run", lanes: ["kind", "setup"] });
	});

	it("rejects asking for both paths and unknown options instead of guessing", () => {
		expect(() => parseArgs(["--vm", "--host"])).toThrow(/mutually exclusive/);
		expect(() => parseArgs(["--turbo"])).toThrow(/unknown option/);
	});

	it("hands everything after a script file to the script, even words that look like qa options", () => {
		const options = parseArgs(["script", "--vm", "--skip-build", "tmp/check.mjs", "--host", "--vm", "kind", "--", "x"]);
		expect(options).toMatchObject({ command: "script", mode: "vm", skipBuild: true, script: "tmp/check.mjs", scriptArgs: ["--host", "--vm", "kind", "--", "x"] });
		expect(options.lanes).toEqual([]);
	});

	it("needs a script file, and still rejects unknown qa options placed before it", () => {
		expect(() => parseArgs(["script"])).toThrow(/usage: qa script/);
		expect(() => parseArgs(["script", "--vm"])).toThrow(/usage: qa script/);
		expect(() => parseArgs(["script", "--turbo", "x.mjs"])).toThrow(/unknown option/);
	});
});

describe("qa-vm script path as the guest sees it", () => {
	it("runs a host-absolute in-checkout script as a path relative to the synced checkout", () => {
		const root = "/Volumes/SSD1/7/AutoRAG-app";
		expect(guestScriptPath(root, `${root}/tmp-qa.mjs`)).toBe("tmp-qa.mjs");
		expect(guestScriptPath(root, `${root}/scripts/manual-qa/launch-finder.mjs`)).toBe(join("scripts", "manual-qa", "launch-finder.mjs"));
	});

	it("normalizes a user-typed relative path to the same form", () => {
		expect(guestScriptPath("/repo", "./tmp/deep/check.mjs")).toBe(join("tmp", "deep", "check.mjs"));
	});
});

describe("qa-vm VM job exit code", () => {
	it("passes the job's own code through when the artifacts came back", () => {
		expect(vmExitCode(0, true)).toBe(0);
		expect(vmExitCode(1, true)).toBe(1);
		expect(vmExitCode(null, true)).toBe(1);
	});

	it("reports 75 when the job passed but its artifacts could not be pulled before the VM was destroyed", () => {
		expect(vmExitCode(0, false)).toBe(75);
		// A job that already failed keeps its own failure code.
		expect(vmExitCode(1, false)).toBe(1);
	});
});

describe("qa-vm VM naming", () => {
	it("puts a filesystem- and tart-safe branch slug in the name", () => {
		const name = runVmName({ prefix: PREFIX, branch: "feat/QA Tart_VM!", suffix: "ab12" });
		expect(name).toBe("autorag-qa-run-feat-qa-tart-vm-ab12");
		expect(name).toMatch(/^[a-z0-9-]+$/);
	});

	it("bounds long branch names and survives an empty branch (detached HEAD)", () => {
		const long = runVmName({ prefix: PREFIX, branch: `feat/${"x".repeat(80)}`, suffix: "s" });
		expect(long.length).toBeLessThanOrEqual(PREFIX.length + 32 + 2);
		expect(runVmName({ prefix: PREFIX, branch: "", suffix: "s" })).toBe("autorag-qa-run-detached-s");
	});
});

describe("qa-vm capacity", () => {
	it("offers both slots when nothing else is running", () => {
		expect(vmCapacity([vm("autorag-qa-golden", false)], { max: 2, runPrefix: PREFIX })).toBe(2);
	});

	it("does not count pool VMs against the allowance; the slot pool already limits those", () => {
		expect(vmCapacity([vm(`${PREFIX}a`, true), vm(`${PREFIX}b`, true)], { max: 2, runPrefix: PREFIX })).toBe(2);
	});

	it("shrinks the allowance for each running VM outside the pool (e.g. a hand-started or half-built image)", () => {
		const running = [vm("autorag-qa-golden-build", true)];
		expect(vmCapacity(running, { max: 2, runPrefix: PREFIX })).toBe(1);
		expect(vmCapacity([...running, vm("scratch", true)], { max: 2, runPrefix: PREFIX })).toBe(0);
		expect(vmCapacity([...running, vm("scratch", true), vm("other", true)], { max: 2, runPrefix: PREFIX })).toBe(0);
	});
});

describe("qa-vm orphan detection", () => {
	const holders = [{ index: 0, owner: { vm: `${PREFIX}live` } }];

	it("names pool VMs that no slot claims and never touches the golden image or other VMs", () => {
		const vms = [vm(`${PREFIX}live`, true), vm(`${PREFIX}crashed`, false), vm("autorag-qa-golden", false), vm("my-own-vm", false)];
		expect(orphanVmNames(vms, holders, PREFIX)).toEqual([`${PREFIX}crashed`]);
	});

	it("names nothing while a slot is mid-creation, since its VM name is not recorded yet", () => {
		const vms = [vm(`${PREFIX}starting`, true)];
		expect(orphanVmNames(vms, [{ index: 1, owner: null }], PREFIX)).toEqual([]);
	});
});

describe("qa-vm embedding assets", () => {
	it("copies the host's model into the guest only for jobs that index for real", () => {
		expect(needsEmbeddingAssets({ kind: "sweep", lanes: ["onboarding"] })).toBe(true);
		expect(needsEmbeddingAssets({ kind: "sweep", lanes: ["settings-redesign"] })).toBe(true);
		expect(needsEmbeddingAssets({ kind: "sweep", lanes: ["onboarding", "settings-redesign"] })).toBe(true);
		expect(needsEmbeddingAssets({ kind: "sweep", lanes: [] })).toBe(true);
		expect(needsEmbeddingAssets({ kind: "sweep", lanes: ["quick-search"] })).toBe(true);
		expect(needsEmbeddingAssets({ kind: "sweep", lanes: ["ai-search-index-notice"] })).toBe(true);
		expect(needsEmbeddingAssets({ kind: "sweep", lanes: ["index-map"] })).toBe(true);
		expect(needsEmbeddingAssets({ kind: "sweep", lanes: ["index-progress-map"] })).toBe(true);
		expect(needsEmbeddingAssets({ kind: "script" })).toBe(true);
		expect(needsEmbeddingAssets({ kind: "sweep", lanes: ["kind", "split-panes"] })).toBe(false);
		expect(needsEmbeddingAssets({ kind: "sweep", lanes: ["datasource-status"] })).toBe(false);
	});

	it("needs the dense model only for jobs that apply the on-device embedding profile", () => {
		expect(needsDenseEmbeddingModel({ kind: "sweep", lanes: ["settings-redesign"] })).toBe(true);
		expect(needsDenseEmbeddingModel({ kind: "sweep", lanes: [] })).toBe(true);
		// Lanes that refresh a real index while the "This computer" profile is active: the app refuses to index until the dense model is cached.
		expect(needsDenseEmbeddingModel({ kind: "sweep", lanes: ["quick-search"] })).toBe(true);
		expect(needsDenseEmbeddingModel({ kind: "sweep", lanes: ["ai-search-index-notice"] })).toBe(true);
		expect(needsDenseEmbeddingModel({ kind: "script" })).toBe(true);
		// The index map lanes index with the sparse encoder alone.
		expect(needsDenseEmbeddingModel({ kind: "sweep", lanes: ["index-map"] })).toBe(false);
		// The first run is keyword-only: parsed mirror + SPLADE, no dense model.
		expect(needsDenseEmbeddingModel({ kind: "sweep", lanes: ["onboarding"] })).toBe(false);
		expect(needsDenseEmbeddingModel({ kind: "sweep", lanes: ["onboarding", "kind"] })).toBe(false);
	});

	it("leaves the dense weights out of a sparse-only job's guest cache", () => {
		expect(embeddingCacheExcludes({ kind: "sweep", lanes: ["onboarding"] })).toEqual([`/${DENSE_EMBEDDING_CACHE_DIR}/`]);
		expect(embeddingCacheExcludes({ kind: "sweep", lanes: ["settings-redesign"] })).toEqual([]);
		expect(embeddingCacheExcludes({ kind: "sweep", lanes: [] })).toEqual([]);
		expect(embeddingCacheExcludes({ kind: "script" })).toEqual([]);
	});
});

describe("qa-vm sidecar arguments", () => {
	it("reads --no-sidecar as a qa option and leaves it alone after a script file", () => {
		expect(parseArgs(["--no-sidecar", "kind"])).toMatchObject({ noSidecar: true, lanes: ["kind"] });
		expect(parseArgs(["script", "x.mjs", "--no-sidecar"])).toMatchObject({ noSidecar: false, scriptArgs: ["--no-sidecar"] });
	});

	it("takes the sidecar name for sidecar-setup, and insists on exactly one", () => {
		expect(parseArgs(["sidecar-setup", "air", "--no-image"])).toMatchObject({ command: "sidecar-setup", lanes: ["air"], noImage: true });
		expect(() => parseArgs(["sidecar-setup"])).toThrow(/usage: qa sidecar-setup/);
		expect(() => parseArgs(["sidecar-setup", "a", "b"])).toThrow(/usage: qa sidecar-setup/);
	});
});

describe("qa-vm sidecar config", () => {
	it("is empty without a sidecars entry, and fills in the defaults", () => {
		expect(parseSidecars({})).toEqual([]);
		expect(parseSidecars({ sidecars: [{ name: "air", ssh: "my-air" }] })).toEqual([{ name: "air", ssh: "my-air", tartHome: null, host: false, maxVms: 2 }]);
	});

	it("keeps the desktop slot opt-in and skips a disabled sidecar", () => {
		const parsed = parseSidecars({ sidecars: [{ name: "air", ssh: "me@air", host: true, tartHome: "/Volumes/X/tart" }, { name: "off", ssh: "off", enabled: false }] });
		expect(parsed).toEqual([{ name: "air", ssh: "me@air", tartHome: "/Volumes/X/tart", host: true, maxVms: 2 }]);
	});

	it("rejects a malformed entry instead of quietly running with fewer machines", () => {
		const one = (entry: object) => () => parseSidecars({ sidecars: [entry] });
		expect(() => parseSidecars({ sidecars: "air" })).toThrow(/must be an array/);
		expect(one({ ssh: "air" })).toThrow(/name/);
		expect(one({ name: "bad name", ssh: "air" })).toThrow(/name/);
		expect(one({ name: "air" })).toThrow(/ssh/);
		// A destination that begins with "-" would be taken as an ssh option.
		expect(one({ name: "air", ssh: "-oProxyCommand=evil" })).toThrow(/ssh/);
		expect(one({ name: "air", ssh: "a b" })).toThrow(/ssh/);
		// The destination lands in a shell-run ProxyCommand: no metacharacters.
		expect(one({ name: "air", ssh: "air;touch /tmp/x" })).toThrow(/ssh/);
		expect(one({ name: "air", ssh: "$(id)" })).toThrow(/ssh/);
		expect(one({ name: "air", ssh: "air", maxVms: 3 })).toThrow(/maxVms/);
		expect(one({ name: "air", ssh: "air", tartHome: "relative/tart" })).toThrow(/tartHome/);
		expect(() => parseSidecars({ sidecars: [{ name: "air", ssh: "a" }, { name: "air", ssh: "b" }] })).toThrow(/twice/);
	});
});

describe("qa-vm tier order", () => {
	const air = { name: "air", ssh: "air", tartHome: null, host: true, maxVms: 2 };
	const mini = { name: "mini", ssh: "mini", tartHome: null, host: false, maxVms: 2 };
	const kinds = (tiers: { kind: string; sidecar?: { name: string } }[]) => tiers.map((tier) => (tier.sidecar ? `${tier.kind}:${tier.sidecar.name}` : tier.kind));

	it("goes local VM, then every sidecar's VMs, then the desktops that opted in", () => {
		expect(kinds(planTiers({ mode: "auto", localVm: true, sidecars: [air, mini] }))).toEqual(["local-vm", "sidecar-vm:air", "sidecar-vm:mini", "sidecar-host:air"]);
	});

	it("never offers a desktop to --vm, so it cannot take focus anywhere", () => {
		expect(kinds(planTiers({ mode: "vm", localVm: true, sidecars: [air] }))).toEqual(["local-vm", "sidecar-vm:air"]);
	});

	it("uses nothing for --host, and starts at the sidecar when this machine cannot run VMs", () => {
		expect(planTiers({ mode: "host", localVm: true, sidecars: [air] })).toEqual([]);
		expect(kinds(planTiers({ mode: "auto", localVm: false, sidecars: [air] }))).toEqual(["sidecar-vm:air", "sidecar-host:air"]);
	});

	it("skips the VM tier of a sidecar capped at zero VMs but keeps its desktop", () => {
		expect(kinds(planTiers({ mode: "auto", localVm: true, sidecars: [{ ...air, maxVms: 0 }] }))).toEqual(["local-vm", "sidecar-host:air"]);
	});

});

describe("qa-vm sidecar capacity", () => {
	const vm = (Name: string, Running: boolean) => ({ Name, Running });

	it("offers both slots when nothing runs on the sidecar", () => {
		expect(sidecarCapacity([vm("autorag-qa-golden", false)], [], { max: 2 })).toBe(2);
	});

	it("does not count the VMs this machine's own slots hold", () => {
		expect(sidecarCapacity([vm("autorag-qa-run-a", true), vm("autorag-qa-run-b", true)], ["autorag-qa-run-a", "autorag-qa-run-b"], { max: 2 })).toBe(2);
	});

	it("counts every running VM the pool does not hold, such as one a person started on that Mac", () => {
		expect(sidecarCapacity([vm("theirs", true)], [], { max: 2 })).toBe(1);
		expect(sidecarCapacity([vm("theirs", true), vm("autorag-qa-run-local-user", true)], [], { max: 2 })).toBe(0);
	});
});
