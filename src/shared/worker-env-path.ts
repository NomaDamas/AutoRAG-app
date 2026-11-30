/**
 * A `worker_threads` thread gets a plain-object copy of the parent's environment. On Windows the real `process.env`
 * ignores key case, but the copy does not: Windows spells the key `Path`, so `env.PATH` is `undefined` in the thread.
 * The librarian looks its CLIs up through `env.PATH` (`minsync`, `dupey`, `fsearch-cli`, ...), so in the librarian
 * thread every one of them looked missing even with its directory on the PATH.
 *
 * Gives `env` an upper-case `PATH` with the same value when it has only another spelling. A real `process.env`,
 * which already answers `env.PATH`, and any other platform are left alone.
 */
export function aliasWindowsPathKey(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): void {
	if (platform !== "win32" || env.PATH !== undefined) return;
	const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === "PATH");
	if (key !== undefined) env.PATH = env[key];
}
