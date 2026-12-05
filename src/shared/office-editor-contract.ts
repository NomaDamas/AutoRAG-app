export type OfficeEditorKind = "docs" | "sheets" | "slides" | "hwp";

export const OFFICE_EDITOR_CHANNELS = {
	officeAvailable: "documentEditor:officeAvailable",
	officeOpen: "documentEditor:officeOpen",
	officeSetBounds: "documentEditor:officeSetBounds",
	officeSetVisible: "documentEditor:officeSetVisible",
	officeSave: "documentEditor:officeSave",
	officeReload: "documentEditor:officeReload",
	officeInsertFiles: "documentEditor:officeInsertFiles",
	officeClose: "documentEditor:officeClose",
	officeChanged: "documentEditor:officeChanged",
	officeState: "documentEditor:officeState",
} as const;

const OFFICE_EXTENSION_MAP: Readonly<Record<string, OfficeEditorKind>> = {
	docx: "docs",
	docm: "docs",
	dotx: "docs",
	odt: "docs",
	xlsx: "sheets",
	xlsm: "sheets",
	ods: "sheets",
	pptx: "slides",
	pptm: "slides",
	potx: "slides",
	ppsx: "slides",
	hwp: "hwp",
	hwpx: "hwp",
};

export const OFFICE_EDITOR_EXTENSIONS: readonly string[] = Object.keys(OFFICE_EXTENSION_MAP);

export function officeEditorKind(ext: string): OfficeEditorKind | null {
	const normalized = ext.toLowerCase().replace(/^\./u, "");
	return OFFICE_EXTENSION_MAP[normalized] ?? null;
}

export interface OfficeHostBounds {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface OfficeOpenRequest {
	readonly path: string;
	readonly bounds: OfficeHostBounds;
}

export type OfficeOpenResult =
	| { readonly ok: true; readonly viewId: string; readonly kind: OfficeEditorKind }
	| { readonly ok: false; readonly reason: string };

export interface OfficeSaveResult {
	readonly ok: boolean;
	readonly dirty: boolean;
}

export interface OfficeChangedEvent {
	readonly path: string;
	readonly kind: OfficeEditorKind;
	readonly size: number;
	readonly modifiedAt: string;
	readonly mtimeMs: number;
	readonly source: "human" | "ai" | "undo";
}

export interface OfficeHostStateEvent {
	readonly viewId: string;
	readonly path: string;
	readonly kind: OfficeEditorKind;
	readonly dirty: boolean;
	readonly ready: boolean;
}

const VALID_KINDS = new Set<string>(["docs", "sheets", "slides", "hwp"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isOfficeEditorKind(value: unknown): value is OfficeEditorKind {
	return typeof value === "string" && VALID_KINDS.has(value);
}

export function isOfficeHostBounds(value: unknown): value is OfficeHostBounds {
	if (!isRecord(value)) return false;
	return (
		typeof value.x === "number" &&
		Number.isFinite(value.x) &&
		value.x >= 0 &&
		typeof value.y === "number" &&
		Number.isFinite(value.y) &&
		value.y >= 0 &&
		typeof value.width === "number" &&
		Number.isFinite(value.width) &&
		value.width > 0 &&
		typeof value.height === "number" &&
		Number.isFinite(value.height) &&
		value.height > 0
	);
}

export function isOfficeOpenRequest(value: unknown): value is OfficeOpenRequest {
	if (!isRecord(value)) return false;
	return typeof value.path === "string" && value.path.length > 0 && isOfficeHostBounds(value.bounds);
}

export function isOfficeChangedEvent(value: unknown): value is OfficeChangedEvent {
	if (!isRecord(value)) return false;
	return (
		typeof value.path === "string" &&
		value.path.length > 0 &&
		isOfficeEditorKind(value.kind) &&
		typeof value.size === "number" &&
		Number.isFinite(value.size) &&
		typeof value.modifiedAt === "string" &&
		typeof value.mtimeMs === "number" &&
		Number.isFinite(value.mtimeMs) &&
		(value.source === "human" || value.source === "ai" || value.source === "undo")
	);
}

export function isOfficeHostStateEvent(value: unknown): value is OfficeHostStateEvent {
	if (!isRecord(value)) return false;
	return (
		typeof value.viewId === "string" &&
		value.viewId.length > 0 &&
		typeof value.path === "string" &&
		value.path.length > 0 &&
		isOfficeEditorKind(value.kind) &&
		typeof value.dirty === "boolean" &&
		typeof value.ready === "boolean"
	);
}
