/**
 * Live verification of "Keep this computer awake" for Remote Access: the real built app, the real Settings
 * switch, a real remote browser, and the operating system's own power assertions (`pmset -g assertions`).
 *
 * Run through the QA runner:
 *   bun run qa script test/remote-keep-awake.e2e.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { chromium } from "playwright";
import { finderWindow, launchFinder } from "../scripts/manual-qa/launch-finder.mjs";

const out = process.env.QA_OUT;
assert.ok(out, "Run this script through bun run qa script.");
await mkdir(out, { recursive: true });

const home = await mkdtemp(join(tmpdir(), "dazzi-keep-awake-home-"));
await mkdir(join(home, "Documents"), { recursive: true });
await writeFile(join(home, "Documents", "keep-awake-proof.txt"), "reachable while the host is held awake\n", "utf8");
const userDataDir = await mkdtemp(join(tmpdir(), "dazzi-keep-awake-data-"));
const locales = Object.fromEntries(
	await Promise.all(
		["en", "ko"].map(async (language) => [
			language,
			JSON.parse(await readFile(new URL(`../src/shared/i18n/locales/${language}.json`, import.meta.url), "utf8")),
		]),
	),
);
const en = locales.en.settingsCore.remote;
const ko = locales.ko.settingsCore.remote;

/** Power assertions the OS holds for `pid` that stop idle system sleep. macOS only; null elsewhere. */
function sleepAssertions(pid) {
	if (process.platform !== "darwin") return null;
	const text = execFileSync("pmset", ["-g", "assertions"], { encoding: "utf8" });
	return text
		.split("\n")
		.filter((line) => line.includes(`pid ${pid}(`) && /PreventUserIdleSystemSleep|NoIdleSleepAssertion/u.test(line));
}

