import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "node_modules");

/** Installed copies of `name` (a scoped package) in `modules` and in every nested node_modules below it. */
function copiesOf(name: string, modules = root): string[] {
	const found = existsSync(join(modules, name)) ? [join(modules, name)] : [];
	for (const entry of readdirSync(modules, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const packages = entry.name.startsWith("@") ? readdirSync(join(modules, entry.name)).map((child) => join(modules, entry.name, child)) : [join(modules, entry.name)];
		for (const directory of packages) {
			const nested = join(directory, "node_modules");
			if (existsSync(nested)) found.push(...copiesOf(name, nested));
		}
	}
	return found;
}

describe("pi runtime", () => {
	// Module state (the provider registry) is per copy: a second copy of pi-ai means a provider
	// registered through the app is invisible to the librarian (AutoRAG-app#225).
	it.each(["@earendil-works/pi-ai", "@earendil-works/pi-coding-agent", "@earendil-works/pi-agent-core"])("installs %s once", (name) => {
		// `relative` uses the platform separator; the package name always uses `/`.
		expect(copiesOf(name).map((copy) => relative(root, copy).split(sep).join("/"))).toEqual([name]);
	});
});

describe("pi versions", () => {
	// The app imports pi and typebox itself, so its own pins must equal the librarian's. A looser or older
	// pin installs a second copy or a different schema runtime beside the librarian's, and the agent
	// factories then disagree about tool and model shapes (the faux-model customizer tests fail first).
	const read = (file: string): { dependencies?: Record<string, string> } => JSON.parse(readFileSync(join(import.meta.dirname, "..", file), "utf8"));
	const app = read("package.json").dependencies ?? {};
	const librarian = read(join(".upstream", "librarian-package", "package.json")).dependencies ?? {};

	it.each(["@earendil-works/pi-ai", "@earendil-works/pi-coding-agent", "typebox"])("pins %s to the version the librarian ships", (name) => {
		expect(librarian[name]).toBeDefined();
		expect(app[name]).toBe(librarian[name]?.replace(/^\^/u, ""));
	});
});
