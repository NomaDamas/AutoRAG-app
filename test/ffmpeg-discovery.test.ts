import { describe, expect, it } from "vitest";
import { findFfmpeg } from "../src/main/ffmpeg";

/** A filesystem where only these absolute paths are executable files. */
function only(...paths: string[]): (path: string) => boolean {
	const set = new Set(paths);
	return (path) => set.has(path);
}

describe("findFfmpeg", () => {
	it("uses INL_FFMPEG when it names an ffmpeg with an ffprobe beside it", () => {
		const found = findFfmpeg({
			env: { INL_FFMPEG: "/opt/tools/ffmpeg", PATH: "/usr/bin" },
			platform: "darwin",
			isExecutable: only("/opt/tools/ffmpeg", "/opt/tools/ffprobe", "/usr/bin/ffmpeg", "/usr/bin/ffprobe"),
		});
		expect(found).toBe("/opt/tools/ffmpeg");
	});

	it("finds ffmpeg on PATH", () => {
		const found = findFfmpeg({
			env: { PATH: "/a:/b" },
			platform: "linux",
			isExecutable: only("/b/ffmpeg", "/b/ffprobe"),
		});
		expect(found).toBe("/b/ffmpeg");
	});

	it("looks in Homebrew's directories on macOS, where an app started from Finder has no PATH for them", () => {
		const found = findFfmpeg({
			env: { PATH: "/usr/bin:/bin" },
			platform: "darwin",
			isExecutable: only("/opt/homebrew/bin/ffmpeg", "/opt/homebrew/bin/ffprobe"),
		});
		expect(found).toBe("/opt/homebrew/bin/ffmpeg");
		expect(
			findFfmpeg({
				env: { PATH: "" },
				platform: "darwin",
				isExecutable: only("/usr/local/bin/ffmpeg", "/usr/local/bin/ffprobe"),
			}),
		).toBe("/usr/local/bin/ffmpeg");
	});

	it("needs ffprobe too, and says nothing was found when either is missing", () => {
		expect(
			findFfmpeg({ env: { PATH: "/a" }, platform: "linux", isExecutable: only("/a/ffmpeg") }),
		).toBeUndefined();
		expect(findFfmpeg({ env: { PATH: "/a" }, platform: "linux", isExecutable: only() })).toBeUndefined();
		// An INL_FFMPEG that does not work is not trusted; the search goes on.
		expect(
			findFfmpeg({
				env: { INL_FFMPEG: "/gone/ffmpeg", PATH: "/a" },
				platform: "linux",
				isExecutable: only("/a/ffmpeg", "/a/ffprobe"),
			}),
		).toBe("/a/ffmpeg");
	});

	it("treats INL_FFMPEG=none as an explicit off switch, whatever else is installed", () => {
		for (const none of ["none", "NONE", " none "]) {
			expect(
				findFfmpeg({
					env: { INL_FFMPEG: none, PATH: "/a" },
					platform: "darwin",
					isExecutable: only("/a/ffmpeg", "/a/ffprobe", "/opt/homebrew/bin/ffmpeg", "/opt/homebrew/bin/ffprobe"),
				}),
			).toBeUndefined();
		}
	});

	it("uses .exe names on Windows", () => {
		const found = findFfmpeg({
			env: { PATH: "C:\\ffmpeg\\bin" },
			platform: "win32",
			isExecutable: only("C:\\ffmpeg\\bin\\ffmpeg.exe", "C:\\ffmpeg\\bin\\ffprobe.exe"),
		});
		expect(found).toBe("C:\\ffmpeg\\bin\\ffmpeg.exe");
	});
});
