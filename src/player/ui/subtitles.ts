import { CaptionsRenderer, parseText } from "media-captions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PlayerVideo, PlayerWindowBridge, SubtitleSource } from "../shared/contract";

/**
 * The subtitles of the playing video, rendered by media-captions (VTT, SRT and
 * SSA/ASS, positioned and styled to the WebVTT rules) over the picture. The
 * sources are the sidecar files and text streams main finds, plus files the
 * person dropped or chose; the first sidecar file loads by itself, as IINA does.
 * The delay shifts the cues, not the video: the renderer reads the playback
 * time minus the delay.
 */

export function subtitleKey(source: SubtitleSource): string {
	return source.kind === "file" ? `file:${source.path}` : `stream:${source.index}`;
}

export interface Subtitles {
	readonly sources: readonly SubtitleSource[];
	readonly selected: string | null;
	readonly visible: boolean;
	readonly delay: number;
	readonly failed: boolean;
	select(key: string | null): void;
	cycle(): SubtitleSource | null;
	toggleVisible(): boolean;
	shiftDelay(seconds: number): number;
	resetDelay(): void;
}

const DELAY_PRECISION = 10;

export function useSubtitles(
	bridge: PlayerWindowBridge,
	video: PlayerVideo,
	element: HTMLVideoElement | null,
	overlay: HTMLElement | null,
	extra: readonly SubtitleSource[],
): Subtitles {
	const [found, setFound] = useState<readonly SubtitleSource[]>([]);
	const [selected, setSelected] = useState<string | null>(null);
	const [visible, setVisible] = useState(true);
	const [delay, setDelay] = useState(0);
	const [failed, setFailed] = useState(false);
	const sources = useMemo(() => {
		const keys = new Set(found.map(subtitleKey));
		return [...found, ...extra.filter((source) => !keys.has(subtitleKey(source)))];
	}, [found, extra]);
	const sourcesRef = useRef(sources);
	sourcesRef.current = sources;
	const delayRef = useRef(delay);
	delayRef.current = delay;

	useEffect(() => {
		let cancelled = false;
		bridge.subtitles(video.path).then(
			(listed) => {
				if (cancelled) return;
				setFound(listed);
				const sidecar = listed.find((source) => source.kind === "file");
				if (sidecar !== undefined) setSelected((current) => current ?? subtitleKey(sidecar));
			},
			() => undefined,
		);
		return () => {
			cancelled = true;
		};
	}, [bridge, video.path]);

	const extraCount = useRef(extra.length);
	useEffect(() => {
		const added = extra.at(-1);
		if (extra.length > extraCount.current && added !== undefined) {
			setSelected(subtitleKey(added));
			setVisible(true);
		}
		extraCount.current = extra.length;
	}, [extra]);

	const renderer = useRef<CaptionsRenderer | null>(null);
	useEffect(() => {
		if (overlay === null) return;
		const created = new CaptionsRenderer(overlay);
		renderer.current = created;
		return () => {
			created.destroy();
			renderer.current = null;
		};
	}, [overlay]);

	useEffect(() => {
		const target = renderer.current;
		if (target === null) return;
		target.reset();
		setFailed(false);
		const source = sourcesRef.current.find((entry) => subtitleKey(entry) === selected);
		if (source === undefined) return;
		let cancelled = false;
		bridge
			.subtitleText(video.path, source)
			.then(async ({ format, text }) => {
				const parsed = await parseText(text, { type: format });
				if (cancelled) return;
				target.changeTrack({ cues: parsed.cues, regions: parsed.regions });
				target.currentTime = (element?.currentTime ?? 0) - delayRef.current;
			})
			.catch(() => {
				if (!cancelled) setFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, [bridge, video.path, selected, overlay, element]);

	useEffect(() => {
		if (element === null) return;
		let frame = 0;
		const tick = (): void => {
			const target = renderer.current;
			if (target !== null) target.currentTime = element.currentTime - delayRef.current;
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [element]);

	const select = useCallback((key: string | null) => {
		setSelected(key);
		if (key !== null) setVisible(true);
	}, []);

	return {
		sources,
		selected,
		visible,
		delay,
		failed,
		select,
		cycle: () => {
			const list = sourcesRef.current;
			if (list.length === 0) return null;
			const at = list.findIndex((entry) => subtitleKey(entry) === selected);
			const next = at + 1 < list.length ? (list[at + 1] ?? null) : null;
			select(next === null ? null : subtitleKey(next));
			return next;
		},
		toggleVisible: () => {
			setVisible(!visible);
			return !visible;
		},
		shiftDelay: (seconds) => {
			const next = Math.round((delay + seconds) * DELAY_PRECISION) / DELAY_PRECISION;
			setDelay(next);
			return next;
		},
		resetDelay: () => setDelay(0),
	};
}
