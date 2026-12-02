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
	it.each(['"분기 보고서"와 일치하는 파일이 없습니다', "빈 폴더", "최근에 연 파일이 없습니다", '"업무" 태그가 붙은 항목이 없습니다'])(
		"centres %s on its own, with no sunflower (the empty inspector beside it draws the one sunflower)",
		(text) => {
			act(() => root.render(<ListEmpty text={text} />));
			const empty = container.querySelector(".list__empty");
			expect(empty?.querySelector("img")).toBeNull();
			expect(empty?.textContent).toBe(text);
		},
	);
});
