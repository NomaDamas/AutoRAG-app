import { describe, expect, it } from "vitest";
import { aliasWindowsPathKey } from "../src/shared/worker-env-path";

describe("aliasWindowsPathKey", () => {
	it("gives a Windows worker's env copy the upper-case PATH the librarian reads, from the key Windows spells `Path`", () => {
		const env: NodeJS.ProcessEnv = { Path: "C:\\tools;C:\\Windows" };

		aliasWindowsPathKey(env, "win32");

		expect(env.PATH).toBe("C:\\tools;C:\\Windows");
		expect(env.Path).toBe("C:\\tools;C:\\Windows");
	});

	it("keeps a PATH that is already there, and never touches a POSIX env", () => {
		const present: NodeJS.ProcessEnv = { PATH: "/a", Path: "/b" };
		aliasWindowsPathKey(present, "win32");
		expect(present.PATH).toBe("/a");

		const posix: NodeJS.ProcessEnv = { Path: "/c" };
		aliasWindowsPathKey(posix, "linux");
		expect(posix.PATH).toBeUndefined();
	});

	it("does nothing when no PATH exists in any case", () => {
		const env: NodeJS.ProcessEnv = { HOME: "x" };
		aliasWindowsPathKey(env, "win32");
		expect(Object.keys(env)).toEqual(["HOME"]);
	});
});
