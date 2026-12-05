import type { WebContents } from "electron";
import {
	DOCUMENT_EDITOR_CHANNELS,
	isImageAssetReply,
	type ImageAssetRequest,
	type ImageAssetResult,
} from "../shared/document-editor-contract";

export const IMAGE_ASSET_TIMEOUT_MS = 30_000;

export interface ImageAssetBridge {
	request(sender: WebContents | null | undefined, request: ImageAssetRequest, tag: string): Promise<ImageAssetResult>;
	reply(id: unknown, reply: unknown): void;
}

export function createImageAssetBridge(timeoutMs = IMAGE_ASSET_TIMEOUT_MS): ImageAssetBridge {
	const pending = new Map<
		string,
		{ resolve: (result: ImageAssetResult) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
	>();
	let seq = 0;

	return {
		request(sender, asset, tag) {
			if (sender === undefined || sender === null || sender.isDestroyed()) {
				return Promise.reject(new Error("The Dazzi window is closed, so this image cannot be edited right now."));
			}
			seq += 1;
			const id = `img-asset-${tag}-${seq}`;
			const { promise, resolve, reject } = Promise.withResolvers<ImageAssetResult>();
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error("The image editor did not answer in time. Keep Dazzi open while AI edits the image."));
			}, timeoutMs);
			pending.set(id, { resolve, reject, timer });
			sender.send(DOCUMENT_EDITOR_CHANNELS.imageAssetRequest, { id, request: asset });
			return promise;
		},
		reply(id, reply) {
			if (typeof id !== "string") return;
			const entry = pending.get(id);
			if (entry === undefined) return;
			pending.delete(id);
			clearTimeout(entry.timer);
			if (!isImageAssetReply(reply)) entry.reject(new Error("The image editor sent an invalid answer."));
			else if (reply.ok) entry.resolve(reply.result);
			else entry.reject(new Error(reply.error));
		},
	};
}
