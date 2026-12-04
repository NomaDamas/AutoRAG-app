import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createE2eeRelayService } from "../src/main/remote/e2ee-relay";
import { previewResponseForPath } from "../src/preview/node/protocol";
import type { FsBatchResult, FsEntry } from "../src/shared/fs-contract";
import { toPeerRef } from "../src/shared/peer-path";
import { REMOTE_RANGE_CHUNK_BYTES } from "../src/shared/remote-quicklook-policy";
import { startRelayTestHub } from "./relay-test-hub";

const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

async function entryFor(path: string): Promise<FsEntry> {
	const info = await stat(path);
	return {
		name: basename(path),
		path,
		kind: info.isDirectory() ? "folder" : "file",
		ext: info.isDirectory() ? "" : extname(path).slice(1).toLowerCase(),
		size: info.isDirectory() ? null : info.size,
		mtimeMs: info.mtimeMs,
	} as FsEntry;
}

/** A file tree as `{ name: sha | subtree }`, to compare what arrived with what was sent. */
async function tree(path: string): Promise<unknown> {
	const info = await stat(path);
	if (!info.isDirectory()) return sha(await readFile(path));
	const out: Record<string, unknown> = {};
	for (const name of (await readdir(path)).sort()) out[name] = await tree(join(path, name));
	return out;
}

