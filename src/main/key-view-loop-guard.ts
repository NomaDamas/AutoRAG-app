import { isKeyViewLoopChord } from "../shared/key-view-loop";

/** The part of an Electron `Input` the guard reads. */
export interface KeyViewLoopInput {
	readonly type: string;
	readonly key: string;
	readonly control: boolean;
	readonly meta: boolean;
}

/** The part of `WebContents` the guard needs: its input event and which frame holds focus. */
export interface KeyViewLoopContents {
	on(event: "before-input-event", listener: (event: { preventDefault(): void }, input: KeyViewLoopInput) => void): unknown;
	readonly mainFrame: unknown;
	readonly focusedFrame: unknown;
}

/**
 * Keep ⌃⇥ / ⌃⇧⇥ from leaving a window while focus is inside a child frame.
 *
 * The page-level guard (`renderer/src/lib/key-view-loop-guard.ts`) covers the top document, but Quick Look renders
 * HTML, code, web archives, and legacy Office files in `sandbox=""` iframes. A key typed in one of those never reaches
 * the parent page, and the parent cannot listen inside an opaque-origin frame. So the main process drops the chord
 * before it reaches such a frame. Nothing inside those frames uses ⌃⇥, and focus stays where it was. Keys in the
 * top document are left alone, so the page still gets to answer them.
 */
export function guardKeyViewLoopInFrames(contents: KeyViewLoopContents): void {
	contents.on("before-input-event", (event, input) => {
		if (input.type !== "keyDown" || !isKeyViewLoopChord({ key: input.key, ctrl: input.control, meta: input.meta })) return;
		const focused = contents.focusedFrame;
		if (focused === null || focused === undefined || focused === contents.mainFrame) return;
		event.preventDefault();
	});
}
