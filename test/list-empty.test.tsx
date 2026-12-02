// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ListEmpty } from "../src/renderer/src/components/ListEmpty";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

describe("ListEmpty", () => {
	it("draws the grey sunflower above a search that found nothing, and keeps the text as the block's only text", () => {
		act(() => root.render(<ListEmpty text={'"분기 보고서"와 일치하는 파일이 없습니다'} searching />));
		const empty = container.querySelector(".list__empty");
		expect(empty?.querySelectorAll("img[aria-hidden='true']")).toHaveLength(2);
		expect(empty?.textContent).toBe('"분기 보고서"와 일치하는 파일이 없습니다');
	});

	it("keeps an empty folder a plain line", () => {
		act(() => root.render(<ListEmpty text="빈 폴더" searching={false} />));
		const empty = container.querySelector(".list__empty");
		expect(empty?.querySelector("img")).toBeNull();
		expect(empty?.textContent).toBe("빈 폴더");
	});
});
