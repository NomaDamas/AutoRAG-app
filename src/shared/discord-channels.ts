/**
 * What Settings → 연결된 앱 shows when Discord is connected: the channels discrawl archived from the Discord app on
 * this computer, grouped by server, and the allowlist a choice becomes. The librarian reads only
 * `datasources.<alias>.channels.ids` and matches it against each message's own channel id, so a thread is a channel
 * of its own there: choosing a channel also writes the threads known to belong to it.
 */

export interface DiscordChannelOption {
	readonly id: string;
	/** Null when Discord never named the channel anywhere on this computer. */
	readonly name: string | null;
	/** The latest message, shown to recognise a channel without a name; null when it has one. */
	readonly preview: string | null;
	readonly kind: "channel" | "thread" | "dm";
	/** Archived messages in the channel and its folded threads. */
	readonly messages: number;
	readonly threadIds: readonly string[];
}

export interface DiscordServerOption {
	readonly id: string;
	/** Null when discrawl only knows the id: the Discord Desktop cache does not carry server names. */
	readonly name: string | null;
	readonly dm: boolean;
	readonly channels: readonly DiscordChannelOption[];
}

export interface DiscordProbe {
	/** Null where the platform has no known install location (Linux). */
	readonly appInstalled: boolean | null;
}

export type DiscordChannelsResult =
	| { readonly ok: true; readonly servers: readonly DiscordServerOption[] }
	| { readonly ok: false; readonly reason: "app-missing" | "tool-missing" | "failed"; readonly detail: string };

/** The allowlist for the chosen options, in list order: each chosen channel, then its threads. */
export function discordAllowlist(servers: readonly DiscordServerOption[], selected: ReadonlySet<string>): string[] {
	const ids: string[] = [];
	for (const server of servers) {
		for (const channel of server.channels) {
			if (selected.has(channel.id)) ids.push(channel.id, ...channel.threadIds);
		}
	}
	return ids;
}

/** The options an existing allowlist ticks; ids the archive no longer lists are dropped. */
export function discordSelectionFromAllowlist(servers: readonly DiscordServerOption[], ids: readonly string[]): Set<string> {
	const wanted = new Set(ids);
	const selected = new Set<string>();
	for (const server of servers) {
		for (const channel of server.channels) {
			if (wanted.has(channel.id)) selected.add(channel.id);
		}
	}
	return selected;
}
