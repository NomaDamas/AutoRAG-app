/**
 * Live end-to-end QA: PDF redaction removes the covered content from the file, not only from view.
 *
 * Drives the real built Electron app:
 *   1. A person opens `manual.pdf` in the PDF editor, drags the black redact tool over a customer name and the white
 *      whiteout tool over an account number. The saved file must no longer contain either (pdf.js text extraction and
 *      every decoded stream of the file), must show `redacted-1` on the black box, and nothing on the white one.
 *   2. The right-sidebar AI (a real live model) is asked to mask the name, phone number and e-mail in `privacy.pdf`.
 *      The saved file must contain none of them, must read `name-1`, `phone-1` and `email-1` instead, and must keep
 *      the public line.
 * Both result PDFs are copied to the evidence directory for a second extractor on the host.
 *
 *   bun run qa script --vm scripts/manual-qa/run-qa-live-pdf-true-redaction.mjs --openrouter-key-file <file>
 *   (or OPENROUTER_API_KEY / --token-file with a Dazzi token)
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { decodePDFRawStream, PDFDocument, PDFRawStream, StandardFonts } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { rmRetry } from "./platform.mjs";

const REAL_API = "https://api.dazziapp.com";
const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/live-pdf-true-redaction");
mkdirSync(EVIDENCE, { recursive: true });

function readFlagFile(flag) {
	const idx = process.argv.indexOf(flag);
	if (idx < 0 || typeof process.argv[idx + 1] !== "string") return null;
	const p = process.argv[idx + 1].trim();
	if (!p || !existsSync(p)) return null;
	const raw = readFileSync(p, "utf8").trim();
	return raw.length > 0 ? raw : null;
}

function fromPiAuth(read) {
	const authPath = join(homedir(), ".pi", "agent", "auth.json");
	if (!existsSync(authPath)) return null;
	try {
		return read(JSON.parse(readFileSync(authPath, "utf8")));
	} catch {
		return null;
	}
}

const OPENROUTER_KEY =
	readFlagFile("--openrouter-key-file") ??
	(process.env.QA_OPENROUTER_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim() || null) ??
	fromPiAuth((auth) => (typeof auth.openrouter?.key === "string" && auth.openrouter.key.length > 0 ? auth.openrouter.key : null));
const DAZZI_TOKEN =
	OPENROUTER_KEY !== null
		? null
		: (readFlagFile("--token-file") ??
			(process.env.QA_DAZZI_TOKEN?.trim() || null) ??
			fromPiAuth((auth) => (typeof auth.dazzi?.access === "string" && auth.dazzi.access.length > 0 ? auth.dazzi.access : null)));
if (OPENROUTER_KEY === null && DAZZI_TOKEN === null) {
	console.error("An OpenRouter API key (OPENROUTER_API_KEY / --openrouter-key-file) or Dazzi token (--token-file / QA_DAZZI_TOKEN) is required.");
	process.exit(2);
}

const failures = [];
const check = (name, ok, detail = "") => {
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
	if (!ok) failures.push(name);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function poll(read, ok, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	let value = await read();
	while (!ok(value) && Date.now() < deadline) {
		await sleep(250);
		value = await read();
	}
	return value;
}

async function extractText(path) {
	const task = getDocument({ data: new Uint8Array(readFileSync(path)), disableFontFace: true, verbosity: 0 });
	const doc = await task.promise;
	const pages = [];
	for (let i = 1; i <= doc.numPages; i += 1) {
		const content = await (await doc.getPage(i)).getTextContent();
		pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
	}
	await task.destroy();
	return pages.join("\n");
}

/** Every object of the file, streams decoded, as one string: what any parser could possibly read. */
async function everythingInFile(path) {
	const bytes = readFileSync(path);
	const doc = await PDFDocument.load(bytes);
	const parts = [bytes.toString("latin1")];
	for (const [, obj] of doc.context.enumerateIndirectObjects()) {
		parts.push(obj instanceof PDFRawStream ? obj.dict.toString() : obj.toString());
		if (obj instanceof PDFRawStream) {
			try {
				parts.push(Buffer.from(decodePDFRawStream(obj).decode()).toString("latin1"));
			} catch {
				parts.push("");
			}
		}
	}
	return parts.join("\n");
}

