import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

export interface RemoteQuickLookCacheOptions {
	readonly rootDir: string;
	readonly maxTotalBytes?: number;
	readonly now?: () => number;
}

export interface RemoteQuickLookCacheStats {
	readonly entryCount: number;
	readonly totalBytes: number;
	readonly maxTotalBytes: number;
}

export interface RemoteQuickLookCache {
	get(key: string): string | null;
	put(key: string, filename: string, bytes: Uint8Array): Promise<string>;
	clear(): Promise<void>;
	stats(): RemoteQuickLookCacheStats;
}

interface CacheEntry {
	readonly key: string;
	readonly dir: string;
	readonly filePath: string;
	readonly sizeBytes: number;
	lastAccessedAt: number;
}

const DEFAULT_MAX_CACHE_BYTES = 256 * 1024 * 1024;

/** Keeps the remote name (any script) and replaces only what a file name cannot hold on macOS, Windows or Linux. */
function sanitizeFilename(name: string): string {
	return basename(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_") || "file";
}

function hashKey(key: string): string {
	return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export function createRemoteQuickLookCache(options: RemoteQuickLookCacheOptions): RemoteQuickLookCache {
	const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_CACHE_BYTES;
	const now = options.now ?? (() => Date.now());
	const entries = new Map<string, CacheEntry>();
	let totalBytes = 0;

	const evictIfNeeded = async (protectedKey: string): Promise<void> => {
		if (totalBytes <= maxTotalBytes) return;
		const victims = [...entries.values()]
			.filter((entry) => entry.key !== protectedKey)
			.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
		for (const victim of victims) {
			if (totalBytes <= maxTotalBytes) break;
			entries.delete(victim.key);
			totalBytes = Math.max(0, totalBytes - victim.sizeBytes);
			await rm(victim.dir, { recursive: true, force: true }).catch(() => undefined);
		}
	};

	return {
		get(key) {
			const entry = entries.get(key);
			if (!entry) return null;
			if (!existsSync(entry.filePath)) {
				entries.delete(key);
				totalBytes = Math.max(0, totalBytes - entry.sizeBytes);
				return null;
			}
			entry.lastAccessedAt = now();
			return entry.filePath;
		},

		async put(key, filename, bytes) {
			const existing = entries.get(key);
			if (existing) {
				totalBytes = Math.max(0, totalBytes - existing.sizeBytes);
				entries.delete(key);
			}
			const dir = join(options.rootDir, hashKey(key));
			const filePath = join(dir, sanitizeFilename(filename));
			await mkdir(dir, { recursive: true });
			await writeFile(filePath, bytes, { mode: 0o600 });
			const entry: CacheEntry = {
				key,
				dir,
				filePath,
				sizeBytes: bytes.byteLength,
				lastAccessedAt: now(),
			};
			entries.set(key, entry);
			totalBytes += bytes.byteLength;
			await evictIfNeeded(key);
			return filePath;
		},

		async clear() {
			entries.clear();
			totalBytes = 0;
			await rm(options.rootDir, { recursive: true, force: true }).catch(() => undefined);
		},

		stats() {
			return {
				entryCount: entries.size,
				totalBytes,
				maxTotalBytes,
			};
		},
	};
}
