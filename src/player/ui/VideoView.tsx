import { Camera, Captions, Gauge, ListVideo, Maximize, Minimize, Pause, PictureInPicture2, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { previewStreamUrl } from "../../preview/shared/contract";
import { formatClock } from "../../preview/shared/format";
import { useMedia } from "../../preview/ui/player";
import { useVideoAudioSidecar, useVideoCopy } from "../../preview/ui/video-source";
import type { PlayerVideo, PlayerWindowBridge, SubtitleSource } from "../shared/contract";
import { playerKeyAction, type PlayerKeyAction } from "../shared/keys";
import { abLoopTarget, clampSpeed, formatSpeed, nextAbLoop, NO_AB_LOOP, pictureRect, resumePosition, stepSpeed, type AbLoop } from "../shared/playback";
import type { Playlist } from "../shared/playlist";
import { HUD_BUTTON, keepFocus, SpeedMenu, SubtitleMenu, subtitleLabel } from "./menus";
import { useSubtitles } from "./subtitles";

const HUD_IDLE_MS = 2500;
/** Seconds one `,`/`.` press moves while paused: one frame at 30 fps, the common case. */
const FRAME_SECONDS = 1 / 30;
const POSITION_SAVE_MS = 5000;
const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;
const VOLUME_KEY = "dazzi.player.volume";

function positionKey(video: PlayerVideo): string {
	return `dazzi.player.position:${video.path}:${video.size}:${video.modifiedAt}`;
}

function savedVolume(): { readonly volume: number; readonly muted: boolean } {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(VOLUME_KEY) ?? "null");
		if (typeof parsed === "object" && parsed !== null) {
			const { volume, muted } = parsed as Record<string, unknown>;
			if (typeof volume === "number" && volume >= 0 && volume <= 1 && typeof muted === "boolean") return { volume, muted };
		}
	} catch {
		// A damaged entry falls back to full volume.
	}
	return { volume: 1, muted: false };
}

export interface VideoViewProps {
	readonly bridge: PlayerWindowBridge;
	readonly video: PlayerVideo;
	readonly list: Playlist;
	readonly rate: number;
	readonly subtitleScale: number;
	readonly sidebar: boolean;
	readonly extraSubtitles: readonly SubtitleSource[];
	readonly onRate: (rate: number) => void;
	readonly onSubtitleScale: (scale: number) => void;
	readonly onEnded: () => void;
	readonly onStep: (direction: 1 | -1) => void;
	readonly onToggleShuffle: () => boolean;
	readonly onCycleRepeat: () => string;
	readonly onToggleSidebar: () => void;
	readonly onPickSubtitle: () => void;
	readonly flash: (message: string) => void;
}

/**
 * One video of the playlist: the picture with media-captions subtitles over
 * it, and IINA's floating control bar (transport, volume, scrubber with the
 * A-B loop marked, speed, subtitles, shuffle, repeat, screenshot,
 * picture-in-picture, playlist, fullscreen), which fades while the video plays
 * and the pointer rests. The window remounts it for every video.
 */
