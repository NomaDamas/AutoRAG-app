import { describe, expect, it } from "vitest";
import { isPlayableVideoName, parseSubtitleStreams, sidecarSubtitles, subtitleFormatOf } from "../src/player/shared/subtitles";

describe("subtitleFormatOf", () => {
	it("recognises the text subtitle formats the player parses", () => {
		expect(subtitleFormatOf("movie.srt")).toBe("srt");
		expect(subtitleFormatOf("Movie.KO.VTT")).toBe("vtt");
		expect(subtitleFormatOf("anime.ass")).toBe("ass");
		expect(subtitleFormatOf("old.ssa")).toBe("ssa");
		expect(subtitleFormatOf("movie.sub")).toBeNull();
		expect(subtitleFormatOf("srt")).toBeNull();
	});
});

describe("isPlayableVideoName", () => {
	it("accepts the video files the preview plays and rejects audio and documents", () => {
		expect(isPlayableVideoName("a.mp4")).toBe(true);
		expect(isPlayableVideoName("b.MKV")).toBe(true);
		expect(isPlayableVideoName("c.avi")).toBe(true);
		expect(isPlayableVideoName("song.mp3")).toBe(false);
		expect(isPlayableVideoName("notes.txt")).toBe(false);
		expect(isPlayableVideoName("folder")).toBe(false);
	});
});

describe("sidecarSubtitles", () => {
	const siblings = ["Movie.mkv", "Movie.srt", "Movie.ko.srt", "Movie.en.forced.vtt", "movie.ass", "Movie 2.srt", "Movie.mkv.txt", "Other.srt"];

	it("finds subtitles named after the video, labelled by their language suffix", () => {
		expect(sidecarSubtitles("Movie.mkv", siblings)).toEqual([
			{ name: "Movie.srt", format: "srt", label: null },
			{ name: "movie.ass", format: "ass", label: null },
			{ name: "Movie.en.forced.vtt", format: "vtt", label: "en.forced" },
			{ name: "Movie.ko.srt", format: "srt", label: "ko" },
		]);
	});

	it("finds nothing for a video without matching subtitle files", () => {
		expect(sidecarSubtitles("Clip.mp4", siblings)).toEqual([]);
	});
});

describe("parseSubtitleStreams", () => {
	const listing = `Input #0, matroska,webm, from 'show.mkv':
  Duration: 00:24:00.00, start: 0.000000, bitrate: 3000 kb/s
  Stream #0:0: Video: h264 (High), yuv420p(progressive), 1920x1080, 23.98 fps
  Stream #0:1(jpn): Audio: aac (LC), 48000 Hz, stereo, fltp (default)
  Stream #0:2(eng): Subtitle: subrip (default)
    Metadata:
      title           : English
  Stream #0:3(kor): Subtitle: ass
  Stream #0:4(eng): Subtitle: hdmv_pgs_subtitle, 1920x1080
  Stream #0:5: Subtitle: mov_text (tx3g / 0x67337874)
At least one output file must be specified
`;

	it("lists text subtitle streams with their language, title, and subtitle-relative index", () => {
		expect(parseSubtitleStreams(listing)).toEqual([
			{ index: 0, language: "eng", title: "English", codec: "subrip" },
			{ index: 1, language: "kor", title: null, codec: "ass" },
			{ index: 3, language: null, title: null, codec: "mov_text" },
		]);
	});

	it("returns nothing for a file without subtitle streams", () => {
		expect(parseSubtitleStreams("Input #0\n  Stream #0:0: Video: h264\n")).toEqual([]);
	});
});
