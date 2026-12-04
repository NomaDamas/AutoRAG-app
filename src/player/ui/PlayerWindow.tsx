import { Film, Plus } from "lucide-react";
import { StrictMode, useCallback, useEffect, useRef, useState, type DragEvent, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { useTranslation } from "react-i18next";
import { setAppLanguage } from "../../shared/i18n";
import type { PlayerAdmitted, PlayerLoad, PlayerVideo, PlayerWindowBridge, SubtitleSource } from "../shared/contract";
import { appendPaths, createPlaylist, cycleRepeat, moveItem, removeItem, selectItem, setShuffle, step, type Playlist } from "../shared/playlist";
import { keepFocus, SUBTITLE_SCALES } from "./menus";
import { PlaylistPanel } from "./PlaylistPanel";
import { VideoView } from "./VideoView";
import "media-captions/styles/captions.css";
import "./player.css";

declare global {
	interface Window {
		readonly player: PlayerWindowBridge;
	}
}

const OSD_MS = 1600;
/** Whether the playlist shows is the person's choice, kept for the next time the window opens. */
const SIDEBAR_KEY = "dazzi.player.sidebar";

function useOsd(): readonly [string | null, (message: string) => void] {
	const [message, setMessage] = useState<string | null>(null);
	const timer = useRef<number | undefined>(undefined);
	const flash = useCallback((next: string) => {
		setMessage(next);
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setMessage(null), OSD_MS);
	}, []);
	useEffect(() => () => window.clearTimeout(timer.current), []);
	return [message, flash];
}

function hasFiles(event: DragEvent): boolean {
	return event.dataTransfer.types.includes("Files");
}

/**
 * The playlist player window: the playing video on the left and the playlist
 * on the right. The Finder replaces the playlist ("Play as Playlist") or adds
 * to it ("Add to Playlist"); videos and subtitle files dropped on the window,
 * or chosen with the + button, are added the same way. Speed, subtitle size,
 * shuffle and repeat carry over from one video to the next, as in IINA.
 */