async function until(label, predicate, timeoutMs = 15_000) {
	const deadline = Date.now() + timeoutMs;
	let last;
	while (Date.now() < deadline) {
		last = await predicate();
		if (last) return last;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error(`Timed out waiting for: ${label}`);
}

async function openRemoteSettings(page) {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.getByRole("button", { name: locales.en.places.settings, exact: true }).click();
	await page.locator(".settings-sidebar").getByRole("button", { name: locales.en.settingsCore.nav.remote, exact: true }).click();
	await expect(page.locator("h1.linear-title")).toHaveText(locales.en.settingsCore.nav.remote);
}

const log = [];
const note = (message) => {
	log.push(message);
	console.log(message);
};

let app = await launchFinder({ userDataDir, env: { HOME: home, USERPROFILE: home } });
let browser;
try {
	let pid = await app.evaluate(() => process.pid);
	let page = await finderWindow(app, 30_000);
	await openRemoteSettings(page);
	const access = page.getByRole("switch", { name: en.access, exact: true });
	const keepAwake = page.getByRole("switch", { name: en.keepAwake, exact: true });

	// 1. Fresh profile: remote access off, so no keep-awake row and no hold.
	await expect(access).toHaveAttribute("aria-checked", "false");
	await expect(keepAwake).toHaveCount(0);
	const baseline = sleepAssertions(pid)?.length ?? null;
	note(`baseline sleep assertions for the app: ${baseline}`);
	await page.locator(".settings-content-wrap").screenshot({ path: join(out, "01-remote-off.png") });

	// 2. Turn remote access on: the row appears, defaults on, and the OS now holds one more assertion.
	await access.click();
	await expect(keepAwake).toBeVisible({ timeout: 10_000 });
	await expect(keepAwake).toHaveAttribute("aria-checked", "true");
	await until("server serving", () => page.evaluate(async () => (await window.autorag.remote.status()).serving));
	if (baseline !== null) {
		const held = await until("OS assertion taken", () => (sleepAssertions(pid).length === baseline + 1 ? sleepAssertions(pid) : null));
		note(`held while serving: ${held.join(" | ").trim()}`);
	}
	await page.locator(".settings-content-wrap").screenshot({ path: join(out, "02-remote-on-keep-awake-on.png") });

	// 3. A real remote browser reaches the host while it is held.
	const status = await page.evaluate(() => window.autorag.remote.status());
	if (!existsSync(chromium.executablePath())) {
		execFileSync(process.execPath, ["./node_modules/playwright/cli.js", "install", "chromium"], { stdio: "inherit" });
	}
	browser = await chromium.launch({ headless: true });
	const remote = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
	await remote.goto(status.origin);
	await remote.locator(".sidebar").getByRole("button", { name: locales.en.places.documents, exact: true }).click();
	await expect(remote.locator('[role="row"]').filter({ hasText: "keep-awake-proof.txt" }).first()).toBeVisible({ timeout: 15_000 });
	await remote.screenshot({ path: join(out, "03-remote-browser-while-held.png") });
	note("remote browser listed the host's Documents folder while the hold was active");

	// 4. Opt out: the hold goes, the server keeps serving, and the choice is saved.
	await keepAwake.click();
	await expect(keepAwake).toHaveAttribute("aria-checked", "false");
	assert.equal(await page.evaluate(async () => (await window.autorag.settings.get()).remoteKeepAwake), false);
	if (baseline !== null) await until("OS assertion released", () => sleepAssertions(pid).length === baseline);
	assert.equal(await page.evaluate(async () => (await window.autorag.remote.status()).serving), true, "the server keeps serving without the hold");
	await page.locator(".settings-content-wrap").screenshot({ path: join(out, "04-keep-awake-off.png") });
	note("opting out released the hold while the server kept serving");

	// 5. Opt back in: held again.
	await keepAwake.click();
	await expect(keepAwake).toHaveAttribute("aria-checked", "true");
	if (baseline !== null) await until("OS assertion retaken", () => sleepAssertions(pid).length === baseline + 1);

	// 6. Korean layout of the same row.
	await page.evaluate(() => window.autorag.settings.set({ language: "ko" }));
	await expect(page.getByRole("switch", { name: ko.keepAwake, exact: true })).toBeVisible({ timeout: 10_000 });
	await page.locator(".settings-content-wrap").screenshot({ path: join(out, "05-ko.png") });
	assert.equal(await page.locator(".settings-content-wrap").evaluate((el) => el.scrollWidth > el.clientWidth), false, "no horizontal overflow in Korean");
	await page.evaluate(() => window.autorag.settings.set({ language: "en" }));

	// 7. Restart: the stored choice applies on launch, so the new process holds the OS awake without any click.
	await remote.close().catch(() => undefined);
	await app.close();
	app = await launchFinder({ userDataDir, env: { HOME: home, USERPROFILE: home } });
	pid = await app.evaluate(() => process.pid);
	page = await finderWindow(app, 30_000);
	await openRemoteSettings(page);
	await expect(page.getByRole("switch", { name: en.keepAwake, exact: true })).toHaveAttribute("aria-checked", "true", { timeout: 15_000 });
	await until("server serving after restart", () => page.evaluate(async () => (await window.autorag.remote.status()).serving));
	if (baseline !== null) {
		await until("hold applied on launch", () => sleepAssertions(pid).length === baseline + 1);
		note("a relaunched app took the hold on its own");
	}

	// 8. Turning remote access off releases the hold.
	await page.getByRole("switch", { name: en.access, exact: true }).click();
	await expect(page.getByRole("switch", { name: en.keepAwake, exact: true })).toHaveCount(0);
	if (baseline !== null) await until("hold released with remote access off", () => sleepAssertions(pid).length === baseline);
	await page.locator(".settings-content-wrap").screenshot({ path: join(out, "06-remote-off-again.png") });
	note("turning Remote Access off released the hold");
} finally {
	await browser?.close().catch(() => undefined);
	await app.close().catch(() => undefined);
	await writeFile(join(out, "notes.txt"), `${log.join("\n")}\n`, "utf8");
}
console.log("remote keep-awake live E2E passed");
