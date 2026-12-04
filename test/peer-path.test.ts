import { describe, expect, it } from "vitest";
import { clipboardForMachine, clipboardFromMachine, isPeerRef, parsePeerRef, toPeerRef } from "../src/shared/peer-path";

describe("peer path references", () => {
	it("names a file on another machine and reads the same path back, for POSIX, Windows and Korean paths", () => {
		for (const path of ["/Users/me/Documents/report.pdf", "C:\\Users\\me\\보고서 초안.hwp", "/Users/me/한글 메모.txt"]) {
			const ref = toPeerRef("dev-1", path);
			expect(isPeerRef(ref)).toBe(true);
			expect(parsePeerRef(ref)).toEqual({ deviceId: "dev-1", path });
			// The Finder shows the last segment as the name, as for a local path.
			expect(ref.split(/[\\/]/).pop()).toBe(path.split(/[\\/]/).pop());
		}
		expect(isPeerRef("/Users/me/x.txt")).toBe(false);
		expect(parsePeerRef("/Users/me/x.txt")).toBeNull();
	});

	it("shows one machine's Finder the viewer's clipboard: its own files as plain paths, every other machine's as references", () => {
		const clipboard = { op: "copy" as const, paths: ["/Users/viewer/a.txt", toPeerRef("mac-1", "/Users/m/b.txt"), toPeerRef("pc-2", "C:\\c.txt")] };

		expect(clipboardForMachine(clipboard, "viewer", "mac-1")).toEqual({
			op: "copy",
			paths: [toPeerRef("viewer", "/Users/viewer/a.txt"), "/Users/m/b.txt", toPeerRef("pc-2", "C:\\c.txt")],
		});
		expect(clipboardForMachine(null, "viewer", "mac-1")).toBeNull();
	});

	it("keeps a remote Finder's copy on the viewer as references to that machine, and the viewer's own files as plain paths", () => {
		expect(clipboardFromMachine({ op: "cut", paths: ["/Users/m/b.txt", toPeerRef("viewer", "/Users/viewer/a.txt")] }, "mac-1", "viewer")).toEqual({
			op: "cut",
			paths: [toPeerRef("mac-1", "/Users/m/b.txt"), "/Users/viewer/a.txt"],
		});
	});
});
