/**
 * The viewer adapter over a real relay: two app instances in one guest (each its own profile) join the same account on a
 * relay running on the host; one opens the other's screen.
 * - the screen gets the adapter from the viewer's own proxy;
 * - the window shows the seed-loader motion until the screen has drawn, then clears it;
 * - a press and a double click on the screen's toolbar reach this window's main process (move / zoom);
 * - shortcuts: a chord passes through when the page reads the viewer's keyboard, and is translated by action when the
 *   page behaves like an older Windows host (Cmd+C arrives as Ctrl+C).
 *
 * Start the relay on the host first:
 *   RELAY_HOST=0.0.0.0 RELAY_PORT=18797 RELAY_ALLOW_INSECURE_DEV_TOKENS=1 bun run src/local-server.ts   (Dazzi-landing-page/relay-worker)
 *   bun run qa script --vm --skip-build scripts/manual-qa/run-qa-remote-viewer-adapter.mjs
 */
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder } from "./launch-finder.mjs";

if (!process.env.QA_OUT) throw new Error("QA_OUT is required; run through bun run qa script --vm");
const evidence = process.env.QA_OUT;
mkdirSync(evidence, { recursive: true });
const notes = join(evidence, "notes.txt");
writeFileSync(notes, "");
const log = (line) => {
	console.log(line);
	appendFileSync(notes, `${line}\n`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const relayUrl = process.env.QA_RELAY_URL ?? "http://192.168.64.1:18797";
const accountToken = `dz_dev_acct-viewer-adapter-${Date.now()}`;

async function until(label, fn, timeoutMs = 60_000) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await fn().catch(() => null);
		if (value) return value;
		if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
		await sleep(500);
	}
}

async function start(name) {
	const root = mkdtempSync(join(homedir(), `dazzi-qa-adapter-${name}-`));
	const home = join(root, "home");
	mkdirSync(join(home, "Documents", `${name}-files`), { recursive: true });
	const app = await launchFinder({ userDataDir: join(root, "profile"), env: { HOME: home } });
	const win = await finderWindow(app);
	await win.waitForLoadState("domcontentloaded");
	await sleep(2500);
	await win.evaluate(({ relayUrl, accountToken }) => window.autorag.remoteRelay.connect({ relayUrl, accountToken }), { relayUrl, accountToken });
	return { app, win };
}

