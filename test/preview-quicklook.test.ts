import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { summarizeBundle } from "../src/preview/node/bundle";
import { createDefaultAppCache } from "../src/preview/node/default-app";
import { measureFolder, summarizeFolder } from "../src/preview/node/folder";
import { describeBinary } from "../src/preview/shared/binary-kind";
import type { IpcRenderer } from "electron";
import { createQuickLookWindowBridge } from "../src/preview/node/bridge";
import { ANCHOR_LIMITS, isQuickLookDecoded, isQuickLookLoad, isQuickLookReady, isQuickLookTarget, PREVIEW_CHANNELS, type QuickLookApp, type QuickLookLoad } from "../src/preview/shared/contract";
import { fitQuickLook, QUICK_LOOK_TOOLBAR } from "../src/preview/shared/fit";
import { formatClock, formatFinderDate, formatFinderSize, formatItemCount } from "../src/preview/shared/format";
import { setAppLanguage } from "../src/shared/i18n/core";
import { locationCrumbs } from "../src/preview/shared/location";

const SCREEN = { width: 1440, height: 900 };

describe("quick look fit modes", () => {
	it("keeps a document's preferred width while clamping a tall body to the screen", () => {
		const size = fitQuickLook({ width: 840, height: 5000 }, SCREEN, "clamp");
		expect(size.width).toBe(840);
		expect(size.height).toBe(Math.round(900 * 0.86));
	});

	it("adds the toolbar to a fixed-size panel body", () => {
		expect(QUICK_LOOK_TOOLBAR).toBe(46);
		expect(fitQuickLook({ width: 620, height: 244 }, SCREEN, "clamp")).toEqual({ width: 620, height: 290 });
	});

	it("only accepts ready reports that name a fit mode", () => {
		expect(isQuickLookReady({ seq: 1, width: 10, height: 10, fit: "clamp" })).toBe(true);
		expect(isQuickLookReady({ seq: 1, width: 10, height: 10, fit: "aspect" })).toBe(true);
		expect(isQuickLookReady({ seq: 1, width: 10, height: 10, fit: "stretch" })).toBe(false);
		expect(isQuickLookReady({ seq: 1, width: 10, height: 10 })).toBe(false);
	});
});

describe("finder formatting", () => {
	it("prints sizes the way Finder does", () => {
		expect(formatFinderSize(0)).toBe("Zero bytes");
		expect(formatFinderSize(1)).toBe("1 byte");
		expect(formatFinderSize(512)).toBe("512 bytes");
		expect(formatFinderSize(12_345)).toBe("12 KB");
		expect(formatFinderSize(6_800_000)).toBe("6.8 MB");
		expect(formatFinderSize(214_600_000)).toBe("214.6 MB");
		expect(formatFinderSize(1_240_000_000)).toBe("1.24 GB");
		expect(formatFinderSize(3_500_000_000_000)).toBe("3.5 TB");
	});

	it("prints Finder dates with and without seconds", () => {
		const iso = new Date(2026, 7, 28, 22, 58, 21).toISOString();
		expect(formatFinderDate(iso, true)).toBe("Aug 28, 2026 at 10:58:21 PM");
		expect(formatFinderDate(new Date(2026, 8, 30, 16, 12, 5).toISOString(), false)).toBe("Sep 30, 2026 at 4:12 PM");
		expect(formatFinderDate("not a date", false)).toBe("not a date");
	});

	it("prints media clocks with hours only when needed", () => {
		expect(formatClock(4.9)).toBe("0:04");
		expect(formatClock(157)).toBe("2:37");
		expect(formatClock(3725)).toBe("1:02:05");
		expect(formatClock(-3)).toBe("0:00");
		expect(formatClock(Number.NaN)).toBe("0:00");
	});

	it("counts items in the Interface language", async () => {
		await setAppLanguage("en");
		expect(formatItemCount(0)).toBe("Zero items");
		expect(formatItemCount(1)).toBe("1 item");
		expect(formatItemCount(24)).toBe("24 items");
		expect(formatItemCount(12_400)).toBe("12,400 items");
		await setAppLanguage("ko");
		expect(formatItemCount(0)).toBe("항목 없음");
		expect(formatItemCount(12_400)).toBe("12,400개 항목");
	});
});

