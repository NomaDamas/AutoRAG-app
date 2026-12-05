/**
 * Manual QA — the card the person sees before a message leaves the computer, in the real app.
 *
 * The real app runs end to end: the real librarian agent, its real `send_message` tool and `gmail` channel, the
 * real preload bridge and renderer. Only two things are stand-ins: the model (a loopback OpenAI-compatible server hands
 * out the steps each scenario queues) and Gmail's send endpoint (a loopback server that records each message and
 * answers that it is in Sent), so nothing real is sent and what happened is checked, not guessed.
 *
 *   1. the model asks to send an email: a card replaces the message box and shows the whole draft (whose mailbox,
 *      recipients, subject, every line of the text) and nothing else; nothing is sent yet;
 *   2. the card starts focused on "Don't send": a stray Enter sends nothing;
 *   3. "Don't send" and Esc send nothing and the model is told it was denied;
 *   4. the card has no icon, no title, no second box and exactly two buttons: "Don't send" and "Send";
 *   5. "Send" is the only thing that sends, once, with the stored login, the right recipients, subject and text;
 *   6. a long text is shown in full (the end of it is on screen);
 *   7. the same in Full permissions: Full is not consent to send;
 *   8. (gone: the card has no Stop; refusing is "Don't send");
 *   9. the card follows the Interface language.
 *
 * macOS (in a VM: the login goes to a throwaway keychain) and Windows (bun scripts/manual-qa/run-all.mjs send-approval):
 *   bun run qa script --vm scripts/manual-qa/run-qa-finder-ai-search-send-approval.mjs
 *
 * Screenshots land in $QA_OUT (default .omo/evidence/ai-finder-app/qa-ai-search-send-approval/). Prereq: bun run build.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { AI_PANEL, finderWindow, launchFinder, openAiSearch, ROOT } from "./launch-finder.mjs";
import { prepareLoginStore, seedGmailLogin, startGmailStandIn } from "./gmail-stand-in.mjs";
import { rmRetry, writeMinsyncStub } from "./platform.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/ai-finder-app/qa-ai-search-send-approval");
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

const WORK = mkdtempSync(join(tmpdir(), "dazzi-qa-send-approval-"));
const AUTORAG_HOME = join(WORK, "autorag-home");
const AGENT_DIR = join(WORK, "pi-agent");
const CONFIG = join(WORK, "config.json");
const DOCS = join(WORK, "docs");
const USER_DATA = join(WORK, "user-data");
const BIN = join(AUTORAG_HOME, "bin");
mkdirSync(DOCS, { recursive: true });
mkdirSync(join(WORK, "workspace"), { recursive: true });
mkdirSync(BIN, { recursive: true });
mkdirSync(AGENT_DIR, { recursive: true });
writeMinsyncStub(BIN);
writeFileSync(join(DOCS, "note.txt"), "Q3 revenue was 120.\n");

// Gmail: a login put where the librarian keeps it, and a loopback stand-in for Gmail's send endpoint.
const ACCOUNT = "qa-sender@example.com";
const ACCESS_TOKEN = "ya29.qa-access-token";
const loginStore = prepareLoginStore(WORK, "scripts/manual-qa/run-qa-finder-ai-search-send-approval.mjs");
const gmail = await startGmailStandIn();
await seedGmailLogin(loginStore, { email: ACCOUNT, clientId: "qa-client-id.apps.googleusercontent.com", clientSecret: "qa-client-secret", refreshToken: "1//qa-refresh", accessToken: ACCESS_TOKEN });
const sent = () => gmail.sends.length;

// ── The scripted model: an OpenAI-compatible chat-completions endpoint on loopback. ──
const queue = [];
let decisions = 0;
const seen = [];
const frame = (delta, finish) =>
	`data: ${JSON.stringify({ id: "chatcmpl-qa", object: "chat.completion.chunk", created: 0, model: "qa-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const server = createServer((req, res) => {
	const url = new URL(req.url ?? "/", "http://127.0.0.1");
	const chunks = [];
	req.on("data", (chunk) => chunks.push(chunk));
	req.on("end", () => {
		if (url.pathname !== "/v1/chat/completions") {
			res.writeHead(404).end();
			return;
		}
		const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		const decisionTool = (body.tools ?? []).find((tool) => tool.function?.name === "submit_decisions");
		if (decisionTool !== undefined) {
			decisions += 1;
			const asked = decisionTool.function.parameters?.properties?.answers?.properties ?? {};
			const answers = {};
			for (const [key, schema] of Object.entries(asked)) {
				const shares = schema.properties?.probabilities?.properties;
				if (shares === undefined) {
					answers[key] = { yes: key === "follow_up" || key.startsWith("citation:") || key.startsWith("citation_") ? 1 : 0, confidence: 1 };
					continue;
				}
				const labels = Object.keys(shares);
				const winner = key === "route" && labels.includes("local") ? "local" : labels[0];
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
		seen.push({ tools: (body.tools ?? []).map((tool) => tool.function?.name), messages: body.messages ?? [], step: step.tool ?? "text" });
		log(`model step ${seen.length}: ${step.tool ?? "text"} (tools offered: ${seen.at(-1).tools.join(", ") || "none"})`);
		void (async () => {
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
			if (step.delayMs) await sleep(step.delayMs);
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
/** Text of every tool message the model was sent. */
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
			messaging: { channels: { mail: { kind: "gmail", account: ACCOUNT } } },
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
	gmail.close();
	loginStore.dispose();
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
	AUTORAG_QA_GOOGLE_STAND_IN: gmail.url,
	...loginStore.env,
	ELECTRON_RENDERER_URL: "",
	QA_API_KEY: "qa-key",
	PATH: `${BIN}${delimiter}${process.env.PATH ?? ""}`,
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

