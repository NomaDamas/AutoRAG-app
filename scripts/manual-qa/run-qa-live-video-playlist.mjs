/**
 * Manual QA (live, end to end) — right-click videos in the Finder to play them as a playlist.
 *
 * Builds clips with the system ffmpeg in a QA root, drives the production build
 * (`bun run build` first) with the mouse the way a person would, and checks
 * what each window really shows:
 *
 *   - a row that is not a video offers no playlist item.
 *   - ⌘-clicking three videos and a text file, then right-clicking one of the
 *     videos, offers "Play as Playlist (3)" and no "Add to Playlist" while no
 *     player is open; choosing it opens the player on the right-clicked video
 *     with the three videos in the listing's order, and it plays.
 *   - with the player open, right-clicking another video offers "Add to
 *     Playlist (1)"; choosing it appends the video and keeps the playing one.
 *   - closing the player takes "Add to Playlist" out of the menu again.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { isMac } from "./platform.mjs";

if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
	console.log("SKIP  ffmpeg is not installed");
	process.exit(0);
}

const EVIDENCE = process.argv[2] ?? process.env.QA_OUT ?? join(ROOT, ".omo", "evidence", "live-video-playlist");
mkdirSync(EVIDENCE, { recursive: true });
/** Hang ceilings, not speed gates. */
const OPEN_MS = 30_000;
const PLAY_MS = 60_000;

const results = [];
function check(label, pass, detail = "") {
	results.push({ label, pass });
	console.log(`${pass ? "PASS" : "FAIL"}  ${label}${detail === "" ? "" : `  (${detail})`}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function poll(read, accept, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	let value = await read();
	while (!accept(value) && Date.now() < deadline) {
		await sleep(50);
		value = await read();
	}
	return value;
}

const root = mkdtempSync(join(tmpdir(), "autorag-live-playlist-"));
const userDataDir = mkdtempSync(join(tmpdir(), "autorag-live-playlist-data-"));
const clip = (name, seconds) =>
	execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=320x180:rate=24:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", join(root, name)]);
const meta = isMac ? "Meta" : "Control";

try {
	clip("One.mp4", 20);
	clip("Two.mp4", 20);
	clip("Three.mov", 20);
	clip("Four.mp4", 20);
	writeFileSync(join(root, "notes.txt"), "not a video");

	const app = await launchFinder({ userDataDir, env: { AUTORAG_QA_ROOT: root, AUTORAG_SKIP_DUPEY_CHECK: "1" } });
	try {
		const main = await finderWindow(app, OPEN_MS);
		const row = (name) => main.getByRole("row", { name: new RegExp(name.replace(/\./g, "\\.")) }).first();
		await row("One.mp4").waitFor({ timeout: 60_000 });
		const menuItems = async () => {
			await main.waitForSelector('[role="menuitem"]');
			return main.locator('[role="menuitem"]').allInnerTexts();
		};
		const closeMenu = async () => {
			await main.keyboard.press("Escape");
			await main.waitForSelector('[role="menuitem"]', { state: "detached" });
		};

		await row("notes.txt").click({ button: "right" });
		const plain = await menuItems();
		check("a row that is not a video offers no playlist item", !plain.some((label) => /Playlist/.test(label)), plain.join(" | "));
		await closeMenu();

		await row("One.mp4").click();
		await row("Three.mov").click({ modifiers: [meta] });
		await row("notes.txt").click({ modifiers: [meta] });
		await row("Two.mp4").click({ modifiers: [meta] });
		await row("Two.mp4").click({ button: "right" });
		const selection = await menuItems();
		await main.screenshot({ path: join(EVIDENCE, "01-menu-play.png") });
		check("the menu offers Play as Playlist for the three videos", selection.some((label) => /^Play as Playlist \(3\)/.test(label)), selection.join(" | "));
		check("no Add to Playlist while no player is open", !selection.some((label) => /^Add to Playlist/.test(label)));
		await main.getByRole("menuitem", { name: /^Play as Playlist \(3\)/ }).click();

		const player = await poll(async () => (await app.windows()).find((page) => page.url().includes("player.html")) ?? null, (page) => page !== null, OPEN_MS);
		check("the player window opens", player !== null);
		if (player === null) throw new Error("no player window");
		const state = () =>
			player
				.evaluate(() => {
					const video = document.querySelector("video");
					return {
						title: document.title,
						rows: [...document.querySelectorAll(".player-playlist li[draggable]")].map((item) => (item.textContent ?? "").replace(/^\d+/, "")),
						time: video?.currentTime ?? 0,
						paused: video?.paused ?? true,
						width: video?.videoWidth ?? 0,
					};
				})
				.catch(() => null);
		const started = await poll(state, (now) => now?.title === "Two.mp4" && now.paused === false && now.time > 0.5, PLAY_MS);
		check("it starts on the right-clicked video and plays it", started?.title === "Two.mp4" && started.paused === false && started.width > 0, JSON.stringify(started));
		check("the playlist holds the three videos in the listing's order", JSON.stringify(started?.rows) === JSON.stringify(["One.mp4", "Three.mov", "Two.mp4"]), JSON.stringify(started?.rows));
		await player.mouse.move(300, 300);
		await player.screenshot({ path: join(EVIDENCE, "02-player-opened.png") });

		await main.bringToFront();
		await row("Four.mp4").click();
		await row("Four.mp4").click({ button: "right" });
		const withPlayer = await menuItems();
		await main.screenshot({ path: join(EVIDENCE, "03-menu-add.png") });
		check("with the player open the menu offers Add to Playlist", withPlayer.some((label) => /^Add to Playlist \(1\)/.test(label)), withPlayer.join(" | "));
		await main.getByRole("menuitem", { name: /^Add to Playlist \(1\)/ }).click();
		const appended = await poll(state, (now) => (now?.rows.length ?? 0) === 4, 8000);
		check("Add to Playlist appends the video and keeps the playing one", JSON.stringify(appended?.rows) === JSON.stringify(["One.mp4", "Three.mov", "Two.mp4", "Four.mp4"]) && appended?.title === "Two.mp4", JSON.stringify(appended));
		await player.mouse.move(300, 300);
		await player.screenshot({ path: join(EVIDENCE, "04-player-appended.png") });

		await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes("player.html"))?.close());
		await poll(async () => (await app.windows()).some((page) => page.url().includes("player.html")), (open) => open === false, 5000);
		await row("One.mp4").click();
		await row("One.mp4").click({ button: "right" });
		const closed = await poll(menuItems, (labels) => !labels.some((label) => /^Add to Playlist/.test(label)), 5000);
		check("after the player closes the menu drops Add to Playlist", !closed.some((label) => /^Add to Playlist/.test(label)) && closed.some((label) => /^Play as Playlist \(1\)/.test(label)), closed.join(" | "));
		await closeMenu();
	} finally {
		await app.close();
	}
} finally {
	rmSync(root, { recursive: true, force: true });
	rmSync(userDataDir, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) process.exit(1);