describe("file location crumbs", () => {
	it("names the boot volume for paths on the startup disk", () => {
		expect(locationCrumbs("/Users/jeffrey/Downloads/SecuKitNXS.exe", "darwin", "Macintosh HD")).toEqual(["Macintosh HD", "Users", "jeffrey", "Downloads"]);
	});

	it("names a mounted volume instead of /Volumes", () => {
		expect(locationCrumbs("/Volumes/SSD1/3/report.pdf", "darwin", "Macintosh HD")).toEqual(["SSD1", "3"]);
	});

	it("starts Windows paths at the drive", () => {
		expect(locationCrumbs("C:\\Users\\me\\Downloads\\setup.exe", "win32", null)).toEqual(["C:", "Users", "me", "Downloads"]);
		expect(locationCrumbs("\\\\server\\share\\docs\\a.txt", "win32", null)).toEqual(["\\\\server\\share", "docs"]);
	});

	it("falls back to the root when the boot volume is unknown", () => {
		expect(locationCrumbs("/tmp/a.txt", "linux", null)).toEqual(["/", "tmp"]);
	});
});

function bytes(length: number, writes: readonly (readonly [number, readonly number[]])[]): Uint8Array {
	const out = new Uint8Array(length);
	for (const [offset, values] of writes) out.set(values, offset);
	return out;
}

function u16(value: number): readonly number[] {
	return [value & 0xff, (value >> 8) & 0xff];
}

