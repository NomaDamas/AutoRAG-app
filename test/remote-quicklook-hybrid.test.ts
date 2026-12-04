import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { WebSocket as WsClient, WebSocketServer } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import {
	clampRangeHeader,
	DEFAULT_REMOTE_QUICKLOOK_THRESHOLDS,
	decideRemoteQuickLookStrategy,
	parseContentRangeTotalBytes,
	REMOTE_RANGE_CHUNK_BYTES,
} from "../src/shared/remote-quicklook-policy";
import { createE2eeRelayService } from "../src/main/remote/e2ee-relay";
import { createRemoteQuickLookCache } from "../src/main/remote/quicklook-cache";

const MIB = 1024 * 1024;

describe("remote-quicklook-policy", () => {
	it("routes small files (<= 20 MiB) to native QuickLookWindow cache regardless of media type", () => {
		expect(decideRemoteQuickLookStrategy({ path: "/a/spec.md", mime: "text/markdown", sizeBytes: 4 * 1024 }).strategy).toBe("native-cache");
		expect(decideRemoteQuickLookStrategy({ path: "/a/voice.wav", mime: "audio/wav", sizeBytes: 2 * MIB }).strategy).toBe("native-cache");
		expect(decideRemoteQuickLookStrategy({ path: "/a/clip.mp4", mime: "video/mp4", sizeBytes: 20 * MIB }).strategy).toBe("native-cache");
		expect(decideRemoteQuickLookStrategy({ path: "/a/report.pdf", mime: "application/pdf", sizeBytes: 12 * MIB }).strategy).toBe("native-cache");
		expect(decideRemoteQuickLookStrategy({ path: "/a/doc.hwp", mime: null, sizeBytes: 5 * MIB }).strategy).toBe("native-cache");
	});

	it("routes large video and audio (> 20 MiB) to HTTP Range streaming instead of full download", () => {
		const videoDecision = decideRemoteQuickLookStrategy({
			path: "/movies/demo-4k.mp4",
			mime: "video/mp4",
			sizeBytes: 65 * MIB,
		});
		expect(videoDecision).toEqual({
			strategy: "stream-range",
			mediaKind: "video",
			sizeBytes: 65 * MIB,
		});

		const audioDecision = decideRemoteQuickLookStrategy({
			path: "/audio/podcast.wav",
			mime: "audio/wav",
			sizeBytes: 42 * MIB,
		});
		expect(audioDecision).toEqual({
			strategy: "stream-range",
			mediaKind: "audio",
			sizeBytes: 42 * MIB,
		});

		const extFallback = decideRemoteQuickLookStrategy({
			path: "/movies/raw.mov",
			mime: "application/octet-stream",
			sizeBytes: 120 * MIB,
		});
		expect(extFallback).toEqual({
			strategy: "stream-range",
			mediaKind: "video",
			sizeBytes: 120 * MIB,
		});
	});

	it("routes large non-streamable documents (20 MiB < size <= 100 MiB, e.g. 65 MiB PDF) to native-cache-large", () => {
		const decision = decideRemoteQuickLookStrategy({
			path: "/docs/annual-report-65mb.pdf",
			mime: "application/pdf",
			sizeBytes: 65 * MIB,
		});
		expect(decision.strategy).toBe("native-cache-large");
		expect(decision.sizeBytes).toBe(65 * MIB);
	});

	it("blocks blind full download for oversized non-streamable files (> 100 MiB)", () => {
		const decision = decideRemoteQuickLookStrategy({
			path: "/docs/huge-archive.zip",
			mime: "application/zip",
			sizeBytes: 150 * MIB,
		});
		expect(decision).toEqual({
			strategy: "too-large",
			sizeBytes: 150 * MIB,
			maxAllowedBytes: DEFAULT_REMOTE_QUICKLOOK_THRESHOLDS.largeDocumentMaxBytes,
		});
	});

	it("parses Content-Range total byte sizes accurately", () => {
		expect(parseContentRangeTotalBytes("bytes 0-0/68157440")).toBe(68157440);
		expect(parseContentRangeTotalBytes("bytes 0-1023/1024")).toBe(1024);
		expect(parseContentRangeTotalBytes("bytes 0-0/*")).toBeNull();
		expect(parseContentRangeTotalBytes(null)).toBeNull();
		expect(parseContentRangeTotalBytes("invalid")).toBeNull();
	});

	it("caps one remote range request to a single chunk so a media element's open-ended request never ships the whole file in one frame", () => {
		const last = REMOTE_RANGE_CHUNK_BYTES - 1;
		expect(clampRangeHeader("bytes=0-")).toBe(`bytes=0-${last}`);
		expect(clampRangeHeader("bytes=10-")).toBe(`bytes=10-${10 + last}`);
		expect(clampRangeHeader("bytes=0-999999999")).toBe(`bytes=0-${last}`);
		expect(clampRangeHeader("bytes=100-200")).toBe("bytes=100-200");
		expect(clampRangeHeader("bytes=-500")).toBe("bytes=-500");
		expect(clampRangeHeader("bytes=0-1,5-9")).toBe("bytes=0-1,5-9");
	});
});

