/**
 * Manual QA — sound in Quick Look for audio files, in the real app (live e2e).
 *
 * Space on an audio file opens the music card and must PLAY it. Builds one clip per common format with the system ffmpeg,
 * drives the production build (`bun run build` first), opens each with Space in the real Quick Look window, and checks what
 * the media pipeline really did, not what the script assumes: the `<audio>` element has no error, is playing, its time
 * advances, and it has decoded audio bytes. Then the card's own controls: pause, resume, a seek, and closing the panel.
 *
 *   mp3, wav, m4a (AAC), flac, ogg (Vorbis), opus, aiff; a tagged mp3 with cover art; a file with a Korean name.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder } from "./launch-finder.mjs";

if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
	console.log("SKIP  ffmpeg is not installed");
	process.exit(0);
}

const EVIDENCE = process.env.QA_OUT ?? process.argv[2] ?? "/tmp/autorag-quicklook-audio";
mkdirSync(EVIDENCE, { recursive: true });
const OPEN_MS = 30_000;
const DECODE_MS = 20_000;

const results = [];
function check(label, pass, detail = "") {
	results.push({ label, pass });
	console.log(`${pass ? "PASS" : "FAIL"}  ${label}${detail === "" ? "" : `  (${detail})`}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function poll(read, accept, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	let value = await read();
	while (!accept(value) && Date.now() < deadline) {
		await sleep(80);
		value = await read();
	}
	return value;
}

const SECONDS = 30;
const tone = ["-f", "lavfi", "-i", `sine=frequency=440:duration=${SECONDS}:sample_rate=44100`];
/** [file name, ffmpeg output arguments] */
const FIXTURES = [
	["tone.mp3", ["-c:a", "libmp3lame", "-b:a", "128k"]],
	["tone.wav", ["-c:a", "pcm_s16le"]],
	["tone.m4a", ["-c:a", "aac", "-b:a", "128k"]],
	["tone.flac", ["-c:a", "flac"]],
	["tone.ogg", ["-c:a", "libvorbis"]],
	["tone.opus", ["-c:a", "libopus", "-b:a", "64k"]],
	["tone.aiff", ["-c:a", "pcm_s16be"]],
	["한글 노래.mp3", ["-c:a", "libmp3lame", "-b:a", "128k"]],
];

