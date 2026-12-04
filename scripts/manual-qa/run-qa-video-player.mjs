/**
 * Manual QA — the playlist video player window.
 *
 * Builds clips with the system ffmpeg, drives the production build (`bun run
 * build` first), opens them through the Finder's `window.autorag.player` bridge
 * and works the player with the keyboard and mouse:
 *
 *   - the window opens on the first video, lists every video, and plays.
 *   - the sidecar `.srt` loads by itself and its cue is drawn over the picture;
 *     an embedded subtitle stream is listed and drawn once chosen.
 *   - `]`/`[`, the speed menu, and Backspace change the element's playbackRate.
 *   - `>` moves to the next video, an .avi plays from its MP4 copy, and the last
 *     video ends the list unless repeat-all wraps it to the first.
 *   - shuffle and repeat toggle, the A-B loop holds playback between its points,
 *     a video reopened mid-way resumes there, and ⇧⌘S saves a PNG.
 *   - "Add to Playlist" appends without changing the playing video; a row's ×
 *     removes it; closing the window tells the Finder the player is gone.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";

if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
	console.log("SKIP  ffmpeg is not installed");
	process.exit(0);
}

/** Inside the checkout's .omo/evidence, which a VM run pulls back with the lane logs. */
const EVIDENCE = process.argv[2] ?? process.env.QA_OUT ?? join(ROOT, ".omo", "evidence", "video-player");
mkdirSync(EVIDENCE, { recursive: true });
/** Hang ceilings, not speed gates. */
const OPEN_MS = 30_000;
const PLAY_MS = 90_000;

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

