import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import type { BrowserWindow, View } from "electron";
import {
	officeEditorKind,
	type OfficeChangedEvent,
	type OfficeEditorKind,
	type OfficeHostBounds,
	type OfficeHostStateEvent,
	type OfficeOpenRequest,
	type OfficeOpenResult,
	type OfficeSaveResult,
} from "../shared/office-editor-contract";
import { resolveOfficeRuntimeDir } from "./office-cli";

export const OFFICE_PRIVILEGED_SCHEMES = [
	{
		scheme: "genoffice-app",
		privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
	},
	{
		scheme: "genoffice-docx-media",
		privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
	},
	{
		scheme: "genoffice-slide-media",
		privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
	},
] as const;

export interface OfficeHostWebContentsLike {
	readonly id: number;
	isDestroyed(): boolean;
	close(): void;
	once(event: string, listener: () => void): void;
}

export interface OfficeHostViewLike {
	readonly webContents: OfficeHostWebContentsLike;
	setBounds(bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): void;
	setVisible(visible: boolean): void;
}

export interface OfficeHostWindowLike {
	isDestroyed(): boolean;
	readonly contentView: {
		addChildView(view: OfficeHostViewLike): void;
		removeChildView(view: OfficeHostViewLike): void;
	};
}

export function wrapBrowserWindow(win: BrowserWindow): OfficeHostWindowLike {
	return {
		isDestroyed: () => win.isDestroyed(),
		contentView: {
			addChildView: (view) => win.contentView.addChildView(view as unknown as View),
			removeChildView: (view) => win.contentView.removeChildView(view as unknown as View),
		},
	};
}

export interface OfficeHostModule {
	registerIeumOfficeHost(options: {
		readonly runtimeDir: string;
		readonly sidecarPath: string;
		readonly language?: string;
		readonly getShellWindow: () => OfficeHostWindowLike | null;
		readonly onSaved?: (kind: OfficeEditorKind, webContentsId: number, filePath: string) => void;
	}): void;
	setHostShellWindow(win: OfficeHostWindowLike | null): void;
	setHostLanguage(lang: string): void;
	createOfficeView(kind: OfficeEditorKind, filePath: string): OfficeHostViewLike;
	isOfficeViewDirty(kind: OfficeEditorKind, wc: OfficeHostWebContentsLike): Promise<boolean>;
	saveOfficeView(kind: OfficeEditorKind, wc: OfficeHostWebContentsLike): Promise<boolean>;
	disposeOfficeView(kind: OfficeEditorKind, wc: OfficeHostWebContentsLike): void;
	stopOfficeRuntime(): void;
}

export interface OfficeEditorHostDeps {
	readonly runtimeDir?: () => string | null;
	readonly loadHostModule?: (runtimeDir: string) => OfficeHostModule | null;
	readonly getShellWindow: () => OfficeHostWindowLike | null;
	readonly getLanguage: () => string;
	readonly onChanged?: (event: OfficeChangedEvent) => void;
	readonly onState?: (event: OfficeHostStateEvent) => void;
}

export interface OfficeEditorHost {
	isAvailable(): boolean;
	open(win: OfficeHostWindowLike, request: OfficeOpenRequest): Promise<OfficeOpenResult>;
	setBounds(viewId: string, bounds: OfficeHostBounds): void;
	setVisible(viewId: string, visible: boolean): void;
	save(viewId: string): Promise<OfficeSaveResult>;
	reload(viewId: string): Promise<boolean>;
	close(viewId: string): void;
	setLanguage(lang: string): void;
	disposeAll(): void;
}

interface MountedOfficeView {
	readonly viewId: string;
	readonly path: string;
	readonly kind: OfficeEditorKind;
	readonly window: OfficeHostWindowLike;
	view: OfficeHostViewLike;
	bounds: OfficeHostBounds;
	visible: boolean;
}

function roundBounds(bounds: OfficeHostBounds): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
	return {
		x: Math.max(0, Math.round(bounds.x)),
		y: Math.max(0, Math.round(bounds.y)),
		width: Math.max(1, Math.round(bounds.width)),
		height: Math.max(1, Math.round(bounds.height)),
	};
}

function defaultLoadHostModule(dir: string): OfficeHostModule | null {
	const hostPath = join(dir, "host.cjs");
	if (!existsSync(hostPath)) return null;
	const req = createRequire(import.meta.url);
	return req(hostPath) as OfficeHostModule;
}

