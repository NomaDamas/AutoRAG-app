import { describe, expect, it } from "vitest";
import { playerKeyAction, type PlayerKey } from "../src/player/shared/keys";
import { abLoopTarget, clampSpeed, formatSpeed, nextAbLoop, pictureRect, resumePosition, SPEED_STEPS, stepSpeed, NO_AB_LOOP } from "../src/player/shared/playback";

function key(value: string, modifiers: Partial<Omit<PlayerKey, "key">> = {}): PlayerKey {
	return { key: value, shift: false, meta: false, ctrl: false, alt: false, ...modifiers };
}

describe("speed", () => {
	it("steps through the preset speeds and stops at both ends", () => {
		expect(stepSpeed(1, 1)).toBe(1.25);
		expect(stepSpeed(1, -1)).toBe(0.75);
		expect(stepSpeed(SPEED_STEPS[0] ?? 0.25, -1)).toBe(0.25);
		expect(stepSpeed(4, 1)).toBe(4);
	});

	it("steps from a speed between presets to the neighbouring preset", () => {
		expect(stepSpeed(1.1, 1)).toBe(1.25);
		expect(stepSpeed(1.1, -1)).toBe(1);
	});

	it("clamps a typed speed into the supported range and formats it", () => {
		expect(clampSpeed(10)).toBe(4);
		expect(clampSpeed(0)).toBe(0.25);
		expect(clampSpeed(Number.NaN)).toBe(1);
		expect(formatSpeed(1.25)).toBe("1.25×");
		expect(formatSpeed(2)).toBe("2×");
	});
});

describe("A-B loop", () => {
	it("sets A, then B, then clears on the third press", () => {
		const a = nextAbLoop(NO_AB_LOOP, 10);
		expect(a).toEqual({ a: 10, b: null });
		const ab = nextAbLoop(a, 20);
		expect(ab).toEqual({ a: 10, b: 20 });
		expect(nextAbLoop(ab, 30)).toEqual(NO_AB_LOOP);
	});

	it("orders the two points when B is set before A in time", () => {
		expect(nextAbLoop({ a: 20, b: null }, 5)).toEqual({ a: 5, b: 20 });
	});

	it("jumps back to A once playback reaches B, and never before", () => {
		expect(abLoopTarget({ a: 10, b: 20 }, 19.9)).toBeNull();
		expect(abLoopTarget({ a: 10, b: 20 }, 20)).toBe(10);
		expect(abLoopTarget({ a: 10, b: null }, 50)).toBeNull();
	});
});

describe("resumePosition", () => {
	it("resumes from where the video was left mid-way", () => {
		expect(resumePosition(300, 1200)).toBe(300);
	});

	it("starts over for a barely-started or nearly-finished video", () => {
		expect(resumePosition(3, 1200)).toBeNull();
		expect(resumePosition(1195, 1200)).toBeNull();
		expect(resumePosition(1150, 1200)).toBeNull();
		expect(resumePosition(100, 0)).toBeNull();
	});
});

describe("pictureRect", () => {
	it("finds the picture inside a letterboxed element", () => {
		expect(pictureRect({ x: 0, y: 0, width: 1000, height: 1000 }, 1920, 1080)).toEqual({ x: 0, y: 218.75, width: 1000, height: 562.5 });
		expect(pictureRect({ x: 10, y: 20, width: 800, height: 300 }, 400, 300)).toEqual({ x: 210, y: 20, width: 400, height: 300 });
	});

	it("has no picture before the video reports its size", () => {
		expect(pictureRect({ x: 0, y: 0, width: 800, height: 600 }, 0, 0)).toBeNull();
	});
});

describe("playerKeyAction", () => {
	it("maps the IINA/mpv transport keys", () => {
		expect(playerKeyAction(key(" "))).toEqual({ kind: "togglePlay" });
		expect(playerKeyAction(key("k"))).toEqual({ kind: "togglePlay" });
		expect(playerKeyAction(key("ArrowRight"))).toEqual({ kind: "seekBy", seconds: 5 });
		expect(playerKeyAction(key("ArrowLeft", { shift: true }))).toEqual({ kind: "seekBy", seconds: -30 });
		expect(playerKeyAction(key("l"))).toEqual({ kind: "seekBy", seconds: 10 });
		expect(playerKeyAction(key("j"))).toEqual({ kind: "seekBy", seconds: -10 });
		expect(playerKeyAction(key("3"))).toEqual({ kind: "seekToFraction", fraction: 0.3 });
		expect(playerKeyAction(key("ArrowUp"))).toEqual({ kind: "volumeBy", delta: 0.05 });
		expect(playerKeyAction(key("m"))).toEqual({ kind: "toggleMute" });
		expect(playerKeyAction(key(","))).toEqual({ kind: "frameStep", direction: -1 });
		expect(playerKeyAction(key("."))).toEqual({ kind: "frameStep", direction: 1 });
	});

	it("maps playlist, speed, subtitle, and loop keys", () => {
		expect(playerKeyAction(key(">", { shift: true }))).toEqual({ kind: "next" });
		expect(playerKeyAction(key("ArrowRight", { meta: true }))).toEqual({ kind: "next" });
		expect(playerKeyAction(key("<", { shift: true }))).toEqual({ kind: "previous" });
		expect(playerKeyAction(key("]"))).toEqual({ kind: "speedStep", direction: 1 });
		expect(playerKeyAction(key("["))).toEqual({ kind: "speedStep", direction: -1 });
		expect(playerKeyAction(key("Backspace"))).toEqual({ kind: "speedReset" });
		expect(playerKeyAction(key("v"))).toEqual({ kind: "toggleSubtitles" });
		expect(playerKeyAction(key("c"))).toEqual({ kind: "cycleSubtitle" });
		expect(playerKeyAction(key("z"))).toEqual({ kind: "subtitleDelayBy", seconds: -0.1 });
		expect(playerKeyAction(key("x"))).toEqual({ kind: "subtitleDelayBy", seconds: 0.1 });
		expect(playerKeyAction(key("a"))).toEqual({ kind: "abLoop" });
		expect(playerKeyAction(key("s"))).toEqual({ kind: "toggleShuffle" });
		expect(playerKeyAction(key("r"))).toEqual({ kind: "cycleRepeat" });
		expect(playerKeyAction(key("b"))).toEqual({ kind: "togglePlaylist" });
		expect(playerKeyAction(key("f"))).toEqual({ kind: "toggleFullscreen" });
		expect(playerKeyAction(key("s", { meta: true, shift: true }))).toEqual({ kind: "screenshot" });
	});

	it("leaves app shortcuts and unknown keys to the system", () => {
		expect(playerKeyAction(key("w", { meta: true }))).toBeNull();
		expect(playerKeyAction(key("q", { ctrl: true }))).toBeNull();
		expect(playerKeyAction(key("F5"))).toBeNull();
	});
});
