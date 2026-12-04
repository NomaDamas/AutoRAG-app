import { describe, expect, it, vi } from "vitest";
import type { DupeyScanResult } from "@autorag/librarian";
import type { FsEntry, FsLocation } from "../src/shared/fs-contract";
import { createVersionFamilyService, linkVersionFamily } from "../src/main/version-family-service";
import type { StoredVersionFamilies, VersionFamilyStore } from "../src/main/version-family-store";
import type { FileStamp } from "../src/main/version-family-verify";

function makeEntry(path: string, mtimeMs: number, size = 1000): FsEntry {
	const name = path.split("/").at(-1) ?? path;
	const ext = name.includes(".") ? name.split(".").at(-1)!.toLowerCase() : "";
	return {
		path,
		name,
		ext,
		kind: "file",
		size,
		mtimeMs,
		flags: 0,
	};
}

function makeStamp(path: string, size = "1000", mtimeNs = "1000"): FileStamp {
	return {
		dev: "fixture",
		ino: path,
		size,
		mtimeNs,
		ctimeNs: mtimeNs,
	};
}

function createMemoryStore(initial: StoredVersionFamilies | null = null): VersionFamilyStore {
	let current = initial;
	return {
		read: async () => current,
		write: async (next) => {
			current = next;
		},
	};
}

describe("linkVersionFamily pure helper", () => {
	it("creates a new version family with the derived copy as head and original as near member", () => {
		const orig = makeEntry("/docs/photo.png", 1000, 4000);
		const copy = makeEntry("/docs/photo-edited.png", 2000, 3500);

		const families = linkVersionFamily([], orig, copy);
		expect(families).toHaveLength(1);
		expect(families[0]?.head).toBe("/docs/photo-edited.png");
		expect(families[0]?.members).toEqual([{ path: "/docs/photo.png", relation: "near" }]);
		expect(families[0]?.entries.map((e) => e.path)).toEqual(["/docs/photo-edited.png", "/docs/photo.png"]);
	});

	it("merges subsequent derived copies into the existing family and promotes the newest copy to head", () => {
		const orig = makeEntry("/docs/photo.png", 1000, 4000);
		const copy1 = makeEntry("/docs/photo-edited.png", 2000, 3500);
		const copy2 = makeEntry("/docs/photo-edited-2.png", 3000, 3200);

		const step1 = linkVersionFamily([], orig, copy1);
		const step2 = linkVersionFamily(step1, orig, copy2);

		expect(step2).toHaveLength(1);
		expect(step2[0]?.head).toBe("/docs/photo-edited-2.png");
		expect(step2[0]?.members.map((m) => m.path).sort()).toEqual(["/docs/photo-edited.png", "/docs/photo.png"]);
	});

	it("returns families unchanged when source and derived paths are identical", () => {
		const orig = makeEntry("/docs/photo.png", 1000);
		expect(linkVersionFamily([], orig, orig)).toEqual([]);
	});
});

describe("VersionFamilyService.linkDerivedVersion", () => {
	it("groups original and edited copy immediately without scanning dupey, survives refresh, and prunes on trash", async () => {
		const files = new Map<string, { entry: FsEntry; stamp: FileStamp }>([
			["/docs/photo.png", { entry: makeEntry("/docs/photo.png", 1000, 4000), stamp: makeStamp("/docs/photo.png", "4000", "1000") }],
			["/docs/photo-edited.png", { entry: makeEntry("/docs/photo-edited.png", 2000, 3500), stamp: makeStamp("/docs/photo-edited.png", "3500", "2000") }],
		]);

		const scanDuplicates = vi.fn(
			async (dir: string): Promise<DupeyScanResult> => ({
				dir,
				families: [],
				files: [],
				errors: [],
			}),
		);
		const onChanged = vi.fn();
		const store = createMemoryStore();
		const locations = async (): Promise<readonly FsLocation[]> => [
			{ name: "Documents", path: "/docs", section: "favorites", icon: "documents", available: true, scanned: true, ejectable: false },
		];

		const service = createVersionFamilyService({
			locations,
			store,
			buildEntry: async (p) => {
				const found = files.get(p);
				if (found === undefined) throw new Error(`ENOENT: ${p}`);
				return found.entry;
			},
			scanDuplicates,
			dupey: { status: async () => ({ available: true, version: "dupey 0.3.0", error: null }) },
			intervalMinutes: () => 60,
			onChanged,
			probe: async (p) => files.get(p)?.stamp ?? null,
		});

		const linked = await service.linkDerivedVersion("/docs/photo.png", "/docs/photo-edited.png");
		expect(scanDuplicates).not.toHaveBeenCalled();
		expect(onChanged).toHaveBeenCalledTimes(1);
		expect(linked.families).toHaveLength(1);
		expect(linked.families[0]?.head).toBe("/docs/photo-edited.png");
		expect(linked.families[0]?.members).toEqual([{ path: "/docs/photo.png", relation: "near" }]);

		const afterRefresh = await service.refresh();
		expect(scanDuplicates).toHaveBeenCalledTimes(1);
		expect(afterRefresh.families).toHaveLength(1);
		expect(afterRefresh.families[0]?.head).toBe("/docs/photo-edited.png");

		const afterTrash = await service.removePaths(["/docs/photo-edited.png"]);
		expect(afterTrash.families).toHaveLength(0);
	});
});
