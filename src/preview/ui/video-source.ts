import { useEffect, useState } from "react";
import { previewStreamUrl, previewVideoAudioUrl, type PreviewFileVersion, type QuickLookWindowBridge } from "../shared/contract";
import { followVideo } from "./audio-follow";

/**
 * How a page gets a playable stream for a video, shared by the Quick Look panel
 * and the playlist player: a playable MP4 copy for a container Chromium cannot
 * open, and the ffmpeg-decoded sound for a track it cannot decode. Each page
 * passes its own bridge; both answer the same calls.
 */
export type VideoMediaBridge = Pick<QuickLookWindowBridge, "videoAudio" | "videoPlayback" | "cancelVideoPlayback" | "onVideoPlaybackProgress">;

/** A video copy that is not ready this soon gets the progress notice; a cached one arrives sooner and shows none. */
const PREPARING_NOTICE_MS = 400;

/**
 * Sound for a video the page cannot decode (AC-3, DTS, ... : Chromium plays the
 * picture and stays silent). Main says which audio track needs ffmpeg; it is played
 * by a hidden `<audio>` that follows the video (see audio-follow.ts). A file whose
 * audio the page plays itself gets nothing here, and a video that turns out to
 * decode its own sound drops the sidecar.
 */
export function useVideoAudioSidecar(bridge: VideoMediaBridge, element: HTMLVideoElement | null, path: string, enabled: boolean): void {
	useEffect(() => {
		if (element === null || !enabled) return;
		let cancelled = false;
		let drop: (() => void) | null = null;
		bridge.videoAudio(path).then(
			(plan) => {
				if (cancelled || plan.kind !== "sidecar") return;
				const audio = new Audio();
				audio.preload = "auto";
				audio.src = previewVideoAudioUrl(path, plan.track);
				const unfollow = followVideo(element, audio, {
					hasNativeAudio: () => Number(Reflect.get(element, "webkitAudioDecodedByteCount") ?? 0) > 0,
					onNativeAudio: () => drop?.(),
				});
				drop = () => {
					unfollow();
					// Detaching the source ends the request, which stops ffmpeg.
					audio.removeAttribute("src");
					audio.load();
					drop = null;
				};
			},
			(caught: unknown) => {
				if (!cancelled && !(caught instanceof Error)) throw caught;
			},
		);
		return () => {
			cancelled = true;
			drop?.();
		};
	}, [bridge, element, path, enabled]);
}

export interface VideoCopy {
	/** The stream to play, or null while the copy is being made. */
	readonly src: string | null;
	readonly failed: boolean;
	/** How much of the copy is done, 0 to 1. */
	readonly fraction: number;
	/** Whether the progress notice should show (the copy was not ready at once). */
	readonly noticeShown: boolean;
}

/**
 * The MP4 main makes with ffmpeg for a video the page cannot open (an AVI), or
 * for one whose decode already failed (`forceTranscode`). Leaving the file stops
 * the work. When main cannot make a copy (no ffmpeg, not a video) the file is
 * played as it is, unless the decode already failed, which is `failed`.
 */
export function useVideoCopy(bridge: VideoMediaBridge, file: PreviewFileVersion & { readonly path: string }, forceTranscode: boolean): VideoCopy {
	const [src, setSrc] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const [fraction, setFraction] = useState(0);
	const [noticeShown, setNoticeShown] = useState(false);
	const { path, modifiedAt, size } = file;
	useEffect(() => {
		const id = crypto.randomUUID();
		let cancelled = false;
		setSrc(null);
		setFailed(false);
		setFraction(0);
		setNoticeShown(false);
		const notice = window.setTimeout(() => setNoticeShown(true), PREPARING_NOTICE_MS);
		const unsubscribe = bridge.onVideoPlaybackProgress((progress) => {
			if (progress.id === id) setFraction(progress.fraction);
		});
		const original = previewStreamUrl(path, { modifiedAt, size });
		const request = forceTranscode ? bridge.videoPlayback(path, id, { forceTranscode: true }) : bridge.videoPlayback(path, id);
		request.then(
			(plan) => {
				if (cancelled) return;
				if (plan.kind === "file") {
					setSrc(previewStreamUrl(plan.path));
					return;
				}
				if (forceTranscode) {
					setFailed(true);
					return;
				}
				setSrc(original);
			},
			(caught: unknown) => {
				if (cancelled) return;
				if (!(caught instanceof Error)) throw caught;
				if (forceTranscode) {
					setFailed(true);
					return;
				}
				setSrc(original);
			},
		);
		return () => {
			window.clearTimeout(notice);
			cancelled = true;
			unsubscribe();
			bridge.cancelVideoPlayback(id);
		};
	}, [bridge, path, modifiedAt, size, forceTranscode]);
	return { src, failed, fraction, noticeShown };
}
