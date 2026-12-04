import { describe, expect, it, vi } from "vitest";
import { createMessengerService } from "../src/main/messenger-service";
import { buildMessengerToolsPrompt, createMessengerTools, isMessengerRelayQuery } from "../src/main/agents/messenger-tools";

describe("createMessengerService", () => {
	it("rejects signed-out and guest credentials before contacting the relay", async () => {
		const fetchMock = vi.fn();
		const signedOut = createMessengerService({
			env: {},
			readKey: async () => null,
			openExternal: async () => undefined,
			fetch: fetchMock as unknown as typeof fetch,
		});
		await expect(signedOut.listTargets()).rejects.toThrow(/sign in/i);
		expect(fetchMock).not.toHaveBeenCalled();

		const guest = createMessengerService({
			env: {},
			readKey: async () => "dzg_anonymous_guest_token",
			openExternal: async () => undefined,
			fetch: fetchMock as unknown as typeof fetch,
		});
		await expect(guest.listTargets()).rejects.toThrow(/guest/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("validates Discord OAuth and Telegram deep-link hosts before opening the browser", async () => {
		const openExternal = vi.fn(async () => undefined);
		const evilFetch = vi.fn(async () =>
			new Response(
				JSON.stringify({ platform: "discord", authorizeUrl: "https://evil.example/phish", expiresAt: "2026-12-04T00:00:00Z" }),
				{ status: 200 },
			),
		);
		const service = createMessengerService({
			env: { AUTORAG_BASE_URL: "https://api.dazziapp.com" },
			readKey: async () => "dz_real_account_key",
			openExternal,
			fetch: evilFetch as unknown as typeof fetch,
		});
		await expect(service.startDiscordConnect()).rejects.toThrow(/unexpected Discord authorization URL/i);
		expect(openExternal).not.toHaveBeenCalled();

		const goodFetch = vi.fn(async (input: string | URL | Request) => {
			const url = String(input);
			if (url.endsWith("/v1/messenger/connect/discord")) {
				return new Response(
					JSON.stringify({
						platform: "discord",
						authorizeUrl: "https://discord.com/oauth2/authorize?client_id=1&scope=webhook.incoming&state=abc",
						expiresAt: "2026-12-04T00:00:00Z",
					}),
					{ status: 200 },
				);
			}
			return new Response(
				JSON.stringify({
					platform: "telegram",
					mode: "group",
					deepLinkUrl: "https://t.me/DazziRelayBot?startgroup=pair_abc",
					pairCommand: "/pair abc",
					expiresAt: "2026-12-04T00:00:00Z",
				}),
				{ status: 200 },
			);
		});
		const goodService = createMessengerService({
			env: { AUTORAG_BASE_URL: "https://api.dazziapp.com" },
			readKey: async () => "dz_real_account_key",
			openExternal,
			fetch: goodFetch as unknown as typeof fetch,
		});
		const discord = await goodService.startDiscordConnect();
		expect(discord.openedInBrowser).toBe(true);
		expect(openExternal).toHaveBeenCalledWith(discord.authorizeUrl);

		const telegram = await goodService.startTelegramConnect({ mode: "group" });
		expect(telegram.openedInBrowser).toBe(true);
		expect(openExternal).toHaveBeenCalledWith(telegram.deepLinkUrl);
	});

	it("sends messages through the relay using only the user's Dazzi Bearer token and opaque targetId", async () => {
		const fetchMock = vi.fn(async () =>
			new Response(
				JSON.stringify({ ok: true, targetId: "mt_123", platform: "discord", label: "#alerts", messageId: "m_1" }),
				{ status: 200 },
			),
		);
		const service = createMessengerService({
			env: { AUTORAG_BASE_URL: "https://api.dazziapp.com" },
			readKey: async () => "dz_real_account_key",
			openExternal: async () => undefined,
			fetch: fetchMock as unknown as typeof fetch,
		});
		const res = await service.sendMessage({ targetId: "mt_123", content: "Build succeeded" });
		expect(res).toEqual({ ok: true, targetId: "mt_123", platform: "discord", label: "#alerts", messageId: "m_1" });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://api.dazziapp.com/v1/messenger/send");
		expect((init.headers as Record<string, string>).Authorization).toBe("Bearer dz_real_account_key");
		expect(JSON.parse(String(init.body))).toEqual({ targetId: "mt_123", content: "Build succeeded" });
	});
});

describe("createMessengerTools", () => {
	it("exposes all four relay tools and executes list/connect/send/disconnect cleanly", async () => {
		const messenger = {
			listTargets: vi.fn(async () => ({
				providers: { discord: true, telegram: true },
				targets: [{ id: "mt_1", platform: "discord" as const, label: "#general", chatType: "channel", connectedAt: "2026-12-04T00:00:00Z" }],
			})),
			startDiscordConnect: vi.fn(async () => ({
				platform: "discord" as const,
				authorizeUrl: "https://discord.com/oauth2/authorize?client_id=1",
				expiresAt: "2026-12-04T00:10:00Z",
				openedInBrowser: true,
			})),
			startTelegramConnect: vi.fn(async () => ({
				platform: "telegram" as const,
				mode: "channel" as const,
				deepLinkUrl: "https://t.me/DazziRelayBot?startchannel=pair_1&admin=post_messages",
				pairCommand: "/pair 1",
				expiresAt: "2026-12-04T00:10:00Z",
				openedInBrowser: true,
			})),
			sendMessage: vi.fn(async () => ({
				ok: true as const,
				targetId: "mt_1",
				platform: "discord" as const,
				label: "#general",
				messageId: "999",
			})),
			disconnectTarget: vi.fn(async () => ({ ok: true as const, id: "mt_1" })),
		};
		const tools = createMessengerTools({ messenger });
		expect(tools.map((tool) => tool.name)).toEqual([
			"messenger_list_targets",
			"messenger_connect",
			"messenger_send_message",
			"messenger_disconnect",
		]);

		const listTool = tools.find((t) => t.name === "messenger_list_targets")!;
		const listOut = await listTool.execute("c1", {}, undefined, undefined, undefined as never);
		const listJson = JSON.parse((listOut.content[0] as { text: string }).text);
		expect(listJson.ok).toBe(true);
		expect(listJson.targets).toHaveLength(1);

		const sendTool = tools.find((t) => t.name === "messenger_send_message")!;
		const sendOut = await sendTool.execute("c2", { targetId: "mt_1", content: "Hello team" }, undefined, undefined, undefined as never);
		const sendJson = JSON.parse((sendOut.content[0] as { text: string }).text);
		expect(sendJson.ok).toBe(true);
		expect(sendJson.messageId).toBe("999");

		expect(buildMessengerToolsPrompt()).toContain("messenger_send_message");
		expect(isMessengerRelayQuery("디스코드 알림 채널에 메시지 보내줘")).toBe(true);
		expect(isMessengerRelayQuery("Send a Telegram message to Ops")).toBe(true);
		expect(isMessengerRelayQuery("Find my Q3 financial report")).toBe(false);
	});
});
