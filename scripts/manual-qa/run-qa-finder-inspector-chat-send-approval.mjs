/**
 * Manual QA — the message the agent wants to send is asked in the right sidebar's AI chat too (real app).
 *
 * The real librarian agent, its real `send_message` tool and `himalaya` channel, the real preload bridge and renderer
 * run end to end; the model is scripted by a loopback OpenAI-compatible server and `himalaya` is a script on PATH that
 * records what it was asked to do. Real mouse and keyboard input. The sidebar is thin, so this is about the card fitting:
 *
 *   1. the card replaces the sidebar's message box and shows the whole draft; nothing is sent while it is open;
 *   2. nothing in it leaves the sidebar, every way out is visible and none overlaps another;
 *   3. a long text scrolls inside the card and the answers stay reachable;
 *   4. "Tell Dazzi what to do instead" opens the note box in the sidebar; Don't send sends nothing; Send sends once.
 *
 * POSIX only (a shell stub for himalaya and MinSync). Run it in a VM:
 *   bun run qa script --vm scripts/manual-qa/run-qa-finder-inspector-chat-send-approval.mjs
 * Prereq without the runner: bun run build.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { rmRetry, writeMinsyncStub } from "./platform.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/ai-finder-app/qa-inspector-chat-send-approval");
mkdirSync(EVIDENCE, { recursive: true });
const LOG = join(EVIDENCE, "run.log");
writeFileSync(LOG, "");
const log = (line) => {
	console.log(line);
	appendFileSync(LOG, `${line}\n`);
};
const failures = [];
const check = (label, ok, detail) => {
	log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` :: ${detail}` : ""}`);
	if (!ok) failures.push(label);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const WORK = mkdtempSync(join(tmpdir(), "dazzi-qa-inspector-chat-send-"));
const AUTORAG_HOME = join(WORK, "autorag-home");
const AGENT_DIR = join(WORK, "pi-agent");
const CONFIG = join(WORK, "config.json");
const DOCS = join(WORK, "docs");
const USER_DATA = join(WORK, "user-data");
mkdirSync(DOCS, { recursive: true });
// pi's bash tool refuses to run from a missing working directory; onboarding creates the workspace in a real profile.
mkdirSync(join(WORK, "workspace"), { recursive: true });
mkdirSync(join(AUTORAG_HOME, "bin"), { recursive: true });
mkdirSync(AGENT_DIR, { recursive: true });
// No MinSync here: a stub that exits at once keeps the index out of the way of the scenarios.
writeMinsyncStub(join(AUTORAG_HOME, "bin"));
// A stand-in for `himalaya`: records its arguments and the body file's text, answers with a "sent" receipt.
const HIMALAYA_LOG = join(WORK, "himalaya.log");
const HIMALAYA = join(AUTORAG_HOME, "bin", "himalaya");
writeFileSync(
	HIMALAYA,
	`#!/bin/sh
body=""
for a in "$@"; do case "$a" in --body-file=*) body="$(cat "\${a#--body-file=}")";; esac; done
printf 'ARGS:%s\\n' "$*" >> "${HIMALAYA_LOG}"
printf 'BODY:%s\\n---END---\\n' "$body" >> "${HIMALAYA_LOG}"
printf '{"id":null,"saved":false,"sent":true,"queued":false,"errors":[]}'
`,
);
chmodSync(HIMALAYA, 0o755);
const himalayaCalls = () => (existsSync(HIMALAYA_LOG) ? readFileSync(HIMALAYA_LOG, "utf8").split("ARGS:").length - 1 : 0);
const himalayaLog = () => (existsSync(HIMALAYA_LOG) ? readFileSync(HIMALAYA_LOG, "utf8") : "");
const file = (name) => join(DOCS, name);
const seed = () => {
	writeFileSync(file("old-draft.txt"), "stale draft\n");
	writeFileSync(file("report-q3.txt"), "Q3 revenue was 120.\n");
	writeFileSync(file("report-q4.txt"), "Q4 revenue was 150.\n");
};
seed();

// ── The scripted model: an OpenAI-compatible chat-completions endpoint on loopback. ──
const queue = [];
const seen = [];
const frame = (delta, finish) =>
	`data: ${JSON.stringify({ id: "chatcmpl-qa", object: "chat.completion.chunk", created: 0, model: "qa-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const server = createServer((req, res) => {
	const url = new URL(req.url ?? "/", "http://127.0.0.1");
	const chunks = [];
	req.on("data", (chunk) => chunks.push(chunk));
	req.on("end", () => {
		if (url.pathname === "/__script") {
			queue.splice(0, queue.length, ...JSON.parse(Buffer.concat(chunks).toString("utf8")));
			res.writeHead(204).end();
			return;
		}
		if (url.pathname !== "/v1/chat/completions") {
			res.writeHead(404).end();
			return;
		}
		const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		// The decision model (jev.backend "sllm") asks its typed questions through the `submit_decisions` tool: answer them the plain
		// way, like test/baseline-jev.ts (local route, always verify, keep every citation, no file change approved on its own).
		const decisionTool = (body.tools ?? []).find((tool) => tool.function?.name === "submit_decisions");
		if (decisionTool !== undefined) {
			const asked = decisionTool.function.parameters?.properties?.answers?.properties ?? {};
			const answers = {};
			for (const [key, schema] of Object.entries(asked)) {
				const shares = schema.properties?.probabilities?.properties;
				if (shares === undefined) {
					answers[key] = { yes: key === "follow_up" || key.startsWith("citation:") || key.startsWith("citation_") || key.startsWith("permission_") ? 1 : 0, confidence: 1 };
					continue;
				}
				const labels = Object.keys(shares);
				const winner = key === "route" && labels.includes("local") ? "local" : key === "permission_gate" && labels.includes("deny") ? "deny" : labels[0];
				answers[key] = { probabilities: Object.fromEntries(labels.map((label) => [label, label === winner ? 1 : 0])), confidence: 1 };
			}
			const call = { index: 0, id: "call_decision", type: "function", function: { name: "submit_decisions", arguments: JSON.stringify({ answers }) } };
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
			res.write(frame({ role: "assistant", tool_calls: [call] }, null));
			res.write(frame({}, "tool_calls"));
			res.end("data: [DONE]\n\n");
			return;
		}
		const step = queue.shift() ?? { text: "(nothing scripted)" };
		seen.push({
			tools: (body.tools ?? []).map((tool) => tool.function?.name),
			system: body.messages?.find((message) => message.role === "system")?.content ?? "",
			messages: body.messages ?? [],
			step: step.tool ?? "text",
		});
		void (async () => {
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
			if (step.delayMs) await sleep(step.delayMs);
			// A step may carry the words the model writes before it calls a tool (a progress note) and the call itself.
			if (step.tool && step.text) res.write(frame({ role: "assistant", content: step.text }, null));
			if (step.tool) {
				const call = { index: 0, id: `call_${seen.length}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } };
				res.write(frame({ role: "assistant", tool_calls: [call] }, null));
				res.write(frame({}, "tool_calls"));
			} else {
				res.write(frame({ role: "assistant", content: step.text }, null));
				res.write(frame({}, "stop"));
			}
			res.write(`data: ${JSON.stringify({ id: "chatcmpl-qa", object: "chat.completion.chunk", created: 0, model: "qa-model", choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
			res.end("data: [DONE]\n\n");
		})();
	});
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const MODEL_URL = `http://127.0.0.1:${server.address().port}`;
const script = (steps) => {
	queue.splice(0, queue.length, ...steps);
	seen.length = 0;
};
/** Text of every tool message the model was sent, newest request last. */
const toolResults = () => seen.flatMap((request) => request.messages.filter((message) => message.role === "tool").map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content))));

