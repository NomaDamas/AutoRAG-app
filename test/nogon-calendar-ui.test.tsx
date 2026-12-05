// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEMPLATE_BY_ID } from "../src/renderer/src/components/settings/datasourceTemplates";
import { SourceIcon } from "../src/renderer/src/components/settings/SourceIcon";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	vi.restoreAllMocks();
});

describe("Nogon and Calendar datasource templates and icons", () => {
	it("registers nogon and calendar templates with only the fields a person sets", () => {
		const nogon = TEMPLATE_BY_ID.nogon;
		expect(nogon).toBeDefined();
		expect(nogon?.label).toBe("Browser history");
		expect(nogon?.polling).toBe(false);
		expect(nogon?.fields).toEqual([]);

		const calendar = TEMPLATE_BY_ID.calendar;
		expect(calendar).toBeDefined();
		expect(calendar?.polling).toBe(false);
		expect(calendar?.fields.map((field) => [field.key, field.kind])).toEqual([["requireWriteConfirmation", "boolean"]]);
	});

	it("renders SVG icons for nogon, calendar, and apple-events", () => {
		act(() => {
			root.render(
				<div>
					<SourceIcon type="nogon" label="Browser history" />
					<SourceIcon type="calendar" label="Apple Calendar & Reminders" />
					<SourceIcon type="apple-events" label="Apple Events" />
				</div>,
			);
		});
		const icons = host.querySelectorAll("svg[role='img']");
		expect(icons.length).toBe(3);
	});
});

describe("AI Sessions (wombat) template and icon", () => {
	it("is registered as AI Sessions and offers only which agents to read", () => {
		const wombat = TEMPLATE_BY_ID.wombat;
		expect(wombat).toBeDefined();
		expect(wombat?.label).toBe("AI Sessions");
		expect(wombat?.polling).toBe(true);
		expect(wombat?.fields.map((field) => [field.key, field.kind])).toEqual([["agents", "stringList"]]);
	});

	it("never offers a field the librarian's wombat skill does not read", () => {
		const known = new Set(["agents", "sources", "includeSubagents", "includeEphemeral", "dataDir", "configPath", "binaryPath", "timeoutMs", "indexTimeoutMs", "maxBufferBytes", "env"]);
		for (const field of TEMPLATE_BY_ID.wombat?.fields ?? []) expect(known.has(field.key), field.key).toBe(true);
	});

	it("draws a glyph, not the first-letter fallback", () => {
		act(() => root.render(<SourceIcon type="wombat" label="AI Sessions" />));
		expect(host.querySelector("svg")).not.toBeNull();
	});
});