describe("RemoteQuickLookCache (LRU temp cache)", () => {
	const createdDirs: string[] = [];

	afterEach(async () => {
		for (const dir of createdDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("stores files, serves cache hits, and evicts least-recently-used entries beyond maxTotalBytes", async () => {
		const root = await mkdtemp(join(tmpdir(), "dazzi-ql-cache-test-"));
		createdDirs.push(root);
		let now = 1000;
		const cache = createRemoteQuickLookCache({
			rootDir: root,
			maxTotalBytes: 10,
			now: () => now,
		});

		const p1 = await cache.put("peer1:/a.txt", "a.txt", Buffer.from("12345"));
		now = 2000;
		const p2 = await cache.put("peer1:/b.txt", "b.txt", Buffer.from("67890"));
		expect(existsSync(p1)).toBe(true);
		expect(existsSync(p2)).toBe(true);
		expect(await readFile(p1, "utf8")).toBe("12345");

		now = 3000;
		expect(cache.get("peer1:/a.txt")).toBe(p1);

		now = 4000;
		const p3 = await cache.put("peer1:/c.txt", "c.txt", Buffer.from("abcd"));
		expect(existsSync(p3)).toBe(true);
		expect(existsSync(p1)).toBe(true);
		expect(existsSync(p2)).toBe(false);
		expect(cache.get("peer1:/b.txt")).toBeNull();
		expect(cache.stats().totalBytes).toBe(9);

		await cache.clear();
		expect(existsSync(root)).toBe(false);
	});

	it("keeps a non-ASCII file name, so Open With and Share show the remote file's real name", async () => {
		const root = await mkdtemp(join(tmpdir(), "dazzi-ql-cache-test-"));
		createdDirs.push(root);
		const cache = createRemoteQuickLookCache({ rootDir: root });

		const stored = await cache.put("peer1:/docs/x", "기안문 초안 (최종).hwpx", Buffer.from("hwpx"));
		const escaped = await cache.put("peer1:/docs/y", "a:b*c?.txt", Buffer.from("t"));

		expect(basename(stored)).toBe("기안문 초안 (최종).hwpx");
		expect(basename(escaped)).toBe("a_b_c_.txt");
	});
});

describe("preparePeerQuickLook live E2EE integration", () => {
	const cleanups: Array<() => Promise<void>> = [];

	afterEach(async () => {
		delete process.env.DAZZI_REMOTE_QL_SMALL_MAX_BYTES;
		delete process.env.DAZZI_REMOTE_QL_LARGE_MAX_BYTES;
		for (const fn of cleanups.splice(0).reverse()) await fn();
	});

	it("routes small files to native LRU cache, large media to HTTP 206 Range streaming, and oversized docs to too-large guard over real E2EE", async () => {
		process.env.DAZZI_REMOTE_QL_SMALL_MAX_BYTES = "64";
		process.env.DAZZI_REMOTE_QL_LARGE_MAX_BYTES = "128";

		const devices = new Map<string, { socket: WsClient; info: Record<string, string> }>();
		// Like the hosted relay, the hub refuses one frame above its limit by closing the sender's socket.
		const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", maxPayload: 8 * 1024 * 1024 });
		await new Promise<void>((resolve) => wss.once("listening", resolve));
		const addr = wss.address();
		const port = typeof addr === "object" && addr !== null ? addr.port : 0;
		const hubUrl = `http://127.0.0.1:${port}`;
		cleanups.push(async () => {
			for (const d of devices.values()) d.socket.terminate();
			await new Promise<void>((resolve) => wss.close(() => resolve()));
		});

		wss.on("connection", (socket, request) => {
			const params = new URL(request.url ?? "/", "http://hub").searchParams;
			const deviceId = params.get("deviceId") ?? "";
			const info = {
				deviceId,
				deviceName: params.get("deviceName") ?? "",
				platform: params.get("platform") ?? "",
				idPub: params.get("idPub") ?? "",
				gatewayId: params.get("gatewayId") ?? "",
			};
			const others = [...devices.values()].map((entry) => entry.info);
			devices.set(deviceId, { socket, info });
			socket.send(JSON.stringify({ type: "welcome", accountId: "acct", deviceId, gatewayId: info.gatewayId, peers: others }));
			for (const entry of devices.values()) {
				if (entry.info.deviceId !== deviceId) entry.socket.send(JSON.stringify({ type: "peer_joined", peer: info }));
			}
			socket.on("message", (raw) => {
				const msg = JSON.parse(String(raw)) as Record<string, unknown>;
				if (msg.type === "ping") {
					socket.send(JSON.stringify({ type: "pong" }));
					return;
				}
				const target = typeof msg.to === "string" ? devices.get(msg.to) : undefined;
				if (target) target.socket.send(JSON.stringify({ ...msg, from: deviceId }));
			});
			socket.on("close", () => {
				devices.delete(deviceId);
				for (const entry of devices.values()) entry.socket.send(JSON.stringify({ type: "peer_left", deviceId }));
			});
		});

		const files: Record<string, { mime: string; bytes: Buffer }> = {
			"/remote/note.md": { mime: "text/markdown; charset=utf-8", bytes: Buffer.from("# Remote Note\nSmall file") },
			"/remote/movie.mp4": { mime: "video/mp4", bytes: Buffer.alloc(100, 0x42) },
			"/remote/huge.pdf": { mime: "application/pdf", bytes: Buffer.alloc(180, 0x25) },
			"/remote/scan.tiff": { mime: "image/tiff", bytes: Buffer.from(Array.from({ length: 9 * 1024 * 1024 + 7 }, (_unused, i) => i % 251)) },
		};
		/** A renderer asset the size of the HWP engine (rhwp_bg.wasm), which the remote UI loads whole. */
		const bigAsset = Buffer.from(Array.from({ length: 12 * 1024 * 1024 }, (_unused, i) => (i * 7) % 256));
		const modified: Record<string, string> = { "/remote/note.md": new Date(1_700_000_000_000).toUTCString() };
		/** Requests that carried file content, so the bounded `bytes=0-0` size probe is not counted. */
		const transfers: { path: string; range: string | null }[] = [];

		const dirA = await mkdtemp(join(tmpdir(), "ql-e2ee-a-"));
		const dirB = await mkdtemp(join(tmpdir(), "ql-e2ee-b-"));
		cleanups.push(() => rm(dirA, { recursive: true, force: true }));
		cleanups.push(() => rm(dirB, { recursive: true, force: true }));
		// PeerB's own build: the same content-hashed HWP engine the peer would otherwise send across.
		const localRenderer = join(dirB, "renderer");
		const localWasm = Buffer.from("local rhwp engine bytes");
		await mkdir(join(localRenderer, "assets"), { recursive: true });
		await writeFile(join(localRenderer, "assets", "rhwp_bg-Ab12Cd34.wasm"), localWasm);
		/** Every path the UI proxy forwarded to PeerA. */
		const proxied: string[] = [];

		const peerA = createE2eeRelayService({
			stateDir: dirA,
			deviceName: "PeerA",
			platform: "darwin",
			readAccountToken: async () => null,
			onStatusChanged: () => undefined,
			dispatchRemoteCall: async () => ({}),
			proxyToLocalUi: async (req) => {
				const u = new URL(req.path, "http://127.0.0.1");
				proxied.push(u.pathname);
				if (u.pathname === "/assets/only-on-peer-Zz99Yy88.js") return { status: 200, headers: { "content-type": "text/javascript" }, body: Buffer.from("peer") };
				if (u.pathname === "/assets/rhwp_bg.wasm") return { status: 200, headers: { "content-type": "application/wasm" }, body: bigAsset };
				const filePath = u.searchParams.get("path") ?? "";
				const file = files[filePath];
				if (!file) return { status: 404, headers: {} as Record<string, string>, body: Buffer.alloc(0) };
				const rangeHeader = Object.entries(req.headers).find(([k]) => k.toLowerCase() === "range")?.[1];
				if (rangeHeader !== "bytes=0-0") transfers.push({ path: filePath, range: rangeHeader ?? null });
				const stamp = modified[filePath];
				const lastModified: Record<string, string> = stamp !== undefined ? { "last-modified": stamp } : {};
				if (rangeHeader) {
					const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
					const start = m ? Number.parseInt(m[1] ?? "0", 10) : 0;
					const end = m && m[2] ? Math.min(file.bytes.byteLength - 1, Number.parseInt(m[2], 10)) : file.bytes.byteLength - 1;
					const slice = file.bytes.subarray(start, end + 1);
					return {
						status: 206,
						headers: {
							"content-type": file.mime,
							"content-range": `bytes ${start}-${end}/${file.bytes.byteLength}`,
							"content-length": String(slice.byteLength),
							"accept-ranges": "bytes",
							...lastModified,
						},
						body: slice,
					};
				}
				return {
					status: 200,
					headers: { "content-type": file.mime, "content-length": String(file.bytes.byteLength) },
					body: file.bytes,
				};
			},
		});
		const peerB = createE2eeRelayService({
			stateDir: dirB,
			localRendererRoot: localRenderer,
			deviceName: "PeerB",
			platform: "darwin",
			readAccountToken: async () => null,
			onStatusChanged: () => undefined,
			dispatchRemoteCall: async () => ({}),
		});
		cleanups.push(() => peerA.stop());
		cleanups.push(() => peerB.stop());

		await peerA.connect({ relayUrl: hubUrl, accountToken: "tok" });
		await peerB.connect({ relayUrl: hubUrl, accountToken: "tok" });
		let peerAId = "";
		for (let i = 0; i < 40; i += 1) {
			const st = await peerB.status();
			const found = st.peers.find((p) => p.deviceName === "PeerA");
			if (found) {
				peerAId = found.deviceId;
				break;
			}
			await new Promise((r) => setTimeout(r, 50));
		}
		expect(peerAId).not.toBe("");

		const small = await peerB.preparePeerQuickLook(peerAId, "/remote/note.md");
		expect(small.kind).toBe("native");
		if (small.kind === "native") {
			expect(await readFile(small.localPath, "utf8")).toBe("# Remote Note\nSmall file");
		}
		const noteTransfers = (): number => transfers.filter((t) => t.path === "/remote/note.md").length;
		expect(noteTransfers()).toBe(1);

		const smallHit = await peerB.preparePeerQuickLook(peerAId, "/remote/note.md");
		expect(smallHit.kind).toBe("native");
		expect(noteTransfers()).toBe(1);

		// The remote file is edited in place (same size, new mtime): the next preview shows the edit, as the local Finder does.
		files["/remote/note.md"] = { mime: "text/markdown; charset=utf-8", bytes: Buffer.from("# Remote Note\nSmall EDIT") };
		modified["/remote/note.md"] = new Date(1_700_000_060_000).toUTCString();
		const edited = await peerB.preparePeerQuickLook(peerAId, "/remote/note.md");
		expect(edited.kind).toBe("native");
		if (edited.kind === "native") {
			expect(await readFile(edited.localPath, "utf8")).toBe("# Remote Note\nSmall EDIT");
		}
		expect(noteTransfers()).toBe(2);

		// A file larger than one frame arrives whole, in bounded chunks.
		const scan = await peerB.preparePeerQuickLook(peerAId, "/remote/scan.tiff", { forceDownload: true });
		expect(scan.kind).toBe("native");
		if (scan.kind === "native") {
			expect((await readFile(scan.localPath)).equals(files["/remote/scan.tiff"]?.bytes ?? Buffer.alloc(0))).toBe(true);
		}
		const scanSpans = transfers
			.filter((t) => t.path === "/remote/scan.tiff")
			.map((t) => /^bytes=(\d+)-(\d+)$/.exec(t.range ?? ""))
			.map((m) => (m === null ? Number.POSITIVE_INFINITY : Number(m[2]) - Number(m[1]) + 1));
		expect(scanSpans.length).toBeGreaterThanOrEqual(3);
		expect(Math.max(...scanSpans)).toBeLessThanOrEqual(REMOTE_RANGE_CHUNK_BYTES);

		const largeVideo = await peerB.preparePeerQuickLook(peerAId, "/remote/movie.mp4");
		expect(largeVideo.kind).toBe("stream");
		if (largeVideo.kind === "stream") {
			expect(largeVideo.mediaKind).toBe("video");
			expect(largeVideo.sizeBytes).toBe(100);
			const res = await fetch(largeVideo.streamUrl, { headers: { Range: "bytes=0-15" } });
			expect(res.status).toBe(206);
			expect(res.headers.get("content-range")).toBe("bytes 0-15/100");
			expect((await res.arrayBuffer()).byteLength).toBe(16);
			const open = await fetch(largeVideo.streamUrl, { headers: { Range: "bytes=0-" } });
			expect(open.status).toBe(206);
			await open.arrayBuffer();
			expect(transfers.filter((t) => t.path === "/remote/movie.mp4").at(-1)?.range).toBe(`bytes=0-${REMOTE_RANGE_CHUNK_BYTES - 1}`);

			// A reply larger than one relay frame arrives whole, and both machines stay connected.
			const asset = await fetch(new URL("/assets/rhwp_bg.wasm", largeVideo.streamUrl));
			expect(asset.status).toBe(200);
			expect(Buffer.from(await asset.arrayBuffer()).equals(bigAsset)).toBe(true);
			const after = await peerB.status();
			expect(after.state).toBe("online");
			expect(after.peers.some((p) => p.deviceId === peerAId && p.secure)).toBe(true);

			// A content-hashed asset this machine's build already has is served from disk, never sent across;
			// one it lacks (another version) and an unhashed path still come from the peer.
			const local = await fetch(new URL("/assets/rhwp_bg-Ab12Cd34.wasm", largeVideo.streamUrl));
			expect(local.status).toBe(200);
			expect(local.headers.get("content-type")).toBe("application/wasm");
			expect(local.headers.get("x-dazzi-asset-source")).toBe("local");
			expect(Buffer.from(await local.arrayBuffer()).equals(localWasm)).toBe(true);
			expect(proxied).not.toContain("/assets/rhwp_bg-Ab12Cd34.wasm");
			const onlyPeer = await fetch(new URL("/assets/only-on-peer-Zz99Yy88.js", largeVideo.streamUrl));
			expect(onlyPeer.headers.get("x-dazzi-asset-source")).toBeNull();
			expect(await onlyPeer.text()).toBe("peer");
			expect(proxied).toContain("/assets/only-on-peer-Zz99Yy88.js");
			expect(proxied).toContain("/assets/rhwp_bg.wasm");
		}

		const hugePdf = await peerB.preparePeerQuickLook(peerAId, "/remote/huge.pdf");
		expect(hugePdf).toEqual({ kind: "too-large", sizeBytes: 180, maxAllowedBytes: 128 });

		const forcedPdf = await peerB.preparePeerQuickLook(peerAId, "/remote/huge.pdf", { forceDownload: true });
		expect(forcedPdf.kind).toBe("native");
		if (forcedPdf.kind === "native") {
			expect((await readFile(forcedPdf.localPath)).byteLength).toBe(180);
		}
	});
});