const QA_MODEL = { provider: "qa", id: "qa-model", name: "QA", baseUrl: `${MODEL_URL}/v1`, api: "openai-completions", apiKeyEnv: "QA_API_KEY", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096 };
writeFileSync(
	CONFIG,
	`${JSON.stringify(
		{
			searchPaths: [DOCS],
			workspacePath: join(WORK, "workspace"),
			memoryPath: join(WORK, "memory.json"),
			minSync: { enabled: true, autoInstall: false, embedder: { id: "native:Qwen/Qwen3-Embedding-0.6B", dimension: 1024 } },
			jikji: false,
			jev: { backend: "sllm", sllm: { model: QA_MODEL } },
			webSearch: false,
			queryDecomposition: false,
			model: QA_MODEL,
			messaging: { channels: { mail: { kind: "himalaya", account: "gmail", binaryPath: HIMALAYA } } },
		},
		null,
		2,
	)}\n`,
);

let app;
let swept = false;
const sweep = (patient) => {
	if (swept) return;
	swept = true;
	app?.close().catch(() => undefined);
	server.close();
	try {
		if (patient === true) rmRetry(WORK);
		else rmSync(WORK, { recursive: true, force: true });
	} catch (error) {
		log(`cleanup: ${WORK} stayed behind (${error.code ?? error.message})`);
	}
};
process.on("exit", () => sweep(false));