const viewer = await start("viewer");
const host = await start("host");
try {
	const hostId = await until("host online", async () => {
		const status = await host.win.evaluate(() => window.autorag.remoteRelay.status());
		return status.state === "online" ? status.deviceId : null;
	});
	await until("viewer sees host", async () => {
		const status = await viewer.win.evaluate(() => window.autorag.remoteRelay.status());
		return status.state === "online" && status.peers.some((peer) => peer.deviceId === hostId);
	});
	log(`RELAY_READY host=${hostId}`);

	await viewer.app.evaluate(({ ipcMain }) => {
		globalThis.__qaDrag = [];
		for (const channel of ["windowDrag:start", "windowDrag:end", "windowDrag:zoom"]) ipcMain.on(channel, () => globalThis.__qaDrag.push(channel));
	});

	const win = viewer.win;
	await win.locator("[data-testid^='sidebar-machine-dropdown']").first().click();
	await win.locator(`[data-testid='machine-option-${hostId}']`).first().click();
	// The motion can clear within moments on a fast link, so it is read in the same step that finds it.
	const loading = await until(
		"loading motion shown",
		() =>
			win.evaluate(() => {
				const overlay = document.querySelector("[data-testid='remote-machine-loading']");
				return overlay?.querySelector(".seed-loader") ? overlay.textContent : null;
			}),
		15_000,
	);
	await win.screenshot({ path: join(evidence, "01-connecting.png") });
	log(`LOADING_SHOWN text=${loading}`);

	const frame = await until("remote frame", async () => {
		const handle = await win.$(`iframe[data-peer-id='${hostId}']`);
		return handle === null ? null : handle.contentFrame();
	});
	await until("remote toolbar drawn", () => frame.evaluate(() => document.querySelector(".toolbar") !== null), 90_000);
	await until("loading motion cleared", async () => (await win.locator("[data-testid='remote-machine-loading']").count()) === 0, 20_000);
	await win.screenshot({ path: join(evidence, "02-remote-ready.png") });
	const injected = await frame.evaluate(() => document.querySelector("script[src='/__dazzi-viewer/shim.js']") !== null);
	log(`ADAPTER_INJECTED ${injected}`);
	assert.equal(injected, true, "the viewer adapter is on the remote screen");

	const frameBox = await (await win.$(`iframe[data-peer-id='${hostId}']`)).boundingBox();
	const spot = await frame.evaluate(() => {
		const regionAt = (node) => {
			for (let el = node; el !== null; el = el.parentElement) {
				const style = getComputedStyle(el);
				const region = String(style.getPropertyValue("-webkit-app-region") || style.webkitAppRegion || "").trim();
				if (region === "drag" || region === "no-drag") return region;
			}
			return "none";
		};
		const bar = document.querySelector(".toolbar").getBoundingClientRect();
		const y = bar.top + bar.height / 2;
		for (let x = bar.left + 4; x < bar.right; x += 6) {
			const hit = document.elementFromPoint(x, y);
			if (hit !== null && regionAt(hit) === "drag") return { x, y };
		}
		return null;
	});
	assert.ok(spot !== null, "the remote toolbar has a drag area");
	const x = frameBox.x + spot.x;
	const y = frameBox.y + spot.y;
	await win.mouse.move(x, y);
	await win.mouse.down();
	await sleep(200);
	await win.mouse.up();
	await sleep(300);
	await win.mouse.dblclick(x, y);
	await sleep(800);
	const dragIpc = await viewer.app.evaluate(() => globalThis.__qaDrag);
	log(`DRAG_IPC ${JSON.stringify(dragIpc)}`);
	assert.ok(dragIpc.includes("windowDrag:start"), "press on the remote toolbar reached the main process");
	assert.ok(dragIpc.includes("windowDrag:end"), "release reached the main process");
	assert.ok(dragIpc.includes("windowDrag:zoom"), "double click reached the main process");
	await viewer.app.evaluate(({ BrowserWindow }) => {
		const main = BrowserWindow.getAllWindows().find((w) => w.isVisible() && !w.webContents.getURL().includes("quick-look"));
		if (main?.isMaximized()) main.unmaximize();
	});

	const pressCmdC = async () => {
		await frame.evaluate(() => {
			window.__qaKeys = [];
			if (!window.__qaKeyListener) {
				window.__qaKeyListener = (event) => window.__qaKeys.push({ key: event.key, meta: event.metaKey, ctrl: event.ctrlKey });
				document.addEventListener("keydown", window.__qaKeyListener);
			}
			document.body.tabIndex = -1;
			document.body.focus();
		});
		await win.keyboard.press("Meta+KeyC");
		await sleep(300);
		return frame.evaluate(() => window.__qaKeys);
	};
	const sameOs = await pressCmdC();
	log(`KEYS_SAME_OS ${JSON.stringify(sameOs)}`);
	assert.ok(sameOs.some((k) => k.key.toLowerCase() === "c" && k.meta && !k.ctrl), "Cmd+C passes through when the page reads the viewer's keyboard");
	await frame.evaluate(() => {
		window.autorag.platform = "win32";
		delete window.autorag.viewerPlatform;
	});
	const olderWindows = await pressCmdC();
	log(`KEYS_OLDER_WINDOWS_HOST ${JSON.stringify(olderWindows)}`);
	assert.ok(olderWindows.some((k) => k.key.toLowerCase() === "c" && k.ctrl && !k.meta), "Cmd+C reaches an older Windows host as Ctrl+C");
	assert.ok(!olderWindows.some((k) => k.key.toLowerCase() === "c" && k.meta), "the untranslated Cmd+C does not reach the page");

	log("ALL_VIEWER_ADAPTER_CHECKS_PASSED");
} finally {
	await viewer.app.close().catch(() => undefined);
	await host.app.close().catch(() => undefined);
}
