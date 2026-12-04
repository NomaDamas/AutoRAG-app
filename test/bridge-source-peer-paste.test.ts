import { describe, expect, it } from "vitest";
import { createBridgeSource } from "../src/renderer/src/data/source";
import type { FsBatchResult, FsBridge } from "../src/shared/fs-contract";
import { toPeerRef } from "../src/shared/peer-path";

describe("pasting files from another machine", () => {
	it("pulls a batch holding another machine's files through the relay, and leaves an all-local batch to this machine's Finder", async () => {
		const calls: string[] = [];
		const done = (paths: readonly string[]): FsBatchResult => ({ ok: paths, failed: [] });
		const fs = {
			copy: async (paths: readonly string[], dest: string) => { calls.push(`fs.copy ${paths.join(",")} -> ${dest}`); return done(paths); },
			move: async (paths: readonly string[], dest: string) => { calls.push(`fs.move ${paths.join(",")} -> ${dest}`); return done(paths); },
		} as unknown as FsBridge;
		const peers = {
			pullPeerFiles: async (refs: readonly string[], dest: string, op: "copy" | "move") => { calls.push(`pull ${op} ${refs.join(",")} -> ${dest}`); return done(refs); },
		};
		const source = createBridgeSource(fs, "", undefined, undefined, undefined, undefined, peers);
		const ref = toPeerRef("mac-2", "/Users/m/a.txt");

		await source.copyInto(["/local/b.txt"], "/dest");
		await source.copyInto([ref, "/local/b.txt"], "/dest");
		await source.moveInto([ref], "/dest");

		expect(calls).toEqual([
			"fs.copy /local/b.txt -> /dest",
			`pull copy ${ref},/local/b.txt -> /dest`,
			`pull move ${ref} -> /dest`,
		]);
	});
});
