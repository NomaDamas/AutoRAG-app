import { dirname, join } from "node:path";

export interface SchedulePaths {
	readonly dir: string;
	readonly lock: string;
	readonly state: string;
	readonly log: string;
	/** Which items the lock holder is working on right now (see index-activity-journal). */
	readonly activity: string;
}

/** Everything the app and the background job persist lives beside the shared config, so both resolve the same files. */
export function schedulePaths(configPath: string): SchedulePaths {
	const dir = join(dirname(configPath), "app-refresh");
	return { dir, lock: join(dir, "refresh.lock"), state: join(dir, "state.json"), log: join(dir, "job.log"), activity: join(dir, "activity.json") };
}