async function expectGone(path, secrets, where) {
	const text = await extractText(path);
	const all = (await everythingInFile(path)).toUpperCase();
	for (const secret of secrets) {
		const hex = Buffer.from(secret, "latin1").toString("hex").toUpperCase();
		check(`${where}: "${secret}" is not extractable`, !text.includes(secret), text.replace(/\s+/g, " ").slice(0, 200));
		check(`${where}: "${secret}" is nowhere in the file bytes`, !all.includes(secret.toUpperCase()) && !all.includes(hex));
	}
	return text;
}

const WORK = mkdtempSync(join(tmpdir(), "dazzi-qa-true-redaction-"));
const HOME_DIR = join(WORK, "home");
const DOCS_DIR = join(HOME_DIR, "Documents");
const AGENT_DIR = join(WORK, "pi-agent");
const AUTORAG_HOME = join(WORK, "autorag-home");
const CONFIG = join(WORK, "config.json");
const USER_DATA = join(WORK, "user-data");
for (const folder of ["Desktop", "Documents", "Downloads", "Music", "Movies", "Pictures", ".Trash"]) {
	mkdirSync(join(HOME_DIR, folder), { recursive: true });
}

const PAGE = [595, 842];
async function writeLetter(path, lines) {
	const pdf = await PDFDocument.create();
	const page = pdf.addPage(PAGE);
	const font = await pdf.embedFont(StandardFonts.Helvetica);
	for (const [text, y] of lines) page.drawText(text, { x: 48, y, size: 16, font });
	writeFileSync(path, await pdf.save());
}
const MANUAL = join(DOCS_DIR, "manual.pdf");
const PRIVACY = join(DOCS_DIR, "privacy.pdf");
await writeLetter(MANUAL, [
	["Customer: Kim Minsu", 700],
	["Account: 9988-7766-55", 640],
	["Public note: this line stays", 560],
]);
await writeLetter(PRIVACY, [
	["Customer: Hong Gildong", 700],
	["Phone: 010-1234-5678", 660],
	["Email: gildong@example.com", 620],
	["Public note: keep this line", 560],
]);

mkdirSync(join(WORK, "workspace"), { recursive: true });
mkdirSync(join(AUTORAG_HOME, "bin"), { recursive: true });
mkdirSync(AGENT_DIR, { recursive: true });
const minsyncStub = join(AUTORAG_HOME, "bin", "minsync");
writeFileSync(minsyncStub, "#!/bin/sh\nexit 0\n");
chmodSync(minsyncStub, 0o755);

let service = null;
let baseUrl = null;
if (OPENROUTER_KEY !== null) {
	writeFileSync(join(AGENT_DIR, "auth.json"), `${JSON.stringify({ openrouter: { type: "api_key", key: OPENROUTER_KEY } })}\n`, { mode: 0o600 });
} else {
	service = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		if (url.pathname === "/desktop/authorize") {
			const target = new URL(url.searchParams.get("redirect_uri"));
			target.searchParams.set("code", "qa-code");
			target.searchParams.set("state", url.searchParams.get("state"));
			res.writeHead(302, { location: target.toString() }).end();
			return;
		}
		if (url.pathname === "/api/desktop/token") {
			req.resume();
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: DAZZI_TOKEN }));
			return;
		}
		const headers = { ...req.headers, host: new URL(REAL_API).host };
		delete headers["accept-encoding"];
		const upstream = httpsRequest(`${REAL_API}${req.url}`, { method: req.method, headers }, (reply) => {
			res.writeHead(reply.statusCode ?? 502, reply.headers);
			reply.pipe(res);
		});
		upstream.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
		req.pipe(upstream);
	});
	const listening = Promise.withResolvers();
	service.listen(0, "127.0.0.1", listening.resolve);
	await listening.promise;
	baseUrl = `http://127.0.0.1:${service.address().port}`;
}

