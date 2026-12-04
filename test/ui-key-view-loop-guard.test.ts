// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { guardKeyViewLoop } from "../src/renderer/src/lib/key-view-loop-guard";

describe("guardKeyViewLoop (every page)", () => {
	let dispose: (() => void) | undefined;
	afterEach(() => {
		dispose?.();
		dispose = undefined;
		document.body.innerHTML = "";
	});

	function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
		const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true, ...init });
		target.dispatchEvent(event);
		return event;
	}

	it("marks ⌃⇥ handled even when a component stops it on the way up, and lets it travel on", () => {
		dispose = guardKeyViewLoop(window);
		const dialog = document.createElement("div");
		const field = document.createElement("input");
		dialog.append(field);
		document.body.append(dialog);
		dialog.addEventListener("keydown", (event) => event.stopPropagation());
		const seenByField = vi.fn();
		field.addEventListener("keydown", seenByField);

		const forward = press(field, { ctrlKey: true });
		const backward = press(field, { ctrlKey: true, shiftKey: true });

		expect(forward.defaultPrevented).toBe(true);
		expect(backward.defaultPrevented).toBe(true);
		expect(seenByField).toHaveBeenCalledTimes(2);
	});

	it("covers a key typed mid-composition too", () => {
		dispose = guardKeyViewLoop(window);
		expect(press(document.body, { ctrlKey: true, isComposing: true }).defaultPrevented).toBe(true);
	});

	it("leaves plain Tab, ⌘⇥, and other ⌃ keys to the page", () => {
		dispose = guardKeyViewLoop(window);
		expect(press(document.body, {}).defaultPrevented).toBe(false);
		expect(press(document.body, { shiftKey: true }).defaultPrevented).toBe(false);
		expect(press(document.body, { ctrlKey: true, metaKey: true }).defaultPrevented).toBe(false);
		expect(press(document.body, { key: "a", ctrlKey: true }).defaultPrevented).toBe(false);
	});

	it("stops guarding once disposed", () => {
		guardKeyViewLoop(window)();
		expect(press(document.body, { ctrlKey: true }).defaultPrevented).toBe(false);
	});
});