await page.waitForSelector(".sidebar__item", { timeout: 30_000 });
await openAiSearch(page);
const panel = page.locator(AI_PANEL);
const composer = panel.locator("form.composer textarea").first();
const modeButton = panel.locator('button[aria-label="File permission mode"]');
const card = panel.locator('[role="alertdialog"]');
/** Waits for the send card; when it never comes, leaves a screenshot and what the app and the model saw. */
const waitCard = async (timeout) => {
	try {
		await card.first().waitFor({ state: "visible", ...(timeout === undefined ? {} : { timeout }) });
	} catch (error) {
		await page.screenshot({ path: join(EVIDENCE, "99-no-card.png") }).catch(() => undefined);
		const text = await page.evaluate(() => document.body.innerText).catch(() => "(no page)");
		log(`no card: decisions=${decisions} model steps=${seen.length} pending=${JSON.stringify(await pending().catch(() => "?"))}`);
		log(`page text: ${text.replace(/\s+/g, " ").slice(-600)}`);
		throw error;
	}
};
const shot = async (name) => {
	await page.waitForTimeout(450);
	await page.screenshot({ path: join(EVIDENCE, `${name}.png`) });
};
const pending = () => page.evaluate(() => window.autorag.interaction.pending());
const finished = () =>
	page.waitForFunction(() => document.querySelector("form.composer textarea") !== null && document.querySelector('button[aria-label="Stop"]') === null, null, { timeout: 60_000 });
const ask = async (text) => {
	await panel.locator('button[aria-label="New chat"]').click();
	await composer.click();
	await page.keyboard.type(text);
	await page.keyboard.press("Enter");
};
const chooseMode = async (label) => {
	await modeButton.click();
	await page.locator('[role="menuitemradio"]', { hasText: new RegExp(`^\\s*${label}`) }).click();
	await page.waitForFunction((wanted) => document.querySelector('button[aria-label="File permission mode"]')?.textContent?.includes(wanted), label);
};
log("app ready");

const TEXT = "Hi Minji,\n\nThe Q3 numbers are attached: revenue 120, cost 80.\nPlease reply by Friday.\n\nThanks,\nJeffrey";
const SEND = { channel: "mail", to: ["minji@example.com", "kim@example.com"], subject: "Q3 numbers", text: TEXT };
const sendSteps = (args = SEND) => [{ text: "Drafting." }, { tool: "send_message", args }, { text: "Done." }, { text: "Verified." }];
const cardText = async () => (await card.first().innerText()).replace(/\s+/g, " ");

