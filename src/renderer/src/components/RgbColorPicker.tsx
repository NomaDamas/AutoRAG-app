import { useEffect, useRef, useState, type PointerEvent, type ReactElement } from "react";

interface Rgb {
	readonly r: number;
	readonly g: number;
	readonly b: number;
}

interface Hsv {
	readonly h: number;
	readonly s: number;
	readonly v: number;
}

function clamp(n: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, n));
}

export function hexToRgb(hex: string): Rgb {
	const cleaned = hex.replace(/^#/, "");
	const full = cleaned.length === 3 ? cleaned.split("").map((c) => c + c).join("") : cleaned;
	const num = Number.parseInt(full, 16);
	if (Number.isNaN(num)) return { r: 239, g: 68, b: 68 };
	return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

export function rgbToHex({ r, g, b }: Rgb): string {
	const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
	return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsv({ r, g, b }: Rgb): Hsv {
	const rn = r / 255;
	const gn = g / 255;
	const bn = b / 255;
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const d = max - min;
	let h = 0;
	if (d !== 0) {
		if (max === rn) h = 60 * (((gn - bn) / d) % 6);
		else if (max === gn) h = 60 * ((bn - rn) / d + 2);
		else h = 60 * ((rn - gn) / d + 4);
	}
	if (h < 0) h += 360;
	const s = max === 0 ? 0 : d / max;
	return { h, s, v: max };
}

function hsvToRgb({ h, s, v }: Hsv): Rgb {
	const c = v * s;
	const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
	const m = v - c;
	let rn = 0;
	let gn = 0;
	let bn = 0;
	if (h < 60) [rn, gn, bn] = [c, x, 0];
	else if (h < 120) [rn, gn, bn] = [x, c, 0];
	else if (h < 180) [rn, gn, bn] = [0, c, x];
	else if (h < 240) [rn, gn, bn] = [0, x, c];
	else if (h < 300) [rn, gn, bn] = [x, 0, c];
	else [rn, gn, bn] = [c, 0, x];
	return {
		r: Math.round((rn + m) * 255),
		g: Math.round((gn + m) * 255),
		b: Math.round((bn + m) * 255),
	};
}

export interface RgbColorPickerProps {
	readonly color: string;
	readonly onChange: (hex: string) => void;
}

export function RgbColorPicker({ color, onChange }: RgbColorPickerProps): ReactElement {
	const rgb = hexToRgb(color);
	const derivedHsv = rgbToHsv(rgb);
	const [hue, setHue] = useState(derivedHsv.h);
	const [hexInput, setHexInput] = useState(color.toLowerCase());
	const svRef = useRef<HTMLDivElement | null>(null);
	const draggingRef = useRef(false);

	useEffect(() => {
		setHexInput(color.toLowerCase());
		if (derivedHsv.s > 0.01) setHue(derivedHsv.h);
	}, [color, derivedHsv.h, derivedHsv.s]);

	const updateFromSvPointer = (clientX: number, clientY: number): void => {
		const el = svRef.current;
		if (el === null) return;
		const rect = el.getBoundingClientRect();
		const s = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
		const v = clamp(1 - (clientY - rect.top) / Math.max(1, rect.height), 0, 1);
		onChange(rgbToHex(hsvToRgb({ h: hue, s, v })));
	};

	const handleSvPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
		draggingRef.current = true;
		e.currentTarget.setPointerCapture(e.pointerId);
		updateFromSvPointer(e.clientX, e.clientY);
	};

	const handleSvPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
		if (!draggingRef.current) return;
		updateFromSvPointer(e.clientX, e.clientY);
	};

	const handleSvPointerUp = (e: PointerEvent<HTMLDivElement>): void => {
		if (!draggingRef.current) return;
		draggingRef.current = false;
		if (e.currentTarget.hasPointerCapture(e.pointerId)) {
			e.currentTarget.releasePointerCapture(e.pointerId);
		}
	};

	const updateChannel = (channel: "r" | "g" | "b", raw: string): void => {
		const num = clamp(Number.parseInt(raw, 10) || 0, 0, 255);
		onChange(rgbToHex({ ...rgb, [channel]: num }));
	};

	const hueColor = rgbToHex(hsvToRgb({ h: hue, s: 1, v: 1 }));

	return (
		<div className="flex flex-col gap-8" data-rgb-color-picker="true">
			<div
				ref={svRef}
				className="relative h-120 w-full cursor-crosshair overflow-hidden rounded-6 border border-border touch-none"
				style={{ backgroundColor: hueColor }}
				onPointerDown={handleSvPointerDown}
				onPointerMove={handleSvPointerMove}
				onPointerUp={handleSvPointerUp}
				onPointerCancel={handleSvPointerUp}
			>
				<div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-white to-transparent" />
				<div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black to-transparent" />
				<div
					className="pointer-events-none absolute size-12 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md"
					style={{
						left: `${derivedHsv.s * 100}%`,
						top: `${(1 - derivedHsv.v) * 100}%`,
						backgroundColor: color,
					}}
				/>
			</div>

			<input
				type="range"
				min={0}
				max={359}
				value={Math.round(hue)}
				aria-label="Hue"
				data-rgb-hue="true"
				onChange={(e) => {
					const nextH = Number(e.target.value);
					setHue(nextH);
					onChange(rgbToHex(hsvToRgb({ h: nextH, s: Math.max(0.05, derivedHsv.s), v: Math.max(0.05, derivedHsv.v) })));
				}}
				className="h-12 w-full cursor-pointer appearance-none rounded-full"
				style={{
					background:
						"linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)",
				}}
			/>

			<div className="grid grid-cols-3 gap-4">
				{(["r", "g", "b"] as const).map((ch) => (
					<label key={ch} className="flex flex-col gap-2 text-badge text-ink-muted">
						<span className="uppercase">{ch}</span>
						<input
							type="number"
							min={0}
							max={255}
							value={rgb[ch]}
							data-rgb-channel={ch}
							onChange={(e) => updateChannel(ch, e.target.value)}
							className="h-24 rounded-5 border border-border bg-input px-6 font-mono text-badge text-ink outline-none focus:border-accent"
						/>
					</label>
				))}
			</div>

			<div className="flex items-center gap-6">
				<span className="size-22 flex-none rounded-5 border border-border" style={{ backgroundColor: color }} />
				<input
					type="text"
					value={hexInput}
					aria-label="HEX"
					data-rgb-hex="true"
					onChange={(e) => {
						const v = e.target.value;
						setHexInput(v);
						if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toLowerCase());
					}}
					className="h-24 min-w-0 flex-1 rounded-5 border border-border bg-input px-8 font-mono text-badge text-ink outline-none focus:border-accent"
				/>
			</div>
		</div>
	);
}