export function PlayerWindow({ bridge }: { readonly bridge: PlayerWindowBridge }): ReactElement {
	const { t } = useTranslation();
	const [list, setList] = useState<Playlist>(() => createPlaylist([]));
	const [videos, setVideos] = useState<ReadonlyMap<string, PlayerVideo>>(new Map());
	const [subtitlesByVideo, setSubtitlesByVideo] = useState<ReadonlyMap<string, readonly SubtitleSource[]>>(new Map());
	const [sidebar, setSidebar] = useState(() => localStorage.getItem(SIDEBAR_KEY) !== "hidden");
	useEffect(() => localStorage.setItem(SIDEBAR_KEY, sidebar ? "shown" : "hidden"), [sidebar]);
	const [rate, setRate] = useState(1);
	const [subtitleScale, setSubtitleScale] = useState<number>(SUBTITLE_SCALES[1]);
	const [dragging, setDragging] = useState(false);
	const [osd, flash] = useOsd();
	const listRef = useRef(list);
	listRef.current = list;

	const take = useCallback(
		(load: PlayerLoad) => {
			const paths = load.videos.map((video) => video.path);
			setVideos((previous) => {
				const next = new Map(load.mode === "replace" ? [] : previous);
				for (const video of load.videos) next.set(video.path, video);
				return next;
			});
			setList((previous) => {
				if (load.mode === "append") return appendPaths(previous, paths, Math.random);
				const fresh = { ...createPlaylist(paths, load.start === null ? {} : { start: load.start }), repeat: previous.repeat };
				return previous.shuffle ? setShuffle(fresh, true, Math.random) : fresh;
			});
			if (load.mode === "append") flash(t("player.addedCount", { count: load.videos.length }));
			else setSubtitlesByVideo(new Map());
		},
		[flash, t],
	);

	useEffect(() => {
		const unsubscribe = bridge.onLoad(take);
		bridge.ready();
		return unsubscribe;
	}, [bridge, take]);

	const current = list.current === null ? null : (videos.get(list.current) ?? null);
	useEffect(() => {
		document.title = list.items.find((item) => item.path === list.current)?.name ?? t("player.title");
	}, [list, t]);

	const accept = (admitted: PlayerAdmitted): void => {
		if (admitted.videos.length > 0) take({ mode: "append", videos: admitted.videos, start: null });
		const playing = listRef.current.current;
		if (admitted.subtitles.length > 0 && playing !== null) {
			setSubtitlesByVideo((previous) => new Map(previous).set(playing, [...(previous.get(playing) ?? []), ...admitted.subtitles]));
		}
	};

	const onDrop = (event: DragEvent): void => {
		setDragging(false);
		if (!hasFiles(event)) return;
		event.preventDefault();
		const paths = bridge.pathsForFiles([...event.dataTransfer.files]);
		if (paths.length > 0) void bridge.admit(paths).then(accept, () => undefined);
	};

	const pick = (kind: "videos" | "subtitle"): void => {
		void bridge.pick(kind).then(accept, () => undefined);
	};

	const stepTo = (direction: 1 | -1): void => {
		const next = step(listRef.current, direction);
		if (next !== null) setList(next);
	};

	const toggleShuffle = (): boolean => {
		const on = !listRef.current.shuffle;
		setList(setShuffle(listRef.current, on, Math.random));
		return on;
	};

	const nextRepeat = (): string => {
		const next = cycleRepeat(listRef.current);
		setList(next);
		return next.repeat === "off" ? t("player.repeatOff") : next.repeat === "all" ? t("player.repeatAll") : t("player.repeatOne");
	};

	return (
		<div
			className="player-window relative flex w-full h-full bg-ql-media text-ql-hud-ink font-ql select-none"
			onDragOver={(event) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				setDragging(true);
			}}
			onDragLeave={(event) => {
				if (event.currentTarget === event.target) setDragging(false);
			}}
			onDrop={onDrop}
		>
			{current === null ? (
				<div className="player-empty flex-1 grid place-items-center">
					<div className="flex flex-col items-center gap-12 text-ql-hud-ink-dim text-[13px]">
						<Film size={40} strokeWidth={1.4} />
						<p className="m-0">{t("player.empty")}</p>
						<button
							type="button"
							className="flex items-center gap-6 h-30 px-12 border-0 rounded-8 bg-ql-hud-pill text-ql-hud-ink text-[12px] cursor-default hover:bg-ql-hud-hover"
							onMouseDown={keepFocus}
							onClick={() => pick("videos")}
						>
							<Plus size={14} />
							{t("player.addVideos")}
						</button>
					</div>
				</div>
			) : (
				<VideoView
					key={current.path}
					bridge={bridge}
					video={current}
					list={list}
					rate={rate}
					subtitleScale={subtitleScale}
					sidebar={sidebar}
					extraSubtitles={subtitlesByVideo.get(current.path) ?? []}
					onRate={setRate}
					onSubtitleScale={setSubtitleScale}
					onEnded={() => stepTo(1)}
					onStep={stepTo}
					onToggleShuffle={toggleShuffle}
					onCycleRepeat={nextRepeat}
					onToggleSidebar={() => setSidebar((shown) => !shown)}
					onPickSubtitle={() => pick("subtitle")}
					flash={flash}
				/>
			)}
			{sidebar && list.items.length > 0 ? (
				<PlaylistPanel
					list={list}
					onSelect={(path) => setList(selectItem(listRef.current, path))}
					onRemove={(path) => setList(removeItem(listRef.current, path))}
					onMove={(path, index) => setList(moveItem(listRef.current, path, index))}
					onAdd={() => pick("videos")}
					onToggleShuffle={() => void toggleShuffle()}
					onCycleRepeat={() => void nextRepeat()}
					onHide={() => setSidebar(false)}
				/>
			) : null}
			{osd === null ? null : (
				<div className="player-osd absolute z-10 left-16 top-16 px-12 py-6 rounded-8 bg-ql-hud text-ql-hud-ink text-[13px] font-medium [backdrop-filter:var(--backdrop-ql-hud)] pointer-events-none" role="status">
					{osd}
				</div>
			)}
			{dragging ? (
				<div className="absolute z-10 inset-8 grid place-items-center rounded-14 border-2 border-dashed border-ql-player-accent bg-ql-hud-badge text-[14px] pointer-events-none">{t("player.dropHint")}</div>
			) : null}
		</div>
	);
}

export function mountPlayerWindow(): void {
	const container = document.getElementById("root");
	if (container === null) throw new Error("Player mount point #root not found");
	void setAppLanguage(window.player.language);
	window.player.onLanguage((language) => void setAppLanguage(language));
	createRoot(container).render(
		<StrictMode>
			<PlayerWindow bridge={window.player} />
		</StrictMode>,
	);
}
