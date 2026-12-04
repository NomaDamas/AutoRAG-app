import { describe, expect, it, vi } from "vitest";
import { guardKeyViewLoopInFrames, type KeyViewLoopInput } from "../src/main/key-view-loop-guard";
import { isKeyViewLoopChord } from "../src/shared/key-view-loop";

describe("the key-view-loop chord", () => {
	it("is ⌃⇥ with or without ⇧ or ⌥, and nothing with ⌘ or without ⌃", () => {
		expect(isKeyViewLoopChord({ key: "Tab", ctrl: true, meta: false })).toBe(true);
		expect(isKeyViewLoopChord({ key: "Tab", ctrl: false, meta: false })).toBe(false);
		expect(isKeyViewLoopChord({ key: "Tab", ctrl: true, meta: true })).toBe(false);
		expect(isKeyViewLoopChord({ key: "a", ctrl: true, meta: false })).toBe(false);
	});
});

describe("guardKeyViewLoopInFrames (main process)", () => {
	function contents(focusedFrame: unknown) {
		const mainFrame = { name: "main" };
		let listener: ((event: { preventDefault(): void }, input: KeyViewLoopInput) => void) | undefined;
		const fake = {
			mainFrame,
			focusedFrame: focusedFrame === "main" ? mainFrame : focusedFrame,
			on: (_name: "before-input-event", next: typeof listener) => {
				listener = next;
				return fake;
			},
		};
		guardKeyViewLoopInFrames(fake);
		return (input: Partial<KeyViewLoopInput>): boolean => {
			const preventDefault = vi.fn();
			listener?.({ preventDefault }, { type: "keyDown", key: "Tab", control: true, meta: false, ...input });
			return preventDefault.mock.calls.length > 0;
		};
	}

	it("drops ⌃⇥ while focus is inside a child frame, where the page cannot hear it", () => {
		const send = contents({ name: "sandboxed preview" });
		expect(send({})).toBe(true);
		expect(send({ type: "keyUp" })).toBe(false);
		expect(send({ control: false })).toBe(false);
		expect(send({ meta: true })).toBe(false);
	});

	it("leaves the top document's keys to the page, which answers ⌃⇥ itself", () => {
		expect(contents("main")({})).toBe(false);
		expect(contents(null)({})).toBe(false);
	});
});
