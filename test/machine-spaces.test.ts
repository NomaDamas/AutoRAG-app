import { describe, expect, it } from "vitest";
import {
	buildMachineSpaces,
	stepMachineIndex,
	accumulateHorizontalSwipe,
	LOCAL_MACHINE_ID,
	withReconnectingMachine,
	touchMountedFrame,
	removeMountedFrame,
} from "../src/renderer/src/state/machine-spaces";
import type { RemoteRelayStatus } from "../src/shared/remote-relay-contract";

function relayStatus(peers: RemoteRelayStatus["peers"]): RemoteRelayStatus {
	return {
		enabled: true,
		state: "online",
		relayUrl: "https://relay.dazziapp.com",
		error: null,
		deviceId: "local-dev",
		deviceName: "Jeffrey Mac Studio",
		fingerprint: "aaaa bbbb",
		gatewayId: "gw-local",
		peers,
		agentTokens: [],
		pairing: null,
		mcpEndpoint: "https://relay.dazziapp.com/agent/gw-local/mcp",
		searchEndpoint: "https://relay.dazziapp.com/agent/gw-local/api/search",
		aiAppEndpoint: "https://relay.dazziapp.com/agent/gw-local/ai",
		aiAppMode: "pii-redacted",
	};
}

describe("machine-spaces", () => {
	it("always places local machine first followed by online same-account peers", () => {
		const spaces = buildMachineSpaces(
			relayStatus([
				{ deviceId: "peer-1", deviceName: "MacBook Pro", platform: "darwin", idPub: "p1", fingerprint: "1111", secure: true },
				{ deviceId: "peer-2", deviceName: "Office PC", platform: "win32", idPub: "p2", fingerprint: "2222", secure: false },
			]),
			"This Mac",
		);
		expect(spaces.map((s) => s.id)).toEqual([LOCAL_MACHINE_ID, "peer-1", "peer-2"]);
		expect(spaces[0]?.name).toBe("Jeffrey Mac Studio");
		expect(spaces[0]?.kind).toBe("local");
		expect(spaces[1]?.kind).toBe("remote");
		expect(spaces[2]?.platform).toBe("win32");
	});

	it("prefers a peer's user-set alias over its raw deviceName", () => {
		const spaces = buildMachineSpaces(
			relayStatus([{ deviceId: "peer-1", deviceName: "DESKTOP-XYZ", alias: "Windows 작업실", platform: "win32", idPub: "p1", fingerprint: "1111", secure: true }]),
			"This Mac",
		);
		expect(spaces[1]?.name).toBe("Windows 작업실");
	});
});

describe("touchMountedFrame / removeMountedFrame (LRU keep-alive pool)", () => {
	it("promotes an already-mounted peer without duplicating or evicting, and evicts the LRU peer above max", () => {
		let pool = touchMountedFrame([], "p1", "http://127.0.0.1:1001", 2).next;
		pool = touchMountedFrame(pool, "p2", "http://127.0.0.1:1002", 2).next;
		const promoted = touchMountedFrame(pool, "p1", "http://127.0.0.1:1001", 2);
		expect(promoted.evicted).toEqual([]);
		expect(promoted.next.map((f) => f.id)).toEqual(["p2", "p1"]);

		const added = touchMountedFrame(promoted.next, "p3", "http://127.0.0.1:1003", 2);
		expect(added.evicted.map((f) => f.id)).toEqual(["p2"]);
		expect(added.next.map((f) => f.id)).toEqual(["p1", "p3"]);

		const afterRemove = removeMountedFrame(added.next, "p1");
		expect(afterRemove.map((f) => f.id)).toEqual(["p3"]);
	});

	it("keeps the selected remote machine, offline, while it reconnects, and only that one", () => {
		const online = buildMachineSpaces(
			relayStatus([{ deviceId: "peer-1", deviceName: "MacBook Pro", platform: "darwin", idPub: "p1", fingerprint: "1111", secure: true }]),
			"This Mac",
		);
		const held = online[1] ?? null;
		const dropped = buildMachineSpaces(relayStatus([]), "This Mac");

		const during = withReconnectingMachine(dropped, "peer-1", held);
		expect(during.map((s) => [s.id, s.online])).toEqual([
			[LOCAL_MACHINE_ID, true],
			["peer-1", false],
		]);
		expect(withReconnectingMachine(online, "peer-1", held)).toBe(online);
		expect(withReconnectingMachine(dropped, LOCAL_MACHINE_ID, held)).toBe(dropped);
		expect(withReconnectingMachine(dropped, "peer-1", null)).toBe(dropped);
	});

	it("clamps stepMachineIndex at boundaries", () => {
		expect(stepMachineIndex(0, 3, -1)).toBe(0);
		expect(stepMachineIndex(0, 3, 1)).toBe(1);
		expect(stepMachineIndex(2, 3, 1)).toBe(2);
		expect(stepMachineIndex(2, 3, -1)).toBe(1);
	});

	it("ignores vertical scrolls and triggers once horizontal swipe passes threshold", () => {
		const vertical = accumulateHorizontalSwipe(0, 10, 40, 48);
		expect(vertical).toEqual({ nextAccumulated: 0, step: 0 });

		const partial = accumulateHorizontalSwipe(0, 25, 2, 48);
		expect(partial).toEqual({ nextAccumulated: 25, step: 0 });

		const triggered = accumulateHorizontalSwipe(25, 30, 3, 48);
		expect(triggered).toEqual({ nextAccumulated: 0, step: 1 });

		const leftTriggered = accumulateHorizontalSwipe(-20, -35, 0, 48);
		expect(leftTriggered).toEqual({ nextAccumulated: 0, step: -1 });
	});
});
