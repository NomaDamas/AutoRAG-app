/**
 * The light behind the first-run screens that come before the ready screen: the reveal's own field
 * (`REVEAL_LIGHT_FRAGMENT`, through `createRevealLightRenderer`) spread over the whole stage and laid thin over
 * white, so the screens a person reads and types on share the look of the intro without its brightness.
 */

import { useEffect, useRef, type ReactElement } from "react";
import { createRevealLightRenderer } from "./reveal-shader";

/** How strong the field is over the white stage; the reveal runs the same field at 1. */
export const STAGE_LIGHT_STRENGTH = 0.3;

/** Where the field's clock starts, so the first frame is already a settled swirl and not the field's flat start. */
const CLOCK_OFFSET_S = 20;

/** One clock for every mount: the ready screen draws its own canvas, and the field must not jump when it takes over. */
let clockStartedAt: number | null = null;

export function StageLight(): ReactElement {
	const ref = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = ref.current;
		// The field is drawn for a light stage only: the dark stage keeps its own gradient (see first-run.css).
		if (canvas === null || document.documentElement.dataset.appearance === "dark") return;
		const renderer = createRevealLightRenderer(canvas);
		if (renderer === null) return;
		const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		clockStartedAt ??= performance.now();
		const startedAt = clockStartedAt;
		let frame = 0;
		const draw = (now: number): void => {
			const width = canvas.clientWidth;
			const height = canvas.clientHeight;
			if (width > 0 && height > 0) {
				renderer.render(
					{ originX: 0, originY: 0, windowX: 0, windowY: 0, windowWidth: width, windowHeight: height, unit: height, duskMax: 0 },
					{ time: (now - startedAt) / 1000 + CLOCK_OFFSET_S, dusk: 0, light: STAGE_LIGHT_STRENGTH, spread: 1, glow: 0, rise: 0, open: 0 },
				);
			}
			frame = still ? 0 : window.requestAnimationFrame(draw);
		};
		frame = window.requestAnimationFrame(draw);
		// Reduced motion draws one frame; a resize has to draw it again.
		const redraw = (): void => {
			if (still) frame = window.requestAnimationFrame(draw);
		};
		window.addEventListener("resize", redraw);
		return () => {
			window.removeEventListener("resize", redraw);
			window.cancelAnimationFrame(frame);
			renderer.dispose();
		};
	}, []);

	return <canvas ref={ref} className="fr-stage-light" aria-hidden="true" />;
}