const root = mkdtempSync(join(tmpdir(), "autorag-player-"));
const userDataDir = mkdtempSync(join(tmpdir(), "autorag-player-data-"));
const picture = (seconds, size = "320x180") => ["-f", "lavfi", "-i", `testsrc=size=${size}:rate=24:duration=${seconds}`];
const tone = (seconds) => ["-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}:sample_rate=48000`];
const make = (name, input, codecs) => execFileSync("ffmpeg", ["-v", "error", "-y", ...input, ...codecs, join(root, name)]);
const h264 = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"];

try {
	make("Alpha.mp4", [...picture(60), ...tone(60)], h264);
	writeFileSync(join(root, "Alpha.srt"), "1\n00:00:00,000 --> 00:00:59,000\nSidecar hello\n");
	make("Bravo.mp4", [...picture(12), ...tone(12)], h264);
	make("Charlie.avi", [...picture(8), ...tone(8)], ["-c:v", "mpeg4", "-pix_fmt", "yuv420p", "-c:a", "libmp3lame"]);
	writeFileSync(join(root, "embedded.srt"), "1\n00:00:00,000 --> 00:00:09,000\nEmbedded line\n");
	execFileSync("ffmpeg", ["-v", "error", "-y", ...picture(10), "-i", join(root, "embedded.srt"), "-map", "0:v", "-map", "1:s", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:s", "srt", "-metadata:s:s:0", "language=eng", "-metadata:s:s:0", "title=English", join(root, "Delta.mkv")]);
	make("Echo.mp4", [...picture(6), ...tone(6)], h264);
	const playlist = ["Alpha.mp4", "Bravo.mp4", "Charlie.avi", "Delta.mkv"].map((name) => join(root, name));

	const app = await launchFinder({ userDataDir, env: { AUTORAG_QA_ROOT: root, AUTORAG_SKIP_DUPEY_CHECK: "1" } });
	try {
		const main = await finderWindow(app, OPEN_MS);
		const playerPage = async () => poll(async () => (await app.windows()).find((page) => page.url().includes("player.html")) ?? null, (page) => page !== null, OPEN_MS);
		const isOpen = () => main.evaluate(() => window.autorag.player?.isOpen() ?? false);

		await main.evaluate((paths) => window.autorag.player.open({ paths, mode: "replace" }), playlist);
		const player = await playerPage();
		check("the player window opens", player !== null);
		if (player === null) throw new Error("no player window");

		const state = () =>
			player
				.evaluate(() => {
					const video = document.querySelector("video");
					return {
						title: document.title,
						rows: [...document.querySelectorAll(".player-playlist li[draggable]")].map((row) => row.textContent ?? ""),
						current: document.querySelector(".player-playlist li[aria-current='true']")?.textContent ?? null,
						cues: [...document.querySelectorAll(".player-captions [part='cue']")].map((cue) => cue.textContent ?? ""),
						osd: document.querySelector(".player-osd")?.textContent ?? null,
						video:
							video === null
								? null
								: { src: video.getAttribute("src") ?? "", time: video.currentTime, paused: video.paused, rate: video.playbackRate, width: video.videoWidth, duration: video.duration },
					};
				})
				.catch(() => null);
		const playing = (name) => poll(state, (now) => now?.title === name && now.video !== null && !now.video.paused && now.video.time > 0.5, PLAY_MS);

		const first = await playing("Alpha.mp4");
		check("it starts on the first video and plays it", first?.video !== null && first?.video?.paused === false && (first?.video?.width ?? 0) > 0, JSON.stringify(first?.video));
		check("the playlist lists every video in order", JSON.stringify(first?.rows.map((row) => row.replace(/^\d+/, ""))) === JSON.stringify(["Alpha.mp4", "Bravo.mp4", "Charlie.avi", "Delta.mkv"]), JSON.stringify(first?.rows));

		const sidecar = await poll(state, (now) => (now?.cues ?? []).some((cue) => cue.includes("Sidecar hello")), 15_000);
		check("the sidecar .srt loads by itself and its cue shows", (sidecar?.cues ?? []).some((cue) => cue.includes("Sidecar hello")), JSON.stringify(sidecar?.cues));
		await player.mouse.move(400, 300);
		await player.screenshot({ path: join(EVIDENCE, "01-playing-sidecar.png") });

		await player.keyboard.press("]");
		await player.keyboard.press("]");
		const faster = await poll(state, (now) => now?.video?.rate === 1.5, 5000);
		check("] twice speeds playback to 1.5×", faster?.video?.rate === 1.5, `rate ${faster?.video?.rate}, osd ${faster?.osd}`);
		await player.getByRole("button", { name: "Playback speed" }).click();
		await player.screenshot({ path: join(EVIDENCE, "02-speed-menu.png") });
		const menuBox = await player.evaluate(() => {
			const rect = document.querySelector("[role='dialog']")?.getBoundingClientRect();
			return { viewport: [window.innerWidth, window.innerHeight], menu: rect === undefined ? null : [rect.left, rect.top, rect.right, rect.bottom] };
		});
		check("the speed menu opens inside the window", menuBox.menu !== null && menuBox.menu[0] >= 0 && menuBox.menu[1] >= 0 && menuBox.menu[2] <= menuBox.viewport[0] && menuBox.menu[3] <= menuBox.viewport[1], JSON.stringify(menuBox));
		await player.getByRole("dialog", { name: "Playback speed" }).getByRole("button", { name: "2×", exact: true }).click();
		const doubled = await poll(state, (now) => now?.video?.rate === 2, 5000);
		check("the speed menu sets 2×", doubled?.video?.rate === 2, `rate ${doubled?.video?.rate}`);
		await player.keyboard.press("Escape");
		await player.keyboard.press("Backspace");
		const normal = await poll(state, (now) => now?.video?.rate === 1, 5000);
		check("Backspace resets the speed to 1×", normal?.video?.rate === 1, `rate ${normal?.video?.rate}`);

		await player.keyboard.press("x");
		const delayed = await poll(state, (now) => /0\.1/.test(now?.osd ?? ""), 3000);
		check("X delays the subtitles by 0.1 s", /Subtitle sync 0\.1/.test(delayed?.osd ?? ""), delayed?.osd ?? "");

		await player.keyboard.press("3");
		const jumped = await poll(state, (now) => (now?.video?.time ?? 0) > 17, 5000);
		check("3 jumps to 30% of the video", (jumped?.video?.time ?? 0) > 17 && (jumped?.video?.time ?? 99) < 22, `time ${jumped?.video?.time?.toFixed(1)}`);
		await player.keyboard.press("a");
		const pointA = await poll(state, (now) => /Point A/.test(now?.osd ?? ""), 3000);
		check("A marks the loop's start", /Point A 0:1[78]/.test(pointA?.osd ?? ""), pointA?.osd ?? "");
		// The loop's length is what is under test here: B is set 1.2 s of playback after A.
		await sleep(1200);
		await player.keyboard.press("a");
		const pointB = await poll(state, (now) => /A-B loop 0:/.test(now?.osd ?? ""), 3000);
		check("A again sets the loop's end", /A-B loop 0:1\d – 0:1\d/.test(pointB?.osd ?? ""), pointB?.osd ?? "");
		const loopStart = (await state())?.video?.time ?? 0;
		const loopSamples = [];
		await poll(
			async () => {
				const now = await state();
				if (now?.video != null) loopSamples.push(now.video.time);
				return loopSamples.length;
			},
			(count) => count > 60,
			10_000,
		);
		check("the A-B loop keeps playback between its points", loopSamples.length > 0 && Math.max(...loopSamples) < loopStart + 1 && Math.min(...loopSamples) > 16, `${Math.min(...loopSamples).toFixed(1)}–${Math.max(...loopSamples).toFixed(1)}`);
		await player.keyboard.press("a");

		await player.keyboard.press(">");
		const second = await playing("Bravo.mp4");
		check("> plays the next video", second?.title === "Bravo.mp4", second?.title ?? "");

		await player.keyboard.press(">");
		const avi = await playing("Charlie.avi");
		check("an .avi plays from its MP4 copy", avi?.video != null && !avi.video.src.includes("Charlie.avi") && (avi.video.width ?? 0) > 0, avi?.video?.src ?? "");

		await player.keyboard.press(">");
		await playing("Delta.mkv");
		await player.getByRole("button", { name: "Subtitles", exact: true }).click();
		const embedded = player.getByRole("menuitemradio", { name: /English \(eng\)/ });
		check("an embedded subtitle stream is listed", (await embedded.count()) === 1);
		await player.screenshot({ path: join(EVIDENCE, "03-subtitle-menu.png") });
		await embedded.click();
		await player.keyboard.press("Escape");
		await player.keyboard.press("0");
		const embeddedCue = await poll(state, (now) => (now?.cues ?? []).some((cue) => cue.includes("Embedded line")), 20_000);
		check("the embedded subtitle is drawn once chosen", (embeddedCue?.cues ?? []).some((cue) => cue.includes("Embedded line")), JSON.stringify(embeddedCue?.cues));

		const endless = await poll(state, (now) => now?.video?.paused === true && (now.video.time ?? 0) >= (now.video.duration ?? 99) - 0.3, 20_000);
		check("the last video ends the list without repeat", endless?.title === "Delta.mkv" && endless?.video?.paused === true, `${endless?.title} paused ${endless?.video?.paused}`);

		await player.getByRole("button", { name: "Repeat off" }).first().click();
		await player.keyboard.press(">");
		const wrapped = await playing("Alpha.mp4");
		check("repeat-all wraps from the last video to the first", wrapped?.title === "Alpha.mp4", wrapped?.title ?? "");
		await player.getByRole("button", { name: "Repeat all" }).first().click();
		await player.getByRole("button", { name: "Repeat one" }).first().click();

		await player.getByRole("button", { name: "Shuffle" }).first().click();
		const shuffled = await poll(() => player.getByRole("button", { name: "Shuffle" }).first().getAttribute("aria-pressed"), (pressed) => pressed === "true", 3000);
		check("the shuffle button turns shuffle on", shuffled === "true");
		await player.getByRole("button", { name: "Shuffle" }).first().click();

		await player.keyboard.press("5");
		await poll(state, (now) => (now?.video?.time ?? 0) > 29, 5000);
		await player.keyboard.press(">");
		await playing("Bravo.mp4");
		await player.keyboard.press("<");
		const resumed = await poll(state, (now) => now?.title === "Alpha.mp4" && (now.video?.time ?? 0) > 25, 15_000);
		check("a video reopened mid-way resumes where it was left", (resumed?.video?.time ?? 0) > 25, `time ${resumed?.video?.time?.toFixed(1)}, osd ${resumed?.osd}`);

		const desktop = await app.evaluate(({ app: electronApp }) => electronApp.getPath("desktop"));
		await player.keyboard.press(process.platform === "darwin" ? "Meta+Shift+S" : "Control+Shift+S");
		const shot = await poll(state, (now) => /Screenshot saved/.test(now?.osd ?? ""), 8000);
		const saved = /Screenshot saved/.test(shot?.osd ?? "");
		check("⇧⌘S saves a screenshot", saved, shot?.osd ?? "");
		const shots = spawnSync("sh", ["-c", `ls "${desktop}" | grep '^Alpha .*\\.png$'`]).stdout.toString().trim().split("\n").filter(Boolean);
		check("the screenshot is a PNG on the Desktop", shots.length > 0, shots.join(", "));
		for (const name of shots) rmSync(join(desktop, name), { force: true });

		await main.evaluate((path) => window.autorag.player.open({ paths: [path], mode: "append" }), join(root, "Echo.mp4"));
		const appended = await poll(state, (now) => (now?.rows.length ?? 0) === 5, 8000);
		check("Add to Playlist appends without changing the playing video", appended?.rows.length === 5 && appended.title === "Alpha.mp4" && /Added 1/.test(appended.osd ?? ""), `${appended?.rows.length} rows, ${appended?.title}, ${appended?.osd}`);
		await player.mouse.move(400, 300);
		await player.screenshot({ path: join(EVIDENCE, "04-appended.png") });

		const echoRow = player.locator(".player-playlist li[draggable]", { hasText: "Echo.mp4" });
		await echoRow.hover();
		await echoRow.getByRole("button", { name: /Remove Echo\.mp4/ }).click();
		const removed = await poll(state, (now) => (now?.rows.length ?? 0) === 4, 5000);
		check("a row's × removes it from the playlist", removed?.rows.length === 4 && !(removed.rows.join(" ").includes("Echo")), JSON.stringify(removed?.rows));

		const sidebarCount = () => player.locator(".player-playlist").count();
		await player.getByRole("button", { name: "Hide Playlist" }).click();
		check("the playlist's hide button hides it", (await poll(sidebarCount, (count) => count === 0, 3000)) === 0);
		await player.mouse.move(400, 300);
		await player.screenshot({ path: join(EVIDENCE, "05-playlist-hidden.png") });

		check("the Finder sees the player as open", (await isOpen()) === true);
		const closePlayer = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes("player.html"))?.close());
		await closePlayer();
		const closed = await poll(isOpen, (open) => open === false, 5000);
		check("closing the window tells the Finder the player is gone", closed === false);

		await main.evaluate((paths) => window.autorag.player.open({ paths, mode: "replace" }), [join(root, "Bravo.mp4")]);
		const reopened = await playerPage();
		const reopenedRows = () => reopened.locator(".player-playlist").count();
		await poll(() => reopened.evaluate(() => document.title).catch(() => ""), (title) => title === "Bravo.mp4", OPEN_MS);
		check("a reopened player keeps the playlist hidden", (await reopenedRows()) === 0);
		await reopened.keyboard.press("b");
		check("B shows the playlist again", (await poll(reopenedRows, (count) => count === 1, 3000)) === 1);
		await closePlayer();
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
