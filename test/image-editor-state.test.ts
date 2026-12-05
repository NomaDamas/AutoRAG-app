import { describe, expect, it } from "vitest";
import {
	addAnnotationSnapshot,
	applyCropSnapshot,
	applyResizeSnapshot,
	canOverwriteDirectly,
	commitSnapshot,
	createInitialHistory,
	defaultSaveFormatForExt,
	deleteAnnotationSnapshot,
	effectiveDimensions,
	flipSnapshot,
	isHistoryDirty,
	markHistorySaved,
	orientedDimensions,
	redoHistory,
	revertHistoryToInitial,
	rotateSnapshot,
	suggestedCopyPath,
	undoHistory,
	updateAdjustmentsSnapshot,
	updateAnnotationSnapshot,
} from "../src/renderer/src/lib/image-editor-state";

describe("image editor pure state and history", () => {
	it("computes oriented and effective dimensions across rotate, crop, and resize", () => {
		expect(orientedDimensions(800, 600, 0)).toEqual({ width: 800, height: 600 });
		expect(orientedDimensions(800, 600, 90)).toEqual({ width: 600, height: 800 });
		expect(orientedDimensions(800, 600, 180)).toEqual({ width: 800, height: 600 });
		expect(orientedDimensions(800, 600, 270)).toEqual({ width: 600, height: 800 });

		const h0 = createInitialHistory();
		expect(effectiveDimensions(800, 600, h0.present)).toEqual({ width: 800, height: 600 });

		const rotated = rotateSnapshot(h0.present, 90);
		expect(rotated.rotation).toBe(90);
		expect(effectiveDimensions(800, 600, rotated)).toEqual({ width: 600, height: 800 });

		const cropped = applyCropSnapshot(rotated, { x: 50, y: 100, width: 300, height: 400 }, 600, 800);
		expect(effectiveDimensions(800, 600, cropped)).toEqual({ width: 300, height: 400 });

		const resized = applyResizeSnapshot(cropped, 150, 200);
		expect(effectiveDimensions(800, 600, resized)).toEqual({ width: 150, height: 200 });
	});

	it("tracks undo, redo, dirty state, save point, and revert to original", () => {
		let h = createInitialHistory();
		expect(isHistoryDirty(h)).toBe(false);

		h = commitSnapshot(h, rotateSnapshot(h.present, 90));
		expect(isHistoryDirty(h)).toBe(true);
		expect(h.present.rotation).toBe(90);

		h = commitSnapshot(h, flipSnapshot(h.present, "h"));
		expect(h.present.flipH).toBe(true);

		h = undoHistory(h);
		expect(h.present.flipH).toBe(false);
		expect(h.present.rotation).toBe(90);
		expect(isHistoryDirty(h)).toBe(true);

		h = undoHistory(h);
		expect(h.present.rotation).toBe(0);
		expect(isHistoryDirty(h)).toBe(false);

		h = redoHistory(h);
		expect(h.present.rotation).toBe(90);

		h = markHistorySaved(h);
		expect(isHistoryDirty(h)).toBe(false);

		h = commitSnapshot(h, updateAdjustmentsSnapshot(h.present, { brightness: 25, contrast: -10 }));
		expect(isHistoryDirty(h)).toBe(true);

		h = revertHistoryToInitial(h);
		expect(h.present.rotation).toBe(0);
		expect(h.present.adjustments.brightness).toBe(0);
		expect(isHistoryDirty(h)).toBe(true);
	});

	it("adds, updates, and deletes annotations immutably", () => {
		const initial = createInitialHistory().present;
		const withRect = addAnnotationSnapshot(initial, {
			id: "a1",
			kind: "rect",
			x: 10,
			y: 20,
			width: 100,
			height: 60,
			color: "#ef4444",
			strokeWidth: 4,
			fill: false,
		});
		expect(withRect.annotations).toHaveLength(1);
		expect(initial.annotations).toHaveLength(0);

		const moved = updateAnnotationSnapshot(withRect, "a1", (item) =>
			item.kind === "rect" ? { ...item, x: 50, y: 70 } : item,
		);
		expect(moved.annotations[0]?.kind === "rect" && moved.annotations[0].x).toBe(50);

		const removed = deleteAnnotationSnapshot(moved, "a1");
		expect(removed.annotations).toHaveLength(0);
	});

	it("maps image extensions to save formats, direct-overwrite capability, and suggested copy paths", () => {
		expect(defaultSaveFormatForExt("png")).toBe("png");
		expect(defaultSaveFormatForExt("JPG")).toBe("jpeg");
		expect(defaultSaveFormatForExt("webp")).toBe("webp");
		expect(defaultSaveFormatForExt("heic")).toBe("png");
		expect(defaultSaveFormatForExt("tiff")).toBe("png");

		expect(canOverwriteDirectly("png")).toBe(true);
		expect(canOverwriteDirectly("jpeg")).toBe(true);
		expect(canOverwriteDirectly("webp")).toBe(true);
		expect(canOverwriteDirectly("heic")).toBe(false);
		expect(canOverwriteDirectly("gif")).toBe(false);

		expect(suggestedCopyPath("/Users/me/Desktop/photo.png", "jpeg")).toBe("/Users/me/Desktop/photo-edited.jpg");
		expect(suggestedCopyPath("/Users/me/Desktop/shot.heic", "png")).toBe("/Users/me/Desktop/shot-edited.png");
		expect(suggestedCopyPath("/Users/me/Desktop/pic.jpg", "webp")).toBe("/Users/me/Desktop/pic-edited.webp");
	});
});
