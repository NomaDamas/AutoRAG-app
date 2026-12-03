import { Check, ChevronDown, Laptop, Lock, Monitor, Server } from "lucide-react";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { ShortcutId } from "../../../shared/shortcuts-contract";
import { useFormattedShortcut } from "../hooks/useShortcutSettings";
import { cn } from "../lib/cn";
import { machineAccentColor, type MachineSpace } from "../state/machine-spaces";

const MACHINE_SHORTCUT_IDS: readonly ShortcutId[] = [
	"selectMachine1",
	"selectMachine2",
	"selectMachine3",
	"selectMachine4",
];

function MachineGlyph({ platform, size = 14 }: { readonly platform: string; readonly size?: number }): ReactElement {
	if (platform === "win32") return <Monitor size={size} strokeWidth={1.8} aria-hidden="true" />;
	if (platform === "linux") return <Server size={size} strokeWidth={1.8} aria-hidden="true" />;
	return <Laptop size={size} strokeWidth={1.8} aria-hidden="true" />;
}

function MachineOptionRow({
	machine,
	index,
	active,
	onPick,
}: {
	readonly machine: MachineSpace;
	readonly index: number;
	readonly active: boolean;
	readonly onPick: () => void;
}): ReactElement {
	const { t } = useTranslation();
	const shortcutId = MACHINE_SHORTCUT_IDS[index];
	const shortcutLabel = useFormattedShortcut(shortcutId ?? "selectMachine1");
	const accent = machineAccentColor(machine.accentIndex);
	return (
		<button
			type="button"
			role="option"
			aria-selected={active}
			data-testid={`machine-option-${machine.id}`}
			onClick={onPick}
			className={cn(
				"flex w-full items-center gap-8 rounded-6 border-0 bg-transparent px-8 py-6 text-left text-meta transition-[background] duration-(--dur-color) ease-[ease] cursor-pointer",
				active ? "bg-selected-nav text-ink font-medium" : "text-ink-body hover:bg-hover hover:text-ink",
			)}
		>
			<span className="size-7 flex-none rounded-full" style={{ backgroundColor: accent }} aria-hidden="true" />
			<span className="flex flex-none items-center text-ink-muted">
				<MachineGlyph platform={machine.platform} size={13} />
			</span>
			<span className="min-w-0 flex-1 truncate">{machine.name}</span>
			{machine.kind === "remote" ? (
				<Lock size={10} strokeWidth={2} className="flex-none text-ink-muted" aria-label={t("machines.remoteBadge")} />
			) : null}
			{shortcutId !== undefined ? (
				<span className="flex-none text-[10px] text-ink-faint">{shortcutLabel}</span>
			) : null}
			{active ? <Check size={12} strokeWidth={2.2} className="flex-none text-accent" aria-hidden="true" /> : null}
		</button>
	);
}

export function SidebarMachineDropdown({
	machines,
	activeId,
	onSelect,
}: {
	readonly machines: readonly MachineSpace[];
	readonly activeId: string;
	readonly onSelect: (id: string) => void;
}): ReactElement | null {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const cycleHint = useFormattedShortcut("cycleMachine");

	useEffect(() => {
		if (!open) return;
		const onDocMouseDown = (event: MouseEvent): void => {
			if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) setOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", onDocMouseDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onDocMouseDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);

	if (machines.length === 0) return null;
	const current = machines.find((m) => m.id === activeId) ?? machines[0];
	if (current === undefined) return null;
	const accent = machineAccentColor(current.accentIndex);

	return (
		<div ref={rootRef} className="relative flex-none px-10 pb-6 pt-2" data-testid="sidebar-machine-dropdown">
			<button
				type="button"
				data-testid="sidebar-machine-dropdown-trigger"
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-label={t("machines.switcherLabel")}
				title={`${current.name} (${cycleHint})`}
				onClick={() => setOpen((prev) => !prev)}
				className={cn(
					"flex h-28 w-full items-center gap-6 rounded-6 border border-transparent bg-transparent px-8 text-left text-meta font-semibold text-ink transition-[background,border-color] duration-(--dur-color) ease-[ease] cursor-pointer hover:bg-hover",
					open && "border-border bg-selected-nav",
				)}
			>
				<span className="size-7 flex-none rounded-full" style={{ backgroundColor: accent }} aria-hidden="true" />
				<span className="flex flex-none items-center text-ink-muted">
					<MachineGlyph platform={current.platform} size={13} />
				</span>
				<span className="min-w-0 flex-1 truncate">{current.name}</span>
				{current.kind === "remote" ? (
					<Lock size={11} strokeWidth={2} className="flex-none text-ink-muted" aria-hidden="true" />
				) : null}
				<ChevronDown
					size={12}
					strokeWidth={2}
					className={cn("flex-none text-ink-muted transition-transform duration-150", open && "rotate-180")}
					aria-hidden="true"
				/>
			</button>

			{open ? (
				<div
					data-testid="sidebar-machine-dropdown-menu"
					role="listbox"
					aria-label={t("machines.switcherLabel")}
					className="absolute inset-x-10 top-[calc(100%-2px)] z-30 flex flex-col gap-2 rounded-8 border border-border bg-window p-4 shadow-lg"
				>
					{machines.map((machine, idx) => (
						<MachineOptionRow
							key={machine.id}
							machine={machine}
							index={idx}
							active={machine.id === current.id}
							onPick={() => {
								onSelect(machine.id);
								setOpen(false);
							}}
						/>
					))}
				</div>
			) : null}
		</div>
	);
}
