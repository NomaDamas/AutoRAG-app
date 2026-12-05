/** Playback rules shared by the player page and its tests: speed steps, the A-B loop, and where to resume. */
import type { ScreenRect } from "./contract";

/** IINA's speed presets; `[` and `]` walk them. */
export const SPEED_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4] as const;
const MIN_SPEED = SPEED_STEPS[0];
const MAX_SPEED = SPEED_STEPS[SPEED_STEPS.length - 1] ?? 4;
const EPSILON = 1e-6;

export function clampSpeed(rate: number): number {
	if (!Number.isFinite(rate)) return 1;
	return Math.min(MAX_SPEED, Math.max(MIN_SPEED, rate));
}

/** The neighbouring preset above (`1`) or below (`-1`) `rate`, staying at the last one at either end. */
export function stepSpeed(rate: number, direction: 1 | -1): number {
	if (direction === 1) return SPEED_STEPS.find((preset) => preset > rate + EPSILON) ?? MAX_SPEED;
	return SPEED_STEPS.findLast((preset) => preset < rate - EPSILON) ?? MIN_SPEED;
}

export function formatSpeed(rate: number): string {
	return `${Number(rate.toFixed(2))}×`;
}

/** mpv's `l`: the first press marks A, the second B, the third clears the loop. */
export type AbLoop = { readonly a: null; readonly b: null } | { readonly a: number; readonly b: null } | { readonly a: number; readonly b: number };

export const NO_AB_LOOP: AbLoop = { a: null, b: null };

export function nextAbLoop(loop: AbLoop, time: number): AbLoop {
	if (loop.a === null) return { a: time, b: null };
	if (loop.b === null) return time >= loop.a ? { a: loop.a, b: time } : { a: time, b: loop.a };
	return NO_AB_LOOP;
}

/** Where to jump when playback has reached B, or null while it has not (or no loop is set). */
export function abLoopTarget(loop: AbLoop, time: number): number | null {
	return loop.b !== null && time >= loop.b ? loop.a : null;
}

/** Shorter than this into a video, starting over loses nothing. */
const RESUME_MIN_SECONDS = 5;
/** Closer than this to the end (seconds, or fraction of the length), the video counts as watched. */
const RESUME_TAIL_SECONDS = 10;
const RESUME_TAIL_FRACTION = 0.05;

/** The picture inside an `object-fit: contain` video box, without the letterbox; null before the video has a size. */
export function pictureRect(box: ScreenRect, videoWidth: number, videoHeight: number): ScreenRect | null {
	if (!(videoWidth > 0 && videoHeight > 0)) return null;
	// The side that fills the box keeps the box's exact size, so the picture never pokes a rounding error past it.
	const fillsWidth = box.width * videoHeight <= box.height * videoWidth;
	const width = fillsWidth ? box.width : (box.height * videoWidth) / videoHeight;
	const height = fillsWidth ? (box.width * videoHeight) / videoWidth : box.height;
	return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
}

/** The position a reopened video continues from, or null to start it from the beginning. */
export function resumePosition(position: number, duration: number): number | null {
	if (!(duration > 0) || !(position >= RESUME_MIN_SECONDS)) return null;
	if (position >= duration - RESUME_TAIL_SECONDS || position >= duration * (1 - RESUME_TAIL_FRACTION)) return null;
	return position;
}
