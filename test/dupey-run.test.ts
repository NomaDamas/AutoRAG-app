import { EventEmitter } from "node:events";
import { constants } from "node:os";
import { describe, expect, it } from "vitest";
import { createLowPriorityDupeyRun, DUPEY_EXCLUDE_DIRS, DupeyFileListDropper } from "../src/main/dupey-run";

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

/** A `dupey scan --json` result shaped like the real one (pretty-printed, Korean paths, nested fingerprints). */
function scanJson(): string {
	const files = Array.from({ length: 50 }, (_, index) => ({
		path: `/Users/me/문서/보고서 "초안" ${index}.md`,
		format: "markdown",
		content_hash: `h${index}`,
		fuzzy: [index, index + 1, { nested: ["[", "]", "{", "}", "files\":"] }],
	}));
	const families = [
		{
			id: 1,
			relation: "near",
			files: ["/Users/me/문서/a.md", "/Users/me/문서/a (1).md"],
			pick: { ranked: [{ path: "/Users/me/문서/a.md", rank: 1, reasons: [{ name: "files", detail: "x" }] }] },
		},
	];
	return JSON.stringify(
		{ dir: "/Users/me/문서", threshold: 0.9, files, families, errors: [{ path: "/x.png", error: "bad \\ png" }], skipped: [] },
		null,
		2,
	);
}

function dropInChunks(text: string, size: number): string {
	const bytes = Buffer.from(text, "utf8");
	const dropper = new DupeyFileListDropper();
	for (let at = 0; at < bytes.length; at += size) dropper.push(bytes.subarray(at, at + size));
	return dropper.toString();
}

describe("DupeyFileListDropper", () => {
	it("empties the top-level file list and keeps everything else, however the output is chunked", () => {
		const original = JSON.parse(scanJson());
		for (const size of [1, 2, 3, 7, 64, 4096, 1 << 20]) {
			const kept = JSON.parse(dropInChunks(scanJson(), size));
			expect(kept.files).toEqual([]);
			expect(kept.families).toEqual(original.families);
			expect(kept.errors).toEqual(original.errors);
			expect({ ...kept, files: undefined, families: undefined }).toEqual({ ...original, files: undefined, families: undefined });
		}
	});

	it("keeps the `files` lists inside families: only the top-level key is dropped", () => {
		const kept = JSON.parse(dropInChunks(scanJson(), 5));
		expect(kept.families[0].files).toEqual(["/Users/me/문서/a.md", "/Users/me/문서/a (1).md"]);
	});

	it("passes output without a top-level file list through unchanged", () => {
		const text = '{"dir":"/x","families":[],"errors":[]}';
		expect(dropInChunks(text, 3)).toBe(text);
	});
});

describe("the scan run", () => {
	it("drops the file list from `scan --json` but leaves other commands' output alone", async () => {
		const scanChild = new FakeChild();
		const scan = createLowPriorityDupeyRun({ spawn: () => scanChild as never, setPriority: () => undefined })(["scan", "/x", "--json"]);
		scanChild.stdout.emit("data", Buffer.from('{"dir":"/x","files":[{"path":"/x/a"}],"families":[],"errors":[],"skipped":[]}'));
		scanChild.emit("close", 0);
		expect(JSON.parse(await scan).files).toEqual([]);

		const printChild = new FakeChild();
		const fingerprint = createLowPriorityDupeyRun({ spawn: () => printChild as never, setPriority: () => undefined })(["fingerprint", "/x/a"]);
		printChild.stdout.emit("data", Buffer.from('path\t/x/"files":[a]\nexact\tabc\n'));
		printChild.emit("close", 0);
		expect(await fingerprint).toBe('path\t/x/"files":[a]\nexact\tabc\n');
	});

	it("skips the bundled jikji index, which is Dazzi's own output", () => {
		expect(DUPEY_EXCLUDE_DIRS).toContain(".jikji");
	});
});

