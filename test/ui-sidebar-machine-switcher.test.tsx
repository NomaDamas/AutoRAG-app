// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppLanguage } from "../src/shared/i18n";
import { SidebarMachineHeader, SidebarMachineBar } from "../src/renderer/src/components/SidebarMachineSwitcher";
import { MobileMachineSwitcher } from "../src/renderer/src/mobile/MobileMachineSwitcher";
import type { MachineSpace } from "../src/renderer/src/state/machine-spaces";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const SPACES: readonly MachineSpace[] = [
	{ id: "local", kind: "local", name: "Mac Studio", platform: "darwin", online: true, accentIndex: 0 },
	{ id: "peer-1", kind: "remote", name: "MacBook Pro", platform: "darwin", fingerprint: "1111 2222", online: true, accentIndex: 1 },
	{ id: "peer-2", kind: "remote", name: "Office Windows", platform: "win32", fingerprint: "3333 4444", online: true, accentIndex: 2 },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
	await setAppLanguage("en");
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => {
		root.unmount();
	});
	container.remove();
});

describe("SidebarMachineSwitcher (Arc Browser style)", () => {
	it("renders active machine indicator at top and switches via bottom space buttons", async () => {
		const onSelect = vi.fn();
		await act(async () => {
			root.render(
				<div>
					<SidebarMachineHeader machines={SPACES} activeId="peer-1" onSelect={onSelect} />
					<SidebarMachineBar machines={SPACES} activeId="peer-1" onSelect={onSelect} />
				</div>,
			);
		});

		expect(container.querySelector("[data-testid='sidebar-machine-header']")?.textContent).toContain("MacBook Pro");
		const targetBtn = container.querySelector("[data-testid='machine-space-btn-peer-2']") as HTMLButtonElement;
		expect(targetBtn).not.toBeNull();
		await act(async () => {
			targetBtn.click();
		});
		expect(onSelect).toHaveBeenCalledWith("peer-2");
	});
});

describe("MobileMachineSwitcher", () => {
	it("fetches /relay/machines and calls POST /relay/switch/:gatewayId when switching", async () => {
		const fetchMock = vi.fn(async (url: string) => {
			if (url === "/relay/machines") {
				return new Response(
					JSON.stringify({
						currentGatewayId: "gw-1",
						machines: [
							{ gatewayId: "gw-1", deviceId: "d1", deviceName: "Mac Studio", platform: "darwin", online: true },
							{ gatewayId: "gw-2", deviceId: "d2", deviceName: "MacBook Pro", platform: "darwin", online: true },
						],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ ok: true, gatewayId: "gw-2" }), { status: 200 });
		});
		const onSwitched = vi.fn();

		await act(async () => {
			root.render(<MobileMachineSwitcher fetchFn={fetchMock as unknown as typeof fetch} onSwitched={onSwitched} />);
		});

		expect(container.textContent).toContain("Mac Studio");
		const btn = container.querySelector("[data-testid='mobile-machine-btn-gw-2']") as HTMLButtonElement;
		expect(btn).not.toBeNull();
		await act(async () => {
			btn.click();
		});
		expect(fetchMock).toHaveBeenCalledWith("/relay/switch/gw-2", { method: "POST" });
		expect(onSwitched).toHaveBeenCalledWith("gw-2");
	});
});
