import { defineTool, type AgentToolResult, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { MessengerService, TelegramConnectMode } from "../messenger-service";

function jsonResult(payload: unknown): AgentToolResult<undefined> {
	return {
		content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
		details: undefined,
	};
}

export interface MessengerToolsInput {
	readonly messenger: MessengerService;
}

const MESSENGER_PLATFORM_RE = /\b(?:discord|telegram)\b|디스코드|디코|텔레그램/iu;
const MESSENGER_ACTION_RE =
	/\b(?:send|post|notify|message|connect|link|disconnect|unlink|channels?|targets?)\b|보내|전송|알려|알림|연결|연동|해제|채널|목록/iu;

export function isMessengerRelayQuery(query: string): boolean {
	const trimmed = query.trim();
	if (trimmed.length === 0) return false;
	return MESSENGER_PLATFORM_RE.test(trimmed) && MESSENGER_ACTION_RE.test(trimmed);
}

export function buildMessengerToolsPrompt(): string {
	return [
		"## External Messaging via Dazzi Relay (Discord & Telegram)",
		"You can send messages to Discord channels and Telegram DMs, groups, or channels that the user has authorized through Dazzi's hosted relay — without the user ever creating a bot or pasting bot tokens.",
		"- `messenger_list_targets`: Always call this first to see which Discord channels and Telegram chats are currently connected and get their opaque `targetId`.",
		"- `messenger_connect`: If no matching channel is connected yet (or the user asks to connect a new one), call this to open the Discord OAuth approval page or Telegram deep link in the user's browser. After the user approves in Discord/Telegram, call `messenger_list_targets` again to pick up the new target.",
		"- `messenger_send_message`: Sends a text message to one connected `targetId`. Before sending to an external channel, verify the exact target and message content; if the target channel or message wording is ambiguous or was not explicitly approved by the user, ask for confirmation via `ask_user` first.",
		"- `messenger_disconnect`: Revokes and disconnects a previously linked channel when the user asks to remove it.",
	].join("\n");
}

export function createMessengerTools(input: MessengerToolsInput): readonly ToolDefinition[] {
	const listTargetsTool = defineTool({
		name: "messenger_list_targets",
		label: "List connected Discord/Telegram channels",
		description:
			"List Discord channels and Telegram chats/channels connected to the user's Dazzi account via the hosted relay, returning each target's id, platform, label, and chatType.",
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, signal) {
			try {
				const result = await input.messenger.listTargets(signal);
				return jsonResult({ ok: true, ...result });
			} catch (error) {
				return jsonResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
			}
		},
	});

	const connectTool = defineTool({
		name: "messenger_connect",
		label: "Connect a Discord channel or Telegram chat",
		description:
			"Start connecting a new Discord channel (OAuth incoming webhook) or Telegram DM/group/channel (official Dazzi bot deep link) via Dazzi's hosted relay and open the approval page in the user's browser.",
		parameters: Type.Object({
			platform: Type.Union([Type.Literal("discord"), Type.Literal("telegram")], {
				description: "Messenger platform to connect.",
			}),
			telegramMode: Type.Optional(
				Type.Union([Type.Literal("dm"), Type.Literal("group"), Type.Literal("channel")], {
					description: "For Telegram only: 'dm' (private chat with bot), 'group' (add bot to a group), or 'channel' (add bot as channel admin). Defaults to 'group'.",
				}),
			),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				if (params.platform === "discord") {
					const result = await input.messenger.startDiscordConnect({ signal });
					return jsonResult({
						ok: true,
						...result,
						nextStep:
							"The Discord authorization page has been opened in the user's browser. Once the user picks a server/channel and clicks Authorize, call messenger_list_targets to verify the new connection.",
					});
				}
				const mode: TelegramConnectMode = params.telegramMode ?? "group";
				const result = await input.messenger.startTelegramConnect({ mode, signal });
				return jsonResult({
					ok: true,
					...result,
					nextStep:
						mode === "channel"
							? `Telegram opened to add the Dazzi bot as a channel admin. If Telegram does not auto-send the pairing code, post "${result.pairCommand}" once in the channel, then call messenger_list_targets.`
							: "Telegram opened to add/start the Dazzi bot. Once the user confirms in Telegram, call messenger_list_targets to verify the new connection.",
				});
			} catch (error) {
				return jsonResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
			}
		},
	});

	const sendMessageTool = defineTool({
		name: "messenger_send_message",
		label: "Send a Discord or Telegram message",
		description:
			"Send a message through the Dazzi relay to a connected Discord channel or Telegram chat identified by targetId from messenger_list_targets.",
		parameters: Type.Object({
			targetId: Type.String({ description: "Opaque target id (mt_...) returned by messenger_list_targets." }),
			content: Type.String({ description: "Plain-text message to send (max 2000 chars for Discord, 4096 chars for Telegram)." }),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const result = await input.messenger.sendMessage(
					{ targetId: params.targetId, content: params.content },
					signal,
				);
				return jsonResult(result);
			} catch (error) {
				return jsonResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
			}
		},
	});

	const disconnectTool = defineTool({
		name: "messenger_disconnect",
		label: "Disconnect a Discord/Telegram channel",
		description: "Revoke and disconnect a previously connected Discord channel or Telegram chat from Dazzi.",
		parameters: Type.Object({
			targetId: Type.String({ description: "Opaque target id (mt_...) to disconnect." }),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const result = await input.messenger.disconnectTarget(params.targetId, signal);
				return jsonResult(result);
			} catch (error) {
				return jsonResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
			}
		},
	});

	return [listTargetsTool, connectTool, sendMessageTool, disconnectTool];
}