const root = mkdtempSync(join(tmpdir(), "autorag-ql-audio-"));
let app;
try {
	// A build of ffmpeg without an encoder (libvorbis, libopus) cannot make that fixture: say so, never count it as a pass.
	for (const [index, [name, args]] of [...FIXTURES.entries()].reverse()) {
		const made = spawnSync("ffmpeg", ["-v", "error", "-y", ...tone, ...args, join(root, name)]);
		if (made.status !== 0) {
			console.log(`SKIP  ${name}: this ffmpeg cannot encode it`);
			FIXTURES.splice(index, 1);
		}
	}
	// A tagged mp3 with cover art: the card shows the tags and the picture, and still plays.
	execFileSync("ffmpeg", [
		"-v", "error", "-y", ...tone, "-f", "lavfi", "-i", "color=c=orange:s=300x300:r=1", "-map", "0:a", "-map", "1:v", "-t", String(SECONDS),
		"-c:a", "libmp3lame", "-b:a", "128k", "-c:v", "mjpeg", "-id3v2_version", "3", "-metadata", "title=Afterglow", "-metadata", "artist=Sample Artist",
		"-metadata:s:v", "title=Album cover", "-disposition:v", "attached_pic", join(root, "Sample Artist - Afterglow.mp3"),
	]);

	app = await launchFinder({ env: { AUTORAG_QA_ROOT: root, AUTORAG_SKIP_DUPEY_CHECK: "1" } });
	const main = await finderWindow(app, OPEN_MS);
	main.on("pageerror", (error) => console.log(`[pageerror] ${String(error).slice(0, 300)}`));
	const preview = await poll(() => app.windows().find((candidate) => candidate.url().includes("quick-look.html")), (candidate) => candidate !== undefined, OPEN_MS);
	if (preview === undefined) throw new Error("Quick Look window did not pre-warm");
	preview.on("console", (message) => {
		if (message.type() === "error") console.log(`[preview:console] ${message.text().slice(0, 300)}`);
	});
	preview.on("pageerror", (error) => console.log(`[preview:pageerror] ${String(error).slice(0, 300)}`));

	const snapshot = () =>
		preview
			.evaluate(() => {
				const audio = document.querySelector("audio");
				if (audio === null) return null;
				return {
					src: audio.currentSrc.slice(0, 160),
					paused: audio.paused,
					time: audio.currentTime,
					duration: audio.duration,
					ready: audio.readyState,
					decoded: audio.webkitAudioDecodedByteCount,
					error: audio.error === null ? null : { code: audio.error.code, message: audio.error.message },
					card: document.querySelector(".ql-audio") !== null,
					fallback: document.body.innerText.slice(0, 160),
				};
			})
			.catch(() => null);
	const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((item) => item.webContents.getURL().includes("quick-look.html") && item.isVisible()));

	for (const [name] of [...FIXTURES, ["Sample Artist - Afterglow.mp3"]]) {
		const row = main.getByRole("row", { name: new RegExp(escapeRegExp(name.normalize("NFC"))) }).first();
		await row.waitFor({ timeout: 60_000 }).catch(() => undefined);
		if ((await row.count()) === 0) {
			check(`${name}: found in the Finder`, false, root);
			continue;
		}
		await row.click();
		await main.keyboard.press("Space");

		const playing = await poll(snapshot, (state) => state !== null && state.error === null && !state.paused && state.time > 1, DECODE_MS);
		await preview.screenshot({ path: join(EVIDENCE, `${name}.png`) }).catch(() => undefined);
		check(`${name}: the music card opens`, playing?.card === true, JSON.stringify(playing));
		check(`${name}: the element reports no error`, playing !== null && playing.error === null, JSON.stringify(playing?.error ?? playing));
		check(`${name}: it plays and its time advances`, playing !== null && !playing.paused && playing.time > 1, `time ${playing?.time?.toFixed?.(2)} ready ${playing?.ready}`);
		const heard = await poll(snapshot, (state) => (state?.decoded ?? 0) > 0, DECODE_MS);
		check(`${name}: audio bytes were decoded`, (heard?.decoded ?? 0) > 0, `decoded ${heard?.decoded}`);
		check(`${name}: the duration is known`, Math.abs((heard?.duration ?? 0) - SECONDS) < 2, `duration ${heard?.duration}`);

		if (playing !== null && playing.error === null) {
			// Pause from the card, and it stays paused; play again, and the time moves on.
			await preview.getByRole("button", { name: "Play or Pause" }).last().click();
			const paused = await poll(snapshot, (state) => state?.paused === true, 5000);
			const frozen = paused?.time ?? 0;
			await sleep(700);
			check(`${name}: pausing stops it`, paused?.paused === true && Math.abs(((await snapshot())?.time ?? 0) - frozen) < 0.05, JSON.stringify(paused));
			await preview.getByRole("button", { name: "Play or Pause" }).last().click();
			const resumed = await poll(snapshot, (state) => state !== null && !state.paused && state.time > frozen + 0.5, 8000);
			check(`${name}: playing again moves the time on`, resumed !== null && !resumed.paused && resumed.time > frozen + 0.5, JSON.stringify(resumed));
			const before = (await snapshot())?.time ?? 0;
			await preview.keyboard.press("ArrowRight");
			const sought = await poll(snapshot, (state) => state !== null && state.time > before + 3, 5000);
			check(`${name}: ArrowRight seeks ahead`, sought !== null && sought.time > before + 3, `${before.toFixed(1)} -> ${sought?.time?.toFixed?.(1)}`);
		}

		await main.keyboard.press("Space");
		const closed = await poll(visible, (open) => open === false, 5000);
		check(`${name}: Space closes the panel`, closed === false);
		const after = await snapshot();
		check(`${name}: nothing keeps playing once it is closed`, after === null || after.paused === true, JSON.stringify(after));
	}

	// The tagged file shows its tags and its picture.
	await main.getByRole("row", { name: /Afterglow/ }).first().click();
	await main.keyboard.press("Space");
	await poll(snapshot, (state) => state?.card === true, DECODE_MS);
	const tags = await poll(
		() => preview.evaluate(() => ({ title: document.querySelector(".ql-audio__title")?.textContent ?? null, art: document.querySelector(".ql-audio__art img") !== null, text: document.querySelector(".ql-audio")?.textContent ?? "" })).catch(() => null),
		(state) => state?.title === "Afterglow" && state.art,
		DECODE_MS,
	);
	check("the tagged mp3 shows its title, artist and cover", tags?.title === "Afterglow" && tags.art && tags.text.includes("Sample Artist"), JSON.stringify(tags));
	await main.keyboard.press("Space");
} finally {
	await app?.close().catch(() => undefined);
	rmSync(root, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.pass);
console.log(`\nRESULT ${failed.length === 0 ? "ALL PASS" : `${failed.length} FAILURES: ${failed.map((r) => r.label).join(" | ")}`} (${results.length} checks)`);
process.exitCode = failed.length === 0 ? 0 : 1;