const APP_ENV = {
	AUTORAG_HOME,
	AUTORAG_CONFIG: CONFIG,
	PI_CODING_AGENT_DIR: AGENT_DIR,
	AUTORAG_SKIP_DUPEY_CHECK: "1",
	ELECTRON_RENDERER_URL: "",
	QA_API_KEY: "qa-key",
	PATH: `${join(AUTORAG_HOME, "bin")}${delimiter}${process.env.PATH ?? ""}`,
	OPENROUTER_API_KEY: "",
	OPENAI_API_KEY: "",
	ANTHROPIC_API_KEY: "",
	AUTORAG_PERMISSION_MODE: "",
};
app = await launchFinder({ userDataDir: USER_DATA, env: APP_ENV });
const page = await finderWindow(app, 30_000);
page.setDefaultTimeout(15_000);
page.on("pageerror", (error) => log(`[pageerror] ${String(error).slice(0, 300)}`));
app.process().stderr?.on("data", (chunk) => {
	const text = String(chunk).trim();
	if (/Error|error TS|not a function|undefined/i.test(text)) log(`[main:err] ${text.slice(0, 300)}`);
});


const inspector = page.locator(".inspector-chat");
const dockInput = page.locator(".inspector-chat-dock textarea");
const chatInput = inspector.locator("textarea");
const approval = page.locator('[role="alertdialog"]');
const question = page.locator('[role="dialog"]');
const shot = async (name) => {
	await page.waitForTimeout(450);
	await page.screenshot({ path: join(EVIDENCE, `${name}.png`) });
};
const pending = () => page.evaluate(() => window.autorag.interaction.pending());
/** The run is over: the Stop button is gone and a composer (not a card) is back. */
const idle = () =>
	page.waitForFunction(() => document.querySelector(".inspector-chat button[aria-label=\"Stop\"]") === null && document.querySelector(".inspector-chat textarea") !== null, null, { timeout: 60_000 });
/** The first question of a fresh chat, typed into the Info view's composer. */
const askFresh = async (text) => {
	if ((await inspector.count()) > 0) await inspector.locator('button[aria-label="New chat"]').click();
	await dockInput.click();
	await page.keyboard.type(text);
	await page.keyboard.press("Enter");
	await inspector.waitFor();
};
await page.waitForSelector(".inspector-chat-dock", { timeout: 30_000 });
log("app ready");

// ── The draft. ────────────────────────────────────────────────────────────
const TEXT = "Hi Minji,\n\nThe Q3 numbers are attached: revenue 120, cost 80.\nPlease reply by Friday.\n\nThanks,\nJeffrey";
const SEND = { channel: "mail", to: ["minji@example.com", "kim@example.com"], subject: "Q3 numbers", text: TEXT };
const sendSteps = (args = SEND) => [{ text: "Drafting." }, { tool: "send_message", args }, { text: "Done." }, { text: "Verified." }];
const card = inspector.locator('[role="alertdialog"]');
/** Where the card and its controls sit, against the sidebar's own box. */
const geometry = () =>
	page.evaluate(() => {
		const root = document.querySelector(".inspector-chat");
		const dialog = document.querySelector('.inspector-chat [role="alertdialog"]');
		const bounds = root.getBoundingClientRect();
		const box = dialog.getBoundingClientRect();
		const named = ["Tell Dazzi what to do instead", "Stop", "Don't send", "Send"];
		const buttons = [...dialog.querySelectorAll("button")].map((el) => ({ label: (el.textContent ?? "").trim(), rect: el.getBoundingClientRect() }));
		const outside = [...dialog.querySelectorAll("button, dt, dd, pre, strong")]
			.map((el) => ({ text: (el.textContent ?? "").trim().slice(0, 24), rect: el.getBoundingClientRect() }))
			.filter(({ rect }) => rect.width > 0 && (rect.right > bounds.right + 0.5 || rect.left < bounds.left - 0.5));
		let overlaps = 0;
		for (let a = 0; a < buttons.length; a += 1) {
			for (let b = a + 1; b < buttons.length; b += 1) {
				const x = buttons[a].rect;
				const y = buttons[b].rect;
				if (x.left < y.right - 0.5 && y.left < x.right - 0.5 && x.top < y.bottom - 0.5 && y.top < x.bottom - 0.5) overlaps += 1;
			}
		}
		return {
			sidebar: Math.round(bounds.width),
			card: Math.round(box.width),
			outside: outside.map((o) => `${o.text}@${Math.round(o.rect.right)}>${Math.round(bounds.right)}`),
			scrollOverflow: dialog.scrollWidth - dialog.clientWidth,
			overlaps,
			missing: named.filter((name) => !buttons.some((button) => button.label.startsWith(name.replace(/…$/, "")) && button.rect.width > 0 && button.rect.bottom <= window.innerHeight)),
			cardBottom: Math.round(box.bottom),
			viewport: window.innerHeight,
		};
	});
/** A picture of the sidebar column only, so the card is readable at its real size. */
const shotSidebar = async (name) => {
	await page.waitForTimeout(450);
	const box = await inspector.boundingBox();
	const size = page.viewportSize() ?? { width: 1440, height: 870 };
	await page.screenshot({ path: join(EVIDENCE, `${name}.png`), clip: { x: Math.max(0, Math.floor(box.x) - 8), y: 0, width: size.width - Math.max(0, Math.floor(box.x) - 8), height: size.height } });
};

