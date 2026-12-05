import { accessSync, constants } from "node:fs";
import { posix, win32 } from "node:path";

/**
 * Audio and video search needs `ffmpeg` and `ffprobe`: MinSync cuts recordings into windows with them and
 * the embedding server decodes with them. An app started from Finder or the Dock has a minimal `PATH`
 * without Homebrew's directories, so a plain `PATH` lookup would miss an ffmpeg that is installed.
 */
const MAC_DIRECTORIES = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"];

export interface FindFfmpegOptions {
	readonly env: NodeJS.ProcessEnv;
	readonly platform: NodeJS.Platform;
	/** True when `path` is an executable file. Default: the real file system. */
	readonly isExecutable?: (path: string) => boolean;
}

function executableOnDisk(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * The absolute path of an `ffmpeg` that has an `ffprobe` beside it, or `undefined`. `INL_FFMPEG` is tried
 * first (it is what im-not-llm and MinSync read; `none` means off), then `PATH`, then the usual install directories.
 */
export function findFfmpeg(options: FindFfmpegOptions): string | undefined {
	const isExecutable = options.isExecutable ?? executableOnDisk;
	const windows = options.platform === "win32";
	const ffmpegName = windows ? "ffmpeg.exe" : "ffmpeg";
	const ffprobeName = windows ? "ffprobe.exe" : "ffprobe";
	// The rules of the platform asked about, not of the machine the code runs on.
	const { join: joinPath, dirname: dirnameOf, delimiter: separator } = windows ? win32 : posix;
	const usable = (ffmpeg: string): boolean => isExecutable(ffmpeg) && isExecutable(joinPath(dirnameOf(ffmpeg), ffprobeName));

	const named = options.env.INL_FFMPEG;
	// `none` turns audio and video search off: MinSync and im-not-llm read the same variable as a path, so they
	// find no ffmpeg either.
	if (typeof named === "string" && named.trim().toLowerCase() === "none") return undefined;
	if (typeof named === "string" && named.length > 0 && usable(named)) return named;

	const directories = [
		...(options.env.PATH ?? options.env.Path ?? "").split(separator).filter((entry) => entry.length > 0),
		...(options.platform === "darwin" ? MAC_DIRECTORIES : []),
	];
	for (const directory of directories) {
		const candidate = joinPath(directory, ffmpegName);
		if (usable(candidate)) return candidate;
	}
	return undefined;
}