function u32(value: number): readonly number[] {
	return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function portableExecutable(machine: number, magic: number): Uint8Array {
	const pe = 0x80;
	return bytes(512, [
		[0, [0x4d, 0x5a]],
		[0x3c, u32(pe)],
		[pe, [0x50, 0x45, 0, 0]],
		[pe + 4, u16(machine)],
		[pe + 24, u16(magic)],
	]);
}

describe("binary sniffing", () => {
	it("names the platform of Windows executables", () => {
		expect(describeBinary(portableExecutable(0x8664, 0x20b), null)).toEqual({ label: "platform", value: "Windows (PE32+, x86-64)" });
		expect(describeBinary(portableExecutable(0x14c, 0x10b), null)).toEqual({ label: "platform", value: "Windows (PE32, x86)" });
		expect(describeBinary(portableExecutable(0xaa64, 0x20b), null)).toEqual({ label: "platform", value: "Windows (PE32+, ARM64)" });
	});

	it("names Mach-O and ELF binaries", () => {
		const machO = bytes(64, [
			[0, [0xcf, 0xfa, 0xed, 0xfe]],
			[4, u32(0x0100000c)],
		]);
		expect(describeBinary(machO, null)).toEqual({ label: "platform", value: "macOS (Mach-O, arm64)" });
		const universal = bytes(64, [[0, [0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]]]);
		expect(describeBinary(universal, null)).toEqual({ label: "platform", value: "macOS (Universal)" });
		const elf = bytes(64, [
			[0, [0x7f, 0x45, 0x4c, 0x46, 2, 1]],
			[18, u16(0x3e)],
		]);
		expect(describeBinary(elf, null)).toEqual({ label: "platform", value: "Linux (ELF 64-bit, x86-64)" });
	});

	it("recognizes an Apple disk image from its trailer", () => {
		const tail = bytes(512, [[0, [0x6b, 0x6f, 0x6c, 0x79]]]);
		expect(describeBinary(new Uint8Array(64), tail)).toEqual({ label: "format", value: "Apple 디스크 이미지 (UDIF)" });
	});

	it("stays quiet about anything else", () => {
		expect(describeBinary(new TextEncoder().encode("hello world"), null)).toBeNull();
		expect(describeBinary(new Uint8Array(0), null)).toBeNull();
		expect(describeBinary(bytes(8, [[0, [0x4d, 0x5a]]]), null)).toBeNull();
	});
});

describe("application bundle summary", () => {
	async function bundleFixture(): Promise<string> {
		const dir = await mkdtemp(join(tmpdir(), "autorag-ql-bundle-"));
		await mkdir(join(dir, "Hello.app", "Contents", "MacOS"), { recursive: true });
		return join(dir, "Hello.app");
	}

	it("summarizes a macOS .app as the app itself, asking for its own icon", async () => {
		const path = await bundleFixture();
		const asked: Array<{ readonly path: string; readonly ext: string; readonly mtimeMs: number }> = [];
		try {
			const bundle = await summarizeBundle(path, {
				preview: async (target) => {
					asked.push(target);
					return "autorag-thumb://local/?path=Hello.app&mtime=t&size=640";
				},
			});

			expect(bundle.name).toBe("Hello.app");
			expect(bundle.path).toBe(path);
			expect(bundle.iconUrl).toBe("autorag-thumb://local/?path=Hello.app&mtime=t&size=640");
			// The icon identity is the bundle's own, keyed by its extension at the preview tier.
			// Keyed by the bundle's own mtime, to the same millisecond its summary reports.
			expect(asked).toHaveLength(1);
			expect(asked[0]).toMatchObject({ path, ext: "app" });
			// (Node rounds the stat's mtime, so the summary's ISO date is the rounded stamp.)
			expect(Math.round(asked[0]?.mtimeMs ?? Number.NaN)).toBe(Date.parse(bundle.modifiedAt));
		} finally {
			await rm(dirname(path), { recursive: true, force: true });
		}
	});

	it("keeps the app glyph when the OS produced no icon", async () => {
		const path = await bundleFixture();
		try {
			expect((await summarizeBundle(path, { preview: async () => null })).iconUrl).toBeNull();
			expect((await summarizeBundle(path, null)).iconUrl).toBeNull();
		} finally {
			await rm(dirname(path), { recursive: true, force: true });
		}
	});

	it("never fails the preview when the icon lookup fails", async () => {
		const path = await bundleFixture();
		const warnings: string[] = [];
		try {
			const bundle = await summarizeBundle(
				path,
				{
					preview: async () => {
						throw new Error("Unable to retrieve thumbnail preview image");
					},
				},
				(message) => warnings.push(message),
			);
			expect(bundle.iconUrl).toBeNull();
			expect(warnings.join("\n")).toContain("Unable to retrieve thumbnail preview image");
		} finally {
			await rm(dirname(path), { recursive: true, force: true });
		}
	});

	it("accepts a bundle payload on the load channel and rejects a malformed one", () => {
		const load = {
			seq: 1,
			name: "Hello.app",
			path: "/Applications/Hello.app",
			document: null,
			folder: null,
			bundle: { name: "Hello.app", path: "/Applications/Hello.app", modifiedAt: "2026-01-01T00:00:00.000Z", iconUrl: null },
			error: null,
			app: null,
			anchor: null,
		};
		expect(isQuickLookLoad(load)).toBe(true);
		expect(isQuickLookLoad({ ...load, anchor: ["cited passage"] })).toBe(true);
		expect(isQuickLookLoad({ ...load, anchor: [123] })).toBe(false);
		expect(isQuickLookLoad({ ...load, bundle: { name: "Hello.app" } })).toBe(false);
		expect(isQuickLookLoad({ ...load, bundle: null, folder: null })).toBe(true);
		expect(isQuickLookTarget({ path: "/tmp/a.pdf", name: "a.pdf", anchor: ["ok"] })).toBe(true);
		expect(isQuickLookTarget({ path: "/tmp/a.pdf", name: "a.pdf", anchor: Array.from({ length: ANCHOR_LIMITS.excerpts + 1 }, () => "x") })).toBe(false);
	});
});

describe("folder summary", () => {
	async function fixture(): Promise<string> {
		const dir = await mkdtemp(join(tmpdir(), "autorag-ql-folder-"));
		const at = (minutes: number): Date => new Date(Date.UTC(2026, 8, 30, 12, minutes));
		const files: readonly (readonly [string, number, number])[] = [
			["old.txt", 10, 0],
			["build_eval.py", 2000, 9],
			["README.md", 300, 8],
			["demo.mp4", 50_000, 6],
			["report.pdf", 4000, 5],
			["notes.txt", 20, 1],
		];
		for (const [name, size, minute] of files) {
			const path = join(dir, name);
			await writeFile(path, new Uint8Array(size));
			await utimes(path, at(minute), at(minute));
		}
		await mkdir(join(dir, "assets", "deep"), { recursive: true });
		await writeFile(join(dir, "assets", "deep", "logo.png"), new Uint8Array(700));
		await utimes(join(dir, "assets"), at(7), at(7));
		await writeFile(join(dir, ".DS_Store"), new Uint8Array(6000));
		return dir;
	}

	it("counts visible items and lists the most recently modified first", async () => {
		const dir = await fixture();
		try {
			const summary = await summarizeFolder(dir, 6);
			expect(summary.itemCount).toBe(7);
			expect(summary.recent.map((item) => item.name)).toEqual(["build_eval.py", "README.md", "assets", "demo.mp4", "report.pdf", "notes.txt"]);
			expect(summary.recent.find((item) => item.name === "assets")?.folder).toBe(true);
			expect(summary.recent.find((item) => item.name === "build_eval.py")?.ext).toBe("py");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("adds up every file below the folder, hidden ones included", async () => {
		const dir = await fixture();
		try {
			const total = 10 + 2000 + 300 + 50_000 + 4000 + 20 + 700 + 6000;
			expect(await measureFolder(dir, { maxEntries: 1000, maxMs: 300_000 })).toEqual({ bytes: total, complete: true });
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("reports a partial total when the walk runs out of budget", async () => {
		const dir = await fixture();
		try {
			const total = (await measureFolder(dir, { maxEntries: 1000, maxMs: 300_000 })).bytes;
			const partial = await measureFolder(dir, { maxEntries: 3, maxMs: 300_000 });
			expect(partial.complete).toBe(false);
			expect(partial.bytes).toBeLessThan(total);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("default app cache", () => {
	it("answers every file of a found type at once and asks again for a type it could not name", async () => {
		const asked: string[] = [];
		const cache = createDefaultAppCache(async (path) => {
			asked.push(path);
			return path.endsWith(".bin") ? null : "TextEdit";
		});
		expect(cache.known("/a/one.TXT", false)).toBeNull();
		expect(await cache.resolve("/a/one.TXT", false)).toBe("TextEdit");
		expect(cache.known("/b/two.txt", false)).toBe("TextEdit");
		// A folder with the same suffix is its own type.
		expect(cache.known("/b/two.txt", true)).toBeNull();
		expect(await cache.resolve("/a/blob.bin", false)).toBeNull();
		expect(cache.known("/a/blob.bin", false)).toBeNull();
		await cache.resolve("/a/blob.bin", false);
		expect(asked).toEqual(["/a/one.TXT", "/a/blob.bin", "/a/blob.bin"]);
	});

	it("keys extensionless files by path and degrades a failed lookup to no name", async () => {
		const cache = createDefaultAppCache(async (path) => {
			if (path === "/x/broken") throw new Error("worker gone");
			return "Xcode";
		});
		expect(await cache.resolve("/x/Makefile", false)).toBe("Xcode");
		expect(cache.known("/y/Makefile", false)).toBeNull();
		expect(await cache.resolve("/x/broken", false)).toBeNull();
	});
});

describe("the decoded-picture update", () => {
	it("carries a PNG, the raw file, or nothing, always for one load", () => {
		expect(isQuickLookDecoded({ seq: 3, mime: "image/png", truncated: false, bytes: new Uint8Array([1]) })).toBe(true);
		expect(isQuickLookDecoded({ seq: 3, mime: "image/tiff", truncated: true, bytes: null })).toBe(true);
		expect(isQuickLookDecoded({ mime: "image/png", truncated: false, bytes: null })).toBe(false);
		expect(isQuickLookDecoded({ seq: 3, mime: "image/png", truncated: false, bytes: [1] })).toBe(false);
	});
});

describe("createQuickLookWindowBridge initial load buffering", () => {
	function fakeIpc() {
		const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
		const ipc = {
			on(channel: string, listener: (...args: unknown[]) => void) {
				let set = handlers.get(channel);
				if (set === undefined) {
					set = new Set();
					handlers.set(channel, set);
				}
				set.add(listener);
				return ipc;
			},
			off(channel: string, listener: (...args: unknown[]) => void) {
				handlers.get(channel)?.delete(listener);
				return ipc;
			},
			send() {},
			invoke: async () => undefined,
		} as unknown as IpcRenderer;
		const emit = (channel: string, payload?: unknown) => {
			for (const listener of handlers.get(channel) ?? []) listener({}, payload);
		};
		return { ipc, emit };
	}

	const sampleLoad = (seq: number, name: string): QuickLookLoad => ({
		seq,
		name,
		path: `/tmp/${name}`,
		document: null,
		folder: null,
		bundle: null,
		app: null,
		anchor: null,
		error: null,
	});

	it("delivers a load and follow-up app update that arrived before the window subscribed", () => {
		const { ipc, emit } = fakeIpc();
		const bridge = createQuickLookWindowBridge(ipc, "win32", "en");

		emit(PREVIEW_CHANNELS.load, sampleLoad(1, "appearance.md"));
		emit(PREVIEW_CHANNELS.app, { seq: 1, name: "Notepad" } satisfies QuickLookApp);

		const loads: QuickLookLoad[] = [];
		const apps: QuickLookApp[] = [];
		bridge.onLoad((load) => loads.push(load));
		bridge.onApp((update) => apps.push(update));

		expect(loads.map((item) => item.name)).toEqual(["appearance.md"]);
		expect(apps).toEqual([{ seq: 1, name: "Notepad" }]);
	});

	it("drops a buffered load when unload arrives before the window subscribes", () => {
		const { ipc, emit } = fakeIpc();
		const bridge = createQuickLookWindowBridge(ipc, "win32", "en");

		emit(PREVIEW_CHANNELS.load, sampleLoad(1, "stale.md"));
		emit(PREVIEW_CHANNELS.unload);

		const loads: QuickLookLoad[] = [];
		bridge.onLoad((load) => loads.push(load));

		expect(loads).toEqual([]);
	});

	it("keeps only the latest load when a second load arrives before the window subscribes", () => {
		const { ipc, emit } = fakeIpc();
		const bridge = createQuickLookWindowBridge(ipc, "win32", "en");

		emit(PREVIEW_CHANNELS.load, sampleLoad(1, "first.md"));
		emit(PREVIEW_CHANNELS.app, { seq: 1, name: "OldApp" } satisfies QuickLookApp);
		emit(PREVIEW_CHANNELS.load, sampleLoad(2, "second.md"));

		const loads: QuickLookLoad[] = [];
		const apps: QuickLookApp[] = [];
		bridge.onLoad((load) => loads.push(load));
		bridge.onApp((update) => apps.push(update));

		expect(loads.map((item) => item.name)).toEqual(["second.md"]);
		expect(apps).toEqual([]);
	});
});
