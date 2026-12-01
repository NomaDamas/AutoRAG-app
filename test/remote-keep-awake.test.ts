import { describe, expect, it, vi } from "vitest";
import { createRemoteKeepAwake } from "../src/main/remote/keep-awake";

function blocker() {
	let next = 100;
	const start = vi.fn(() => next++);
	const stop = vi.fn<(id: number) => void>();
	return { start, stop, keepAwake: createRemoteKeepAwake({ start, stop }) };
}

describe("remote keep-awake", () => {
	it("holds the blocker while the server is serving and the setting is on", () => {
		const { start, keepAwake } = blocker();
		keepAwake.update({ serving: true, enabled: true });

		expect(start).toHaveBeenCalledTimes(1);
		expect(keepAwake.held).toBe(true);
	});

	it("takes one hold however many times the same state is reported", () => {
		const { start, stop, keepAwake } = blocker();
		for (let i = 0; i < 5; i++) keepAwake.update({ serving: true, enabled: true });

		expect(start).toHaveBeenCalledTimes(1);
		expect(stop).not.toHaveBeenCalled();
	});

	it("holds nothing while the server is not serving, even with the setting on", () => {
		const { start, keepAwake } = blocker();
		keepAwake.update({ serving: false, enabled: true });

		expect(start).not.toHaveBeenCalled();
		expect(keepAwake.held).toBe(false);
	});

	it("holds nothing when the setting is off, even while serving", () => {
		const { start, keepAwake } = blocker();
		keepAwake.update({ serving: true, enabled: false });

		expect(start).not.toHaveBeenCalled();
		expect(keepAwake.held).toBe(false);
	});

	it("releases exactly the id it took when serving stops", () => {
		const { stop, keepAwake } = blocker();
		keepAwake.update({ serving: true, enabled: true });
		keepAwake.update({ serving: false, enabled: true });

		expect(stop).toHaveBeenCalledTimes(1);
		expect(stop).toHaveBeenCalledWith(100);
		expect(keepAwake.held).toBe(false);
	});

	it("releases when the setting is turned off while serving, and takes a new hold when it is turned back on", () => {
		const { start, stop, keepAwake } = blocker();
		keepAwake.update({ serving: true, enabled: true });
		keepAwake.update({ serving: true, enabled: false });
		expect(stop).toHaveBeenCalledWith(100);
		expect(keepAwake.held).toBe(false);

		keepAwake.update({ serving: true, enabled: true });
		expect(start).toHaveBeenCalledTimes(2);
		expect(keepAwake.held).toBe(true);
		expect(stop).toHaveBeenCalledTimes(1);
	});

	it("never stops a hold it does not own", () => {
		const { stop, keepAwake } = blocker();
		keepAwake.update({ serving: false, enabled: false });
		keepAwake.update({ serving: false, enabled: true });
		keepAwake.release();

		expect(stop).not.toHaveBeenCalled();
	});

	it("release() drops the hold once, for app quit", () => {
		const { stop, keepAwake } = blocker();
		keepAwake.update({ serving: true, enabled: true });
		keepAwake.release();
		keepAwake.release();

		expect(stop).toHaveBeenCalledTimes(1);
		expect(keepAwake.held).toBe(false);
	});

	it("survives a blocker that cannot start, and retries on the next update", () => {
		const start = vi.fn<() => number>().mockImplementationOnce(() => {
			throw new Error("power api unavailable");
		});
		start.mockImplementation(() => 7);
		const stop = vi.fn<(id: number) => void>();
		const keepAwake = createRemoteKeepAwake({ start, stop });

		expect(() => keepAwake.update({ serving: true, enabled: true })).not.toThrow();
		expect(keepAwake.held).toBe(false);

		keepAwake.update({ serving: true, enabled: true });
		expect(keepAwake.held).toBe(true);
		keepAwake.release();
		expect(stop).toHaveBeenCalledWith(7);
	});

	it("survives a blocker that cannot stop, and does not keep a stale hold", () => {
		const stop = vi.fn<(id: number) => void>(() => {
			throw new Error("already stopped");
		});
		const keepAwake = createRemoteKeepAwake({ start: () => 1, stop });
		keepAwake.update({ serving: true, enabled: true });

		expect(() => keepAwake.update({ serving: false, enabled: true })).not.toThrow();
		expect(keepAwake.held).toBe(false);
	});
});
