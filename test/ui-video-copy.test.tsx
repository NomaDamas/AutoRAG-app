// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewStreamUrl, type PreviewDocument, type QuickLookWindowBridge } from "../src/preview/shared/contract";
import type { VideoPlaybackOptions, VideoPlaybackPlan, VideoPlaybackProgress } from "../src/preview/shared/video-playback";
import { ChromeProvider, type QuickLookChrome } from "../src/preview/ui/chrome";
import { VideoView } from "../src/preview/ui/player";
import { setAppLanguage } from "../src/shared/i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const never = (): Promise<never> => new Promise(() => undefined);

interface Calls {
	readonly started: { path: string; id: string; options?: VideoPlaybackOptions | undefined }[];
	readonly cancelled: string[];
	emit(progress: Partial<VideoPlaybackProgress>): void;
	finish(plan: VideoPlaybackPlan): void;
	fail(error: unknown): void;
}

function bridgeWith(): { bridge: QuickLookWindowBridge; calls: Calls } {
	const listeners = new Set<(progress: VideoPlaybackProgress) => void>();
	const pending = Promise.withResolvers<VideoPlaybackPlan>();
	const started: Calls["started"] = [];
	const cancelled: string[] = [];
	const bridge: QuickLookWindowBridge = {
		platform: "darwin",
		language: "en",
		onLanguage: () => () => undefined,
		onLoad: () => () => undefined,
		onUnload: () => () => undefined,
		onZoom: () => () => undefined,
		onApp: () => () => undefined,
		onOffice: () => () => undefined,
		onSlides: () => () => undefined,
		onThumbnail: () => () => undefined,
		onDecoded: () => () => undefined,
		ready: () => undefined,
		zoomed: () => undefined,
		request: never,
		details: never,
		sha256: never,
		folderSize: never,
		audioMetadata: never,
		videoAudio: () => Promise.resolve({ kind: "native" }),
		videoPlayback: (path, id, options) => {
			started.push({ path, id, options });
			return pending.promise;
		},
		cancelVideoPlayback: (id) => {
			cancelled.push(id);
		},
		onVideoPlaybackProgress: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		dataPreview: never,
		archivePreview: never,
		certificatePreview: never,
		share: never,
		copyText: never,
		textEntry: () => undefined,
		editDocument: async () => undefined,
		cancelEdit: async () => undefined,
		undoEdit: async () => false,
		onEditEvent: () => () => undefined,
	};
	const calls: Calls = {
		started,
		cancelled,
		emit: (progress) => {
			for (const listener of listeners) listener({ id: started.at(-1)?.id ?? "", fraction: 0, ...progress });
		},
		finish: (plan) => pending.resolve(plan),
		fail: (error) => pending.reject(error),
	};
	return { bridge, calls };
}

function fileAt(path: string): PreviewDocument {
	return {
		name: path.split("/").pop() ?? path,
		path,
		ext: path.split(".").pop() ?? "",
		size: 1234,
		modifiedAt: "2026-01-02T03:04:05.000Z",
		mime: "video/x-msvideo",
		truncated: false,
		bytes: null,
		pages: null,
		office: null,
		thumbnail: null,
		slidesRendering: false,
	};
}

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	await setAppLanguage("en");
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	act(() => root.unmount());
	host.remove();
	vi.useRealTimers();
	await setAppLanguage("ko");
});

async function show(file: PreviewDocument, bridge: QuickLookWindowBridge): Promise<void> {
	const chrome: QuickLookChrome = { bridge, toolbar: null, report: () => undefined, resize: () => undefined, hideTitle: () => undefined, app: null };
	await act(async () => {
		root.render(
			<ChromeProvider value={chrome}>
				<VideoView file={file} />
			</ChromeProvider>,
		);
	});
}

const videoSrc = (): string | null => host.querySelector("video")?.getAttribute("src") ?? null;

