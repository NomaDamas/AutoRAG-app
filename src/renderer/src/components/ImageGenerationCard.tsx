import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, Image as ImageIcon, Sparkles } from "lucide-react";
import type { ImageGenerationUpdate } from "../../../shared/search-contract";

function blurForStage(generation: ImageGenerationUpdate): string {
	if (generation.stage === "completed") return "blur(0px)";
	if (generation.stage !== "partial") return "blur(18px)";
	const idx = generation.partialIndex ?? 0;
	const total = Math.max(1, generation.totalPartials);
	const remaining = Math.max(0.15, 1 - (idx + 1) / (total + 0.5));
	const px = Math.round(remaining * 16);
	return `blur(${px}px)`;
}

function scaleForStage(generation: ImageGenerationUpdate): string {
	if (generation.stage === "completed") return "scale(1)";
	if (generation.stage !== "partial") return "scale(1.04)";
	const idx = generation.partialIndex ?? 0;
	return idx === 0 ? "scale(1.03)" : idx === 1 ? "scale(1.015)" : "scale(1.005)";
}

export interface ImageGenerationCardProps {
	readonly generation: ImageGenerationUpdate;
	readonly onOpenPath?: (path: string) => void;
}

export function ImageGenerationCard({ generation, onOpenPath }: ImageGenerationCardProps): ReactElement {
	const { t } = useTranslation();
	const isInProgress = generation.stage === "starting" || generation.stage === "partial";
	const step = (generation.partialIndex ?? 0) + 1;
	const total = Math.max(1, generation.totalPartials);

	const statusText =
		generation.stage === "starting"
			? t("search.imageGen.generating")
			: generation.stage === "partial"
				? t("search.imageGen.refining", { step, total })
				: generation.stage === "completed"
					? t("search.imageGen.completed")
					: t("search.imageGen.failed");

	return (
		<div
			data-testid="image-gen-card"
			data-stage={generation.stage}
			className="my-8 max-w-[420px] overflow-hidden rounded-[12px] border border-divider bg-surface shadow-[0_2px_10px_rgba(20,20,41,0.06)]"
		>
			<div className="relative aspect-square w-full overflow-hidden bg-muted/40">
				{generation.previewDataUrl ? (
					<img
						data-testid="image-gen-preview"
						src={generation.previewDataUrl}
						alt={generation.prompt}
						onClick={
							generation.stage === "completed" && generation.outputPath && onOpenPath
								? () => onOpenPath(generation.outputPath!)
								: undefined
						}
						style={{
							filter: blurForStage(generation),
							transform: scaleForStage(generation),
							transition: "filter 600ms ease-out, transform 600ms ease-out, opacity 350ms ease",
						}}
						className={`h-full w-full object-cover ${
							generation.stage === "completed" && generation.outputPath && onOpenPath ? "cursor-pointer" : ""
						}`}
					/>
				) : (
					<div className="flex h-full w-full flex-col items-center justify-center gap-8 bg-gradient-to-br from-muted/60 via-surface to-muted/80 p-16">
						{generation.stage === "error" ? (
							<AlertCircle size={24} className="text-danger" aria-hidden="true" />
						) : (
							<Sparkles size={24} className="animate-pulse text-ink-soft" aria-hidden="true" />
						)}
					</div>
				)}
				{isInProgress ? (
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-white/10 animate-pulse"
					/>
				) : null}
			</div>
			<div className="flex items-center justify-between gap-8 border-t border-divider px-12 py-8 text-meta text-ink-soft">
				<span className="flex min-w-0 items-center gap-6 truncate">
					<ImageIcon size={13} className="shrink-0" aria-hidden="true" />
					<span className="truncate">{generation.error ?? statusText}</span>
				</span>
				{generation.model ? (
					<span className="shrink-0 rounded-full bg-muted/60 px-6 py-2 text-[11px] text-ink-soft">
						{generation.model}
					</span>
				) : null}
			</div>
		</div>
	);
}
