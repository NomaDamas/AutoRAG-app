import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acquireRefreshLock, isRefreshLockHeld } from "../src/main/refresh-lock";

describe("isRefreshLockHeld", () => {
	const path = join(mkdtempSync(join(tmpdir(), "lock-held-")), "refresh.lock");

	it("is false without a lock file", () => {
		expect(isRefreshLockHeld(path)).toBe(false);
	});

	it("is true while a live holder beats, false once it releases, and never takes the lock", () => {
		const lock = acquireRefreshLock(path, { owner: "test", heartbeatMs: 0 });
		expect(isRefreshLockHeld(path)).toBe(true);
		if ("release" in lock) lock.release();
		expect(isRefreshLockHeld(path)).toBe(false);
	});

	it("is false for a holder whose process is gone", () => {
		writeFileSync(path, JSON.stringify({ pid: 999_999, startedAt: new Date().toISOString(), owner: "x", heartbeatAt: new Date().toISOString() }));
		expect(isRefreshLockHeld(path, { isAlive: () => false })).toBe(false);
	});
});
