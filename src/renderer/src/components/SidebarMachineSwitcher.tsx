import { Laptop, Lock, Monitor, Server } from "lucide-react";
import { useCallback, useRef, type ReactElement, type WheelEvent } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../lib/cn";
import {
	accumulateHorizontalSwipe,
	machineAccentColor,
	stepMachineIndex,
	type MachineSpace,
} from "../state/machine-spaces";

function MachineGlyph({ platform, size = 14 }: { readonly platform: string; readonly size?: number }): ReactElement {
	if (platform === "win32") return <Monitor size={size} strokeWidth={1.8} aria-hidden="true" />;
	if (platform === "linux") return <Server size={size} strokeWidth={1.8} aria-hidden="true" />;
	return <Laptop size={size} strokeWidth={1.8} aria-hidden="true" />;
}

export function useSidebarHorizontalSwipe(
	machines: readonly MachineSpace[],
	activeId: string,
	onSelect: (id: string) => void,
): (event: WheelEvent<HTMLElement>) => void {
	const accRef = useRef(0);
	const cooldownUntilRef = useRef(0);

	return useCallback(
		(event: WheelEvent<HTMLElement>) => {
			if (machines.length <= 1) return;
			const now = Date.now();
			if (now < cooldownUntilRef.current) return;
			const { nextAccumulated, step } = accumulateHorizontalSwipe(accRef.current, event.deltaX, event.deltaY);
			accRef.current = nextAccumulated;
			if (step === 0) return;
			const idx = Math.max(0, machines.findIndex((m) => m.id === activeId));
			const nextIdx = stepMachineIndex(idx, machines.length, step);
			if (nextIdx !== idx) {
				cooldownUntilRef.current = now + 320;
				const nextMachine = machines[nextIdx];
				if (nextMachine !== undefined) onSelect(nextMachine.id);
			}
		},
		[activeId, machines, onSelect],
	);
}

export function SidebarMachineHeader({
	machines,
	activeId,
	onSelect,
}: {
	readonly machines: readonly MachineSpace[];
	readonly activeId: string;
	readonly onSelect: (id: string) => void;
}): ReactElement | null {
	const { t } = useTranslation();
	if (machines.length === 0) return null;
	const idx = Math.max(0, machines.findIndex((m) => m.id === activeId));
	const current = machines[idx] ?? machines[0];
	if (current === undefined) return null;
	const accent = machineAccentColor(current.accentIndex);

	return (
		<div
			data-testid="sidebar-machine-header"
			className="flex flex-none items-center gap-6 px-12 pb-6 pt-2"
			title={current.fingerprint ? `${current.name} · ${current.fingerprint}` : current.name}
		>
			<span
				className="size-7 flex-none rounded-full"
				style={{ backgroundColor: accent }}
				aria-hidden="true"
			/>
			<span className="flex flex-none items-center text-ink-muted">
				<MachineGlyph platform={current.platform} size={13} />
			</span>
			<span className="min-w-0 flex-1 truncate text-meta font-semibold text-ink">
				{current.name}
			</span>
			{current.kind === "remote" ? (
				<span
					className="inline-flex flex-none items-center text-ink-muted"
					title={`${t("machines.remoteBadge")} · ${t("machines.remoteE2eeHint")}`}
					aria-label={t("machines.remoteBadge")}
				>
					<Lock size={11} strokeWidth={2} aria-hidden="true" />
				</span>
			) : null}
		</div>
	);
}

export function SidebarMachineBar({
	machines,
	activeId,
	onSelect,
}: {
	readonly machines: readonly MachineSpace[];
	readonly activeId: string;
	readonly onSelect: (id: string) => void;
}): ReactElement | null {
	const { t } = useTranslation();
	if (machines.length <= 1) return null;

	return (
		<div
			data-testid="sidebar-machine-bar"
			role="tablist"
			aria-label={t("machines.switcherLabel")}
			className="mb-8 flex items-center justify-center gap-4 border-b border-border pb-8"
		>
			{machines.map((machine) => {
				const active = machine.id === activeId;
				const accent = machineAccentColor(machine.accentIndex);
				return (
					<button
						key={machine.id}
						type="button"
						role="tab"
						aria-selected={active}
						aria-label={machine.name}
						title={machine.kind === "local" ? `${machine.name} (${t("machines.localBadge")})` : `${machine.name} (${t("machines.remoteBadge")})`}
						data-testid={`machine-space-btn-${machine.id}`}
						onClick={() => onSelect(machine.id)}
						className={cn(
							"relative flex size-26 flex-col items-center justify-center rounded-6 border-0 bg-transparent p-0 transition-[background,color] duration-(--dur-color) ease-[ease] cursor-pointer",
							active ? "bg-selected-nav text-ink" : "text-ink-muted hover:bg-hover hover:text-ink",
						)}
					>
						<MachineGlyph platform={machine.platform} size={14} />
						<span
							className="mt-2 h-2 w-10 rounded-full transition-opacity duration-(--dur-color)"
							style={{ backgroundColor: accent, opacity: active ? 1 : 0.25 }}
							aria-hidden="true"
						/>
					</button>
				);
			})}
		</div>
	);
}
