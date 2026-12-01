/**
 * The notification center (Figma 566:14075): what went wrong earlier, kept so a toast that has gone is not lost.
 *
 * "지난 알림" are the error notices the app showed (a failed file action, a preview that could not be made, …). They
 * outlive a relaunch in this browser's storage, newest first and at most {@link MAX_PAST}. A notice may carry a way
 * to try again; that callback lives only in this window, so a notice read back after a relaunch has no button.
 *
 * "해결 필요" are not stored here: they are the live problems the app already tracks (the index, a connection that
 * needs attention), read where the panel is drawn. Only the person's 숨기기 for one of them is kept, by its id and a
 * signature, so the same problem stays hidden and a different one shows again.
 *
 * The bell's red dot means "something new since the panel was last opened": opening the panel puts it out, without
 * hiding or dismissing anything. A live problem counts as seen by the same id and signature, so a different problem
 * lights the dot again. While the panel is open, what had not been seen before it opened (or arrived while it is open)
 * is drawn on a tint so it can be told apart.
 */

import { useSyncExternalStore } from "react";
import { i18n, t } from "../../../shared/i18n/core";

export type NoticeTone = "error" | "warning";

export interface PastNotice {
	readonly id: string;
	readonly tone: NoticeTone;
	readonly title: string;
	readonly body: string | null;
	/** Epoch milliseconds. */
	readonly at: number;
}

export interface NoticeRetry {
	readonly label: string;
	readonly run: () => void;
}

export interface NotificationState {
	readonly past: readonly PastNotice[];
	/** Active problems the person hid: id → the signature it had when hidden. */
	readonly hidden: Readonly<Record<string, string>>;
	/** The newest notice the person has seen in the open panel (epoch ms); a newer one lights the bell's dot. */
	readonly seenAt: number;
	/** Active problems the person has seen in the open panel: id → the signature it had then. */
	readonly seenActive: Readonly<Record<string, string>>;
	/** `seenAt` as it was when the panel last opened: past notices newer than this are new to this look. Not stored. */
	readonly freshSince: number;
	readonly open: boolean;
}

const EMPTY: NotificationState = { past: [], hidden: {}, seenAt: 0, seenActive: {}, freshSince: 0, open: false };

function record(value: unknown): Readonly<Record<string, string>> {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, string>) : {};
}

const STORE_KEY = "dazzi.notifications.v1";
export const MAX_PAST = 30;

function load(): NotificationState {
	try {
		const raw = localStorage.getItem(STORE_KEY);
		if (raw === null) return EMPTY;
		const parsed = JSON.parse(raw) as Partial<NotificationState>;
		const past = Array.isArray(parsed.past) ? parsed.past.filter((entry): entry is PastNotice => typeof entry?.id === "string" && typeof entry.title === "string").slice(0, MAX_PAST) : [];
		const seenAt = typeof parsed.seenAt === "number" ? parsed.seenAt : 0;
		return { past, hidden: record(parsed.hidden), seenAt, seenActive: record(parsed.seenActive), freshSince: seenAt, open: false };
	} catch {
		return EMPTY;
	}
}

let state: NotificationState = typeof localStorage === "undefined" ? EMPTY : load();
const retries = new Map<string, NoticeRetry>();
const listeners = new Set<() => void>();

function publish(next: NotificationState): void {
	state = next;
	try {
		localStorage.setItem(STORE_KEY, JSON.stringify({ past: state.past, hidden: state.hidden, seenAt: state.seenAt, seenActive: state.seenActive }));
	} catch {
		// Storage can be full or blocked; the panel keeps working for this window.
	}
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useNotifications(): NotificationState {
	return useSyncExternalStore(subscribe, () => state, () => state);
}

export function notificationSnapshot(): NotificationState {
	return state;
}

/** Keeps an error the app just showed. The same title and body within a few seconds is one notice, not two. */
export function pushNotice(input: { readonly tone?: NoticeTone; readonly title: string; readonly body?: string | null; readonly retry?: NoticeRetry }, now: number = Date.now()): string {
	const body = input.body ?? null;
	const recent = state.past[0];
	if (recent !== undefined && recent.title === input.title && recent.body === body && now - recent.at < 5_000) {
		if (input.retry !== undefined) retries.set(recent.id, input.retry);
		return recent.id;
	}
	const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	if (input.retry !== undefined) retries.set(id, input.retry);
	const past = [{ id, tone: input.tone ?? "error", title: input.title, body, at: now }, ...state.past];
	for (const dropped of past.slice(MAX_PAST)) retries.delete(dropped.id);
	publish({ ...state, past: past.slice(0, MAX_PAST), seenAt: state.open ? now : state.seenAt });
	return id;
}

export function noticeRetry(id: string): NoticeRetry | undefined {
	return retries.get(id);
}

export function dismissNotice(id: string): void {
	retries.delete(id);
	publish({ ...state, past: state.past.filter((entry) => entry.id !== id) });
}

/** 지난 알림 지우기: the past list empties; hidden active problems stay hidden. */
export function clearPastNotices(): void {
	retries.clear();
	publish({ ...state, past: [] });
}

export function hideActiveNotice(id: string, signature: string): void {
	publish({ ...state, hidden: { ...state.hidden, [id]: signature } });
}

export function isActiveHidden(hidden: NotificationState["hidden"], id: string, signature: string): boolean {
	return hidden[id] === signature;
}

/** Opening the panel is seeing it: the past notices count as seen (the dot goes out), and the ones that were new stay tinted until it closes. */
export function setNotificationCenterOpen(open: boolean): void {
	if (open === state.open) return;
	if (open) publish({ ...state, open, freshSince: state.seenAt, seenAt: Math.max(state.seenAt, state.past[0]?.at ?? 0) });
	else publish({ ...state, open });
}

/** The live problems the open panel shows count as seen, each by the signature it has now. */
export function markActiveSeen(items: readonly { readonly id: string; readonly signature: string }[]): void {
	const unseen = items.filter((item) => state.seenActive[item.id] !== item.signature);
	if (unseen.length === 0) return;
	const seenActive = { ...state.seenActive };
	for (const item of unseen) seenActive[item.id] = item.signature;
	publish({ ...state, seenActive });
}

export function isActiveUnseen(seenActive: NotificationState["seenActive"], id: string, signature: string): boolean {
	return seenActive[id] !== signature;
}

/** A past notice the open panel shows as new: it came after the person last looked. */
export function isPastFresh(current: NotificationState, entry: PastNotice): boolean {
	return current.open && entry.at > current.freshSince;
}

export function hasUnseenNotice(current: NotificationState): boolean {
	return (current.past[0]?.at ?? 0) > current.seenAt;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** "방금 전", "3분 전", "2시간 전", "어제", then the date, in the interface language. */
export function noticeAge(at: number, now: number = Date.now()): string {
	const age = Math.max(0, now - at);
	if (age < MINUTE_MS) return t("notifications.justNow");
	const format = new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto" });
	if (age < HOUR_MS) return format.format(-Math.floor(age / MINUTE_MS), "minute");
	if (age < DAY_MS) return format.format(-Math.floor(age / HOUR_MS), "hour");
	if (age < 7 * DAY_MS) return format.format(-Math.floor(age / DAY_MS), "day");
	return new Intl.DateTimeFormat(i18n.language, { month: "short", day: "numeric" }).format(at);
}

export function resetNotificationsForTests(): void {
	retries.clear();
	state = EMPTY;
	for (const listener of listeners) listener();
}
