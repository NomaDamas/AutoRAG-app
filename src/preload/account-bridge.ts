import type { IpcRenderer, IpcRendererEvent } from "electron";
import { ACCOUNT_CHANNELS, type AccountBridge, type AccountStatus } from "../shared/account-contract";

/** The renderer's account surface: status only, never the API key. */
export function createAccountBridge(ipcRenderer: IpcRenderer): AccountBridge {
	return {
		status: () => ipcRenderer.invoke(ACCOUNT_CHANNELS.status),
		refresh: () => ipcRenderer.invoke(ACCOUNT_CHANNELS.refresh),
		signIn: (options) => ipcRenderer.invoke(ACCOUNT_CHANNELS.signIn, options),
		sendEmailOtp: (email) => ipcRenderer.invoke(ACCOUNT_CHANNELS.sendEmailOtp, email),
		verifyEmailOtp: (email, code) => ipcRenderer.invoke(ACCOUNT_CHANNELS.verifyEmailOtp, email, code),
		cancelSignIn: () => ipcRenderer.invoke(ACCOUNT_CHANNELS.cancelSignIn),
		marketingConsent: () => ipcRenderer.invoke(ACCOUNT_CHANNELS.marketingConsent),
		setMarketingConsent: (subscribed, source) => ipcRenderer.invoke(ACCOUNT_CHANNELS.setMarketingConsent, subscribed, source),
		signOut: () => ipcRenderer.invoke(ACCOUNT_CHANNELS.signOut),
		checkout: (plan, promoCode) => ipcRenderer.invoke(ACCOUNT_CHANNELS.checkout, plan, promoCode),
		useManagedModel: () => ipcRenderer.invoke(ACCOUNT_CHANNELS.useManagedModel),
		onChanged: (listener) => {
			const handler = (_event: IpcRendererEvent, status: AccountStatus): void => listener(status);
			ipcRenderer.on(ACCOUNT_CHANNELS.changed, handler);
			return () => ipcRenderer.removeListener(ACCOUNT_CHANNELS.changed, handler);
		},
	};
}
