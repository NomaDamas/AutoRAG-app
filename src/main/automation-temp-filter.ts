import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

export const IN_PROGRESS_TEMP_EXTENSIONS: readonly string[] = [
	".crdownload",
	".download",
	".part",
	".partial",
	".opdownload",
	".filepart",
	".tmp",
];

export const DEFAULT_AUTOMATION_EXCLUDES: readonly string[] = [
	"**/.git/**",
	"**/node_modules/**",
	"**/.autorag/**",
	"**/.*",
	"**/.*/**",
	"**/*.crdownload",
	"**/*.download",
	"**/*.download/**",
	"**/*.part",
	"**/*.partial",
	"**/*.opdownload",
	"**/*.filepart",
	"**/*.tmp",
	"**/~$*",
	"**/.DS_Store",
];

function canonicalizePath(target: string): string {
	const resolved = resolve(target);
	try {
		return realpathSync(resolved);
	} catch {
		const parent = dirname(resolved);
		if (parent === resolved) return resolved;
		return join(canonicalizePath(parent), basename(resolved));
	}
}

function hasTempExtension(segment: string): boolean {
	const lower = segment.toLowerCase();
	return IN_PROGRESS_TEMP_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function isTempOrHiddenSegment(segment: string): boolean {
	if (segment.length === 0 || segment === "." || segment === "..") return false;
	if (segment.startsWith(".")) return true;
	if (segment.startsWith("~$")) return true;
	return hasTempExtension(segment);
}

function relativeInsideRoot(watchedRoot: string, filePath: string): string | null {
	const rel = relative(canonicalizePath(watchedRoot), canonicalizePath(filePath));
	if (rel.length === 0 || rel === "." || rel.startsWith("..") || isAbsolute(rel)) return null;
	return rel.replaceAll("\\", "/");
}

export function isInProgressDownloadOrTempFile(filePath: string, watchedRoot?: string): boolean {
	if (filePath.trim().length === 0) return true;

	if (watchedRoot !== undefined) {
		const relPosix = relativeInsideRoot(watchedRoot, filePath);
		if (relPosix !== null) {
			return relPosix.split("/").some((segment) => isTempOrHiddenSegment(segment));
		}
	}

	const normalized = filePath.replaceAll("\\", "/");
	const segments = normalized.split("/").filter((segment) => segment.length > 0);
	if (segments.length === 0) return true;

	const base = segments.at(-1) as string;
	if (isTempOrHiddenSegment(base)) return true;

	const checkLeadingDot = !isAbsolute(filePath) && !normalized.startsWith("/") && !/^[A-Za-z]:\//.test(normalized);
	for (const segment of segments) {
		if (segment === "." || segment === "..") continue;
		if (segment.startsWith("~$") || hasTempExtension(segment)) return true;
		if (checkLeadingDot && segment.startsWith(".")) return true;
	}
	return false;
}

export function isExistingRegularFile(filePath: string): boolean {
	try {
		return lstatSync(filePath).isFile();
	} catch {
		return false;
	}
}
