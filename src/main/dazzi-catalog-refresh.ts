import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AUTORAG_PROVIDER_ID } from "../shared/account-contract";
import { readDazziPlanCredential } from "./dazzi-plan-credential";

/**
 * Keeps the hosted plan's model list the server's, the way Pi keeps its own providers' lists:
 * read again when the picker asks for it, not only once at sign-in. The runtimes the app opens
 * are offline (`allowModelNetwork: false`), so without this a model the server adds later never
 * reaches a signed-in user until they sign out and in again.
 *
 * Failure is never loud: a signed-out profile, a guest key, an unreachable or slow server, or a
 * rejected key all leave the last persisted catalog in place, and the caller lists that.
 */

/** Listings closer together than this share one server answer. */
export const DAZZI_CATALOG_MIN_INTERVAL_MS = 10_000;

/** The longest a listing waits for the server before it shows the last catalog. */
export const DAZZI_CATALOG_TIMEOUT_MS = 4_000;

export interface DazziCatalogRefreshOptions {
	/** Ask even inside the throttle window (sign-in, an explicit refresh). */
	readonly force?: boolean;
	/** Minimum gap between two requests on one runtime. Defaults to {@link DAZZI_CATALOG_MIN_INTERVAL_MS}. */
	readonly minIntervalMs?: number;
	/** Wait limit per request. Defaults to {@link DAZZI_CATALOG_TIMEOUT_MS}. */
	readonly timeoutMs?: number;
	/** Clock, injectable for tests. */
	readonly now?: () => number;
}

/** The one call this module makes on Pi's runtime. */
type CatalogRuntime = Pick<ModelRuntime, "refresh">;

interface RefreshState {
	lastAttemptAt: number | undefined;
	inFlight: Promise<void> | undefined;
}

/**
 * State is per runtime, not per directory: a runtime holds its catalog in memory, so a refresh of
 * one runtime must not make another (a long-lived one next to a short-lived one) skip its own.
 */
const states = new WeakMap<object, RefreshState>();

function stateOf(runtime: CatalogRuntime): RefreshState {
	let state = states.get(runtime);
	if (state === undefined) {
		state = { lastAttemptAt: undefined, inFlight: undefined };
		states.set(runtime, state);
	}
	return state;
}

/**
 * Fetch the signed-in account's model catalog into `runtime`.
 *
 * Nothing is asked when signed out, with a guest key, or inside the throttle window. When the
 * server cannot be reached, answers late, or rejects the key, the runtime keeps the snapshot it
 * already holds. Never throws and never waits longer than the timeout.
 */
export async function refreshDazziCatalog(
	runtime: CatalogRuntime,
	agentDir: string,
	options: DazziCatalogRefreshOptions = {},
): Promise<void> {
	// Only a real account key: a signed-out profile makes no network call, and a guest key reads as not signed in.
	if ((await readDazziPlanCredential(agentDir)) === null) return;

	const state = stateOf(runtime);
	if (state.inFlight !== undefined) return state.inFlight;

	const now = options.now ?? Date.now;
	const minIntervalMs = options.minIntervalMs ?? DAZZI_CATALOG_MIN_INTERVAL_MS;
	if (options.force !== true && state.lastAttemptAt !== undefined && now() - state.lastAttemptAt < minIntervalMs) return;
	state.lastAttemptAt = now();

	const timeoutMs = options.timeoutMs ?? DAZZI_CATALOG_TIMEOUT_MS;
	const request = (async (): Promise<void> => {
		try {
			const result = await runtime.refresh({
				allowNetwork: true,
				providers: [AUTORAG_PROVIDER_ID],
				force: true,
				signal: AbortSignal.timeout(timeoutMs),
			});
			// Pi drops the provider's list when it recomposes it, and a wait that ran out before the request was sent
			// never asks the provider again, so the list stays empty. Read the persisted catalog back without the network.
			if (result.aborted) await runtime.refresh({ allowNetwork: false, providers: [AUTORAG_PROVIDER_ID] });
		} catch (error) {
			console.warn("[providers] could not refresh the AutoRAG catalog:", error);
		}
	})();
	state.inFlight = request;
	// `request` never rejects, so this always runs and the next listing starts clean.
	void request.finally(() => {
		if (state.inFlight === request) state.inFlight = undefined;
	});
	return request;
}
