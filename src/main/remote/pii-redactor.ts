/**
 * Multilingual PII redaction applied on this machine before a reply leaves it in `pii-redacted` agent mode.
 * Patterns are deliberately conservative: each replaces the match with a `[TYPE]` placeholder.
 * Locales: ko, en, ja, zh plus universal (email, payment cards, IPv4, API secrets).
 */

export type PiiType = "EMAIL" | "CARD" | "IP" | "SECRET" | "KR_RRN" | "KR_BRN" | "KR_PHONE" | "US_SSN" | "US_PHONE" | "JP_PHONE" | "JP_POSTAL" | "CN_ID" | "CN_PHONE";

function luhnValid(digits: string): boolean {
	let sum = 0;
	let double = false;
	for (let i = digits.length - 1; i >= 0; i -= 1) {
		let n = digits.charCodeAt(i) - 48;
		if (double) {
			n *= 2;
			if (n > 9) n -= 9;
		}
		sum += n;
		double = !double;
	}
	return sum % 10 === 0;
}

interface Rule {
	readonly type: PiiType;
	readonly pattern: RegExp;
	readonly accept?: (match: string) => boolean;
}

const RULES: readonly Rule[] = [
	{ type: "SECRET", pattern: /\b(?:sk-[A-Za-z0-9_-]{16,}|dz_[A-Za-z0-9_-]{16,}|dzg_[A-Za-z0-9_-]{16,}|dza_[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35})\b/g },
	{ type: "SECRET", pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g },
	{ type: "EMAIL", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g },
	{ type: "KR_RRN", pattern: /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[-\s]?[1-8]\d{6}(?!\d)/g },
	{ type: "CN_ID", pattern: /(?<![\dXx])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\dXx])/g },
	{ type: "CARD", pattern: /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g, accept: (m) => { const d = m.replace(/\D/g, ""); return d.length >= 13 && d.length <= 19 && luhnValid(d); } },
	{ type: "KR_BRN", pattern: /(?<!\d)\d{3}-\d{2}-\d{5}(?!\d)/g },
	{ type: "US_SSN", pattern: /(?<!\d)(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?!\d)/g },
	{ type: "KR_PHONE", pattern: /(?<![\d-])(?:\+82[-\s]?)?0?1[016789][-\s.]?\d{3,4}[-\s.]?\d{4}(?!\d)/g },
	{ type: "KR_PHONE", pattern: /(?<![\d-])0(?:2|[3-6]\d)[-\s.]\d{3,4}[-\s.]\d{4}(?!\d)/g },
	{ type: "JP_PHONE", pattern: /(?<![\d-])(?:\+81[-\s]?|0)(?:[789]0[-\s]?\d{4}[-\s]?\d{4}|\d{1,4}[-\s]\d{1,4}[-\s]\d{4})(?!\d)/g },
	{ type: "US_PHONE", pattern: /(?<![\d-])(?:\+1[-.\s]?)?\(?[2-9]\d{2}\)?[-.\s]\d{3}[-.\s]\d{4}(?!\d)/g },
	{ type: "JP_POSTAL", pattern: /(?:〒\s?\d{3}-?\d{4}|(?<!\d)\d{3}-\d{4}(?!\d))/g },
	{ type: "CN_PHONE", pattern: /(?<![\d-])(?:\+86[-\s]?)?1[3-9]\d[-\s]?\d{4}[-\s]?\d{4}(?!\d)/g },
	{ type: "IP", pattern: /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g },
];

export function redactText(text: string): string {
	let out = text;
	for (const rule of RULES) {
		out = out.replace(rule.pattern, (match) => (rule.accept === undefined || rule.accept(match) ? `[${rule.type}]` : match));
	}
	return out;
}

/** Redacts every string value (keys untouched) in a JSON-like structure, returning a new one. */
export function redactJson<T>(value: T): T {
	if (typeof value === "string") return redactText(value) as T;
	if (Array.isArray(value)) return value.map((item) => redactJson(item)) as T;
	if (value !== null && typeof value === "object") {
		return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, redactJson(item)])) as T;
	}
	return value;
}
