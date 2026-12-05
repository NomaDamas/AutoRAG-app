/**
 * Remote-machine fixes, in the real app:
 * 1. A settings save leaves the loopback remote host (and its token) running, so a relay peer's screen is never sent
 *    back to the pairing gate.
 * 2. A remote file's Quick Look opens at once in a loading state (seed loader + shimmer), not "Invalid preview path".
 * 3. A remote machine's screen (an iframe) reports a press on its toolbar's drag area to the parent, and the window
 *    zooms on the parent's request, so the window moves even though Electron ignores drag areas inside an iframe.
 *
 *   bun run qa script --vm --skip-build scripts/manual-qa/run-qa-remote-fixes-wave2.mjs
 */
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder, quickLookPages } from "./launch-finder.mjs";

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
const home = mkdtempSync(join(homedir(), "dazzi-qa-remote-wave2-"));
mkdirSync(join(home, "Documents"), { recursive: true });

const app = await launchFinder({ env: { HOME: home } });
try {
	const win = await finderWindow(app);
	await win.waitForLoadState("domcontentloaded");
	await sleep(2500);

	// 1. A settings save must not stop the loopback host the relay serves through.
	const before = await win.evaluate(() => window.autorag.remote.start());
	assert.equal(before.serving, true, "loopback remote host serving");
	await win.evaluate(async () => {
		const current = await window.autorag.settings.get();
		await window.autorag.settings.set({ appearance: current.appearance === "dark" ? "light" : "dark" });
		await window.autorag.settings.set({ appearance: current.appearance });
	});
	await sleep(1500);
	const after = await win.evaluate(() => window.autorag.remote.status());
	log(`HOST_AFTER_SAVE serving=${after.serving} sameToken=${after.origin === before.origin}`);
	assert.equal(after.serving, true, "host still serving after a settings save");
	assert.equal(after.origin, before.origin, "token unchanged after a settings save");

	// 3. Drag reporting from a remote screen frame: the frame is the app's own UI served by the remote host. In the app a
	// relay peer's proxy adds the access token to every request (the frame's cookie is cross-site); do the same here.
	const hostToken = new URL(after.origin).searchParams.get("token") ?? "";
	const hostBase = new URL(after.origin).origin;
	await win.route(`${hostBase}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-remote-token": hostToken } }));
	win.on("console", (message) => {
		if (message.type() === "error") log(`CONSOLE ${message.text().slice(0, 300)}`);
	});
	win.on("pageerror", (error) => log(`PAGEERROR ${String(error).slice(0, 300)}`));
	await win.evaluate((origin) => {
		window.__dragMessages = [];
		window.addEventListener("message", (event) => {
			if (typeof event.data?.type === "string" && event.data.type.startsWith("dazzi:window-")) window.__dragMessages.push(event.data.type);
		});
		const frame = document.createElement("iframe");
		frame.id = "qa-remote-frame";
		frame.src = origin;
		frame.style.cssText = "position:fixed;left:0;top:0;width:1000px;height:640px;border:0;z-index:2147483647;background:white";
		document.body.append(frame);
	}, after.origin);
	const handle = await win.waitForSelector("#qa-remote-frame");
	let inner = null;
	let toolbarFound = false;
	for (let i = 0; i < 60 && !toolbarFound; i++) {
		await sleep(1000);
		inner = await handle.contentFrame();
		toolbarFound = inner !== null && (await inner.evaluate(() => document.querySelector(".toolbar") !== null).catch(() => false));
	}
	if (!toolbarFound) {
		await win.screenshot({ path: join(evidence, "00-remote-frame-missing-toolbar.png") });
		const dump = inner === null ? "(no frame)" : await inner.evaluate(() => `${location.href} :: ${document.title} :: ${(document.body?.innerText ?? "").slice(0, 600)}`).catch((error) => String(error));
		log(`FRAME_DUMP ${dump}`);
		throw new Error("remote screen frame never drew its toolbar");
	}
	await sleep(1000);
	const spot = await inner.evaluate(() => {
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
	log(`DRAG_SPOT ${JSON.stringify(spot)}`);
	assert.ok(spot !== null, "the remote screen's toolbar has a drag area");
	await win.screenshot({ path: join(evidence, "01-remote-frame-toolbar.png") });
	await win.mouse.move(spot.x, spot.y);
	await win.mouse.down();
	await sleep(200);
	await win.mouse.up();
	await sleep(300);
	await win.mouse.dblclick(spot.x, spot.y);
	await sleep(300);
	const messages = await win.evaluate(() => window.__dragMessages);
	log(`DRAG_MESSAGES ${JSON.stringify(messages)}`);
	assert.ok(messages.includes("dazzi:window-drag-start"), "press on the drag area reported");
	assert.ok(messages.includes("dazzi:window-drag-end"), "release reported");
	assert.ok(messages.includes("dazzi:window-zoom"), "double click reported");
	const maximizedBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible() && !w.webContents.getURL().includes("quick-look"))?.isMaximized());
	await win.evaluate(() => window.autorag.windowDrag.zoom());
	await sleep(800);
	const maximizedAfter = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible() && !w.webContents.getURL().includes("quick-look"))?.isMaximized());
	log(`WINDOW_ZOOM before=${maximizedBefore} after=${maximizedAfter}`);
	assert.notEqual(maximizedAfter, maximizedBefore, "windowDrag.zoom toggles the window");
	await win.evaluate(() => window.autorag.windowDrag.zoom());
	await win.evaluate(() => document.getElementById("qa-remote-frame")?.remove());

	// 2. Quick Look for a remote (Windows) path opens in its loading state.
	await win.evaluate(() =>
		window.autorag.preview.show({ path: "C:\\Users\\dongkyu3\\Documents\\report.pdf", name: "report.pdf", kind: "file", loading: true }, null),
	);
	let ql = null;
	for (let i = 0; i < 40 && ql === null; i++) {
		await sleep(250);
		ql = (await quickLookPages(app))[0] ?? null;
	}
	assert.ok(ql !== null, "Quick Look window exists");
	await ql.locator("[data-testid='quicklook-loading']").waitFor({ timeout: 10_000 });
	const qlState = await ql.evaluate(() => ({
		seed: document.querySelector("[data-testid='quicklook-loading'] .seed-loader") !== null,
		shimmer: document.querySelector("[data-testid='quicklook-loading'] .shimmer")?.textContent ?? null,
		text: document.body.textContent ?? "",
	}));
	log(`QL_LOADING seed=${qlState.seed} shimmer=${qlState.shimmer} invalid=${/Invalid preview path|올바르지/.test(qlState.text)}`);
	await ql.screenshot({ path: join(evidence, "02-quicklook-loading.png") });
	assert.equal(qlState.seed, true, "seed loader shown");
	assert.equal(qlState.shimmer, "report.pdf", "file name shimmers");
	assert.equal(/Invalid preview path|올바르지/.test(qlState.text), false, "no invalid-path error");

	log("ALL_REMOTE_WAVE2_CHECKS_PASSED");
} finally {
	await app.close().catch(() => undefined);
}
