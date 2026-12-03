import { useEffect, useState } from "react";
import { parseDuration } from "../state/disclosure-motion";

/** `prefers-reduced-motion: reduce` is read when something leaves, so the OS setting applies live. */
function reducedMotion(): boolean {
	return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * True while `present`, and for one more motion after it stops being present.
 *
 * Something that leaves with a motion (the body of a sidebar sliding shut, a button the sidebar's edge slides
 * over) has to stay drawn until the motion is over, although it is already gone for the user: the caller keeps
 * it `inert` and out of the accessibility tree meanwhile. The time is the duration token `durationToken`
 * (`fallbackMs` where it cannot be read), so tokens.css stays the one place to tune it. Reduced motion lingers
 * for no time at all.
 */
export function useLingering(present: boolean, durationToken: string, fallbackMs: number): boolean {
	const [state, setState] = useState({ present, lingering: false });
	let lingering = state.lingering;
	if (state.present !== present) {
		lingering = !present && !reducedMotion();
		setState({ present, lingering });
	}
	useEffect(() => {
		if (!lingering) return;
		const duration = parseDuration(getComputedStyle(document.documentElement).getPropertyValue(durationToken)) ?? fallbackMs;
		const timer = window.setTimeout(() => setState((current) => (current.lingering ? { present: current.present, lingering: false } : current)), duration);
		return () => window.clearTimeout(timer);
	}, [lingering, durationToken, fallbackMs]);
	return present || lingering;
}