describe("the video panel for an avi", () => {
	it("asks main for a playable copy, shows its progress after a moment, and plays the copy it returns", async () => {
		const { bridge, calls } = bridgeWith();
		await show(fileAt("/Movies/old.avi"), bridge);
		expect(calls.started.map((call) => call.path)).toEqual(["/Movies/old.avi"]);
		expect(videoSrc()).toBeNull();
		expect(host.textContent).not.toContain("Preparing");

		await act(async () => {
			vi.advanceTimersByTime(1000);
		});
		expect(host.textContent).toContain("Preparing the video to play… 0%");

		await act(async () => calls.emit({ fraction: 0.426 }));
		expect(host.textContent).toContain("42%");

		await act(async () => calls.emit({ id: "someone-else", fraction: 0.9 }));
		expect(host.textContent).toContain("42%");

		await act(async () => calls.finish({ kind: "file", path: "/cache/abc.mp4" }));
		expect(videoSrc()).toBe(previewStreamUrl("/cache/abc.mp4"));
		expect(host.textContent).not.toContain("Preparing");
	});

	it("shows no progress notice for a copy that arrives at once", async () => {
		const { bridge, calls } = bridgeWith();
		await show(fileAt("/Movies/old.avi"), bridge);
		await act(async () => calls.finish({ kind: "file", path: "/cache/abc.mp4" }));
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});
		expect(host.textContent).not.toContain("Preparing");
		expect(videoSrc()).toBe(previewStreamUrl("/cache/abc.mp4"));
	});

	it("plays the file itself when main makes no copy", async () => {
		const { bridge, calls } = bridgeWith();
		const file = fileAt("/Movies/old.avi");
		await show(file, bridge);
		await act(async () => calls.finish({ kind: "native" }));
		expect(videoSrc()).toBe(previewStreamUrl(file.path, file));
	});

	it("plays the file itself when the request fails", async () => {
		const { bridge, calls } = bridgeWith();
		const file = fileAt("/Movies/old.avi");
		await show(file, bridge);
		await act(async () => calls.fail(new Error("not showing")));
		expect(videoSrc()).toBe(previewStreamUrl(file.path, file));
	});

	it("stops the work under the same id when the panel leaves the file", async () => {
		const { bridge, calls } = bridgeWith();
		await show(fileAt("/Movies/old.avi"), bridge);
		const id = calls.started[0]?.id ?? "";
		expect(id).not.toBe("");
		act(() => root.unmount());
		expect(calls.cancelled).toEqual([id]);
	});

	it("does not ask for a copy of a video the page opens itself", async () => {
		const { bridge, calls } = bridgeWith();
		const file = fileAt("/Movies/clip.mkv");
		await show(file, bridge);
		expect(calls.started).toEqual([]);
		expect(videoSrc()).toBe(previewStreamUrl(file.path, file));
	});
});

function fireVideoError(video: HTMLVideoElement, code: number, currentTime = 0): void {
	Object.defineProperty(video, "error", { configurable: true, value: { code } });
	Object.defineProperty(video, "currentTime", { configurable: true, writable: true, value: currentTime });
	video.dispatchEvent(new Event("error"));
}

describe("decode-failure fallback for natively opened videos", () => {
	it("transcodes a mov that fails mid-playback with MEDIA_ERR_DECODE and resumes from the failed position", async () => {
		const { bridge, calls } = bridgeWith();
		const file = { ...fileAt("/Movies/demo.mov"), mime: "video/quicktime" };
		await show(file, bridge);
		expect(calls.started).toEqual([]);
		const nativeVideo = host.querySelector("video");
		expect(nativeVideo).not.toBeNull();

		await act(async () => {
			fireVideoError(nativeVideo!, 3, 1.84);
		});
		expect(calls.started).toHaveLength(1);
		expect(calls.started[0]?.path).toBe("/Movies/demo.mov");
		expect(calls.started[0]?.options).toEqual({ forceTranscode: true });
		expect(host.textContent).not.toContain("Couldn’t play the video");

		await act(async () => calls.finish({ kind: "file", path: "/cache/transcoded.mp4" }));
		const recovered = host.querySelector("video");
		expect(recovered?.getAttribute("src")).toBe(previewStreamUrl("/cache/transcoded.mp4"));

		Object.defineProperty(recovered!, "duration", { configurable: true, value: 90 });
		await act(async () => {
			recovered!.dispatchEvent(new Event("loadedmetadata"));
		});
		expect(recovered!.currentTime).toBeCloseTo(1.84, 2);
	});

	it("shows the fallback view without looping if the transcoded copy cannot be built or also fails", async () => {
		const { bridge, calls } = bridgeWith();
		const file = { ...fileAt("/Movies/broken.mov"), mime: "video/quicktime" };
		await show(file, bridge);
		const nativeVideo = host.querySelector("video");
		await act(async () => {
			fireVideoError(nativeVideo!, 3, 0);
		});
		expect(calls.started).toHaveLength(1);

		await act(async () => calls.finish({ kind: "native" }));
		expect(host.querySelector("video")).toBeNull();
		expect(host.textContent).toContain("Couldn’t play the video");
		expect(calls.started).toHaveLength(1);
	});

	it("does not request a second transcode if the transcoded copy itself hits MEDIA_ERR_DECODE", async () => {
		const { bridge, calls } = bridgeWith();
		const file = { ...fileAt("/Movies/double-fail.mov"), mime: "video/quicktime" };
		await show(file, bridge);
		await act(async () => {
			fireVideoError(host.querySelector("video")!, 3, 2);
		});
		await act(async () => calls.finish({ kind: "file", path: "/cache/transcoded.mp4" }));
		await act(async () => {
			fireVideoError(host.querySelector("video")!, 3, 2);
		});
		expect(calls.started).toHaveLength(1);
		expect(host.querySelector("video")).toBeNull();
		expect(host.textContent).toContain("Couldn’t play the video");
	});

	it("does not transcode on non-decode errors such as MEDIA_ERR_NETWORK", async () => {
		const { bridge, calls } = bridgeWith();
		const file = { ...fileAt("/Movies/net.mov"), mime: "video/quicktime" };
		await show(file, bridge);
		await act(async () => {
			fireVideoError(host.querySelector("video")!, 2, 0);
		});
		expect(calls.started).toEqual([]);
		expect(host.querySelector("video")).toBeNull();
		expect(host.textContent).toContain("Couldn’t play the video");
	});
});
