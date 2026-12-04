import type { FsClipboard } from "./fs-contract";

/**
 * A file on another machine of the same Dazzi account, as the clipboard carries it between machines:
 * `dazzi-peer://<deviceId>/<absolute path>`. The path's own separators are kept, so the last segment is
 * still the file's name wherever the Finder shows one.
 */
const PREFIX = "dazzi-peer://";
const WINDOWS_PATH = /^\/[A-Za-z]:[\\/]/;

export function toPeerRef(deviceId: string, path: string): string {
	return `${PREFIX}${deviceId}${path.startsWith("/") ? "" : "/"}${path}`;
}

export function isPeerRef(value: string): boolean {
	return value.startsWith(PREFIX);
}

export function parsePeerRef(value: string): { readonly deviceId: string; readonly path: string } | null {
	if (!isPeerRef(value)) return null;
	const rest = value.slice(PREFIX.length);
	const slash = rest.indexOf("/");
	if (slash <= 0) return null;
	const path = rest.slice(slash);
	return { deviceId: rest.slice(0, slash), path: WINDOWS_PATH.test(path) ? path.slice(1) : path };
}

function pathForMachine(path: string, ownerDeviceId: string, machineDeviceId: string): string {
	const ref = parsePeerRef(path);
	if (ref === null) return ownerDeviceId === machineDeviceId ? path : toPeerRef(ownerDeviceId, path);
	return ref.deviceId === machineDeviceId ? ref.path : path;
}

/**
 * The clipboard of the machine the person sits at (`viewerDeviceId`), as a remote machine's Finder pastes it:
 * that machine's own files become plain paths, the viewer's and any third machine's stay references.
 */
export function clipboardForMachine(clipboard: FsClipboard | null, viewerDeviceId: string, machineDeviceId: string): FsClipboard | null {
	if (clipboard === null) return null;
	return { op: clipboard.op, paths: clipboard.paths.map((path) => pathForMachine(path, viewerDeviceId, machineDeviceId)) };
}

/** A copy or cut in a remote machine's Finder, as the viewer keeps it on its own clipboard. */
export function clipboardFromMachine(clipboard: FsClipboard, machineDeviceId: string, viewerDeviceId: string): FsClipboard {
	return { op: clipboard.op, paths: clipboard.paths.map((path) => pathForMachine(path, machineDeviceId, viewerDeviceId)) };
}
