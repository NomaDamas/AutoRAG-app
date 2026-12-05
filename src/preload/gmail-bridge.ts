import type { IpcRenderer } from "electron";
import { GMAIL_CHANNELS, type GmailBridge } from "../shared/gmail-contract";

export function createGmailBridge(ipcRenderer: IpcRenderer): GmailBridge {
	return {
		status: () => ipcRenderer.invoke(GMAIL_CHANNELS.status),
		connect: () => ipcRenderer.invoke(GMAIL_CHANNELS.connect),
		cancel: () => ipcRenderer.invoke(GMAIL_CHANNELS.cancel),
		disconnect: () => ipcRenderer.invoke(GMAIL_CHANNELS.disconnect),
	};
}
