/**
 * Keeps the host from sleeping while remote access is reachable.
 *
 * A computer that has gone to sleep cannot answer the phone or browser that paired with it, which defeats an
 * always-on host (a Mac mini or PC left running). The hold is taken only while the remote server is actually
 * listening and the user has not opted out, and it is released the moment either stops being true.
 *
 * It owns its own blocker id and never touches another holder's (the first-run indexing hold takes its own).
 */

export interface KeepAwakeDeps {
	/** Starts a system-sleep blocker and returns its id (`powerSaveBlocker.start("prevent-app-suspension")`). */
	readonly start: () => number;
	readonly stop: (id: number) => void;
}

export interface KeepAwakeState {
	/** The remote server is listening. */
	readonly serving: boolean;
	/** The user's "Keep this computer awake" setting. */
	readonly enabled: boolean;
}

export interface RemoteKeepAwake {
	/** Reconcile the hold with the current state; safe to call as often as the state is reported. */
	update(state: KeepAwakeState): void;
	/** Drop the hold regardless of state (app quit). */
	release(): void;
	readonly held: boolean;
}

export function createRemoteKeepAwake(deps: KeepAwakeDeps): RemoteKeepAwake {
	let holdId: number | null = null;

	const drop = (): void => {
		if (holdId === null) return;
		const id = holdId;
		// Forget the hold first: a blocker that is already gone must not leave a stale "held" behind.
		holdId = null;
		try {
			deps.stop(id);
		} catch {
			// Already stopped by the OS or an earlier call; there is nothing left to release.
		}
	};

	return {
		update({ serving, enabled }) {
			if (!serving || !enabled) {
				drop();
				return;
			}
			if (holdId !== null) return;
			try {
				holdId = deps.start();
			} catch {
				// The power API refused; stay un-held and try again on the next update rather than throw into the status path.
				holdId = null;
			}
		},
		release: drop,
		get held() {
			return holdId !== null;
		},
	};
}
