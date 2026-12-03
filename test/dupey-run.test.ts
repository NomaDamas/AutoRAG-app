import { EventEmitter } from "node:events";
import { constants } from "node:os";
import { describe, expect, it } from "vitest";
import { createLowPriorityDupeyRun } from "../src/main/dupey-run";

class FakeChild extends EventEmitter {
	readonly stdout = new EventEmitter();
	readonly stderr = new EventEmitter();
	readonly pid = 4242;
	readonly killed: string[] = [];
	kill(signal: string): boolean {
		this.killed.push(signal);
		return true;
	}
}

describe("createLowPriorityDupeyRun", () => {
	it("lowers the child's priority and resolves its stdout", async () => {
		const child = new FakeChild();
		const priorities: [number, number][] = [];
		const run = createLowPriorityDupeyRun({
			spawn: () => child as never,
			setPriority: (pid, priority) => void priorities.push([pid, priority]),
		});

		const pending = run(["scan", "/x", "--json"]);
		child.stdout.emit("data", Buffer.from("{\"ok\":"));
		child.stdout.emit("data", Buffer.from("true}"));
		child.emit("close", 0);

		expect(await pending).toBe('{"ok":true}');
		expect(priorities).toEqual([[4242, constants.priority.PRIORITY_BELOW_NORMAL]]);
	});

	it("still runs the scan when the OS refuses the priority change", async () => {
		const child = new FakeChild();
		const run = createLowPriorityDupeyRun({
			spawn: () => child as never,
			setPriority: () => {
				throw new Error("EPERM");
			},
		});

		const pending = run(["scan", "/x"]);
		child.stdout.emit("data", Buffer.from("done"));
		child.emit("close", 0);

		expect(await pending).toBe("done");
	});

	it("rejects with stderr on a non-zero exit", async () => {
		const child = new FakeChild();
		const run = createLowPriorityDupeyRun({ spawn: () => child as never, setPriority: () => undefined });

		const pending = run(["scan", "/x"]);
		child.stderr.emit("data", Buffer.from("boom"));
		child.emit("close", 2);

		await expect(pending).rejects.toThrow(/exit code 2: boom/u);
	});
});