await page.evaluate(() => window.autorag.interaction.setMode("readonly"));

// ── 1. The card in the sidebar. ───────────────────────────────────────────
script(sendSteps());
await askFresh("email Minji the Q3 numbers");
await card.waitFor();
const text1 = await card.innerText();
check("the card replaces the sidebar's message box", (await card.count()) === 1 && (await inspector.locator("textarea").count()) === 0);
check("it says it cannot be taken back", /can't be taken back/i.test(text1), text1.slice(0, 120));
check("it shows every recipient, the subject and every line of the text", ["minji@example.com", "kim@example.com", "Q3 numbers", "Hi Minji", "revenue 120, cost 80", "Please reply by Friday", "Jeffrey"].every((part) => text1.includes(part)), text1.slice(0, 240));
check("it is a labelled list over the body", (await card.locator("dl > dt").count()) === 3 && (await card.locator("[data-send-body]").count()) === 1);
check("nothing is sent while the card is open", himalayaCalls() === 0);
const g1 = await geometry();
log(`geometry ${JSON.stringify(g1)}`);
check("nothing in the card leaves the sidebar", g1.outside.length === 0 && g1.scrollOverflow <= 0, JSON.stringify(g1.outside));
check("all four ways out are visible", g1.missing.length === 0, JSON.stringify(g1.missing));
check("no two of them overlap", g1.overlaps === 0, `overlaps=${g1.overlaps}`);
check("the focus starts on Don't send", (await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "")) === "Don't send");
await shotSidebar("01-sidebar-send-card");
await page.screenshot({ path: join(EVIDENCE, "01-whole-window.png") });

// ── 2. Tell it what to do instead, in the sidebar. ────────────────────────
await card.getByRole("button", { name: /Tell Dazzi what to do instead/ }).click();
const note = card.locator("textarea");
await note.waitFor();
await note.fill("make it shorter first");
await shotSidebar("02-sidebar-note");
const g2 = await geometry();
check("the note box stays inside the sidebar", g2.outside.length === 0 && g2.scrollOverflow <= 0, JSON.stringify(g2.outside));
check("telling it what to do instead sends nothing", himalayaCalls() === 0);
await card.getByRole("button", { name: "Send this reply" }).click();
await idle();
check("the model hears the person's own words", toolResults().some((text) => text.includes("make it shorter first")), JSON.stringify(toolResults()).slice(0, 300));
check("nothing was sent", himalayaCalls() === 0);

// ── 3. A long text scrolls inside the card. ───────────────────────────────
const LONG = `START ${"The quick brown fox jumps over the lazy dog. ".repeat(400)}THE END`;
script(sendSteps({ ...SEND, text: LONG }));
await askFresh("email Minji the long report");
await card.waitFor();
const g3 = await geometry();
log(`geometry long ${JSON.stringify(g3)}`);
check("a long text keeps every way out visible", g3.missing.length === 0, JSON.stringify(g3.missing));
check("a long text stays inside the sidebar", g3.outside.length === 0 && g3.scrollOverflow <= 0, JSON.stringify(g3.outside));
check("the whole long text is on the card, start and end", (await card.locator("[data-send-body]").evaluate((el) => el.textContent ?? "")).startsWith("START") && (await card.locator("[data-send-body]").evaluate((el) => el.textContent ?? "")).endsWith("THE END"));
await shotSidebar("03-sidebar-long-text");
await card.getByRole("button", { name: "Don't send" }).click();
await idle();
check("Don't send sends nothing", himalayaCalls() === 0);

// ── 4. Send is the only thing that runs himalaya. ─────────────────────────
script(sendSteps());
await askFresh("email Minji the Q3 numbers again");
await card.waitFor();
check("still nothing sent before the person decides", himalayaCalls() === 0);
await card.getByRole("button", { name: "Send", exact: true }).click();
await idle();
const logText = himalayaLog();
check("himalaya ran exactly once", himalayaCalls() === 1, `calls=${himalayaCalls()}`);
check("to both recipients, with the subject, and the whole body", logText.includes("minji@example.com") && logText.includes("kim@example.com") && logText.includes("Q3 numbers") && logText.includes("revenue 120, cost 80"), logText.slice(0, 300));
check("the model is told it was sent", toolResults().some((text) => /Sent through mail/.test(text)), JSON.stringify(toolResults()).slice(0, 300));
check("nothing stays open in the main process", (await pending()).length === 0, JSON.stringify(await pending()));

log(`RESULT ${failures.length === 0 ? "ALL PASS" : `${failures.length} FAILURES: ${failures.join(" | ")}`}`);
await app?.close().catch(() => undefined);
sweep(true);
process.exitCode = failures.length === 0 ? 0 : 1;
