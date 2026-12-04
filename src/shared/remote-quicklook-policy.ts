export interface RemoteQuickLookThresholds {
	readonly smallNativeMaxBytes: number;
	readonly largeDocumentMaxBytes: number;
}

export const DEFAULT_REMOTE_QUICKLOOK_THRESHOLDS: RemoteQuickLookThresholds = {
	smallNativeMaxBytes: 20 * 1024 * 1024,
	largeDocumentMaxBytes: 100 * 1024 * 1024,
};

export type RemoteQuickLookDecision =
	| { readonly strategy: "native-cache"; readonly sizeBytes: number | null }
	| { readonly strategy: "stream-range"; readonly mediaKind: "video" | "audio"; readonly sizeBytes: number | null }
	| { readonly strategy: "native-cache-large"; readonly sizeBytes: number }
	| { readonly strategy: "too-large"; readonly sizeBytes: number; readonly maxAllowedBytes: number };

const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".webm", ".ogv", ".mkv"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".flac", ".opus", ".weba"]);

function detectStreamableMediaKind(filePath: string, mime: string | null): "video" | "audio" | null {
	const normalizedMime = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
	if (normalizedMime.startsWith("video/")) return "video";
	if (normalizedMime.startsWith("audio/")) return "audio";
	const dot = filePath.lastIndexOf(".");
	const ext = dot >= 0 ? filePath.slice(dot).toLowerCase() : "";
	if (VIDEO_EXTENSIONS.has(ext)) return "video";
	if (AUDIO_EXTENSIONS.has(ext)) return "audio";
	return null;
}

export function parseContentRangeTotalBytes(contentRange: string | null | undefined): number | null {
	if (!contentRange) return null;
	const match = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(contentRange.trim());
	const rawTotal = match?.[1];
	if (rawTotal === undefined) return null;
	const parsed = Number.parseInt(rawTotal, 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function decideRemoteQuickLookStrategy(input: {
	readonly path: string;
	readonly mime: string | null;
	readonly sizeBytes: number | null;
	readonly thresholds?: RemoteQuickLookThresholds;
}): RemoteQuickLookDecision {
	const thresholds = input.thresholds ?? DEFAULT_REMOTE_QUICKLOOK_THRESHOLDS;
	const mediaKind = detectStreamableMediaKind(input.path, input.mime);
	const size = input.sizeBytes;

	if (size === null) {
		if (mediaKind !== null) {
			return { strategy: "stream-range", mediaKind, sizeBytes: null };
		}
		return { strategy: "native-cache", sizeBytes: null };
	}

	if (size <= thresholds.smallNativeMaxBytes) {
		return { strategy: "native-cache", sizeBytes: size };
	}

	if (mediaKind !== null) {
		return { strategy: "stream-range", mediaKind, sizeBytes: size };
	}

	if (size <= thresholds.largeDocumentMaxBytes) {
		return { strategy: "native-cache-large", sizeBytes: size };
	}

	return {
		strategy: "too-large",
		sizeBytes: size,
		maxAllowedBytes: thresholds.largeDocumentMaxBytes,
	};
}