export function VideoView(props: VideoViewProps): ReactElement {
	const { t } = useTranslation();
	const { bridge, video, list, rate } = props;
	const [element, setElement] = useState<HTMLVideoElement | null>(null);
	const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
	const [forcedFrom, setForcedFrom] = useState<number | null>(null);
	const [failed, setFailed] = useState(false);
	const [abLoop, setAbLoop] = useState<AbLoop>(NO_AB_LOOP);
	const [menu, setMenu] = useState<"speed" | "subtitles" | null>(null);
	const [idle, setIdle] = useState(false);
	const [capturing, setCapturing] = useState(false);
	const [fullscreen, setFullscreen] = useState(document.fullscreenElement !== null);
	const media = useMedia(element);
	const copy = useVideoCopy(bridge, video, forcedFrom !== null);
	const original = previewStreamUrl(video.path, video);
	useVideoAudioSidecar(bridge, element, video.path, copy.src === original);
	const subtitles = useSubtitles(bridge, video, element, overlay, props.extraSubtitles);

	useEffect(() => {
		if (element === null) return;
		element.playbackRate = rate;
		element.defaultPlaybackRate = rate;
	}, [element, rate, copy.src]);

	useEffect(() => {
		if (element !== null) element.loop = list.repeat === "one";
	}, [element, list.repeat]);

	useEffect(() => {
		if (element === null) return;
		const stored = savedVolume();
		element.volume = stored.volume;
		element.muted = stored.muted;
		const save = (): void => localStorage.setItem(VOLUME_KEY, JSON.stringify({ volume: element.volume, muted: element.muted }));
		element.addEventListener("volumechange", save);
		return () => element.removeEventListener("volumechange", save);
	}, [element]);

	useEffect(() => {
		if (element === null) return;
		let lastSave = 0;
		const save = (force: boolean): void => {
			const now = Date.now();
			if (!force && now - lastSave < POSITION_SAVE_MS) return;
			lastSave = now;
			if (element.currentTime > 0) localStorage.setItem(positionKey(video), String(element.currentTime));
		};
		const onMetadata = (): void => {
			if (forcedFrom !== null) {
				element.currentTime = forcedFrom;
				return;
			}
			const resume = resumePosition(Number(localStorage.getItem(positionKey(video)) ?? 0), element.duration);
			if (resume === null) return;
			element.currentTime = resume;
			props.flash(t("player.resumed", { time: formatClock(resume) }));
		};
		const onTime = (): void => save(false);
		const onPause = (): void => save(true);
		const onEnded = (): void => localStorage.removeItem(positionKey(video));
		element.addEventListener("loadedmetadata", onMetadata);
		element.addEventListener("timeupdate", onTime);
		element.addEventListener("pause", onPause);
		element.addEventListener("ended", onEnded);
		return () => {
			save(true);
			element.removeEventListener("loadedmetadata", onMetadata);
			element.removeEventListener("timeupdate", onTime);
			element.removeEventListener("pause", onPause);
			element.removeEventListener("ended", onEnded);
		};
	}, [element, video, forcedFrom, props.flash, t]);

	useEffect(() => {
		const target = abLoopTarget(abLoop, media.time);
		if (target !== null && element !== null) element.currentTime = target;
	}, [abLoop, media.time, element]);

	useEffect(() => {
		const onChange = (): void => setFullscreen(document.fullscreenElement !== null);
		document.addEventListener("fullscreenchange", onChange);
		return () => document.removeEventListener("fullscreenchange", onChange);
	}, []);

	const timer = useRef<number | undefined>(undefined);
	const wake = useCallback(() => {
		setIdle(false);
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setIdle(true), HUD_IDLE_MS);
	}, []);
	useEffect(() => {
		wake();
		return () => window.clearTimeout(timer.current);
	}, [wake]);

	const toggleFullscreen = (): void => {
		if (document.fullscreenElement !== null) void document.exitFullscreen().catch(() => undefined);
		else void document.documentElement.requestFullscreen().catch(() => undefined);
	};

	const screenshot = async (): Promise<void> => {
		if (element === null) return;
		const box = element.getBoundingClientRect();
		const rect = pictureRect({ x: box.left, y: box.top, width: box.width, height: box.height }, element.videoWidth, element.videoHeight);
		if (rect === null) return;
		setCapturing(true);
		try {
			// Two frames: the control bar's hide has to reach the screen before the window is captured.
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			await bridge.screenshot(rect, video.path, element.currentTime);
			props.flash(t("player.screenshotSaved"));
		} catch {
			props.flash(t("player.screenshotFailed"));
		} finally {
			setCapturing(false);
		}
	};

	const setRate = (next: number): void => {
		const clamped = clampSpeed(next);
		props.onRate(clamped);
		props.flash(t("player.speedValue", { value: formatSpeed(clamped) }));
	};

	const markAbLoop = (): void => {
		// The element's own clock: `media.time` lags a seek until `seeked` fires, and A right after a jump must mark the new place.
		const next = nextAbLoop(abLoop, element?.currentTime ?? media.time);
		setAbLoop(next);
		if (next.a === null) props.flash(t("player.abLoopCleared"));
		else if (next.b === null) props.flash(t("player.abLoopA", { time: formatClock(next.a) }));
		else props.flash(t("player.abLoopSet", { a: formatClock(next.a), b: formatClock(next.b) }));
	};

	const run = (action: PlayerKeyAction): void => {
		wake();
		switch (action.kind) {
			case "togglePlay":
				media.toggle();
				return;
			case "seekBy":
				media.skip(action.seconds);
				return;
			case "seekToFraction":
				media.seek(media.duration * action.fraction);
				return;
			case "volumeBy": {
				const volume = Math.min(1, Math.max(0, (media.muted ? 0 : media.volume) + action.delta));
				media.setVolume(volume);
				props.flash(t("player.volumeValue", { percent: Math.round(volume * 100) }));
				return;
			}
			case "toggleMute":
				media.toggleMute();
				return;
			case "frameStep":
				if (element === null) return;
				element.pause();
				media.seek(element.currentTime + action.direction * FRAME_SECONDS);
				return;
			case "next":
				props.onStep(1);
				return;
			case "previous":
				props.onStep(-1);
				return;
			case "speedStep":
				setRate(stepSpeed(rate, action.direction));
				return;
			case "speedReset":
				setRate(1);
				return;
			case "toggleSubtitles":
				props.flash(subtitles.toggleVisible() ? t("player.subtitlesShown") : t("player.subtitlesHidden"));
				return;
			case "cycleSubtitle": {
				const next = subtitles.cycle();
				props.flash(next === null ? t("player.subtitlesOff") : subtitleLabel(next, t));
				return;
			}
			case "subtitleDelayBy":
				props.flash(t("player.subtitleDelayValue", { value: subtitles.shiftDelay(action.seconds).toFixed(1) }));
				return;
			case "abLoop":
				markAbLoop();
				return;
			case "toggleShuffle":
				props.flash(props.onToggleShuffle() ? t("player.shuffleOn") : t("player.shuffleOff"));
				return;
			case "cycleRepeat":
				props.flash(props.onCycleRepeat());
				return;
			case "togglePlaylist":
				props.onToggleSidebar();
				return;
			case "toggleFullscreen":
				toggleFullscreen();
				return;
			case "screenshot":
				void screenshot();
				return;
		}
	};
	const runRef = useRef(run);
	runRef.current = run;
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			const target = event.target;
			if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type !== "range")) return;
			const action = playerKeyAction({ key: event.key, shift: event.shiftKey, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey });
			if (action === null) return;
			event.preventDefault();
			runRef.current(action);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	const hidden = capturing || (idle && media.playing && menu === null);
	const volume = media.muted ? 0 : media.volume;
	const duration = media.duration;
	const fill = duration > 0 ? `${(Math.min(media.time, duration) / duration) * 100}%` : "0%";
	const marker = (time: number | null): CSSProperties | null => (time === null || duration <= 0 ? null : { left: `${(time / duration) * 100}%` });
	const markA = marker(abLoop.a);
	const markB = marker(abLoop.b);
	const repeatLabel = list.repeat === "off" ? t("player.repeatOff") : list.repeat === "all" ? t("player.repeatAll") : t("player.repeatOne");
	const at = list.current === null ? -1 : list.order.indexOf(list.current);
	const wraps = list.repeat === "all" && list.order.length > 1;

	return (
		<div className={`player-stage relative flex-1 min-w-0 min-h-0 overflow-hidden bg-ql-media ${hidden ? "cursor-none" : ""}`} data-idle={hidden} onPointerMove={wake} onPointerLeave={() => setIdle(true)}>
			{copy.src === null ? null : (
				<video
					ref={setElement}
					className="player-video absolute inset-0 w-full h-full object-contain"
					src={copy.src}
					autoPlay
					playsInline
					preload="auto"
					onEnded={props.onEnded}
					onError={(event) => {
						const code = event.currentTarget.error?.code;
						if (forcedFrom === null && (code === MEDIA_ERR_DECODE || code === MEDIA_ERR_SRC_NOT_SUPPORTED)) {
							setForcedFrom(event.currentTarget.currentTime);
							return;
						}
						setFailed(true);
					}}
				/>
			)}
			<div
				ref={setOverlay}
				className="player-captions absolute inset-0 pointer-events-none"
				data-hidden={!subtitles.visible}
				data-hud={!hidden}
				style={{ "--player-sub-scale": props.subtitleScale } as CSSProperties}
			/>
			<button
				type="button"
				className="absolute inset-0 p-0 border-0 bg-transparent cursor-[inherit]"
				aria-label={t("player.playPause")}
				onMouseDown={keepFocus}
				onClick={media.toggle}
				onDoubleClick={toggleFullscreen}
			/>
			{copy.src === null && copy.noticeShown ? (
				<p className="absolute inset-0 m-0 grid place-items-center text-ql-hud-ink text-[13px] tabular-nums pointer-events-none">{t("player.preparing", { percent: Math.floor(copy.fraction * 100) })}</p>
			) : null}
			{failed || copy.failed ? <p className="player-failed absolute inset-0 m-0 grid place-items-center text-ql-hud-ink-dim text-[14px] pointer-events-none">{t("player.failed")}</p> : null}
			{subtitles.failed ? <p className="absolute left-16 top-16 m-0 text-ql-hud-ink-dim text-[12px]">{t("player.subtitleLoadFailed")}</p> : null}
			<div
				className="player-hud absolute z-10 left-1/2 bottom-16 flex flex-col gap-6 w-[min(860px,calc(100%-32px))] px-14 pt-10 pb-8 rounded-[16px] bg-ql-hud text-ql-hud-ink shadow-ql-hud [backdrop-filter:var(--backdrop-ql-hud)] -translate-x-1/2 transition-opacity duration-300 data-[hidden=true]:opacity-0 data-[hidden=true]:pointer-events-none data-[capturing=true]:transition-none"
				data-hidden={hidden}
				data-capturing={capturing}
			>
				<div className="flex items-center gap-10 text-ql-hud-ink-dim text-[11px] tabular-nums">
					<span className="w-48 text-right">{formatClock(media.time)}</span>
					<div className="relative flex-1 h-4 rounded-2 bg-ql-hud-track">
						{markA === null ? null : (
							<div
								className="absolute -top-2 h-8 rounded-2 bg-ql-player-accent/60"
								style={{ left: markA.left, width: markB === null ? 2 : `calc(${String(markB.left)} - ${String(markA.left)})` }}
							/>
						)}
						<div className="h-full rounded-[inherit] bg-ql-hud-ink" style={{ width: fill }} />
						<div className="absolute -top-4 w-12 h-12 -ml-6 rounded-full bg-ql-hud-ink shadow-ql-knob pointer-events-none" style={{ left: fill }} />
						<input
							className="player-scrubber absolute left-0 -top-6 w-full h-16 m-0 opacity-0 cursor-default"
							type="range"
							min={0}
							max={duration > 0 ? duration : 1}
							step={0.1}
							value={media.time}
							aria-label={t("player.position")}
							onChange={(event) => media.seek(Number(event.target.value))}
						/>
					</div>
					<span className="w-48">-{formatClock(Math.max(0, duration - media.time))}</span>
				</div>
				<div className="flex items-center gap-4">
					<button type="button" className={HUD_BUTTON} aria-label={t("player.previous")} title={t("player.previous")} disabled={at <= 0 && !wraps} onMouseDown={keepFocus} onClick={() => props.onStep(-1)}>
						<SkipBack size={18} fill="currentColor" />
					</button>
					<button type="button" className={`${HUD_BUTTON} w-38 h-38`} aria-label={t("player.playPause")} onMouseDown={keepFocus} onClick={media.toggle}>
						{media.playing ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
					</button>
					<button
						type="button"
						className={HUD_BUTTON}
						aria-label={t("player.next")}
						title={t("player.next")}
						disabled={at < 0 || (at >= list.order.length - 1 && !wraps)}
						onMouseDown={keepFocus}
						onClick={() => props.onStep(1)}
					>
						<SkipForward size={18} fill="currentColor" />
					</button>
					<button type="button" className={`${HUD_BUTTON} ml-6`} aria-label={t("player.muteToggle")} onMouseDown={keepFocus} onClick={media.toggleMute}>
						{volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
					</button>
					<input
						className="w-84 accent-ql-hud-ink"
						type="range"
						min={0}
						max={1}
						step={0.01}
						value={volume}
						aria-label={t("player.volume")}
						onChange={(event) => media.setVolume(Number(event.target.value))}
					/>
					<span className="flex-1 min-w-0 px-8 truncate text-center text-[12px] text-ql-hud-ink-dim" title={video.path}>
						{list.items.find((item) => item.path === video.path)?.name}
					</span>
					<div className="relative">
						<button
							type="button"
							className="flex items-center gap-4 h-26 px-8 border-0 rounded-6 bg-ql-hud-pill text-ql-hud-ink text-[11px] font-semibold tabular-nums cursor-default hover:bg-ql-hud-hover"
							aria-label={t("player.speed")}
							aria-expanded={menu === "speed"}
							onMouseDown={keepFocus}
							onClick={() => setMenu(menu === "speed" ? null : "speed")}
						>
							<Gauge size={14} />
							{formatSpeed(rate)}
						</button>
						{menu === "speed" ? <SpeedMenu rate={rate} onRate={setRate} onClose={() => setMenu(null)} /> : null}
					</div>
					<div className="relative">
						<button
							type="button"
							className={HUD_BUTTON}
							aria-label={t("player.subtitles")}
							title={t("player.subtitles")}
							aria-pressed={subtitles.selected !== null && subtitles.visible}
							aria-expanded={menu === "subtitles"}
							onMouseDown={keepFocus}
							onClick={() => setMenu(menu === "subtitles" ? null : "subtitles")}
						>
							<Captions size={18} />
						</button>
						{menu === "subtitles" ? (
							<SubtitleMenu
								sources={subtitles.sources}
								selected={subtitles.selected}
								delay={subtitles.delay}
								scale={props.subtitleScale}
								onSelect={subtitles.select}
								onLoad={() => {
									setMenu(null);
									props.onPickSubtitle();
								}}
								onDelay={(seconds) => subtitles.shiftDelay(seconds)}
								onResetDelay={subtitles.resetDelay}
								onScale={props.onSubtitleScale}
								onClose={() => setMenu(null)}
							/>
						) : null}
					</div>
					<button
						type="button"
						className={`${HUD_BUTTON} w-auto px-6 text-[11px] font-bold`}
						aria-label={t("player.abLoop")}
						title={t("player.abLoop")}
						aria-pressed={abLoop.a !== null}
						onMouseDown={keepFocus}
						onClick={markAbLoop}
					>
						A-B
					</button>
					<button
						type="button"
						className={HUD_BUTTON}
						aria-label={t("player.shuffle")}
						title={t("player.shuffle")}
						aria-pressed={list.shuffle}
						onMouseDown={keepFocus}
						onClick={() => run({ kind: "toggleShuffle" })}
					>
						<Shuffle size={17} />
					</button>
					<button
						type="button"
						className={HUD_BUTTON}
						aria-label={repeatLabel}
						title={repeatLabel}
						aria-pressed={list.repeat !== "off"}
						onMouseDown={keepFocus}
						onClick={() => run({ kind: "cycleRepeat" })}
					>
						{list.repeat === "one" ? <Repeat1 size={17} /> : <Repeat size={17} />}
					</button>
					<button type="button" className={HUD_BUTTON} aria-label={t("player.screenshot")} title={t("player.screenshot")} onMouseDown={keepFocus} onClick={() => void screenshot()}>
						<Camera size={17} />
					</button>
					<button
						type="button"
						className={HUD_BUTTON}
						aria-label={t("player.pip")}
						title={t("player.pip")}
						onMouseDown={keepFocus}
						onClick={() => {
							if (element !== null) void element.requestPictureInPicture().catch(() => undefined);
						}}
					>
						<PictureInPicture2 size={17} />
					</button>
					<button type="button" className={HUD_BUTTON} aria-label={t("player.togglePlaylist")} title={t("player.togglePlaylist")} aria-pressed={props.sidebar} onMouseDown={keepFocus} onClick={props.onToggleSidebar}>
						<ListVideo size={18} />
					</button>
					<button type="button" className={HUD_BUTTON} aria-label={t("player.fullscreen")} title={t("player.fullscreen")} onMouseDown={keepFocus} onClick={toggleFullscreen}>
						{fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
					</button>
				</div>
			</div>
		</div>
	);
}
