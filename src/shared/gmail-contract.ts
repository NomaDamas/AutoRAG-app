/** Settings → Apps → "Send mail with Gmail": the Google login (OAuth, in the person's browser) that lets the agent send from their Gmail. */

export const GMAIL_CHANNELS = {
	status: "gmail:status",
	connect: "gmail:connect",
	cancel: "gmail:cancel",
	disconnect: "gmail:disconnect",
} as const;

export interface GmailStatus {
	/** A login is kept for the configured Gmail channel's address. */
	readonly connected: boolean;
	/** The address of the Gmail channel in the config, if there is one. */
	readonly email: string | null;
	/** This build has a Google client to log in with; without one the page says so instead of failing on click. */
	readonly canConnect: boolean;
}

export type GmailConnectResult =
	| { readonly ok: true; readonly status: GmailStatus }
	| { readonly ok: false; readonly code: "cancelled" | "busy" | "no-client" | "failed"; readonly message: string };

export interface GmailBridge {
	status(): Promise<GmailStatus>;
	/** Opens Google in the browser and resolves when the person has answered there. */
	connect(): Promise<GmailConnectResult>;
	cancel(): Promise<void>;
	/** Revokes the login at Google, forgets it, and removes the channel. */
	disconnect(): Promise<GmailStatus>;
}
