/**
 * Why something failed, said for the person using the app: one short sentence in the interface language, never the
 * raw text of a Node, HTTP or tool error ("EACCES: permission denied, unlink 'C:\…'"). The raw text goes to the
 * console for whoever debugs it. Text that is already written for people — in the interface language, with nothing
 * that reads as code — is kept as it is, so a message main already translated is not replaced by a vaguer one.
 *
 * Used wherever a failure's reason is shown: after "…하지 못했습니다:" in a toast, a banner, a settings note.
 */

import { i18n, t, type LocaleKey } from "./i18n/core";

/** IPC wraps a main-process error as "Error invoking remote method 'x': Error: …". */
function rawText(error: unknown): string {
	const text = error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
	return text.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/u, "").trim();
}

/** Signs that a line is an error code, a stack, a protocol line or code rather than a sentence for people. */
const TECHNICAL =
	/\bE[A-Z]{3,}\b|\b[A-Z][A-Za-z]*Error\b|\bError:|\b(?:errno|syscall|stderr|stdout|exit code|undefined|NaN|spawn)\b|\bstatus(?: code)? \d{3}\b|\bHTTP\/?[\d.]*|[{}<>`]|=>|::|\b0x[0-9a-f]+|\bat \S+ \(|:\d+:\d+/u;

/** Each interface language's own script, so a message already written in it can be told apart. */
const SCRIPT: Readonly<Record<string, RegExp>> = {
	ko: /[\uac00-\ud7a3]/u,
	ja: /[\u3040-\u30ff]/u,
	zh: /[\u4e00-\u9fff]/u,
	en: /^[\x20-\x7e\u2018-\u201d]+$/u,
};

function readableAlready(text: string): boolean {
	if (text.length === 0 || text.length > 200 || TECHNICAL.test(text)) return false;
	const script = SCRIPT[i18n.language] ?? SCRIPT["ko"]!;
	return script.test(text);
}

const logged = new Set<string>();

const REASONS: readonly (readonly [RegExp, LocaleKey])[] = [
	// A missing program first: its text also says "not found".
	[/\bENOEXEC\b|command not found|not found (?:on|in) (?:the )?PATH|is not recognized as an internal|not installed|spawn \S+ ENOENT/iu, "errors.reason.missingTool"],
	[/\b(?:EACCES|EPERM)\b|permission|access is denied|operation not permitted/iu, "errors.reason.permission"],
	// Windows' Recycle Bin answers "Operation was aborted" when another program holds the file open.
	[/\bEBUSY\b|resource busy|being used by another process|\blocked\b|operation was aborted/iu, "errors.reason.busy"],
	// An HTTP 404 is a wrong address or model, not a missing file.
	[/\b404\b|no such model|model not found/iu, "errors.reason.notAvailable"],
	[/\bENOENT\b|no such file|cannot find (?:the )?(?:file|path)|not found/iu, "errors.reason.notFound"],
	[/\bENOSPC\b|no space left|disk (?:is )?full/iu, "errors.reason.noSpace"],
	[/\bEEXIST\b|already exists/iu, "errors.reason.exists"],
	[/\bENOTEMPTY\b|directory not empty/iu, "errors.reason.notEmpty"],
	[/\bEROFS\b|read-only file system/iu, "errors.reason.readOnly"],
	[/\bENAMETOOLONG\b|name too long/iu, "errors.reason.nameTooLong"],
	[/\b(?:401|403)\b|unauthori[sz]ed|forbidden|invalid (?:api )?key|not signed in/iu, "errors.reason.auth"],
	[/\b402\b|insufficient (?:credits?|balance|funds|quota)|billing|payment required/iu, "errors.reason.billing"],
	[/\b429\b|rate limit|too many requests|quota/iu, "errors.reason.rateLimit"],
	[/\b(?:ETIMEDOUT|ESOCKETTIMEDOUT)\b|timed? ?out/iu, "errors.reason.timeout"],
	[/\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b|fetch failed|network|socket hang up|getaddrinfo|offline/iu, "errors.reason.network"],
	[/corrupt|damaged|malformed|not a valid|invalid (?:file|format|archive|pdf|zip)|unsupported (?:file|format)/iu, "errors.reason.badFile"],
	[/\b5\d\d\b|internal server error|bad gateway|service unavailable/iu, "errors.reason.server"],
];

/**
 * The failure's reason as one translated sentence (see the module comment). `fallback` is said instead of the generic
 * "unknown problem" sentence when the reason is not recognised (a preview's own "could not open this file").
 */
export function errorReason(error: unknown, fallback?: string): string {
	const raw = rawText(error);
	if (readableAlready(raw)) return raw;
	// A view re-renders the same failure many times; log each raw text once.
	if (raw.length > 0 && !logged.has(raw)) {
		logged.add(raw);
		console.warn("[error]", raw);
	}
	for (const [pattern, key] of REASONS) if (pattern.test(raw)) return t(key);
	return fallback ?? t("errors.reason.unknown");
}
