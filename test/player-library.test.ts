import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPlayerLibrary, decodeSubtitleBytes } from "../src/player/node/library";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const EUC_KR_HELLO = Buffer.from([0xbe, 0xc8, 0xb3, 0xe7]);

describe("decodeSubtitleBytes", () => {
	it("reads UTF-8 with or without a byte-order mark", () => {
		expect(decodeSubtitleBytes(Buffer.from("\uFEFF1\n00:00:01,000 --> 00:00:02,000\n안녕"))).toContain("안녕");
		expect(decodeSubtitleBytes(Buffer.from("안녕")).startsWith("\uFEFF")).toBe(false);
	});

	it("reads the UTF-16 and legacy Korean (CP949/EUC-KR) files many Korean subtitles still use", () => {
		expect(decodeSubtitleBytes(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hi", "utf16le")]))).toBe("hi");
		expect(decodeSubtitleBytes(EUC_KR_HELLO)).toBe("안녕");
	});
});

describe("createPlayerLibrary", () => {
	let dir = "";
	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), "player-library-"));
		await writeFile(join(dir, "Movie.mp4"), "video");
		await writeFile(join(dir, "Movie.srt"), "1\n00:00:01,000 --> 00:00:02,000\nHello\n");
		await writeFile(join(dir, "Movie.ko.srt"), EUC_KR_HELLO);
		await writeFile(join(dir, "extra.vtt"), "WEBVTT\n\n00:01.000 --> 00:02.000\nExtra\n");
		await writeFile(join(dir, "notes.txt"), "not a video");
	});
	afterAll(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("admits existing videos and subtitle files and ignores everything else", async () => {
		const library = createPlayerLibrary({ listing: async () => null });
		const admitted = await library.admit([join(dir, "Movie.mp4"), join(dir, "notes.txt"), join(dir, "missing.mp4"), "relative.mp4", join(dir, "extra.vtt")]);
		expect(admitted.videos.map((video) => video.path)).toEqual([join(dir, "Movie.mp4")]);
		expect(admitted.videos[0]?.size).toBe(5);
		expect(admitted.subtitles).toEqual([{ kind: "file", path: join(dir, "extra.vtt"), format: "vtt", label: null }]);
		expect(library.isVideo(join(dir, "Movie.mp4"))).toBe(true);
		expect(library.isVideo(join(dir, "notes.txt"))).toBe(false);
	});

	it("lists sidecar files and the text streams ffmpeg reports for an admitted video", async () => {
		const listing = "Input #0\n  Stream #0:0: Video: h264\n  Stream #0:1(kor): Subtitle: subrip\n";
		const library = createPlayerLibrary({ listing: async () => listing });
		await library.admit([join(dir, "Movie.mp4")]);
		expect(await library.subtitles(join(dir, "Movie.mp4"))).toEqual([
			{ kind: "file", path: join(dir, "Movie.srt"), format: "srt", label: null },
			{ kind: "file", path: join(dir, "Movie.ko.srt"), format: "srt", label: "ko" },
			{ kind: "stream", index: 0, language: "kor", title: null, codec: "subrip" },
		]);
	});

	it("reads sidecar subtitle text, decoding legacy Korean files", async () => {
		const library = createPlayerLibrary({ listing: async () => null });
		const video = join(dir, "Movie.mp4");
		await library.admit([video]);
		await library.subtitles(video);
		const korean = await library.subtitleText(video, { kind: "file", path: join(dir, "Movie.ko.srt"), format: "srt", label: "ko" });
		expect(korean).toEqual({ format: "srt", text: "안녕" });
	});

	it("refuses subtitles of a video it was not given and files it did not list", async () => {
		const library = createPlayerLibrary({ listing: async () => null });
		await expect(library.subtitles(join(dir, "Movie.mp4"))).rejects.toThrow();
		await library.admit([join(dir, "Movie.mp4")]);
		await expect(library.subtitleText(join(dir, "Movie.mp4"), { kind: "file", path: join(dir, "notes.txt"), format: "srt", label: null })).rejects.toThrow();
		await expect(library.subtitleText(join(dir, "Movie.mp4"), { kind: "file", path: join(dir, "extra.vtt"), format: "vtt", label: null })).rejects.toThrow();
	});

	it("extracts a text stream as WebVTT through the extractor", async () => {
		const calls: [string, number][] = [];
		const library = createPlayerLibrary({
			listing: async () => null,
			extract: async (path, index) => {
				calls.push([path, index]);
				return "WEBVTT\n";
			},
		});
		const video = join(dir, "Movie.mp4");
		await library.admit([video]);
		expect(await library.subtitleText(video, { kind: "stream", index: 2, language: null, title: null, codec: "ass" })).toEqual({ format: "vtt", text: "WEBVTT\n" });
		expect(calls).toEqual([[video, 2]]);
	});

	it.skipIf(!hasFfmpeg)("finds and extracts a real embedded subtitle stream with ffmpeg", async () => {
		const srt = join(dir, "embedded.srt");
		const mkv = join(dir, "Embedded.mkv");
		await writeFile(srt, "1\n00:00:00,500 --> 00:00:01,500\nEmbedded line\n");
		const made = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=s=160x90:d=2", "-i", srt, "-map", "0:v", "-map", "1:s", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:s", "srt", "-metadata:s:s:0", "language=eng", mkv]);
		expect(made.status).toBe(0);
		const library = createPlayerLibrary();
		await library.admit([mkv]);
		const sources = await library.subtitles(mkv);
		const stream = sources.find((source) => source.kind === "stream");
		expect(stream).toEqual({ kind: "stream", index: 0, language: "eng", title: null, codec: "subrip" });
		if (stream === undefined) return;
		const text = await library.subtitleText(mkv, stream);
		expect(text.format).toBe("vtt");
		expect(text.text).toContain("Embedded line");
	});
});
