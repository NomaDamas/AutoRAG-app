/**
 * Manual QA — Settings → Apps → "Send mail with Gmail", in the real built app.
 *
 * The real app runs end to end: the real renderer, preload bridge, main-process service and the real librarian login
 * (PKCE, loopback redirect, token exchange, keychain, config write). Only Google is a stand-in: a loopback server that
 * answers the login page, the token endpoint, tokeninfo and revoke. The app is pointed at it only because this harness
 * launches the unpackaged app with AUTORAG_QA_GOOGLE_STAND_IN (a packaged app ignores it). Real Google is not driven
 * here.
 *
 *   1. the section is on the Apps page with one button, Connect;
 *   2. Connect shows "Waiting for Google…" with Cancel; the stand-in saw a proper login request (PKCE S256, only the
 *      send permission, loopback redirect); Cancel goes back to Connect with no error;
 *   3. Connect again, answered: the address shows with Disconnect; the config holds a gmail channel naming only the
 *      address; no file the app wrote holds the client secret, the refresh token or the access token; the keychain
 *      holds the login; the stand-in saw the code exchanged with the verifier;
 *   4. the connection is still there after leaving and reopening the page;
 *   5. Disconnect: the stand-in saw the revoke, the keychain item and the config channel are gone;
 *   6. a refusal at Google ("access_denied") shows its message and leaves Connect;
 *   7. a build without a Google client says so and cannot start a login (also in Korean).
 *
 * macOS and Windows. On macOS the login goes to a throwaway keychain, so run it in a VM:
 *   bun run qa script --vm scripts/manual-qa/run-qa-settings-gmail-connect.mjs
 * On Windows it goes to a DPAPI-sealed file under a LOCALAPPDATA inside the lane's own folder (bun scripts/manual-qa/run-all.mjs gmail-connect).
 * Screenshots land in $QA_OUT (default .omo/evidence/settings-gmail-connect/). Prereq: bun run build.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";
import { GMAIL_SERVICE, prepareLoginStore } from "./gmail-stand-in.mjs";
import { rmRetry, writeMinsyncStub } from "./platform.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/settings-gmail-connect");
mkdirSync(EVIDENCE, { recursive: true });
const LOG = join(EVIDENCE, "run.log");
writeFileSync(LOG, "");
const log = (line) => {
	console.log(line);
	appendFileSync(LOG, `${line}\n`);
};
const failures = [];
const check = (label, ok, detail = "") => {
	log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` :: ${detail}` : ""}`);
	if (!ok) failures.push(label);
};

if (process.platform !== "darwin" && process.platform !== "win32") {
	log("SKIP: this lane covers the macOS keychain and Windows DPAPI");
	process.exit(0);
}

const WORK = mkdtempSync(join(tmpdir(), "dazzi-qa-gmail-connect-"));
const HOME_DIR = join(WORK, "home");
const AUTORAG_HOME = join(WORK, "autorag-home");
const AGENT_DIR = join(WORK, "pi-agent");
const CONFIG = join(WORK, "config.json");
const USER_DATA = join(WORK, "user-data");
for (const folder of ["Desktop", "Documents", "Downloads", ".Trash"]) mkdirSync(join(HOME_DIR, folder), { recursive: true });
mkdirSync(join(WORK, "workspace"), { recursive: true });
mkdirSync(AGENT_DIR, { recursive: true });
writeMinsyncStub(join(AUTORAG_HOME, "bin"));

// `security` finds the default keychain through HOME, so the app keeps the guest's real HOME (a scratch HOME has no
// default keychain and `security add-generic-password` then waits for ever). Everything else the app writes is isolated.
const loginStore = prepareLoginStore(WORK, "scripts/manual-qa/run-qa-settings-gmail-connect.mjs");
const securityEnv = () => process.env;

// ── The stand-in for Google ────────────────────────────────────────────────
const ACCOUNT = `qa-${randomBytes(3).toString("hex")}@example.com`;
const CLIENT_ID = "qa-client-id.apps.googleusercontent.com";
const CLIENT_SECRET = `qa-client-secret-${randomBytes(6).toString("hex")}`;
const REFRESH = `1//qa-refresh-${randomBytes(6).toString("hex")}`;
const ACCESS = `ya29.qa-access-${randomBytes(6).toString("hex")}`;
const idToken = () => {
	const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${part({ alg: "none" })}.${part({ email: ACCOUNT })}.x`;
};
const seen = { auth: [], token: [], tokeninfo: [], revoke: [] };
/** "answer": redirect with a code; "hold": keep the login page open; "deny": redirect with access_denied. */
let mode = "answer";
const readBody = (req) =>
	new Promise((resolve) => {
		let text = "";
		req.on("data", (chunk) => {
			text += chunk;
		});
		req.on("end", () => resolve(text));
	});
