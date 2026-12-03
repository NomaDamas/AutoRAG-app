import { t, type LocaleKey } from "../../../shared/i18n/core";
import { hostPlatform } from "./shortcuts";

/**
 * A file error from the editors, said for the person using the app: why the file could not be written and what to do
 * about it, in the app's language. IPC wraps a main-process error as "Error invoking remote method '…': Error: EPERM:
 * …", so the Node error code is read from the text. The raw error goes to the console for whoever debugs it.
 */
export function editErrorMessage(error: unknown, platform: string = hostPlatform()): string {
	const raw = error instanceof Error ? error.message : String(error);
	console.warn("[document-editor]", raw);
	const code = /\b(EPERM|EBUSY|EACCES|EROFS|ENOENT|ENOSPC)\b/.exec(raw)?.[1];
	const key: LocaleKey =
		code === "EBUSY" || (code === "EPERM" && platform === "win32")
			? // On Windows a file another program holds open refuses rename and write with EPERM or EBUSY.
				"documentEditor.errors.fileLocked"
			: code === "EPERM" || code === "EACCES" || code === "EROFS"
				? "documentEditor.errors.noPermission"
				: code === "ENOENT"
					? "documentEditor.errors.notFound"
					: code === "ENOSPC"
						? "documentEditor.errors.diskFull"
						: "documentEditor.errors.unknown";
	return t(key);
}
