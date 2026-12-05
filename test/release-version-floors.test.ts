import { describe, expect, it } from "vitest";
import { readLibrarianRequirements } from "../scripts/release/pins.mjs";
import { assertVersionFloor, compareVersions, VERSION_FLOORS } from "../scripts/release/version-floors.mjs";

describe("compareVersions", () => {
	it("orders dotted versions by number, not by text", () => {
		expect(compareVersions("0.4.12", "0.4.9")).toBeGreaterThan(0);
		expect(compareVersions("0.4.9", "0.4.12")).toBeLessThan(0);
		expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
	});

	it("treats a missing part as zero and equal versions as equal", () => {
		expect(compareVersions("1.2", "1.2.0")).toBe(0);
		expect(compareVersions("0.4.12", "0.4.12")).toBe(0);
	});
});

describe("assertVersionFloor", () => {
	it("accepts the floor itself and anything newer", () => {
		expect(() => assertVersionFloor("minsync", "0.5.1", "0.5.1")).not.toThrow();
		expect(() => assertVersionFloor("minsync", "0.6.0", "0.5.1")).not.toThrow();
	});

	it("refuses an older release and names the tool, the version and the floor", () => {
		expect(() => assertVersionFloor("minsync", "0.5.0", "0.5.1")).toThrow(/minsync 0\.5\.0 is below the required 0\.5\.1/u);
	});
});

describe("VERSION_FLOORS", () => {
	const librarian = readLibrarianRequirements();

	it("derives minsync and dupey floors directly from the pinned @autorag/librarian", () => {
		expect(VERSION_FLOORS.minsync).toBe(librarian.minsync);
		expect(VERSION_FLOORS.dupey).toBe(librarian.dupey);
		expect(VERSION_FLOORS.jikji).toBe(librarian.jikji);
		expect(compareVersions("0.7.0", VERSION_FLOORS.minsync)).toBeLessThan(0);
		expect(compareVersions("0.3.1", VERSION_FLOORS.dupey)).toBeLessThan(0);
		expect(() => assertVersionFloor("dupey", "0.3.1", VERSION_FLOORS.dupey)).toThrow(/dupey 0\.3\.1 is below the required 0\.3\.2/u);
	});

	it("keeps mailcrawl at 0.3.0+ for local mail archive indexing and lazykatok at 0.3.3+ for the embedding daemon", () => {
		expect(VERSION_FLOORS["@nomadamas/mailcrawl"]).toBe("0.3.0");
		expect(VERSION_FLOORS.lazykatok).toBe("0.3.3");
	});

	it("keeps wombat at 0.1.3+: it is the first release that follows MinSync's own defaults and needs minsync 0.7.3", () => {
		expect(VERSION_FLOORS.wombat).toBe("0.1.3");
		expect(compareVersions("0.1.2", VERSION_FLOORS.wombat)).toBeLessThan(0);
		expect(compareVersions("0.1.3", VERSION_FLOORS.wombat)).toBeGreaterThanOrEqual(0);
		expect(() => assertVersionFloor("wombat", "0.1.2", VERSION_FLOORS.wombat)).toThrow(/wombat 0\.1\.2 is below the required 0\.1\.3/u);
	});
});
