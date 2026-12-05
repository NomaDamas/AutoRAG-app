import type { RemoteRelayStatus } from "../../../shared/remote-relay-contract";
import { hostPlatform } from "../lib/shortcuts";

export const LOCAL_MACHINE_ID = "local" as const;

export interface MachineSpace {
	readonly id: string;
	readonly kind: "local" | "remote";
	readonly name: string;
	readonly platform: string;
	readonly fingerprint?: string;
	readonly gatewayId?: string;
	readonly online: boolean;
	readonly accentIndex: number;
}

const SPACE_ACCENTS = [
	"#3B82F6",
	"#10B981",
	"#8B5CF6",
	"#F59E0B",
	"#EC4899",
	"#06B6D4",
] as const;

export function machineAccentColor(index: number): string {
	return SPACE_ACCENTS[Math.abs(index) % SPACE_ACCENTS.length] ?? SPACE_ACCENTS[0];
}

export function buildMachineSpaces(status: RemoteRelayStatus | null, fallbackLocalName: string): readonly MachineSpace[] {
	const localName = status?.deviceName?.trim() || fallbackLocalName;
	const local: MachineSpace = {
		id: LOCAL_MACHINE_ID,
		kind: "local",
		name: localName,
		platform: hostPlatform(),
		...(status?.fingerprint ? { fingerprint: status.fingerprint } : {}),
		...(status?.gatewayId ? { gatewayId: status.gatewayId } : {}),
		online: true,
		accentIndex: 0,
	};
	if (status === null || status.peers.length === 0) return [local];
	const remotes: MachineSpace[] = status.peers.map((peer, idx) => ({
		id: peer.deviceId,
		kind: "remote",
		name: peer.alias?.trim() || peer.deviceName,
		platform: peer.platform,
		fingerprint: peer.fingerprint,
		...(peer.gatewayId ? { gatewayId: peer.gatewayId } : {}),
		online: true,
		accentIndex: idx + 1,
	}));
	return [local, ...remotes];
}

/**
 * The relay list with the selected remote machine kept in it, offline, while that machine reconnects
 * (a dropped socket comes back within seconds), so its screen is not swapped for this computer's.
 */
export function withReconnectingMachine(machines: readonly MachineSpace[], activeId: string, held: MachineSpace | null): readonly MachineSpace[] {
	if (held === null || held.id !== activeId || machines.some((machine) => machine.id === held.id)) return machines;
	return [...machines, { ...held, online: false }];
}

export interface MountedPeerFrame {
	readonly id: string;
	readonly url: string;
}

export const MAX_MOUNTED_REMOTE_FRAMES = 3;

/**
 * Keeps up to `max` remote machine frames mounted in LRU order (most recent last).
 * Switching back to an already-mounted peer promotes it without reloading; exceeding `max` evicts the oldest.
 */
export function touchMountedFrame(
	pool: readonly MountedPeerFrame[],
	id: string,
	url: string,
	max = MAX_MOUNTED_REMOTE_FRAMES,
): { readonly next: readonly MountedPeerFrame[]; readonly evicted: readonly MountedPeerFrame[] } {
	const existing = pool.find((entry) => entry.id === id);
	const without = pool.filter((entry) => entry.id !== id);
	const promoted: MountedPeerFrame = existing !== undefined && existing.url === url ? existing : { id, url };
	const combined = [...without, promoted];
	if (combined.length <= max) return { next: combined, evicted: [] };
	const cut = combined.length - max;
	return { next: combined.slice(cut), evicted: combined.slice(0, cut) };
}

export function removeMountedFrame(pool: readonly MountedPeerFrame[], id: string): readonly MountedPeerFrame[] {
	return pool.some((entry) => entry.id === id) ? pool.filter((entry) => entry.id !== id) : pool;
}

export function stepMachineIndex(currentIndex: number, total: number, delta: -1 | 1): number {
	if (total <= 1) return 0;
	const next = currentIndex + delta;
	if (next < 0) return 0;
	if (next >= total) return total - 1;
	return next;
}

export function accumulateHorizontalSwipe(
	accumulatedX: number,
	deltaX: number,
	deltaY: number,
	threshold = 48,
): { readonly nextAccumulated: number; readonly step: -1 | 0 | 1 } {
	if (Math.abs(deltaX) <= Math.abs(deltaY) * 1.2 || Math.abs(deltaX) < 1) {
		return { nextAccumulated: 0, step: 0 };
	}
	const next = accumulatedX + deltaX;
	if (next >= threshold) return { nextAccumulated: 0, step: 1 };
	if (next <= -threshold) return { nextAccumulated: 0, step: -1 };
	return { nextAccumulated: next, step: 0 };
}
