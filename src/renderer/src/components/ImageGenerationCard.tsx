import { useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, Check, Copy, FolderOpen, Sparkles } from "lucide-react";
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

function fileBasename(filePath: string): string {
	const parts = filePath.split(/[\\/]/u);
	return parts[parts.length - 1] || filePath;
}

async function copyImageToClipboard(previewDataUrl: string | undefined, outputPath: string | undefined): Promise<void> {
	if (previewDataUrl && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
		const res = await fetch(previewDataUrl);
		const blob = await res.blob();
		const pngBlob = blob.type === "image/png" ? blob : new Blob([await blob.arrayBuffer()], { type: "image/png" });
		await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
		return;
	}
	if (outputPath && navigator.clipboard?.writeText) {
		await navigator.clipboard.writeText(outputPath);
	}
}

export interface ImageGenerationCardProps {
	readonly generation: ImageGenerationUpdate;
	readonly onOpenPath?: (path: string) => void;
	readonly onRevealPath?: (path: string) => void;
}

export function ImageGenerationCard({ generation, onOpenPath, onRevealPath }: ImageGenerationCardProps): ReactElement {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	const isInProgress = generation.stage === "starting" || generation.stage === "partial";
	const isCompleted = generation.stage === "completed";

	if (generation.stage === "error") {
		return (
			<div
				data-testid="image-gen-card"
				data-stage="error"
				className="my-6 flex max-w-[420px] items-start gap-8 rounded-[10px] border border-divider bg-surface px-12 py-10 text-meta text-danger"
				role="alert"
			>
				<AlertCircle size={15} className="mt-1 shrink-0" aria-hidden="true" />
				<span className="min-w-0 break-words">{generation.error ?? t("search.imageGen.failed")}</span>
			</div>
		);
	}

	const handleCopy = async (): Promise<void> => {
		try {
			await copyImageToClipboard(generation.previewDataUrl, generation.outputPath);
			setCopied(true);
			setTimeout(() => setCopied(false), 1600);
		} catch {
			return;
		}
	};

	const handleReveal = (): void => {
		if (!generation.outputPath) return;
		if (onRevealPath) {
			onRevealPath(generation.outputPath);
		} else {
			onOpenPath?.(generation.outputPath);
		}
	};

	return (
		<div
			data-testid="image-gen-card"
			data-stage={generation.stage}
			className="group/imggen my-8 inline-flex max-w-[420px] flex-col gap-6"
		>
			<div className="relative aspect-square w-full min-w-[260px] overflow-hidden rounded-[12px] border border-divider bg-muted/40 shadow-[0_2px_10px_rgba(20,20,41,0.06)]">
				{generation.previewDataUrl ? (
					<img
						data-testid="image-gen-preview"
						src={generation.previewDataUrl}
						alt={generation.prompt}
						onClick={
							isCompleted && generation.outputPath && onOpenPath
								? () => onOpenPath(generation.outputPath!)
								: undefined
						}
						style={{
							filter: blurForStage(generation),
							transform: scaleForStage(generation),
							transition: "filter 600ms ease-out, transform 600ms ease-out, opacity 350ms ease",
						}}
						className={`h-full w-full object-cover ${
							isCompleted && generation.outputPath && onOpenPath ? "cursor-pointer" : ""
						}`}
					/>
				) : (
					<div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-muted/60 via-surface to-muted/80">
						<Sparkles size={24} className="animate-pulse text-ink-soft" aria-hidden="true" />
					</div>
				)}
				{isInProgress ? (
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/30 via-transparent to-white/10 animate-pulse"
					/>
				) : null}
				{isCompleted ? (
					<div className="absolute right-8 top-8 flex items-center gap-4 opacity-0 transition-opacity duration-150 group-hover/imggen:opacity-100 focus-within:opacity-100">
						<button
							type="button"
							data-action="copy-image"
							aria-label={copied ? t("search.imageGen.copied") : t("search.imageGen.copyImage")}
							title={copied ? t("search.imageGen.copied") : t("search.imageGen.copyImage")}
							onClick={() => void handleCopy()}
							className="inline-flex h-28 items-center gap-4 rounded-[8px] border border-white/15 bg-black/65 px-8 text-badge font-medium text-white backdrop-blur-sm transition-colors hover:bg-black/80"
						>
							{copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
							<span className="whitespace-nowrap">
								{copied ? t("search.imageGen.copied") : t("search.imageGen.copyImage")}
							</span>
						</button>
					</div>
				) : null}
			</div>
			{isCompleted && generation.outputPath ? (
				<div className="flex flex-wrap items-center gap-6">
					<button
						type="button"
						data-action="reveal-image"
						title={generation.outputPath}
						onClick={handleReveal}
						className="inline-flex max-w-full items-center gap-5 rounded-full border border-divider bg-surface px-10 py-4 text-badge text-ink-body transition-colors hover:bg-hover hover:text-ink"
					>
						<FolderOpen size={12} className="shrink-0 text-ink-muted" aria-hidden="true" />
						<span className="truncate">{fileBasename(generation.outputPath)}</span>
					</button>
					<button
						type="button"
						data-action="copy-image-inline"
						onClick={() => void handleCopy()}
						className="inline-flex shrink-0 items-center gap-4 rounded-full border border-divider bg-surface px-10 py-4 text-badge text-ink-body transition-colors hover:bg-hover hover:text-ink"
					>
						{copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
						<span className="whitespace-nowrap">
							{copied ? t("search.imageGen.copied") : t("search.imageGen.copyImage")}
						</span>
					</button>
				</div>
			) : null}
		</div>
	);
}
