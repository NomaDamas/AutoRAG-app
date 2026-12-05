import { useEffect, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type { SetupStage, SetupStatus } from "../../../shared/onboarding-contract";
import dazziMark from "../assets/dazzi-mark.png";
import { buttonClass } from "../components/primitives/button";
import { cn } from "../lib/cn";

/**
 * The first index finished while the person was already in the app (they started early, so the ready screen never
 * showed): a card where toasts go says so once, with the sunflower, and offers to ask (design-mockups/brand-completion-moments.html ①).
 * It does not hide by itself. While the onboarding layer is still up (the tour, the sign-in sheet) it waits for the layer to go.
 */

const SHOWN_KEY = "dazzi.firstIndexDone.v1";
const WORKING: readonly SetupStage[] = ["scanning", "planning", "duplicates", "indexing", "preparing"];

/**
 * The files the first index covers: the folders' own files minus what smart indexing left out. `processedFiles` also counts
 * every file the scan looked at and skipped (the left-out folders' included), so it overstates what can be searched.
 */
export function indexedFileCount(status: SetupStatus | null): number {
	return status === null ? 0 : status.totalFiles > 0 ? status.totalFiles : status.processedFiles;
}

function alreadyShown(): boolean {
	try {
		return localStorage.getItem(SHOWN_KEY) === "1";
	} catch {
		return false;
	}
}

function markShown(): void {
	try {
		localStorage.setItem(SHOWN_KEY, "1");
	} catch {
		// Blocked storage only means the card could show again after a relaunch.
	}
}

export function resetFirstIndexDoneForTests(): void {
	try {
		localStorage.removeItem(SHOWN_KEY);
	} catch {
		// Nothing stored.
	}
}

type OnboardingWindow = Window & { readonly autorag?: { readonly onboarding?: Pick<typeof window.autorag.onboarding, "status" | "onProgress"> } };

export function FirstIndexDone({
	covered,
	hold,
	onAsk,
}: {
	/** The onboarding layer covers the window: its own ready screen says the files are read, so no card. */
	readonly covered: boolean;
	/** The onboarding layer is up (tour, sign-in): a card that is due waits until it goes. */
	readonly hold: boolean;
	readonly onAsk: () => void;
}): ReactElement | null {
	const { t } = useTranslation();
	/** The file count of a card that is due; null while none is. */
	const [due, setDue] = useState<number | null>(null);
	const [open, setOpen] = useState(false);
	const coveredRef = useRef(covered);
	coveredRef.current = covered;

	useEffect(() => {
		const bridge = (window as OnboardingWindow).autorag?.onboarding;
		if (bridge === undefined || alreadyShown()) return;
		let working = false;
		let live = true;
		const read = (status: SetupStatus): void => {
			if (!live) return;
			if (WORKING.includes(status.stage)) {
				working = true;
				return;
			}
			if (status.stage !== "ready" || !working) return;
			working = false;
			if (coveredRef.current || alreadyShown()) return;
			markShown();
			setDue(indexedFileCount(status));
		};
		const off = bridge.onProgress(read);
		void bridge.status().then(read, () => undefined);
		return () => {
			live = false;
			off();
		};
	}, []);

	useEffect(() => {
		if (due !== null && !hold) setOpen(true);
	}, [due, hold]);

	if (!open || due === null) return null;
	const close = (): void => setOpen(false);
	return (
		<section className="fr-index-done" role="status" aria-live="polite" aria-labelledby="fr-index-done-title" data-role="first-index-done">
			<span className="fr-index-done-flower" aria-hidden="true">
				<span className="fr-index-done-halo" />
				<span className="fr-index-done-sun" style={{ ["--fr-mark-url" as string]: `url(${dazziMark})` }}>
					<img src={dazziMark} alt="" draggable={false} />
				</span>
				<span className="fr-index-done-seeds">
					<i />
					<i />
					<i />
					<i />
					<i />
				</span>
			</span>
			<div className="fr-index-done-copy">
				<strong id="fr-index-done-title">{t("firstRun.indexDone.title")}</strong>
				<p>{due > 0 ? t("firstRun.indexDone.body", { files: due.toLocaleString() }) : t("firstRun.indexDone.bodyNoCount")}</p>
			</div>
			<div className="fr-index-done-actions">
				<button type="button" className={cn(buttonClass({ size: "sm" }), "rounded-6 border border-border bg-window text-ink-body cursor-pointer hover:bg-hover")} data-action="close" onClick={close}>
					{t("common.close")}
				</button>
				<button
					type="button"
					className={cn(buttonClass({ size: "sm" }), "rounded-6 border-0 bg-accent text-on-accent cursor-pointer")}
					data-action="ask"
					onClick={() => {
						close();
						onAsk();
					}}
				>
					{t("firstRun.indexDone.ask")}
				</button>
			</div>
		</section>
	);
}
