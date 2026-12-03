import { Laptop, Monitor, Server } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../lib/cn";
import { machineAccentColor } from "../state/machine-spaces";

export interface RelayMachineItem {
	readonly gatewayId: string;
	readonly deviceId: string;
	readonly deviceName: string;
	readonly platform: string;
	readonly online: boolean;
}

function PlatformIcon({ platform }: { readonly platform: string }): ReactElement {
	if (platform === "win32") return <Monitor size={13} strokeWidth={1.8} aria-hidden="true" />;
	if (platform === "linux") return <Server size={13} strokeWidth={1.8} aria-hidden="true" />;
	return <Laptop size={13} strokeWidth={1.8} aria-hidden="true" />;
}

export function MobileMachineSwitcher({
	fetchFn = fetch,
	onSwitched,
}: {
	readonly fetchFn?: typeof fetch;
	readonly onSwitched?: (gatewayId: string) => void;
}): ReactElement | null {
	const { t } = useTranslation();
	const [currentGw, setCurrentGw] = useState<string>("");
	const [machines, setMachines] = useState<readonly RelayMachineItem[]>([]);
	const [switching, setSwitching] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		void fetchFn("/relay/machines")
			.then(async (res) => {
				if (!res.ok) return null;
				return (await res.json()) as { currentGatewayId?: string; machines?: RelayMachineItem[] };
			})
			.then((data) => {
				if (!alive || data === null) return;
				setCurrentGw(data.currentGatewayId ?? "");
				setMachines(Array.isArray(data.machines) ? data.machines : []);
			})
			.catch(() => undefined);
		return () => {
			alive = false;
		};
	}, [fetchFn]);

	if (machines.length <= 1) return null;

	const selectMachine = async (gatewayId: string): Promise<void> => {
		if (gatewayId === currentGw || switching !== null) return;
		setSwitching(gatewayId);
		try {
			const res = await fetchFn(`/relay/switch/${encodeURIComponent(gatewayId)}`, { method: "POST" });
			if (res.ok) {
				setCurrentGw(gatewayId);
				if (onSwitched !== undefined) onSwitched(gatewayId);
				else window.location.reload();
			}
		} finally {
			setSwitching(null);
		}
	};

	return (
		<div
			data-testid="mobile-machine-switcher"
			role="tablist"
			aria-label={t("machines.switcherLabel")}
			className="flex flex-none items-center gap-6 overflow-x-auto border-b border-border bg-sidebar px-12 py-8"
		>
			{machines.map((machine, idx) => {
				const active = machine.gatewayId === currentGw;
				const accent = machineAccentColor(idx);
				return (
					<button
						key={machine.gatewayId}
						type="button"
						role="tab"
						aria-selected={active}
						data-testid={`mobile-machine-btn-${machine.gatewayId}`}
						disabled={switching !== null}
						onClick={() => void selectMachine(machine.gatewayId)}
						className={cn(
							"flex flex-none items-center gap-6 rounded-full border px-10 py-6 text-badge font-medium transition-[background,border-color,color] cursor-pointer",
							active
								? "border-border bg-selected-nav text-ink"
								: "border-transparent bg-transparent text-ink-muted hover:bg-hover hover:text-ink",
						)}
					>
						<span className="size-6 flex-none rounded-full" style={{ backgroundColor: accent }} aria-hidden="true" />
						<PlatformIcon platform={machine.platform} />
						<span className="max-w-120 truncate">{machine.deviceName}</span>
					</button>
				);
			})}
		</div>
	);
}