export function createOfficeEditorHost(deps: OfficeEditorHostDeps): OfficeEditorHost {
	const getDir = deps.runtimeDir ?? (() => resolveOfficeRuntimeDir());
	const loadMod = deps.loadHostModule ?? defaultLoadHostModule;
	const mounted = new Map<string, MountedOfficeView>();
	let cachedModule: OfficeHostModule | null = null;
	let registered = false;

	const ensureModule = (): OfficeHostModule | null => {
		if (cachedModule !== null) return cachedModule;
		const dir = getDir();
		if (dir === null) return null;
		cachedModule = loadMod(dir);
		return cachedModule;
	};

	const ensureRegistered = (mod: OfficeHostModule, win: OfficeHostWindowLike): void => {
		if (registered) {
			mod.setHostShellWindow(win);
			return;
		}
		const dir = getDir();
		if (dir === null) return;
		const sidecarName = process.platform === "win32" ? "xlsx-sidecar.exe" : "xlsx-sidecar";
		mod.registerIeumOfficeHost({
			runtimeDir: dir,
			sidecarPath: join(dir, "bin", sidecarName),
			language: deps.getLanguage(),
			getShellWindow: () => deps.getShellWindow() ?? win,
			onSaved: (kind, _wcId, filePath) => {
				void stat(filePath)
					.then((info) => {
						deps.onChanged?.({
							path: filePath,
							kind,
							size: info.size,
							modifiedAt: info.mtime.toISOString(),
							mtimeMs: info.mtimeMs,
							source: "human",
						});
					})
					.catch(() => undefined);
			},
		});
		registered = true;
	};

	const detachView = (mod: OfficeHostModule, entry: MountedOfficeView): void => {
		if (!entry.window.isDestroyed()) {
			entry.window.contentView.removeChildView(entry.view);
		}
		mod.disposeOfficeView(entry.kind, entry.view.webContents);
		if (!entry.view.webContents.isDestroyed()) {
			entry.view.webContents.close();
		}
	};

	const attachNewView = (
		mod: OfficeHostModule,
		win: OfficeHostWindowLike,
		kind: OfficeEditorKind,
		filePath: string,
		bounds: OfficeHostBounds,
		visible: boolean,
		viewId: string,
	): OfficeHostViewLike => {
		const view = mod.createOfficeView(kind, filePath);
		win.contentView.addChildView(view);
		view.setBounds(roundBounds(bounds));
		view.setVisible(visible);
		view.webContents.once("did-finish-load", () => {
			deps.onState?.({ viewId, path: filePath, kind, dirty: false, ready: true });
		});
		return view;
	};

	return {
		isAvailable(): boolean {
			const dir = getDir();
			if (dir === null) return false;
			if (deps.loadHostModule !== undefined) return ensureModule() !== null;
			return existsSync(join(dir, "host.cjs"));
		},

		async open(win, request): Promise<OfficeOpenResult> {
			const kind = officeEditorKind(extname(request.path));
			if (kind === null) {
				return { ok: false, reason: `Unsupported Office format: ${extname(request.path)}` };
			}
			const mod = ensureModule();
			if (mod === null) {
				return { ok: false, reason: "IeumOffice runtime is not staged." };
			}
			ensureRegistered(mod, win);
			const viewId = `office-${randomBytes(6).toString("hex")}`;
			const view = attachNewView(mod, win, kind, request.path, request.bounds, true, viewId);
			mounted.set(viewId, {
				viewId,
				path: request.path,
				kind,
				window: win,
				view,
				bounds: request.bounds,
				visible: true,
			});
			return { ok: true, viewId, kind };
		},

		setBounds(viewId, bounds): void {
			const entry = mounted.get(viewId);
			if (entry === undefined || entry.view.webContents.isDestroyed()) return;
			entry.bounds = bounds;
			entry.view.setBounds(roundBounds(bounds));
		},

		setVisible(viewId, visible): void {
			const entry = mounted.get(viewId);
			if (entry === undefined || entry.view.webContents.isDestroyed()) return;
			entry.visible = visible;
			entry.view.setVisible(visible);
		},

		async save(viewId): Promise<OfficeSaveResult> {
			const entry = mounted.get(viewId);
			const mod = ensureModule();
			if (entry === undefined || mod === null || entry.view.webContents.isDestroyed()) {
				return { ok: false, dirty: false };
			}
			const ok = await mod.saveOfficeView(entry.kind, entry.view.webContents);
			const dirty = await mod.isOfficeViewDirty(entry.kind, entry.view.webContents).catch(() => false);
			deps.onState?.({ viewId, path: entry.path, kind: entry.kind, dirty, ready: true });
			return { ok, dirty };
		},

		async reload(viewId): Promise<boolean> {
			const entry = mounted.get(viewId);
			const mod = ensureModule();
			if (entry === undefined || mod === null || entry.window.isDestroyed()) return false;
			detachView(mod, entry);
			entry.view = attachNewView(mod, entry.window, entry.kind, entry.path, entry.bounds, entry.visible, viewId);
			return true;
		},

		close(viewId): void {
			const entry = mounted.get(viewId);
			const mod = ensureModule();
			if (entry === undefined) return;
			mounted.delete(viewId);
			if (mod !== null) detachView(mod, entry);
		},

		setLanguage(lang): void {
			if (registered && cachedModule !== null) {
				cachedModule.setHostLanguage(lang);
			}
		},

		disposeAll(): void {
			const mod = cachedModule;
			for (const entry of mounted.values()) {
				if (mod !== null) detachView(mod, entry);
			}
			mounted.clear();
			mod?.stopOfficeRuntime();
		},
	};
}