// ── 1. The card shows the whole draft, and nothing is sent yet. ────────────
script(sendSteps());
await ask("email Minji the Q3 numbers");
await waitCard(60_000);
const text1 = await cardText();
check("a card replaces the message box", (await card.count()) === 1 && (await composer.count()) === 0);
check("the card has no title or reassurance line", !/Send this message\?/i.test(text1) && !/can't be taken back/i.test(text1), text1.slice(0, 120));
check("the card shows the channel and whose mailbox, in the interface language", /mail/.test(text1) && text1.includes(`Your Gmail (${ACCOUNT})`) && !text1.includes("your own Gmail"), text1.slice(0, 220));
check("the card shows nothing written for the model (no usage notes)", !/needs "to"/.test(text1) && !/needs "subject"/.test(text1), text1.slice(0, 220));
check("the card shows every recipient", text1.includes("minji@example.com") && text1.includes("kim@example.com"));
check("the card shows the subject", text1.includes("Q3 numbers"));
check("the card shows every line of the text", ["Hi Minji", "revenue 120, cost 80", "Please reply by Friday", "Jeffrey"].every((part) => text1.includes(part)));
check("nothing is sent while the card is open", sent() === 0);
check("the hub holds exactly one send request", (await pending()).filter((request) => request.kind === "send").length === 1);
await shot("01-send-card");

// ── 2. The card starts on "Don't send": a stray Enter sends nothing. ───────
const focused = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
check("the focus starts on Don't send", focused === "Don't send", focused);
await page.keyboard.press("Enter");
await finished();
check("Enter on the starting focus sends nothing", sent() === 0);
check("the model is told it was denied", toolResults().some((result) => /Denied by the user/i.test(result) && /not sent/i.test(result)), JSON.stringify(toolResults()).slice(0, 200));

// ── 3. Esc sends nothing. ──────────────────────────────────────────────────
script(sendSteps());
await ask("email Minji the Q3 numbers again");
await waitCard(60_000);
await page.keyboard.press("Escape");
await finished();
check("Esc sends nothing", sent() === 0);
check("Esc is a refusal the model hears", toolResults().some((result) => /Denied by the user/i.test(result)));

// ── 4. Just the draft and two buttons. ────────────────────────────────────
script(sendSteps());
await ask("email Minji the Q3 numbers once more");
await waitCard(60_000);
const buttonNames = (await card.getByRole("button").allInnerTexts()).map((name) => name.trim());
check("the card offers exactly Don't send and Send", JSON.stringify(buttonNames) === JSON.stringify(["Don't send", "Send"]), JSON.stringify(buttonNames));
check("the card has no icon and no nested box", (await card.locator("svg").count()) === 0 && (await card.locator("strong").count()) === 0);
await shot("02-two-buttons");
await card.getByRole("button", { name: "Don't send", exact: true }).click();
await finished();
check("Don't send sends nothing", sent() === 0);

// ── 5. "Send" is the only thing that sends. ───────────────────────────────
script(sendSteps());
await ask("email Minji and Kim the Q3 numbers");
await waitCard(60_000);
check("still nothing sent before the person decides", sent() === 0);
await card.getByRole("button", { name: "Send", exact: true }).click();
await finished();
const mail = gmail.sends[0] ?? { to: [], subject: "", text: "", authorization: "" };
check("Gmail was asked to send exactly once", sent() === 1, `sends=${sent()}`);
check("with the stored login", mail.authorization === `Bearer ${ACCESS_TOKEN}`);
check("to both recipients", JSON.stringify(mail.to) === JSON.stringify(["minji@example.com", "kim@example.com"]), JSON.stringify(mail.to));
check("with the subject", mail.subject === "Q3 numbers", mail.subject);
check("the body is the whole text the person saw", mail.text === TEXT, mail.text.slice(0, 120));
check("the model is told it was sent", toolResults().some((result) => /Sent through mail/i.test(result)), JSON.stringify(toolResults()).slice(0, 200));
await shot("03-after-send");

// ── 6. A long text is shown in full. ───────────────────────────────────────
const LONG = `START ${"The quick brown fox jumps over the lazy dog. ".repeat(400)}THE-VERY-END`;
script(sendSteps({ ...SEND, text: LONG }));
const callsBefore = sent();
await ask("email Minji the long report");
await waitCard(60_000);
const long = await cardText();
check("a long text is on the card in full: start and the very end", long.includes("START") && long.includes("THE-VERY-END"), `length=${long.length}`);
await shot("04-long-text");
await page.keyboard.press("Escape");
await finished();
check("the long message was not sent either", sent() === callsBefore);

// ── 7. Full permissions are not consent to send. ───────────────────────────
await chooseMode("Full");
script(sendSteps());
const fullBefore = sent();
await ask("email Minji the Q3 numbers in full mode");
await waitCard(60_000);
check("in Full the card still opens", (await card.count()) === 1);
check("in Full nothing is sent before the person decides", sent() === fullBefore);
await shot("05-full-mode-card");
await card.getByRole("button", { name: "Don't send" }).click();
await finished();
check("in Full, Don't send sends nothing", sent() === fullBefore);
script(sendSteps());
await ask("email Minji the Q3 numbers in full mode, send it");
await waitCard(60_000);
await card.getByRole("button", { name: "Send", exact: true }).click();
await finished();
check("in Full, Send sends once", sent() === fullBefore + 1, `calls=${sent()}`);
await chooseMode("Read-only");

// ── 9. The card follows the Interface language (a fresh profile that starts in Korean). ──
await app.close();
app = await launchFinder({ userDataDir: join(WORK, "user-data-ko"), env: APP_ENV, language: "ko" });
const koPage = await finderWindow(app, 30_000);
koPage.setDefaultTimeout(15_000);
await koPage.waitForSelector(".sidebar__item", { timeout: 30_000 });
await koPage.locator(".sidebar__item").first().click();
await koPage.waitForSelector("form.composer textarea", { timeout: 30_000 });
await koPage.evaluate(() => window.autorag.interaction.setMode("readonly"));
const koCard = koPage.locator('[role="alertdialog"]');
const koIdle = () => koPage.waitForFunction(() => document.querySelector("form.composer textarea") !== null && document.querySelector('button[aria-label="중지"]') === null, null, { timeout: 60_000 });
script(sendSteps());
const koBefore = sent();
await koPage.locator("form.composer textarea").first().click();
await koPage.keyboard.type("민지에게 3분기 숫자를 이메일로 보내줘");
await koPage.keyboard.press("Enter");
await koCard.first().waitFor({ state: "visible", timeout: 60_000 });
const ko = (await koCard.first().innerText()).replace(/\s+/g, " ");
log(`korean card text: ${ko.slice(0, 200)}`);
check("the card has no title line, in Korean too", !ko.includes("이 메시지를 보낼까요?"), ko.slice(0, 80));
check("the card buttons are Korean", (await koCard.getByRole("button", { name: "보내기", exact: true }).count()) === 1 && (await koCard.getByRole("button", { name: "보내지 않기" }).count()) === 1);
check("the draft itself is shown as written, not translated", ko.includes("minji@example.com") && ko.includes("Q3 numbers") && ko.includes("Please reply by Friday"));
check("where it goes is said in Korean", ko.includes(`내 Gmail (${ACCOUNT})`) && !ko.includes("your own Gmail"), ko.slice(0, 160));
await koPage.screenshot({ path: join(EVIDENCE, "06-korean-card.png") });
await koPage.keyboard.press("Escape");
await koIdle();
check("Korean card: Esc sends nothing", sent() === koBefore);

log(failures.length === 0 ? "ALL CHECKS PASSED" : `FAILED: ${failures.length}\n${failures.map((f) => ` - ${f}`).join("\n")}`);
sweep(true);
process.exit(failures.length === 0 ? 0 : 1);
