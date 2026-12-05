/**
 * Shared by the QA lanes that need a Gmail login: where the librarian keeps it on this OS, a login put there the way
 * `autorag connect gmail` would, and a loopback stand-in for Gmail's send endpoint. The app reaches the stand-in only
 * because the lane launches the unpackaged app with AUTORAG_QA_GOOGLE_STAND_IN (a packaged app ignores it).
 */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { userInfo } from "node:os";
import { join } from "node:path";

export const GMAIL_SERVICE = "autorag-gmail-oauth";

/**
 * macOS: the QA guest has no unlocked login keychain, so `security` would wait for a prompt nobody answers; a throwaway
 * keychain becomes the default. That changes the user's keychain settings, so it runs only as the QA guest ("admin").
 * Windows: the app gets a LOCALAPPDATA inside `work`, so the DPAPI-sealed login never lands in the runner's profile.
 */
export function prepareLoginStore(work, lane) {
	if (process.platform === "darwin") {
		if (userInfo().username !== "admin") {
			console.error(`This lane replaces the default keychain and must run in the QA VM: bun run qa script --vm ${lane}`);
			process.exit(2);
		}
		const keychain = join(work, "qa.keychain-db");
		const security = (...args) => execFileSync("security", args, { stdio: "ignore" });
		security("create-keychain", "-p", "qa", keychain);
		security("set-keychain-settings", keychain);
		security("unlock-keychain", "-p", "qa", keychain);
		security("default-keychain", "-s", keychain);
		security("list-keychains", "-d", "user", "-s", keychain);
		return {
			env: {},
			directory: undefined,
			dispose: () => {
				try {
					security("delete-keychain", keychain);
				} catch {
					// Already gone.
				}
			},
		};
	}
	const localAppData = join(work, "local-app-data");
	return { env: { LOCALAPPDATA: localAppData }, directory: join(localAppData, "AutoRAG", "secrets"), dispose: () => undefined };
}

/** Puts a login with a fresh access token where the app's librarian reads it. */
export async function seedGmailLogin(store, login) {
	const { osSecretStore } = await import("@autorag/librarian");
	const secrets = osSecretStore(store.directory === undefined ? {} : { directory: store.directory });
	await secrets.set(
		GMAIL_SERVICE,
		login.email,
		JSON.stringify({
			version: 1,
			email: login.email,
			clientId: login.clientId,
			clientSecret: login.clientSecret,
			refreshToken: login.refreshToken,
			accessToken: login.accessToken,
			expiresAt: Date.now() + 3_600_000,
			scopes: ["https://www.googleapis.com/auth/gmail.send"],
		}),
	);
	return () => secrets.delete(GMAIL_SERVICE, login.email);
}

/** The RFC 5322 mail the channel built, read back: recipients, subject and the body text. */
function readRawMail(raw) {
	const mail = Buffer.from(raw, "base64url").toString("utf8");
	const split = mail.indexOf("\r\n\r\n");
	const headers = Object.fromEntries(
		mail
			.slice(0, split)
			.split("\r\n")
			.map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]),
	);
	const text = Buffer.from(mail.slice(split + 4).replace(/\r\n/g, ""), "base64").toString("utf8").replace(/\r\n/g, "\n");
	return { to: (headers.to ?? "").split(/,\s*/).filter(Boolean), subject: headers.subject ?? "", text };
}

/** Gmail's send endpoint on loopback: every message is recorded, decoded, and answered as being in Sent. */
export async function startGmailStandIn() {
	const sends = [];
	const server = createServer((req, res) => {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => {
			if (req.method !== "POST" || req.url !== "/gmail/v1/users/me/messages/send") {
				res.writeHead(404).end();
				return;
			}
			const { raw } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
			sends.push({ ...readRawMail(raw), authorization: req.headers.authorization ?? "" });
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ id: `qa-sent-${sends.length}`, threadId: "qa-thread", labelIds: ["SENT"] }));
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { url: `http://127.0.0.1:${server.address().port}`, sends, close: () => server.close() };
}