const model =
	OPENROUTER_KEY !== null
		? {
				provider: "openrouter",
				id: process.env.QA_LIVE_MODEL?.trim() || "~anthropic/claude-sonnet-latest",
				name: "Anthropic: Claude Sonnet Latest",
				baseUrl: "https://openrouter.ai/api",
				api: "anthropic-messages",
				reasoning: true,
				input: ["text", "image"],
				contextWindow: 1048576,
				maxTokens: 32000,
				apiKeyEnv: "OPENROUTER_API_KEY",
			}
		: {
				provider: "dazzi",
				id: process.env.QA_LIVE_MODEL?.trim() || "deepseek/deepseek-v4.1-flash",
				name: process.env.QA_LIVE_MODEL?.trim() || "deepseek/deepseek-v4.1-flash",
				baseUrl: `${baseUrl}/v1`,
				api: "openai-responses",
				reasoning: true,
				input: ["text", "image"],
				contextWindow: 1048576,
				maxTokens: 32000,
			};
writeFileSync(
	CONFIG,
	`${JSON.stringify(
		{
			searchPaths: [DOCS_DIR],
			workspacePath: join(WORK, "workspace"),
			memoryPath: join(WORK, "memory.json"),
			minSync: { enabled: true, autoInstall: true, embedder: { id: "native:Qwen/Qwen3-Embedding-0.6B", dimension: 1024 } },
			jikji: false,
			model,
		},
		null,
		2,
	)}\n`,
);

const env = {
	HOME: HOME_DIR,
	AUTORAG_HOME,
	AUTORAG_CONFIG: CONFIG,
	AUTORAG_QA_ROOT: DOCS_DIR,
	...(baseUrl === null ? {} : { AUTORAG_BASE_URL: baseUrl }),
	PI_CODING_AGENT_DIR: AGENT_DIR,
	AUTORAG_SKIP_DUPEY_CHECK: "1",
	ELECTRON_RENDERER_URL: "",
	AUTORAG_PERMISSION_MODE: "",
	PATH: `${join(AUTORAG_HOME, "bin")}${delimiter}${process.env.PATH ?? ""}`,
	OPENROUTER_API_KEY: OPENROUTER_KEY ?? "",
	OPENAI_API_KEY: "",
	ANTHROPIC_API_KEY: "",
};

