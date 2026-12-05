import { PanelRightClose, Play, Plus, Repeat, Repeat1, Shuffle, X } from "lucide-react";
import { useState, type DragEvent, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { Playlist } from "../shared/playlist";
import { HUD_BUTTON, keepFocus } from "./menus";

/** Dragging a row carries this type, so a reorder is never mistaken for files dropped from the Finder. */
const ROW_TYPE = "application/x-dazzi-playlist-item";

export function PlaylistPanel({
	list,
	onSelect,
	onRemove,
	onMove,
	onAdd,
	onToggleShuffle,
	onCycleRepeat,
	onHide,
}: {
	readonly list: Playlist;
	readonly onSelect: (path: string) => void;
	readonly onRemove: (path: string) => void;
	readonly onMove: (path: string, index: number) => void;
	readonly onAdd: () => void;
	readonly onToggleShuffle: () => void;
	readonly onCycleRepeat: () => void;
	readonly onHide: () => void;
}): ReactElement {
	const { t } = useTranslation();
	const [over, setOver] = useState<number | null>(null);
	const repeatLabel = list.repeat === "off" ? t("player.repeatOff") : list.repeat === "all" ? t("player.repeatAll") : t("player.repeatOne");
	const dropAt = (event: DragEvent, index: number): void => {
		const path = event.dataTransfer.getData(ROW_TYPE);
		setOver(null);
		if (path === "") return;
		event.preventDefault();
		event.stopPropagation();
		const from = list.items.findIndex((item) => item.path === path);
		onMove(path, from >= 0 && from < index ? index - 1 : index);
	};
	return (
		<aside className="player-playlist flex flex-col w-288 flex-none min-h-0 bg-ql-player-sidebar text-ql-hud-ink border-l border-ql-hud-hover" aria-label={t("player.playlist")}>
			<header className="flex items-center gap-4 h-44 px-12 flex-none">
				<div className="flex-1 min-w-0">
					<div className="text-[13px] font-semibold">{t("player.playlist")}</div>
					<div className="text-ql-hud-ink-off text-[11px]">{t("player.itemCount", { count: list.items.length })}</div>
				</div>
				<button type="button" className={HUD_BUTTON} aria-label={t("player.shuffle")} aria-pressed={list.shuffle} title={t("player.shuffle")} onMouseDown={keepFocus} onClick={onToggleShuffle}>
					<Shuffle size={16} />
				</button>
				<button type="button" className={HUD_BUTTON} aria-label={repeatLabel} aria-pressed={list.repeat !== "off"} title={repeatLabel} onMouseDown={keepFocus} onClick={onCycleRepeat}>
					{list.repeat === "one" ? <Repeat1 size={16} /> : <Repeat size={16} />}
				</button>
				<button type="button" className={HUD_BUTTON} aria-label={t("player.addVideos")} title={t("player.addVideos")} onMouseDown={keepFocus} onClick={onAdd}>
					<Plus size={17} />
				</button>
				<button type="button" className={HUD_BUTTON} aria-label={t("player.hidePlaylist")} title={t("player.hidePlaylist")} onMouseDown={keepFocus} onClick={onHide}>
					<PanelRightClose size={17} />
				</button>
			</header>
			<ol className="flex-1 min-h-0 m-0 px-6 pb-8 overflow-y-auto list-none" onDragLeave={() => setOver(null)}>
				{list.items.map((item, index) => {
					const current = item.path === list.current;
					return (
						<li
							key={item.path}
							className={`group relative flex items-center gap-8 h-36 pl-8 pr-4 rounded-8 ${current ? "bg-ql-player-row-current" : "hover:bg-ql-player-row-hover"} ${over === index ? "shadow-[inset_0_2px_0_var(--ql-player-accent)]" : ""}`}
							draggable
							aria-current={current}
							onDragStart={(event) => {
								event.dataTransfer.setData(ROW_TYPE, item.path);
								event.dataTransfer.effectAllowed = "move";
							}}
							onDragOver={(event) => {
								if (!event.dataTransfer.types.includes(ROW_TYPE)) return;
								event.preventDefault();
								setOver(index);
							}}
							onDrop={(event) => dropAt(event, index)}
						>
							<span className="w-18 flex-none text-center text-ql-hud-ink-off text-[11px] tabular-nums">{current ? <Play size={11} className="inline" fill="currentColor" /> : index + 1}</span>
							<button
								type="button"
								className="flex-1 min-w-0 h-full p-0 border-0 bg-transparent text-left text-[12px] text-ql-hud-ink truncate cursor-default"
								title={item.path}
								onMouseDown={keepFocus}
								onClick={() => onSelect(item.path)}
							>
								{item.name}
							</button>
							<button
								type="button"
								className={`${HUD_BUTTON} w-24 h-24 opacity-0 group-hover:opacity-100 focus-visible:opacity-100`}
								aria-label={t("player.remove", { name: item.name })}
								onMouseDown={keepFocus}
								onClick={() => onRemove(item.path)}
							>
								<X size={13} />
							</button>
						</li>
					);
				})}
				<li
					className={`h-24 ${over === list.items.length ? "shadow-[inset_0_2px_0_var(--ql-player-accent)]" : ""}`}
					onDragOver={(event) => {
						if (!event.dataTransfer.types.includes(ROW_TYPE)) return;
						event.preventDefault();
						setOver(list.items.length);
					}}
					onDrop={(event) => dropAt(event, list.items.length)}
				/>
			</ol>
		</aside>
	);
}
