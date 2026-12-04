import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createGmailConnectService, type GmailLibrarian, standInFetch, standInOpen } from "../src/main/gmail-connect";

function setup(config: unknown, overrides: Partial<GmailLibrarian> = {}, env: Record<string, string | undefined> = { AUTORAG_GOOGLE_CLIENT_SECRET: "s3cret" }) {
	const dir = mkdtempSync(join(tmpdir(), "dazzi-gmail-"));
	const configPath = join(dir, "config.json");
	if (config !== undefined) writeFileSync(configPath, JSON.stringify(config));
	const opened: string[] = [];
	const logins = new Set<string>();
	const librarian: GmailLibrarian = {
		resolveGoogleClient: ({ env: e }) => {
			if (!e.AUTORAG_GOOGLE_CLIENT_SECRET) throw new Error("No Google client secret.");
			return { clientId: "cid", clientSecret: String(e.AUTORAG_GOOGLE_CLIENT_SECRET) };
		},
		gmailLoginStatus: async (email) => ({ email: email.toLowerCase(), loggedIn: logins.has(email.toLowerCase()) }),
		connectGmail: async (options) => {
			if (options.logout !== undefined) {
				logins.delete(options.logout);
				return { email: options.logout, loggedOut: true, channel: null, warnings: [], next: [] };
			}
			options.onAuthUrl?.("https://accounts.google.com/o/oauth2/v2/auth?x=1");
			logins.add("me@gmail.com");
			const config = JSON.parse(readFileSync(options.autoragConfig, "utf8"));
			config.messaging = { channels: { gmail: { kind: "gmail", account: "me@gmail.com", mode: "send" } } };
			writeFileSync(options.autoragConfig, JSON.stringify(config));
			return { email: "me@gmail.com", channel: { key: "gmail", created: true, mode: "send" }, warnings: [], next: [] };
		},
		...overrides,
	};
	const service = createGmailConnectService({
		configPath: () => configPath,
		env,
		openExternal: async (url) => void opened.push(url),
		librarian,
	});
	return { service, configPath, opened, logins };
}

const connectedConfig = { messaging: { channels: { gmail: { kind: "gmail", account: "me@gmail.com", mode: "send" }, ops: { kind: "slack" } } } };

describe("gmail status", () => {
	it("is not connected with no config at all, and can connect when the build has a client", async () => {
		expect(await setup(undefined).service.status()).toEqual({ connected: false, email: null, canConnect: true });
	});

	it("is connected only when the channel exists and a login is kept for its address", async () => {
		const withLogin = setup(connectedConfig);
		withLogin.logins.add("me@gmail.com");
		expect(await withLogin.service.status()).toEqual({ connected: true, email: "me@gmail.com", canConnect: true });
		expect(await setup(connectedConfig).service.status()).toEqual({ connected: false, email: "me@gmail.com", canConnect: true });
	});

	it("says it cannot connect when this build has no Google client", async () => {
		expect((await setup(undefined, {}, {}).service.status()).canConnect).toBe(false);
	});
});

describe("gmail connect", () => {
	it("logs in, opens Google through the app (not a program), and ends connected with the channel written", async () => {
		const { service, opened, configPath } = setup({ searchPaths: ["/d"] });
		const result = await service.connect();
		expect(result).toEqual({ ok: true, status: { connected: true, email: "me@gmail.com", canConnect: true } });
		expect(opened).toEqual(["https://accounts.google.com/o/oauth2/v2/auth?x=1"]);
		expect(JSON.parse(readFileSync(configPath, "utf8")).messaging.channels.gmail).toMatchObject({ kind: "gmail", account: "me@gmail.com" });
	});

	it("tells the librarian not to launch a browser of its own", async () => {
		const connectGmail = vi.fn<GmailLibrarian["connectGmail"]>(async () => ({ email: "me@gmail.com", channel: null, warnings: [], next: [] }));
		await setup(undefined, { connectGmail }).service.connect();
		expect(connectGmail.mock.calls[0]?.[0]).toMatchObject({ openBrowser: false, client: { clientId: "cid", clientSecret: "s3cret" } });
	});

	it("says plainly that there is no client, and does not open anything", async () => {
		const { service, opened } = setup(undefined, {}, {});
		const result = await service.connect();
		expect(result).toMatchObject({ ok: false, code: "no-client" });
		expect(opened).toEqual([]);
	});

	it("reports a failure with Google's own words, never a secret", async () => {
		const { service } = setup(undefined, {
			connectGmail: async () => {
				throw new Error("You did not allow access, so nothing was connected.");
			},
		});
		const result = await service.connect();
		expect(result).toEqual({ ok: false, code: "failed", message: "You did not allow access, so nothing was connected." });
	});

	it("refuses a second login while one is waiting, and cancel ends the first", async () => {
		let release: () => void = () => undefined;
		const { service } = setup(undefined, {
			connectGmail: (options) =>
				new Promise((_resolve, reject) => {
					release = () => reject(new Error("The login was cancelled."));
					options.signal?.addEventListener("abort", () => release(), { once: true });
				}),
		});
		const first = service.connect();
		expect(await service.connect()).toMatchObject({ ok: false, code: "busy" });
		await service.cancel();
		expect(await first).toMatchObject({ ok: false, code: "cancelled" });
		// and a new login can start afterwards
		const again = service.connect();
		await service.cancel();
		expect(await again).toMatchObject({ ok: false, code: "cancelled" });
	});
});

describe("gmail disconnect", () => {
	it("revokes the login, removes only the gmail channel, and keeps everything else in the config", async () => {
		const { service, configPath, logins } = setup({ searchPaths: ["/d"], ...connectedConfig });
		logins.add("me@gmail.com");
		const status = await service.disconnect();
		expect(status).toEqual({ connected: false, email: null, canConnect: true });
		expect(logins.has("me@gmail.com")).toBe(false);
		const written = JSON.parse(readFileSync(configPath, "utf8"));
		expect(written.messaging.channels).toEqual({ ops: { kind: "slack" } });
		expect(written.searchPaths).toEqual(["/d"]);
	});

	it("does nothing when there is nothing to disconnect", async () => {
		expect(await setup(undefined).service.disconnect()).toEqual({ connected: false, email: null, canConnect: true });
	});
});

describe("the stand-in for Google (QA only)", () => {
	it("sends Google's three hosts to the stand-in and leaves every other address alone", async () => {
		const seen: string[] = [];
		const fake = (async (url: string | URL | Request) => {
			seen.push(String(url));
			return new Response("{}");
		}) as typeof fetch;
		const wrapped = standInFetch("http://127.0.0.1:9", fake);
		await wrapped("https://oauth2.googleapis.com/token");
		await wrapped("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
		await wrapped("https://example.com/x");
		expect(seen).toEqual(["http://127.0.0.1:9/token", "http://127.0.0.1:9/gmail/v1/users/me/messages/send", "https://example.com/x"]);
	});

	it("'opens' the login page by asking the stand-in for it, which answers the loopback itself", async () => {
		const seen: string[] = [];
		const fake = (async (url: string | URL | Request) => {
			seen.push(String(url));
			return new Response("ok");
		}) as typeof fetch;
		await standInOpen("http://127.0.0.1:9", fake)("https://accounts.google.com/o/oauth2/v2/auth?client_id=c&state=s");
		expect(seen).toEqual(["http://127.0.0.1:9/auth?client_id=c&state=s"]);
	});
});
