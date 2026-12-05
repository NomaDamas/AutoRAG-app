/**
 * The light behind the first-run screens that come before the ready screen: the reveal's own field
 * (`REVEAL_LIGHT_FRAGMENT`, through `createRevealLightRenderer`) spread over the whole stage and laid thin over
 * white, so the screens a person reads and types on share the look of the intro without its brightness.
 *
 * Pauses automatically while the Reveal takes over (`paused={true}`) or when the window is hidden so two full-stage
 * render loops never compete for CPU/GPU time.
 */

import { useEffect, useRef, type ReactElement } from "react";
import { createRevealLightRenderer, type RevealLightRenderer } from "./reveal-shader";

/** How strong the field is over the white stage; the reveal runs the same field at 1. */
export const STAGE_LIGHT_STRENGTH = 0.3;

/** Where the field's clock starts, so the first frame is already a settled swirl and not the field's flat start. */
const CLOCK_OFFSET_S = 20;

/** One clock for every mount: the ready screen draws its own canvas, and the field must not jump when it takes over. */
let clockStartedAt: number | null = null;

export function StageLight({ paused = false }: { readonly paused?: boolean } = {}): ReactElement {
	const ref = useRef<HTMLCanvasElement>(null);
	const pausedRef = useRef(paused);
	pausedRef.current = paused;
	const controlRef = useRef<{ start: () => void; stop: () => void } | null>(null);

	useEffect(() => {
		const canvas = ref.current;
		// The field is drawn for a light stage only: the dark stage keeps its own gradient (see first-run.css).
		if (canvas === null || document.documentElement.dataset.appearance === "dark") return;
		const renderer: RevealLightRenderer | null = createRevealLightRenderer(canvas);
		if (renderer === null) return;
		const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		clockStartedAt ??= performance.now();
		const startedAt = clockStartedAt;

		let cssW = canvas.clientWidth || window.innerWidth;
		let cssH = canvas.clientHeight || window.innerHeight;
		let frame = 0;

		const renderOnce = (now: number): void => {
			if (cssW > 0 && cssH > 0) {
				renderer.render(
					{ originX: 0, originY: 0, windowX: 0, windowY: 0, windowWidth: cssW, windowHeight: cssH, unit: cssH, duskMax: 0 },
					{ time: (now - startedAt) / 1000 + CLOCK_OFFSET_S, dusk: 0, light: STAGE_LIGHT_STRENGTH, spread: 1, glow: 0, rise: 0, open: 0 },
				);
			}
		};

		const draw = (now: number): void => {
			frame = 0;
			if (pausedRef.current || document.hidden) return;
			renderOnce(now);
			if (!still) frame = window.requestAnimationFrame(draw);
		};

		const stop = (): void => {
			if (frame !== 0) {
				window.cancelAnimationFrame(frame);
				frame = 0;
			}
		};

		const start = (): void => {
			if (pausedRef.current || document.hidden || frame !== 0) return;
			frame = window.requestAnimationFrame(draw);
		};

		controlRef.current = { start, stop };

		const syncSize = (): void => {
			const w = canvas.clientWidth;
			const h = canvas.clientHeight;
			if (w > 0 && h > 0) {
				cssW = w;
				cssH = h;
			}
			if (still && !pausedRef.current) start();
		};

		let observer: ResizeObserver | null = null;
		if (typeof ResizeObserver === "function") {
			observer = new ResizeObserver((entries) => {
				const box = entries[0]?.contentRect;
				if (box !== undefined && box.width > 0 && box.height > 0) {
					cssW = Math.round(box.width);
					cssH = Math.round(box.height);
					if (still && !pausedRef.current) start();
				}
			});
			observer.observe(canvas);
		}

		const onVisibility = (): void => {
			if (document.hidden) stop();
			else start();
		};

		window.addEventListener("resize", syncSize);
		document.addEventListener("visibilitychange", onVisibility);

		// Draw one frame even if mounted paused (so the canvas has content), or start the loop if active.
		if (pausedRef.current) renderOnce(performance.now());
		else start();

		return () => {
			controlRef.current = null;
			observer?.disconnect();
			window.removeEventListener("resize", syncSize);
			document.removeEventListener("visibilitychange", onVisibility);
			stop();
			renderer.dispose();
		};
	}, []);

	useEffect(() => {
		if (paused) controlRef.current?.stop();
		else controlRef.current?.start();
	}, [paused]);

	return <canvas ref={ref} className="fr-stage-light" aria-hidden="true" />;
}