const google = createServer(async (req, res) => {
	const url = new URL(req.url ?? "/", "http://127.0.0.1");
	if (req.method === "GET" && url.pathname === "/auth") {
		const query = Object.fromEntries(url.searchParams);
		seen.auth.push(query);
		const redirect = new URL(query.redirect_uri);
		redirect.searchParams.set("state", query.state);
		if (mode === "deny") redirect.searchParams.set("error", "access_denied");
		else redirect.searchParams.set("code", "qa-code");
		if (mode === "hold") return; // the page stays open: the app is waiting for Google
		await fetch(redirect).catch(() => undefined);
		res.writeHead(200).end("ok");
		return;
	}
	const body = new URLSearchParams(await readBody(req));
	if (req.method === "POST" && url.pathname === "/token") {
		seen.token.push(Object.fromEntries(body));
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 3599, scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send", id_token: idToken() }));
		return;
	}
	if (req.method === "POST" && url.pathname === "/tokeninfo") {
		seen.tokeninfo.push(Object.fromEntries(body));
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ email: ACCOUNT, scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send", expires_in: "3500" }));
		return;
	}
	if (req.method === "POST" && url.pathname === "/revoke") {
		seen.revoke.push(Object.fromEntries(body));
		res.writeHead(200, { "content-type": "application/json" }).end("{}");
		return;
	}
	res.writeHead(404).end();
});
await new Promise((resolve) => google.listen(0, "127.0.0.1", resolve));
const STAND_IN = `http://127.0.0.1:${google.address().port}`;

writeFileSync(
	CONFIG,
	`${JSON.stringify(
		{
			searchPaths: [join(HOME_DIR, "Documents")],
			workspacePath: join(WORK, "workspace"),
			memoryPath: join(WORK, "memory.json"),
			minSync: { enabled: true, autoInstall: false, embedder: { id: "native:Qwen/Qwen3-Embedding-0.6B", dimension: 1024 } },
			jikji: false,
			webSearch: { enabled: false },
			queryDecomposition: false,
		},
		null,
		2,
	)}\n`,
);

let app;
let swept = false;
/** The file the librarian's Windows store keeps one login in: sha256 of "service\naccount". */
const dpapiFile = () => join(loginStore.directory, `${createHash("sha256").update(`${GMAIL_SERVICE}\n${ACCOUNT}`).digest("hex")}.bin`);
const keychainHas = () => {
	if (process.platform === "win32") return existsSync(dpapiFile());
	try {
		execFileSync("security", ["find-generic-password", "-a", ACCOUNT, "-s", GMAIL_SERVICE], { stdio: "ignore", env: securityEnv() });
		return true;
	} catch {
		return false;
	}
};
const sweep = () => {
	if (swept) return;
	swept = true;
	app?.close().catch(() => undefined);
	google.close();
	if (process.platform === "darwin") try {
		execFileSync("security", ["delete-generic-password", "-a", ACCOUNT, "-s", GMAIL_SERVICE], { stdio: "ignore", env: securityEnv() });
	} catch {
		// Never stored, or already removed by Disconnect.
	}
	loginStore.dispose();
	try {
		rmRetry(WORK);
	} catch (error) {
		// Windows keeps a file locked for a moment after the app exits; a leftover temp folder is not a failed check.
		log(`cleanup: ${WORK} stayed behind (${error.code ?? error.message})`);
	}
};
process.on("exit", sweep);