const app = await launchFinder({ userDataDir: USER_DATA, env, language: "ko" });
try {
	const main = await finderWindow(app, 30_000);
	main.setDefaultTimeout(60_000);
	if (DAZZI_TOKEN !== null) {
		await app.evaluate(({ shell }) => {
			shell.openExternal = async (url) => {
				await fetch(url);
			};
		});
		const status = await main.evaluate(() => window.autorag.account.signIn());
		check("Dazzi sign-in completes", status.state === "signedIn", `${status.state} ${status.error ?? ""}`);
	}
	console.log(`live model: ${model.provider}/${model.id}`);

	const shot = async (name) => {
		await sleep(400);
		await main.screenshot({ path: join(EVIDENCE, `${name}.png`) });
	};
	const rowFor = (name) =>
		main
			.locator('[role="row"]')
			.filter({ has: main.locator(".row__label", { hasText: new RegExp(`^${name.replace(/\./g, "\\.")}$`) }) })
			.first();
	const openInEditor = async (name) => {
		await main.locator(".sidebar .sidebar__item", { hasText: "문서" }).click();
		await rowFor(name).waitFor({ timeout: 30_000 });
		await rowFor(name).click({ modifiers: ["Alt"] });
		const editor = main.locator('[data-document-editor][data-editor-surface="pdf"]').last();
		await editor.waitFor({ timeout: 15_000 });
		const stage = editor.locator('[data-pdf-page-stage="1"]');
		await stage.waitFor({ timeout: 15_000 });
		return { editor, stage };
	};

	// 1. Human: black redact over the name, whiteout over the account number.
	{
		const { editor, stage } = await openInEditor("manual.pdf");
		const dragOnStage = async (x0, y0, x1, y1) => {
			const box = await stage.boundingBox();
			if (box === null) throw new Error("PDF stage has no bounding box");
			const fx = (x) => box.x + (box.width * x) / PAGE[0];
			const fy = (y) => box.y + box.height * (1 - y / PAGE[1]);
			await main.mouse.move(fx(x0), fy(y1));
			await main.mouse.down();
			await main.mouse.move(fx(x1), fy(y0), { steps: 8 });
			await main.mouse.up();
		};
		await shot("01-manual-before");
		await editor.locator('button[data-pdf-tool="redact"]').click();
		await dragOnStage(122, 693, 330, 720);
		const redacted = await poll(() => editor.innerText(), (txt) => txt.includes("가리기 영역을 PDF에 적용했습니다"), 15_000);
		check("Black redaction saved from the toolbar", redacted.includes("가리기 영역을 PDF에 적용했습니다"));
		await editor.locator('button[data-pdf-redact-mode="white"]').click();
		await dragOnStage(40, 633, 330, 660);
		const whited = await poll(() => editor.innerText(), (txt) => txt.includes("화이트아웃을 PDF에 적용했습니다"), 15_000);
		check("Whiteout saved from the toolbar", whited.includes("화이트아웃을 PDF에 적용했습니다"));
		await shot("02-manual-after");
		copyFileSync(MANUAL, join(EVIDENCE, "manual-redacted.pdf"));
		const text = await expectGone(MANUAL, ["Kim Minsu", "Minsu", "9988-7766-55"], "manual");
		check("manual: the black box reads redacted-1", text.includes("redacted-1"), text);
		check("manual: the whiteout writes no second placeholder", !text.includes("redacted-2"), text);
		check("manual: the public line is untouched", text.includes("Public note: this line stays"), text);
		check("manual: the label before the name stays", text.includes("Customer:"), text);
	}

	// 2. Live AI: mask name, phone and e-mail with labelled placeholders.
	{
		await openInEditor("privacy.pdf");
		const sidebar = main.locator(`[data-document-editor-sidebar="${PRIVACY}"]`);
		await sidebar.waitFor({ timeout: 10_000 });
		const aiInput = sidebar.locator("textarea");
		await aiInput.waitFor({ timeout: 10_000 });
		await shot("03-privacy-before");
		await aiInput.click();
		await main.keyboard.type(
			"이 PDF에서 고객 이름(Hong Gildong), 전화번호, 이메일 주소를 각각 검은색으로 가려줘. 라벨은 이름은 name, 전화번호는 phone, 이메일은 email로 해줘. 'Customer:', 'Phone:', 'Email:' 같은 항목 이름과 Public note 줄은 그대로 둬.",
		);
		await main.keyboard.press("Enter");
		await sidebar.locator('[data-edit-state="running"]').waitFor({ timeout: 20_000 });
		await poll(async () => (await sidebar.locator('[data-edit-state="running"]').count()) === 0, Boolean, 420_000);
		const states = await sidebar.locator("[data-edit-state]").evaluateAll((els) => els.map((e) => e.getAttribute("data-edit-state")));
		console.log(`AI turn states=${JSON.stringify(states)}\n${(await sidebar.innerText()).slice(-1500)}`);
		check("AI turn finished with a change", states.at(-1) === "changed", JSON.stringify(states));
		await shot("04-privacy-after-ai");
		copyFileSync(PRIVACY, join(EVIDENCE, "privacy-redacted.pdf"));
		const text = await expectGone(PRIVACY, ["Hong Gildong", "Gildong", "010-1234-5678", "gildong@example.com"], "ai");
		for (const placeholder of ["name-1", "phone-1", "email-1"]) check(`ai: reads ${placeholder}`, text.includes(placeholder), text);
		check("ai: the public line is untouched", text.includes("Public note: keep this line"), text);
		writeFileSync(join(EVIDENCE, "privacy-redacted.txt"), `${text}\n`);
	}
} catch (error) {
	check("the lane ran to the end", false, error instanceof Error ? error.message.split("\n")[0] : String(error));
	for (const page of app.windows()) {
		await page.screenshot({ path: join(EVIDENCE, "failure.png") }).catch(() => undefined);
	}
} finally {
	await app.close().catch(() => undefined);
	service?.close();
	try {
		rmRetry(WORK);
	} catch {
		rmSync(WORK, { recursive: true, force: true });
	}
}

if (failures.length > 0) {
	console.error(`LIVE PDF TRUE REDACTION QA FAILED (${failures.length}): ${failures.join(", ")}`);
	process.exit(1);
}
console.log("ALL LIVE PDF TRUE REDACTION CHECKS PASSED");
