/**
 * Pure scroll math and DOM helpers shared by the AI Agent tab (`AiSearchPanel`),
 * the right-sidebar file/automations chat (`InspectorChat`), and the settings /
 * document-editor AI sidebar (`SidebarChat`).
 *
 * Why this exists:
 * On macOS trackpads, Chromium's elastic overscroll can push a scroll container
 * past its bottom edge (or report negative / over-max `scrollTop` values), and
 * repeatedly writing `body.scrollTop = body.scrollHeight` (which overshoots
 * `scrollHeight - clientHeight` by a full viewport) during thinking/streaming
 * fights active trackpad gestures and prevents overscroll from settling cleanly.
 * Clamping every read and write to `[0, maxScrollTop]` and skipping redundant
 * writes keeps the thread pinned without drifting or fighting user input.
 */

/** Pixels from the bottom within which the chat keeps following new streamed lines. */
export const CHAT_FOLLOW_THRESHOLD_PX = 120;

export interface ChatScrollMetrics {
	readonly scrollTop: number;
	readonly scrollHeight: number;
	readonly clientHeight: number;
}

/** Largest valid `scrollTop` for a scroll container: never negative. */
export function maxChatScrollTop({ scrollHeight, clientHeight }: Pick<ChatScrollMetrics, "scrollHeight" | "clientHeight">): number {
	if (!Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight)) return 0;
	return Math.max(0, scrollHeight - clientHeight);
}

/** Clamp a raw `scrollTop` (which macOS rubber-banding can report < 0 or > max) into `[0, max]`. */
export function clampChatScrollTop(metrics: ChatScrollMetrics): number {
	const max = maxChatScrollTop(metrics);
	if (!Number.isFinite(metrics.scrollTop)) return 0;
	return Math.max(0, Math.min(metrics.scrollTop, max));
}

/** Distance in pixels from the bottom edge, clamped against overscroll values. */
export function distanceFromChatBottom(metrics: ChatScrollMetrics): number {
	const max = maxChatScrollTop(metrics);
	return Math.max(0, max - clampChatScrollTop(metrics));
}

/** Whether the user has scrolled far enough up that auto-follow should pause and show the jump button. */
export function isAwayFromChatBottom(metrics: ChatScrollMetrics, threshold = CHAT_FOLLOW_THRESHOLD_PX): boolean {
	return distanceFromChatBottom(metrics) > threshold;
}

/**
 * Target `scrollTop` to pin a chat container to its newest line, or `null` when
 * no write is needed (no overflow yet, or already within 1px of the bottom edge).
 */
export function followChatScrollTarget(metrics: ChatScrollMetrics): number | null {
	const max = maxChatScrollTop(metrics);
	if (max <= 0) {
		return Number.isFinite(metrics.scrollTop) && metrics.scrollTop !== 0 ? 0 : null;
	}
	if (Number.isFinite(metrics.scrollTop) && Math.abs(metrics.scrollTop - max) <= 1) {
		return null;
	}
	return max;
}

/** Pin a chat scroll container to its newest line when `follow` is active, skipping redundant writes. */
export function syncChatScrollToBottom(body: HTMLElement | null, follow: boolean): void {
	if (body === null || !follow) return;
	const target = followChatScrollTarget(body);
	if (target !== null) body.scrollTop = target;
}

/**
 * Handle a `scroll` event on a chat body: clamp any out-of-bounds macOS overscroll
 * offset back into `[0, max]` and report whether the user is scrolled away from the bottom.
 */
export function handleChatBodyScroll(body: HTMLElement | null): boolean {
	if (body === null) return false;
	const max = maxChatScrollTop(body);
	if (body.scrollTop > max) body.scrollTop = max;
	else if (body.scrollTop < 0) body.scrollTop = 0;
	return isAwayFromChatBottom(body);
}

/** Smooth-scroll a chat body to its exact bottom edge (`maxScrollTop`, never `scrollHeight`). */
export function smoothScrollChatToBottom(body: HTMLElement | null): void {
	if (body === null) return;
	body.scrollTo({ top: maxChatScrollTop(body), behavior: "smooth" });
}