const baseEnv = {
	AUTORAG_HOME,
	AUTORAG_CONFIG: CONFIG,
	PI_CODING_AGENT_DIR: AGENT_DIR,
	AUTORAG_SKIP_DUPEY_CHECK: "1",
	...loginStore.env,
	ELECTRON_RENDERER_URL: "",
	PATH: `${join(AUTORAG_HOME, "bin")}${delimiter}${process.env.PATH ?? ""}`,
};
const withGoogle = { ...baseEnv, AUTORAG_QA_GOOGLE_STAND_IN: STAND_IN, AUTORAG_GOOGLE_CLIENT_ID: CLIENT_ID, AUTORAG_GOOGLE_CLIENT_SECRET: CLIENT_SECRET };

/** Every file under `dir` (not the keychain) that contains one of `needles`. */
function filesHolding(dir, needles) {
	const hits = [];
	const walk = (path) => {
		let entries;
		try {
			entries = readdirSync(path, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = join(path, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && statSync(full).size < 8_000_000) {
				let text;
				try {
					text = readFileSync(full).toString("latin1");
				} catch (error) {
					// Windows: a file the running app holds open (Chromium's own databases) cannot be read; say which.
					if (error.code !== "EBUSY" && error.code !== "EPERM") throw error;
					log(`unreadable while the app runs (${error.code}): ${full}`);
					continue;
				}
				if (needles.some((needle) => text.includes(needle))) hits.push(full);
			}
		}
	};
	walk(dir);
	return hits;
}

/** The Gmail row only: the Apps page has a Connect button on every other app too. */
const gmailRow = (page) => page.locator(".settings-list-row").filter({ has: page.locator(".settings-list-title", { hasText: /^Gmail$/ }) });

async function openAppsPage(page) {
	if ((await page.locator(".settings-view").count()) === 0) {
		await page.locator(".sidebar__item--settings").click();
		await page.waitForSelector(".settings-view");
	}
	await page.locator('[data-settings-nav="apps"]').click();
	await page.waitForSelector(".settings-apps");
}

async function launch(env, language, userDataDir = USER_DATA) {
	app = await launchFinder({ userDataDir, env, language });
	const page = await finderWindow(app, 30_000);
	page.setDefaultTimeout(20_000);
	page.on("pageerror", (error) => log(`[pageerror] ${String(error).slice(0, 200)}`));
	await page.waitForSelector(".sidebar__item--settings", { timeout: 30_000 });
	return page;
}
const shot = async (page, name, locator) => {
	await page.waitForTimeout(400);
	const path = join(EVIDENCE, `${name}.png`);
	if (locator === undefined) await page.screenshot({ path });
	else await locator.screenshot({ path });
	log(`screenshot: ${name}.png`);
};

let page;
try {
	page = await launch(withGoogle, "en");
	await openAppsPage(page);
	// 1. The section and its one button.
	await page.getByText("Send mail with Gmail", { exact: true }).waitFor();
	const connect = gmailRow(page).getByRole("button", { name: "Connect", exact: true });
	await connect.waitFor();
	check("the Gmail section is on the Apps page", (await page.getByText("Send mail with Gmail", { exact: true }).count()) === 1);
	await page.getByText("Send mail with Gmail", { exact: true }).scrollIntoViewIfNeeded();
	await shot(page, "01-apps-not-connected");

	// 2. Connect, held: Waiting for Google… and Cancel.
	mode = "hold";
	await connect.click();
	await page.getByText("Waiting for Google…", { exact: true }).waitFor();
	await page.waitForFunction(() => document.body.innerText.includes("Waiting for Google"));
	for (let i = 0; i < 40 && seen.auth.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
	check("Connect shows that Google is being waited for", await page.getByText("Waiting for Google…", { exact: true }).isVisible());
	const auth = seen.auth[0] ?? {};
	check("the login request reached Google's page with the client id", auth.client_id === CLIENT_ID, JSON.stringify(auth).slice(0, 160));
	check("it asks for PKCE S256 and a loopback redirect", auth.code_challenge_method === "S256" && /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(auth.redirect_uri ?? ""), `${auth.code_challenge_method} ${auth.redirect_uri}`);
	check("it asks only to send mail (plus who you are)", (auth.scope ?? "").split(" ").sort().join(" ") === ["email", "https://www.googleapis.com/auth/gmail.send", "openid"].sort().join(" "), auth.scope);
	check("the client secret is not in the page address", !JSON.stringify(auth).includes(CLIENT_SECRET));
	await page.getByText("Waiting for Google…", { exact: true }).scrollIntoViewIfNeeded();
	await shot(page, "02-waiting-for-google");
	await gmailRow(page).getByRole("button", { name: "Cancel", exact: true }).click();
	await gmailRow(page).getByRole("button", { name: "Connect", exact: true }).waitFor();
	check("Cancel goes back to Connect", (await page.getByText("Waiting for Google…", { exact: true }).count()) === 0);
	check("Cancel shows no error", (await page.locator('.settings-apps [role="alert"]').count()) === 0);
	check("nothing was stored by a cancelled login", !keychainHas() && seen.token.length === 0);

	// 3. Connect, answered.
	mode = "answer";
	seen.auth.length = 0;
	await gmailRow(page).getByRole("button", { name: "Connect", exact: true }).click();
	await page.getByText(ACCOUNT, { exact: true }).waitFor({ timeout: 30_000 });
	check("the connected address is shown", await page.getByText(ACCOUNT, { exact: true }).isVisible());
	check("only Disconnect is offered now", (await gmailRow(page).getByRole("button", { name: "Disconnect", exact: true }).count()) === 1 && (await gmailRow(page).getByRole("button").count()) === 1 && (await page.getByText("Waiting for Google…").count()) === 0);
	await page.getByText(ACCOUNT, { exact: true }).scrollIntoViewIfNeeded();
	await shot(page, "03-connected");
	const exchange = seen.token[0] ?? {};
	const challenge = createHash("sha256").update(exchange.code_verifier ?? "").digest("base64url");
	check("the code was exchanged with the PKCE verifier that matches the challenge", exchange.grant_type === "authorization_code" && challenge === seen.auth[0]?.code_challenge, JSON.stringify({ grant: exchange.grant_type }));
	check("Google was asked to vouch for the new login (tokeninfo)", seen.tokeninfo.length === 1 && seen.tokeninfo[0].access_token === ACCESS);
	const written = JSON.parse(readFileSync(CONFIG, "utf8"));
	check("the config holds a gmail channel that names only the address", JSON.stringify(written.messaging?.channels) === JSON.stringify({ gmail: { kind: "gmail", account: ACCOUNT, mode: "send" } }), JSON.stringify(written.messaging?.channels));
	check("the rest of the config is untouched", JSON.stringify(written.searchPaths) === JSON.stringify([join(HOME_DIR, "Documents")]) && written.jikji === false, JSON.stringify(written.searchPaths));
	const leaks = filesHolding(WORK, [CLIENT_SECRET, REFRESH, ACCESS]);
	check("no file the app wrote holds the client secret, the refresh token or the access token", leaks.length === 0, leaks.join(", "));
	check(process.platform === "win32" ? "the login is sealed with DPAPI in the app's LOCALAPPDATA" : "the login is in the keychain", keychainHas(), process.platform === "win32" ? dpapiFile() : "");

	// 4. Leave the page and come back.
	await page.locator('[data-settings-nav="general"]').click();
	await page.locator('[data-settings-nav="apps"]').click();
	await page.getByText(ACCOUNT, { exact: true }).waitFor();
	check("the connection is still shown after leaving and reopening the page", await page.getByText(ACCOUNT, { exact: true }).isVisible());

	// 5. Disconnect.
	await gmailRow(page).getByRole("button", { name: "Disconnect", exact: true }).click();
	await gmailRow(page).getByRole("button", { name: "Connect", exact: true }).waitFor();
	check("Disconnect goes back to Connect and the address is gone", (await page.getByText(ACCOUNT, { exact: true }).count()) === 0);
	check("Google was told to revoke the login", seen.revoke.length === 1 && seen.revoke[0].token === REFRESH);
	check("the stored login is gone", !keychainHas());
	const after = JSON.parse(readFileSync(CONFIG, "utf8"));
	check("the gmail channel is gone from the config and the rest is still there", after.messaging?.channels?.gmail === undefined && JSON.stringify(after.searchPaths) === JSON.stringify([join(HOME_DIR, "Documents")]), JSON.stringify(after.messaging));
	await shot(page, "04-disconnected");

	// 6. A refusal at Google.
	mode = "deny";
	await gmailRow(page).getByRole("button", { name: "Connect", exact: true }).click();
	await page.locator('.settings-apps [role="alert"]').waitFor({ timeout: 30_000 });
	const message = await page.locator('.settings-apps [role="alert"]').innerText();
	check("a refusal at Google is shown in plain words", /did not allow access/i.test(message), message);
	check("and Connect is offered again", (await gmailRow(page).getByRole("button", { name: "Connect", exact: true }).count()) === 1);
	await page.locator('.settings-apps [role="alert"]').scrollIntoViewIfNeeded();
	await shot(page, "05-refused");
	check("nothing was stored after the refusal", !keychainHas());

	// 7. A build without a Google client, in Korean.
	await app.close();
	app = undefined;
	// A fresh profile: the first one already settled on English.
	page = await launch({ ...baseEnv, AUTORAG_QA_GOOGLE_STAND_IN: STAND_IN }, "ko", join(WORK, "user-data-ko"));
	await openAppsPage(page);
	await page.getByText("Gmail로 메일 보내기", { exact: true }).waitFor();
	const koText = await page.locator(".settings-apps").innerText();
	check("without a client the page says so, in Korean", koText.includes("Google 로그인이 설정되어 있지 않습니다"), koText.slice(-160));
	const koButton = gmailRow(page).getByRole("button", { name: "연결", exact: true });
	check("and the Connect button cannot be pressed", await koButton.isDisabled());
	await page.getByText("Gmail로 메일 보내기", { exact: true }).scrollIntoViewIfNeeded();
	await shot(page, "06-no-client-korean");
} catch (error) {
	check("the lane ran to the end", false, String(error?.stack ?? error).slice(0, 600));
	if (page !== undefined) {
		const alert = await page.locator('.settings-apps [role="alert"]').allInnerTexts().catch(() => []);
		const gmail = await gmailRow(page).innerText().catch(() => "(no gmail row)");
		log(`state at failure: alert=${JSON.stringify(alert)} row=${JSON.stringify(gmail)} auth=${seen.auth.length} token=${seen.token.length} tokeninfo=${seen.tokeninfo.length}`);
		await page.screenshot({ path: join(EVIDENCE, "99-failure.png") }).catch(() => undefined);
	}
}

log(failures.length === 0 ? "ALL CHECKS PASSED" : `FAILED: ${failures.length}\n${failures.map((f) => ` - ${f}`).join("\n")}`);
// Let the app exit before its folder is removed.
await app?.close().catch(() => undefined);
app = undefined;
sweep();
process.exit(failures.length === 0 ? 0 : 1);