describe("cross-machine paste over live E2EE", () => {
	const cleanups: Array<() => Promise<void>> = [];
	afterEach(async () => {
		for (const fn of cleanups.splice(0).reverse()) await fn();
	});

	it("pulls files and folders from another machine into this machine's folder, and a cut removes the originals there", async () => {
		const hub = await startRelayTestHub({ maxPayload: 8 * 1024 * 1024 });
		cleanups.push(() => hub.close());
		const root = await mkdtemp(join(tmpdir(), "xm-paste-"));
		cleanups.push(() => rm(root, { recursive: true, force: true }));
		const docs = join(root, "machine-a", "docs");
		const dest = join(root, "machine-b", "inbox");
		await mkdir(join(docs, "folder", "sub"), { recursive: true });
		await mkdir(dest, { recursive: true });
		await writeFile(join(docs, "report.txt"), "quarterly report\n");
		await writeFile(join(docs, "big.bin"), Buffer.from(Array.from({ length: 2 * REMOTE_RANGE_CHUNK_BYTES + 3 }, (_unused, i) => (i * 13) % 256)));
		await writeFile(join(docs, "empty.txt"), "");
		await writeFile(join(docs, "folder", "top.md"), "# top\n");
		await writeFile(join(docs, "folder", "sub", "deep.csv"), "a,b\n1,2\n");
		await writeFile(join(docs, "한글 메모.txt"), "한글 내용\n");
		await writeFile(join(docs, "moveme.txt"), "move me\n");
		// A name as a Mac writes it (decomposed jamo, NFD).
		const macName = "자모 분리 보고서.txt".normalize("NFD");
		await writeFile(join(docs, macName), "nfd\n");
		const expected = await tree(docs);

		const trashed: string[] = [];
		const peerA = createE2eeRelayService({
			stateDir: join(root, "state-a"),
			deviceName: "MachineA",
			platform: "darwin",
			readAccountToken: async () => null,
			dispatchRemoteCall: async (call) => {
				const path = String(call.args[0]);
				if (call.target === "fs" && call.method === "stat") return entryFor(path);
				if (call.target === "fs" && call.method === "listDir") {
					return { path, entries: await Promise.all((await readdir(path)).map((name) => entryFor(join(path, name)))) };
				}
				throw new Error(`unexpected ${call.target}.${call.method}`);
			},
			proxyToLocalUi: async (req) => {
				const url = new URL(req.path, "http://127.0.0.1");
				if (url.pathname === "/remote/preview") {
					const response = await previewResponseForPath(url.searchParams.get("path") ?? "", req.headers.range ?? null);
					return { status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) };
				}
				if (url.pathname === "/remote/call" && req.method === "POST") {
					const call = JSON.parse(req.body.toString("utf8")) as { target: string; method: string; args: [string[]] };
					expect([call.target, call.method]).toEqual(["fs", "trash"]);
					for (const path of call.args[0]) {
						await rm(path, { recursive: true, force: true });
						trashed.push(path);
					}
					return { status: 200, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ ok: true, value: { ok: call.args[0], failed: [] } })) };
				}
				return { status: 404, headers: {}, body: Buffer.alloc(0) };
			},
		});
		/** What this machine's own Finder copy received: the staged items, then the destination. */
		const localTransfers: { paths: readonly string[]; destDir: string; op: string; existedDuring: boolean[] }[] = [];
		const peerB = createE2eeRelayService({
			stateDir: join(root, "state-b"),
			deviceName: "MachineB",
			platform: "darwin",
			readAccountToken: async () => null,
			dispatchRemoteCall: async () => ({}),
			transferLocal: async (paths, destDir, op): Promise<FsBatchResult> => {
				localTransfers.push({ paths, destDir, op, existedDuring: paths.map((p) => existsSync(p)) });
				for (const path of paths) await cp(path, join(destDir, basename(path)), { recursive: true });
				return { ok: paths, failed: [] };
			},
		});
		cleanups.push(() => peerA.stop());
		cleanups.push(() => peerB.stop());
		await peerA.connect({ relayUrl: hub.url, accountToken: "tok" });
		await peerB.connect({ relayUrl: hub.url, accountToken: "tok" });
		let aId = "";
		for (let i = 0; i < 60 && aId === ""; i += 1) {
			aId = (await peerB.status()).peers.find((p) => p.deviceName === "MachineA")?.deviceId ?? "";
			if (aId === "") await new Promise((r) => setTimeout(r, 50));
		}
		expect(aId).not.toBe("");
		const bId = (await peerB.status()).deviceId;

		// Copy: files of every size, an empty file, a nested folder and a Korean name arrive byte for byte.
		const names = ["report.txt", "big.bin", "empty.txt", "folder", "한글 메모.txt"];
		const refs = names.map((name) => toPeerRef(aId, join(docs, name)));
		const copied = await peerB.pullPeerFiles(refs, dest, "copy");
		expect(copied).toEqual({ ok: refs, failed: [] });
		const arrived = (await tree(dest)) as Record<string, unknown>;
		for (const name of names) expect(arrived[name]).toEqual((expected as Record<string, unknown>)[name]);
		// The staged copy went through this machine's own Finder copy (naming, undo) and was then cleaned up.
		const staged = localTransfers.at(-1);
		expect(staged?.op).toBe("copy");
		expect(staged?.destDir).toBe(dest);
		expect(staged?.existedDuring.every(Boolean)).toBe(true);
		expect(staged?.paths.every((p) => !existsSync(p))).toBe(true);
		expect(trashed).toEqual([]);

		// The Mac's decomposed name is addressed byte for byte there and arrives here composed (NFC), as Windows shows it.
		const nfdRef = toPeerRef(aId, join(docs, macName));
		expect(await peerB.pullPeerFiles([nfdRef], dest, "copy")).toEqual({ ok: [nfdRef], failed: [] });
		const landedNames = await readdir(dest);
		expect(landedNames).toContain(macName.normalize("NFC"));
		expect(landedNames.filter((name) => name.normalize("NFC") === macName.normalize("NFC"))).toEqual([macName.normalize("NFC")]);
		expect(await readFile(join(dest, macName.normalize("NFC")), "utf8")).toBe("nfd\n");

		// A missing file fails alone; the rest of the batch still arrives.
		const gone = toPeerRef(aId, join(docs, "gone.txt"));
		const mixed = await peerB.pullPeerFiles([gone, toPeerRef(aId, join(docs, "report.txt"))], join(root, "machine-b"), "copy");
		expect(mixed.ok).toEqual([toPeerRef(aId, join(docs, "report.txt"))]);
		expect(mixed.failed.map((f) => f.path)).toEqual([gone]);

		// Cut: the file arrives here, then goes to the Trash on the machine it came from.
		const move = toPeerRef(aId, join(docs, "moveme.txt"));
		const moved = await peerB.pullPeerFiles([move], dest, "move");
		expect(moved).toEqual({ ok: [move], failed: [] });
		expect(await readFile(join(dest, "moveme.txt"), "utf8")).toBe("move me\n");
		expect(trashed).toEqual([join(docs, "moveme.txt")]);

		// A reference to this machine itself needs no relay: it is this machine's own Finder copy or move.
		const own = join(root, "machine-b", "own.txt");
		await writeFile(own, "mine\n");
		const before = localTransfers.length;
		await peerB.pullPeerFiles([toPeerRef(bId, own)], dest, "move");
		expect(localTransfers.slice(before)).toEqual([{ paths: [own], destDir: dest, op: "move", existedDuring: [true] }]);
	});
});
