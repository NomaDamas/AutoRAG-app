import { useEffect, useState } from "react";

/**
 * Whether the playlist video player window is open, which decides if the row
 * menu offers 재생목록에 추가 next to 재생목록으로 재생. Undefined where the
 * app has no player (a remote browser session), so neither item shows.
 */
export function usePlayerState(): "open" | "closed" | undefined {
	const bridge = window.autorag?.player;
	const [open, setOpen] = useState(false);
	useEffect(() => {
		if (bridge === undefined) return;
		let live = true;
		bridge.isOpen().then(
			(value) => {
				if (live) setOpen(value);
			},
			() => undefined,
		);
		const unsubscribe = bridge.onOpenChanged(setOpen);
		return () => {
			live = false;
			unsubscribe();
		};
	}, [bridge]);
	if (bridge === undefined) return undefined;
	return open ? "open" : "closed";
}
