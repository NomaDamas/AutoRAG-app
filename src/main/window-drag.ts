export interface Point {
	readonly x: number;
	readonly y: number;
}

export interface DraggableWindow {
	isDestroyed(): boolean;
	isFullScreen(): boolean;
	isMaximized(): boolean;
	maximize(): void;
	unmaximize(): void;
	getPosition(): number[];
	setPosition(x: number, y: number): void;
}

export interface WindowDragDeps {
	/** The OS pointer, in screen coordinates (`screen.getCursorScreenPoint`). */
	readonly cursor: () => Point;
	readonly every: (tick: () => void, ms: number) => () => void;
}

/** How often the window catches up with the pointer while it is held. */
export const WINDOW_DRAG_TICK_MS = 8;

/**
 * Moves one window with the pointer: the offset between the pointer and the window's corner at press time is kept until
 * `end`. A full-screen window does not move, as with the title bar.
 */
export function createWindowDrag(deps: WindowDragDeps): {
	start(window: DraggableWindow): void;
	end(): void;
	zoom(window: DraggableWindow): void;
} {
	let stop: (() => void) | null = null;
	const end = (): void => {
		stop?.();
		stop = null;
	};
	return {
		start(window) {
			end();
			if (window.isDestroyed() || window.isFullScreen()) return;
			const pressed = deps.cursor();
			const [x = 0, y = 0] = window.getPosition();
			stop = deps.every(() => {
				if (window.isDestroyed()) {
					end();
					return;
				}
				const now = deps.cursor();
				window.setPosition(Math.round(x + now.x - pressed.x), Math.round(y + now.y - pressed.y));
			}, WINDOW_DRAG_TICK_MS);
		},
		end,
		zoom(window) {
			end();
			if (window.isDestroyed() || window.isFullScreen()) return;
			if (window.isMaximized()) window.unmaximize();
			else window.maximize();
		},
	};
}
