/**
 * The player's keyboard map, after IINA and mpv: Space/K play, arrows seek and
 * change volume, J/L skip ten seconds, digits jump through the video, `[`/`]`
 * change speed, `<`/`>` move through the playlist, Z/X shift subtitles, and A
 * sets the A-B loop. Chords with ⌘/Ctrl stay with the app (close, quit, ...)
 * except the few listed here.
 */

export interface PlayerKey {
	readonly key: string;
	readonly shift: boolean;
	readonly meta: boolean;
	readonly ctrl: boolean;
	readonly alt: boolean;
}

export type PlayerKeyAction =
	| { readonly kind: "togglePlay" }
	| { readonly kind: "seekBy"; readonly seconds: number }
	| { readonly kind: "seekToFraction"; readonly fraction: number }
	| { readonly kind: "volumeBy"; readonly delta: number }
	| { readonly kind: "toggleMute" }
	| { readonly kind: "frameStep"; readonly direction: 1 | -1 }
	| { readonly kind: "next" }
	| { readonly kind: "previous" }
	| { readonly kind: "speedStep"; readonly direction: 1 | -1 }
	| { readonly kind: "speedReset" }
	| { readonly kind: "toggleSubtitles" }
	| { readonly kind: "cycleSubtitle" }
	| { readonly kind: "subtitleDelayBy"; readonly seconds: number }
	| { readonly kind: "abLoop" }
	| { readonly kind: "toggleShuffle" }
	| { readonly kind: "cycleRepeat" }
	| { readonly kind: "togglePlaylist" }
	| { readonly kind: "toggleFullscreen" }
	| { readonly kind: "screenshot" };

const ARROW_SECONDS = 5;
const SHIFT_ARROW_SECONDS = 30;
const SKIP_SECONDS = 10;
const VOLUME_STEP = 0.05;
const SUBTITLE_DELAY_STEP = 0.1;

const PLAIN: Readonly<Record<string, PlayerKeyAction>> = {
	" ": { kind: "togglePlay" },
	k: { kind: "togglePlay" },
	j: { kind: "seekBy", seconds: -SKIP_SECONDS },
	l: { kind: "seekBy", seconds: SKIP_SECONDS },
	ArrowUp: { kind: "volumeBy", delta: VOLUME_STEP },
	ArrowDown: { kind: "volumeBy", delta: -VOLUME_STEP },
	m: { kind: "toggleMute" },
	",": { kind: "frameStep", direction: -1 },
	".": { kind: "frameStep", direction: 1 },
	">": { kind: "next" },
	"<": { kind: "previous" },
	"]": { kind: "speedStep", direction: 1 },
	"[": { kind: "speedStep", direction: -1 },
	Backspace: { kind: "speedReset" },
	v: { kind: "toggleSubtitles" },
	c: { kind: "cycleSubtitle" },
	z: { kind: "subtitleDelayBy", seconds: -SUBTITLE_DELAY_STEP },
	x: { kind: "subtitleDelayBy", seconds: SUBTITLE_DELAY_STEP },
	a: { kind: "abLoop" },
	s: { kind: "toggleShuffle" },
	r: { kind: "cycleRepeat" },
	b: { kind: "togglePlaylist" },
	f: { kind: "toggleFullscreen" },
};

export function playerKeyAction(input: PlayerKey): PlayerKeyAction | null {
	if (input.alt) return null;
	if (input.meta || input.ctrl) {
		if (input.key === "ArrowRight") return { kind: "next" };
		if (input.key === "ArrowLeft") return { kind: "previous" };
		if (input.shift && input.key.toLowerCase() === "s") return { kind: "screenshot" };
		return null;
	}
	if (input.key === "ArrowLeft" || input.key === "ArrowRight") {
		const seconds = input.shift ? SHIFT_ARROW_SECONDS : ARROW_SECONDS;
		return { kind: "seekBy", seconds: input.key === "ArrowLeft" ? -seconds : seconds };
	}
	if (/^[0-9]$/.test(input.key)) return { kind: "seekToFraction", fraction: Number(input.key) / 10 };
	return PLAIN[input.key] ?? null;
}
