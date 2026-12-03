import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { remoteRun } from "../scripts/qa-vm/ssh.mjs";
import { createTart } from "../scripts/qa-vm/tart.mjs";

/**
 * A sidecar is another Mac, so these run the real command construction against a
 * stand-in: a fake `ssh` that drops its options and runs the remote command in a
 * local shell, with `tart` defined as a function that records what it was given.
 * That proves the quoting, the PATH/TART_HOME prelude, and the output parsing
 * without needing a second Mac.
 */
describe.skipIf(process.platform === "win32")("qa-vm sidecar over ssh", () => {
	let dir: string;
	let savedPath: string | undefined;
	let savedStub: string | undefined;
	const sidecar = { name: "air", ssh: "my-air", tartHome: "/Volumes/X/tart dir", host: true, maxVms: 2 };

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "qa-sidecar-"));
		mkdirSync(join(dir, "bin"));
		writeFileSync(
			join(dir, "bin", "ssh"),
			`#!/bin/sh
echo "$@" >> "${dir}/ssh-args.log"
while [ $# -gt 0 ]; do case "$1" in -o) shift 2;; -n|-T|-tt) shift;; *) break;; esac; done
shift # the destination
exec sh -c "tart() { \\"$STUB_TART\\" \\"\\$@\\"; }; $*"
`,
		);
		writeFileSync(
			join(dir, "tart-stub"),
			`#!/bin/sh
printf 'TART_HOME=%s\\n' "$TART_HOME" >> "${dir}/tart.log"
printf 'ARG=%s\\n' "$@" >> "${dir}/tart.log"
if [ "$1" = list ]; then echo '[{"Name":"autorag-qa-golden","Running":false,"Source":"local"},{"Name":"theirs","Running":true,"Source":"local"}]'; fi
if [ "$1" = ip ]; then echo 192.168.64.9; fi
`,
		);
		chmodSync(join(dir, "bin", "ssh"), 0o755);
		chmodSync(join(dir, "tart-stub"), 0o755);
		savedPath = process.env.PATH;
		savedStub = process.env.STUB_TART;
		process.env.PATH = `${join(dir, "bin")}:${savedPath}`;
		process.env.STUB_TART = join(dir, "tart-stub");
	});
	afterEach(() => {
		process.env.PATH = savedPath;
		if (savedStub === undefined) delete process.env.STUB_TART;
		else process.env.STUB_TART = savedStub;
		rmSync(dir, { recursive: true, force: true });
	});

	const tartLog = () => readFileSync(join(dir, "tart.log"), "utf8");

	it("lists the sidecar's VMs through ssh and tells which of them are running", () => {
		const tart = createTart(sidecar);
		expect(tart.listVms().map((vm: { Name: string }) => vm.Name)).toEqual(["autorag-qa-golden", "theirs"]);
		expect(tart.vmExists("autorag-qa-golden")).toBe(true);
		expect(tart.vmExists("missing")).toBe(false);
		expect(tart.vmRunning("theirs")).toBe(true);
	});

	it("runs tart with the sidecar's TART_HOME, even when it holds a space", () => {
		createTart(sidecar).listVms();
		expect(tartLog()).toContain("TART_HOME=/Volumes/X/tart dir");
	});

	it("passes every argument through intact, spaces and quotes included", () => {
		createTart(sidecar).cloneVm("autorag-qa-golden", "it's a name");
		expect(tartLog()).toContain("ARG=clone\nARG=autorag-qa-golden\nARG=it's a name\n");
	});

	it("reads the guest address the sidecar reports", () => {
		expect(createTart(sidecar).waitForIp("autorag-qa-run-x", 5)).toBe("192.168.64.9");
		expect(tartLog()).toContain("ARG=ip\nARG=autorag-qa-run-x\nARG=--wait\nARG=5\n");
	});

	it("boots a VM headless in the background on the sidecar and returns at once", () => {
		createTart(sidecar).startVm("autorag-qa-run-x", { logFile: "/unused" });
		expect(readFileSync(join(dir, "ssh-args.log"), "utf8")).toContain("nohup tart run 'autorag-qa-run-x' '--no-graphics'");
	});

	it("runs a remote command and reports its exit code and output", async () => {
		const ok = await remoteRun(sidecar, "echo hello && exit 3");
		expect(ok).toMatchObject({ code: 3, output: "hello\n" });
	});

	it("connects in batch mode with a connect timeout, so a sleeping Mac fails fast instead of prompting or hanging", async () => {
		await remoteRun(sidecar, "true");
		expect(readFileSync(join(dir, "ssh-args.log"), "utf8")).toContain("-o BatchMode=yes -o ConnectTimeout=10");
	});
});
