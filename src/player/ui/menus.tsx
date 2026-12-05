import type { TFunction } from "i18next";
import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { SubtitleSource } from "../shared/contract";
import { formatSpeed, SPEED_STEPS } from "../shared/playback";
import { subtitleKey } from "./subtitles";

export const HUD_BUTTON =
	"grid flex-none place-items-center w-32 h-32 p-0 border-0 rounded-8 bg-transparent text-ql-hud-ink cursor-default hover:bg-ql-hud-hover aria-pressed:text-ql-player-accent disabled:opacity-40";
const MENU_ROW = "flex items-center w-full h-28 px-10 border-0 rounded-6 bg-transparent text-left text-ql-hud-ink text-[12px] cursor-default hover:bg-ql-hud-hover aria-checked:text-ql-player-accent";
const CHIP = "h-24 min-w-40 px-8 border-0 rounded-6 bg-ql-hud-pill text-ql-hud-ink text-[11px] font-semibold tabular-nums cursor-default hover:bg-ql-hud-hover aria-pressed:bg-ql-player-accent";

/** Keeps focus on the page: a clicked HUD button would otherwise take Space and the arrows from the player's keys. */
export function keepFocus(event: { preventDefault(): void }): void {
	event.preventDefault();
}

/** A panel above its button; a click outside or Escape closes it. */
export function Popover({ label, onClose, children }: { readonly label: string; readonly onClose: () => void; readonly children: ReactNode }): ReactElement {
	const ref = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		const onPointer = (event: PointerEvent): void => {
			if (ref.current !== null && event.target instanceof Node && !ref.current.contains(event.target)) onClose();
		};
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("pointerdown", onPointer, true);
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("pointerdown", onPointer, true);
			window.removeEventListener("keydown", onKey);
		};
	}, [onClose]);
	return (
		<div
			ref={ref}
			role="dialog"
			aria-label={label}
			className="absolute right-0 bottom-full mb-10 w-248 p-6 rounded-12 bg-ql-player-menu text-ql-hud-ink shadow-ql-hud [backdrop-filter:var(--backdrop-ql-hud)] z-20"
		>
			{children}
		</div>
	);
}

function MenuHeading({ children }: { readonly children: ReactNode }): ReactElement {
	return <div className="px-10 pt-6 pb-4 text-ql-hud-ink-off text-[11px] font-semibold">{children}</div>;
}

export function SpeedMenu({ rate, onRate, onClose }: { readonly rate: number; readonly onRate: (rate: number) => void; readonly onClose: () => void }): ReactElement {
	const { t } = useTranslation();
	return (
		<Popover label={t("player.speed")} onClose={onClose}>
			<MenuHeading>{t("player.speed")}</MenuHeading>
			<div className="grid grid-cols-4 gap-4 px-6 pb-6">
				{SPEED_STEPS.map((step) => (
					<button key={step} type="button" className={CHIP} aria-pressed={Math.abs(step - rate) < 1e-6} onMouseDown={keepFocus} onClick={() => onRate(step)}>
						{formatSpeed(step)}
					</button>
				))}
			</div>
			<div className="flex items-center gap-8 px-10 pb-8">
				<input
					className="flex-1 accent-ql-player-accent"
					type="range"
					min={0.25}
					max={4}
					step={0.05}
					value={rate}
					aria-label={t("player.speedFine")}
					onChange={(event) => onRate(Number(event.target.value))}
				/>
				<span className="w-40 text-right text-[12px] tabular-nums">{formatSpeed(rate)}</span>
			</div>
			<button type="button" className={MENU_ROW} onMouseDown={keepFocus} onClick={() => onRate(1)}>
				{t("player.speedReset")}
			</button>
		</Popover>
	);
}

export function subtitleLabel(source: SubtitleSource, t: TFunction): string {
	if (source.kind === "file") {
		const name = source.path.split(/[\\/]/).at(-1) ?? source.path;
		return source.label === null ? name : `${name} (${source.label})`;
	}
	const title = source.title ?? t("player.subtitleEmbedded", { number: source.index + 1 });
	return source.language === null ? title : `${title} (${source.language})`;
}

export const SUBTITLE_SCALES = [0.8, 1, 1.3] as const;

export function SubtitleMenu({
	sources,
	selected,
	delay,
	scale,
	onSelect,
	onLoad,
	onDelay,
	onResetDelay,
	onScale,
	onClose,
}: {
	readonly sources: readonly SubtitleSource[];
	readonly selected: string | null;
	readonly delay: number;
	readonly scale: number;
	readonly onSelect: (key: string | null) => void;
	readonly onLoad: () => void;
	readonly onDelay: (seconds: number) => void;
	readonly onResetDelay: () => void;
	readonly onScale: (scale: number) => void;
	readonly onClose: () => void;
}): ReactElement {
	const { t } = useTranslation();
	const sizes = [t("player.subtitleSizeSmall"), t("player.subtitleSizeMedium"), t("player.subtitleSizeLarge")];
	return (
		<Popover label={t("player.subtitles")} onClose={onClose}>
			<MenuHeading>{t("player.subtitles")}</MenuHeading>
			<div role="menu" className="max-h-200 overflow-y-auto">
				<button type="button" role="menuitemradio" aria-checked={selected === null} className={MENU_ROW} onMouseDown={keepFocus} onClick={() => onSelect(null)}>
					{t("player.subtitlesOff")}
				</button>
				{sources.map((source) => (
					<button
						key={subtitleKey(source)}
						type="button"
						role="menuitemradio"
						aria-checked={selected === subtitleKey(source)}
						className={`${MENU_ROW} truncate`}
						onMouseDown={keepFocus}
						onClick={() => onSelect(subtitleKey(source))}
					>
						<span className="truncate">{subtitleLabel(source, t)}</span>
					</button>
				))}
			</div>
			<button type="button" className={MENU_ROW} onMouseDown={keepFocus} onClick={onLoad}>
				{t("player.subtitleLoad")}
			</button>
			<MenuHeading>{t("player.subtitleDelay")}</MenuHeading>
			<div className="flex items-center gap-6 px-10 pb-6">
				<button type="button" className={CHIP} aria-label={t("player.subtitleEarlier")} onMouseDown={keepFocus} onClick={() => onDelay(-0.1)}>
					−0.1
				</button>
				<span className="flex-1 text-center text-[12px] tabular-nums" aria-live="polite">
					{t("player.seconds", { value: delay.toFixed(1) })}
				</span>
				<button type="button" className={CHIP} aria-label={t("player.subtitleLater")} onMouseDown={keepFocus} onClick={() => onDelay(0.1)}>
					+0.1
				</button>
				<button type="button" className={CHIP} onMouseDown={keepFocus} onClick={onResetDelay}>
					{t("player.reset")}
				</button>
			</div>
			<MenuHeading>{t("player.subtitleSize")}</MenuHeading>
			<div className="grid grid-cols-3 gap-4 px-6 pb-6">
				{SUBTITLE_SCALES.map((value, index) => (
					<button key={value} type="button" className={CHIP} aria-pressed={value === scale} onMouseDown={keepFocus} onClick={() => onScale(value)}>
						{sizes[index]}
					</button>
				))}
			</div>
		</Popover>
	);
}
