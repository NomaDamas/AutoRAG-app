import { describe, expect, it } from "vitest";
import {
	buildBackgroundContextMenu,
	buildContextMenu,
	buildSidebarPinMenu,
	estimateMenuHeight,
	menuPlacement,
} from "../src/renderer/src/state/context-menu";
import type { ContextMenuInput, FinderMenuEntry, FinderMenuItem, FinderMenuSubmenu, FinderMenuSubmenuItem } from "../src/renderer/src/state/context-menu";
import { normalizeContextMenuSettings } from "../src/shared/context-menu-contract";
import { NEW_FILE_FORMATS } from "../src/shared/new-file-contract";
import { NO_CAPABILITIES, type ActionCapabilities } from "../src/shared/actions-contract";

/** Every engine present, so the row menu's full action set is reachable. */
const MAC: ActionCapabilities = {
	openWith: true,
	share: true,
	archive: true,
	imageFormats: [],
	videoContainers: [],
	reducibleExtensions: [],
};

const file = {
	target: { name: "a.pdf", kind: "file" as const },
	selectionCount: 1,
	indexIncluded: true,
	clipboardCount: 0,
	capabilities: MAC,
	canCreateFolder: true,
};

function items(entries: ReturnType<typeof buildContextMenu>): FinderMenuItem[] {
	return entries.filter((e): e is FinderMenuItem => e.kind === "item");
}

describe("buildContextMenu", () => {
	it("opens with Quick Look and its space keycap for a file", () => {
		const first = items(buildContextMenu(file))[0];
		expect(first?.label).toBe("Quick Look");
		expect(first?.keycap).toBe("space");
		expect(first?.action).toBe("quickLook");
	});

	it("opens with 열기 and the return keycap for a folder", () => {
		const menu = buildContextMenu({ ...file, target: { name: "Finance", kind: "folder" } });
		const first = items(menu)[0];
		expect(first?.label).toBe("열기");
		expect(first?.keycap).toBe("↩");
		expect(first?.action).toBe("open");
	});

	it("offers the index toggle for files only", () => {
		expect(items(buildContextMenu(file)).map((i) => i.label)).toContain("인덱싱에서 제외");
		expect(items(buildContextMenu({ ...file, indexIncluded: false })).map((i) => i.label)).toContain("인덱싱에 포함");
		const folder = items(buildContextMenu({ ...file, target: { name: "Finance", kind: "folder" } }));
		expect(folder.map((i) => i.action)).not.toContain("toggleIndex");
	});

	it("lists the row actions in Finder order", () => {
		expect(items(buildContextMenu(file)).map((i) => i.action)).toEqual([
			"quickLook",
			"openWith",
			"toggleIndex",
			"copy",
			"paste",
			"cut",
			"duplicate",
			"rename",
			"copyPath",
			"newFolder",
			"compress",
			"compress7z",
			"share",
			"trash",
		]);
	});

	it("enables 붙여넣기 only when the clipboard has items", () => {
		const disabled = items(buildContextMenu(file)).find((i) => i.action === "paste");
		expect(disabled?.disabled).toBe(true);
		const enabled = items(buildContextMenu({ ...file, clipboardCount: 2 })).find((i) => i.action === "paste");
		expect(enabled?.disabled).toBe(false);
	});

	it("shows the clipboard shortcuts on 복사 / 붙여넣기 / 잘라내기", () => {
		const menu = items(buildContextMenu(file));
		expect(menu.find((i) => i.action === "copy")?.keycap).toBe("⌘C");
		expect(menu.find((i) => i.action === "paste")?.keycap).toBe("⌘V");
		expect(menu.find((i) => i.action === "cut")?.keycap).toBe("⌘X");
	});

	it("disables 이름 변경 for a multi-selection", () => {
		const single = items(buildContextMenu(file)).find((i) => i.action === "rename");
		expect(single?.disabled).toBe(false);
		const many = items(buildContextMenu({ ...file, selectionCount: 3 })).find((i) => i.action === "rename");
		expect(many?.disabled).toBe(true);
	});

	it("marks the trash item destructive and counts a multi-selection", () => {
		const one = items(buildContextMenu(file)).at(-1);
		expect(one?.label).toBe("휴지통으로 이동");
		expect(one?.keycap).toBe("⌫");
		expect(one?.tone).toBe("danger");
		const many = items(buildContextMenu({ ...file, selectionCount: 4 })).at(-1);
		expect(many?.label).toBe("4개 항목 휴지통으로 이동");
	});

	it("separates the groups exactly like the reference", () => {
		expect(buildContextMenu(file).map((e) => e.kind)).toEqual([
			"item",
			"item",
			"separator",
			"item",
			"separator",
			"item",
			"item",
			"item",
			"item",
			"item",
			"item",
			"separator",
			"item",
			"item",
			"item",
			"item",
			"separator",
			"item",
		]);
	});
});

describe("buildContextMenu row actions", () => {
	const zip = { ...file, target: { name: "bundle.zip", kind: "file" as const } };
	const actionsOf = (input: Partial<ContextMenuInput>) => items(buildContextMenu({ ...file, ...input })).map((i) => i.action);

	it("offers the headline actions right where the row is", () => {
		expect(items(buildContextMenu(zip)).map((i) => i.action)).toEqual([
			"quickLook",
			"openWith",
			"toggleIndex",
			"copy",
			"paste",
			"cut",
			"duplicate",
			"rename",
			"copyPath",
			"newFolder",
			"extract",
			"compress",
			"compress7z",
			"share",
			"trash",
		]);
		expect(items(buildContextMenu(file)).find((i) => i.action === "openWith")?.label).toBe("다른 앱으로 열기");
		expect(items(buildContextMenu(file)).find((i) => i.action === "compress")?.label).toBe("압축");
		expect(items(buildContextMenu(file)).find((i) => i.action === "share")?.label).toBe("공유");
		expect(items(buildContextMenu(file)).find((i) => i.action === "newFolder")?.label).toBe("새 폴더");
		expect(items(buildContextMenu(zip)).find((i) => i.action === "extract")?.label).toBe("압축 해제");
	});

	it("hides every engine-gated item when the machine has no engines", () => {
		expect(actionsOf({ target: { name: "bundle.zip", kind: "file" }, capabilities: NO_CAPABILITIES })).toEqual([
			"quickLook",
			"toggleIndex",
			"copy",
			"paste",
			"cut",
			"duplicate",
			"rename",
			"copyPath",
			"newFolder",
			"trash",
		]);
	});

	it("keeps Open With off folders and the other row actions on them", () => {
		expect(actionsOf({ target: { name: "Finance", kind: "folder" } })).not.toContain("openWith");
		expect(actionsOf({ target: { name: "Finance", kind: "folder" } })).toContain("compress");
		expect(actionsOf({ target: { name: "Finance", kind: "folder" } })).toContain("share");
		expect(actionsOf({ target: { name: "Finance", kind: "folder" } })).toContain("newFolder");
	});

	it("offers Extract for one archive, never a non-archive", () => {
		expect(actionsOf({ target: { name: "bundle.zip", kind: "file" } })).toContain("extract");
		expect(actionsOf({ target: { name: "bundle.tar", kind: "file" } })).toContain("extract");
		expect(actionsOf({ target: { name: "bundle.tar.gz", kind: "file" } })).toContain("extract");
		expect(actionsOf({ target: { name: "notes.txt", kind: "file" } })).not.toContain("extract");
		expect(actionsOf({ target: { name: "bundle.zip", kind: "file" }, selectionCount: 2 })).not.toContain("extract");
	});

	it("keeps the batch actions and drops the single-target ones on a multi-selection", () => {
		const many = items(buildContextMenu({ ...zip, selectionCount: 3 }));
		expect(many.find((i) => i.action === "compress")?.label).toBe("3개 항목 압축");
		expect(many.find((i) => i.action === "share")?.label).toBe("공유");
		expect(many.map((i) => i.action)).toContain("openWith");
		expect(many.map((i) => i.action)).not.toContain("extract");
	});

	it("keeps the row actions out of the Trash", () => {
		const trashed = actionsOf({ inTrash: true });
		expect(trashed).not.toContain("openWith");
		expect(trashed).not.toContain("extract");
		expect(trashed).not.toContain("compress");
		expect(trashed).not.toContain("share");
		expect(trashed).not.toContain("newFolder");
	});

	it("hides 새 폴더 where a folder cannot be created", () => {
		expect(actionsOf({ canCreateFolder: false })).not.toContain("newFolder");
	});
});

describe("buildContextMenu video playlist", () => {
	const videos = [
		{ name: "a.mp4", kind: "file" as const },
		{ name: "b.MKV", kind: "file" as const },
		{ name: "notes.pdf", kind: "file" as const },
		{ name: "c.avi", kind: "file" as const },
	];
	const selection = { ...file, target: videos[0] ?? file.target, selectionCount: videos.length, targets: videos };
	const actions = (input: ContextMenuInput): string[] => items(buildContextMenu(input)).map((i) => i.action);

	it("offers Play as Playlist for the selection's videos, in its own group after the open group", () => {
		const menu = buildContextMenu({ ...selection, player: "closed" });
		const play = items(menu).find((i) => i.action === "playVideos");
		expect(play?.label).toContain("3");
		const at = menu.findIndex((entry) => entry.kind === "item" && entry.action === "playVideos");
		expect(menu[at - 1]?.kind).toBe("separator");
		expect(actions({ ...selection, player: "closed" }).slice(0, 3)).toEqual(["quickLook", "openWith", "playVideos"]);
	});

	it("offers Add to Playlist only while the player is open", () => {
		expect(actions({ ...selection, player: "closed" })).not.toContain("addToPlaylist");
		expect(actions({ ...selection, player: "open" })).toEqual(expect.arrayContaining(["playVideos", "addToPlaylist"]));
	});

	it("offers a single video too, and nothing for a selection without videos", () => {
		const single = { ...file, target: { name: "clip.mov", kind: "file" as const }, targets: [{ name: "clip.mov", kind: "file" as const }] };
		expect(actions({ ...single, player: "closed" })).toContain("playVideos");
		expect(actions({ ...file, targets: [file.target], player: "open" })).not.toEqual(expect.arrayContaining(["playVideos"]));
		expect(actions({ ...file, targets: [file.target], player: "open" })).not.toContain("addToPlaylist");
	});

	it("offers nothing where there is no player, in the Trash, or when the item is hidden", () => {
		expect(actions(selection)).not.toContain("playVideos");
		expect(actions({ ...selection, player: "open", inTrash: true })).not.toContain("playVideos");
		const hidden = normalizeContextMenuSettings({ hiddenItems: ["builtin:playVideos"] });
		const menu = actions({ ...selection, player: "open", contextMenu: hidden });
		expect(menu).not.toContain("playVideos");
		expect(menu).not.toContain("addToPlaylist");
	});

	it("never counts a folder named like a video", () => {
		const folder = { name: "Trip.mp4", kind: "folder" as const };
		expect(actions({ ...file, target: folder, targets: [folder], player: "open" })).not.toContain("playVideos");
	});
});

describe("buildContextMenu in the Recents view", () => {
	const recentFile = { ...file, inRecents: true };

	it("offers Show in Enclosing Folder for a recent file", () => {
		const entry = items(buildContextMenu(recentFile)).find((i) => i.action === "showInEnclosingFolder");
		expect(entry?.label).toBe("Show in Enclosing Folder");
		expect(entry?.keycap).toBeNull();
		expect(entry?.tone).toBe("default");
		expect(entry?.disabled).toBe(false);
	});

	it("keeps the item out of ordinary folder listings", () => {
		expect(items(buildContextMenu(file)).map((i) => i.action)).not.toContain("showInEnclosingFolder");
	});

	it("places it in its own group right after the open group", () => {
		const entries = buildContextMenu(recentFile);
		expect(entries.slice(0, 5).map((e) => e.kind)).toEqual(["item", "item", "separator", "item", "separator"]);
		expect(items(entries)[2]?.action).toBe("showInEnclosingFolder");
	});

	it("adds exactly one item and one separator to the height estimate", () => {
		expect(estimateMenuHeight(buildContextMenu(recentFile))).toBe(estimateMenuHeight(buildContextMenu(file)) + 28 + 9);
	});
});

describe("buildContextMenu in the Trash view", () => {
	it("offers Put Back instead of Move to Trash", () => {
		const menu = items(buildContextMenu({ ...file, inTrash: true }));
		expect(menu.map((i) => i.action)).toContain("putBack");
		expect(menu.map((i) => i.action)).not.toContain("trash");
		expect(menu.at(-1)?.label).toBe("원래 위치로 복원");
		expect(menu.at(-1)?.keycap).toBeNull();
	});

	it("counts a multi-selection in the Put Back item", () => {
		const menu = items(buildContextMenu({ ...file, inTrash: true, selectionCount: 4 }));
		expect(menu.at(-1)?.label).toBe("4개 항목 원래 위치로 복원");
	});

	it("keeps Move to Trash in ordinary folder listings", () => {
		const menu = items(buildContextMenu(file));
		expect(menu.map((i) => i.action)).toContain("trash");
		expect(menu.map((i) => i.action)).not.toContain("putBack");
	});
});

describe("buildBackgroundContextMenu", () => {
	const submenuOf = (entries: readonly FinderMenuEntry[]): FinderMenuSubmenu => {
		const entry = entries.find((candidate): candidate is FinderMenuSubmenu => candidate.kind === "submenu" && candidate.label === "새로 만들기");
		if (entry === undefined) throw new Error("no submenu entry");
		return entry;
	};

	it("offers a New submenu with a folder and every document format", () => {
		const submenu = submenuOf(buildBackgroundContextMenu({ clipboardCount: 0 }));
		expect(submenu.label).toBe("새로 만들기");
		expect(submenu.items.map((entry) => (entry.kind === "submenu-item" ? entry.action : entry.kind))).toEqual([
			"newFolder",
			...NEW_FILE_FORMATS.map(() => "newFile"),
		]);
		expect(submenu.items.map((entry) => entry.label)).toEqual([
			"새 폴더",
			"텍스트 파일",
			"Markdown 문서",
			"서식 있는 텍스트",
			"Word 문서",
			"Excel 스프레드시트",
			"PowerPoint 프레젠테이션",
		]);
	});

	it("carries each submenu item's file format, and none for the folder", () => {
		const submenu = submenuOf(buildBackgroundContextMenu({ clipboardCount: 0 }));
		const leaves = submenu.items.filter((entry): entry is FinderMenuSubmenuItem => entry.kind === "submenu-item");
		const [folder, ...files] = leaves;
		expect(folder?.format).toBeNull();
		expect(files.map((entry) => entry.format)).toEqual(NEW_FILE_FORMATS.map((format) => format.id));
	});

	it("separates the New submenu from paste and disables paste without clipboard items", () => {
		const entries = buildBackgroundContextMenu({ clipboardCount: 0 });
		expect(entries.map((entry) => entry.kind)).toEqual(["submenu", "separator", "item"]);
		const paste = entries.find((entry): entry is FinderMenuItem => entry.kind === "item");
		expect(paste?.action).toBe("paste");
		expect(paste?.keycap).toBe("⌘V");
		expect(paste?.disabled).toBe(true);
		expect(
			buildBackgroundContextMenu({ clipboardCount: 3 }).find((entry) => entry.kind === "item"),
		).toMatchObject({ disabled: false });
	});

	it("offers 휴지통 비우기 in the Trash view, destructive", () => {
		const menu = items(buildBackgroundContextMenu({ clipboardCount: 0, inTrash: true }));
		const emptyTrash = menu.find((i) => i.action === "emptyTrash");
		expect(emptyTrash?.label).toBe("휴지통 비우기");
		expect(emptyTrash?.tone).toBe("danger");
	});

	it("keeps the ordinary folder menu without the Trash", () => {
		expect(items(buildBackgroundContextMenu({ clipboardCount: 0 })).map((i) => i.action)).not.toContain("emptyTrash");
	});

	it("counts the submenu parent as one row in the height estimate", () => {
		expect(estimateMenuHeight(buildBackgroundContextMenu({ clipboardCount: 0 }))).toBe(2 * 28 + 1 * 9 + 2 * 5);
	});
});

describe("menuPlacement", () => {
	const size = { width: 220, height: 300 };
	const viewport = { width: 1440, height: 900 };

	it("anchors at the cursor when the menu fits", () => {
		expect(menuPlacement({ x: 400, y: 200 }, size, viewport)).toEqual({ left: 400, top: 200 });
	});

	it("flips above the cursor when the bottom edge would clip", () => {
		expect(menuPlacement({ x: 400, y: 800 }, size, viewport)).toEqual({ left: 400, top: 500 });
	});

	it("pulls back from the right edge", () => {
		expect(menuPlacement({ x: 1400, y: 200 }, size, viewport)).toEqual({ left: 1212, top: 200 });
	});

	it("clamps the left edge to the window margin", () => {
		expect(menuPlacement({ x: 2, y: 10 }, size, viewport)).toEqual({ left: 8, top: 10 });
	});

	it("clamps a menu taller than the viewport to the top margin", () => {
		expect(menuPlacement({ x: 400, y: 10 }, { width: 220, height: 1000 }, viewport)).toEqual({ left: 400, top: 8 });
	});
});

describe("estimateMenuHeight", () => {
	it("measures items, separators, and the menu padding", () => {
		expect(estimateMenuHeight(buildContextMenu(file))).toBe(14 * 28 + 4 * 9 + 2 * 5);
	});
});

describe("Services submenu", () => {
	const KEKA = [
		{ id: "Keka/Compress using Keka", group: "Keka", name: "Compress using Keka" },
		{ id: "Keka/Send to Keka", group: "Keka", name: "Send to Keka" },
	] as const;
	const BLOOM = { id: "Reveal in Bloom", group: null, name: "Reveal in Bloom" } as const;

	function servicesEntry(entries: readonly FinderMenuEntry[]): FinderMenuSubmenu | undefined {
		return entries.find((entry): entry is FinderMenuSubmenu => entry.kind === "submenu" && entry.label === "서비스");
	}

	it("sits in its own group just above Move to Trash, and only for a row with services", () => {
		const withServices = buildContextMenu({ ...file, services: [BLOOM] });
		expect(withServices.slice(-4).map((entry) => entry.kind)).toEqual(["separator", "submenu", "separator", "item"]);
		expect(withServices.at(-1)).toMatchObject({ action: "trash" });
		expect(servicesEntry(buildContextMenu({ ...file, services: [] }))).toBeUndefined();
		expect(servicesEntry(buildContextMenu(file))).toBeUndefined();
	});

	it("adds one row and one separator to the height estimate", () => {
		expect(estimateMenuHeight(buildContextMenu({ ...file, services: [BLOOM] }))).toBe(estimateMenuHeight(buildContextMenu(file)) + 28 + 9);
	});

	it("lists ungrouped services directly and each application's services under one parent", () => {
		const submenu = servicesEntry(buildContextMenu({ ...file, services: [BLOOM, ...KEKA] }));
		expect(submenu?.items.map((item) => item.label)).toEqual(["Reveal in Bloom", "Keka"]);
		const keka = submenu?.items.find((item) => item.kind === "submenu");
		expect(keka?.kind === "submenu" && keka.items.map((item) => item.label)).toEqual(["Compress using Keka", "Send to Keka"]);
	});

	it("carries the service id on the leaf that runs it", () => {
		const submenu = servicesEntry(buildContextMenu({ ...file, services: [...KEKA] }));
		const group = submenu?.items[0];
		const leaf = group?.kind === "submenu" ? group.items[1] : undefined;
		expect(leaf).toMatchObject({ kind: "submenu-item", action: "service", serviceId: "Keka/Send to Keka", label: "Send to Keka" });
	});

	it("is not offered in the Trash, where a row goes back or away", () => {
		expect(servicesEntry(buildContextMenu({ ...file, inTrash: true, services: [BLOOM] }))).toBeUndefined();
	});

	it("gives the empty-space menu the services of the folder in view", () => {
		const withServices = buildBackgroundContextMenu({ clipboardCount: 0, services: [BLOOM] });
		expect(servicesEntry(withServices)?.items.map((item) => item.label)).toEqual(["Reveal in Bloom"]);
		expect(servicesEntry(buildBackgroundContextMenu({ clipboardCount: 0 }))).toBeUndefined();
		expect(servicesEntry(buildBackgroundContextMenu({ clipboardCount: 0, inTrash: true, services: [BLOOM] }))).toBeUndefined();
	});
});

describe("buildContextMenu customization & Magic Actions", () => {
	const TAG_CATALOG = {
		supported: true,
		colorNames: ["", "회색", "초록색", "보라색", "파란색", "노란색", "빨간색", "주황색"],
		colorsDenied: false,
		tags: [{ name: "Work", color: 6 as const, sidebar: true }],
	};

	it("hides configured built-in items and sections while ALWAYS keeping Tags visible, and keeps visual shortcuts unchanged", () => {
		const entries = buildContextMenu({
			...file,
			tags: { catalog: TAG_CATALOG, shared: new Set() },
			contextMenu: {
				hiddenItems: ["builtin:tags" as never, "builtin:compress7z", "builtin:copyPath", "builtin:trash"],
				hiddenSections: ["tags" as never, "index"],
				sectionOrder: ["open", "magic", "index", "clipboard", "actions", "services", "tags", "trash"],
				magicActions: [],
			},
		});
		const itemActions = items(entries).map((i) => i.action);
		expect(itemActions).not.toContain("compress7z");
		expect(itemActions).not.toContain("copyPath");
		expect(itemActions).not.toContain("toggleIndex");
		expect(itemActions).not.toContain("trash");
		// Copy keeps its ⌘C shortcut
		expect(items(entries).find((i) => i.action === "copy")?.keycap).toBe("⌘C");
		// Tags swatch row and Tags… submenu MUST remain present despite hiddenItems/hiddenSections attempts
		expect(entries.some((e) => e.kind === "tags")).toBe(true);
		expect(entries.some((e) => e.kind === "submenu" && e.label === "태그…")).toBe(true);
	});

	it("renders matching Magic Actions in the `magic` section in configured order and suppresses them in Trash", () => {
		const magicActions = [
			{
				id: "pdf-summary",
				label: "PDF 3줄 요약",
				enabled: true,
				selection: "single" as const,
				targetKind: "file" as const,
				extensions: ["pdf"],
				execution: { kind: "agent" as const, mode: "read" as const, prompt: "Summarize" },
			},
			{
				id: "batch-hash",
				label: "일괄 해시 계산",
				enabled: true,
				selection: "multiple" as const,
				targetKind: "file" as const,
				extensions: ["pdf", "txt"],
				execution: { kind: "script" as const, command: "shasum -a 256 \"$@\"" },
			},
		];

		// Single PDF: shows `pdf-summary`, hides `batch-hash`
		const singleMenu = items(
			buildContextMenu({
				...file,
				targets: [{ name: "a.pdf", kind: "file" }],
				contextMenu: {
					hiddenItems: [],
					hiddenSections: [],
					sectionOrder: ["magic", "open", "index", "clipboard", "actions", "services", "tags", "trash"],
					magicActions,
				},
			}),
		);
		expect(singleMenu[0]).toMatchObject({
			action: "magicAction",
			magicActionId: "pdf-summary",
			label: "PDF 3줄 요약",
		});
		expect(singleMenu.some((i) => i.magicActionId === "batch-hash")).toBe(false);

		// Multiple PDF+TXT: hides `pdf-summary` (single-only), shows `batch-hash`
		const multiMenu = items(
			buildContextMenu({
				...file,
				selectionCount: 2,
				targets: [
					{ name: "a.pdf", kind: "file" },
					{ name: "b.txt", kind: "file" },
				],
				contextMenu: {
					hiddenItems: [],
					hiddenSections: [],
					sectionOrder: ["magic", "open", "index", "clipboard", "actions", "services", "tags", "trash"],
					magicActions,
				},
			}),
		);
		expect(multiMenu[0]).toMatchObject({
			action: "magicAction",
			magicActionId: "batch-hash",
			label: "일괄 해시 계산",
		});
		expect(multiMenu.some((i) => i.magicActionId === "pdf-summary")).toBe(false);

		// In Trash: Magic Actions never show
		const trashMenu = items(
			buildContextMenu({
				...file,
				inTrash: true,
				targets: [{ name: "a.pdf", kind: "file" }],
				contextMenu: {
					hiddenItems: [],
					hiddenSections: [],
					sectionOrder: ["magic", "open", "index", "clipboard", "actions", "services", "tags", "trash"],
					magicActions,
				},
			}),
		);
		expect(trashMenu.some((i) => i.action === "magicAction")).toBe(false);
	});

	it("updates file and background right-click keycaps dynamically from ShortcutSettings presets and overrides", () => {
		const winPresetMenu = items(
			buildContextMenu({
				...file,
				platform: "win32",
				shortcuts: {
					overrides: {
						quickLook: "Alt+P",
						rename: "F2",
						trash: "Delete",
					},
				},
			}),
		);
		expect(winPresetMenu.find((i) => i.action === "quickLook")?.keycap).toBe("Alt+P");
		expect(winPresetMenu.find((i) => i.action === "rename")?.keycap).toBe("F2");
		expect(winPresetMenu.find((i) => i.action === "copy")?.keycap).toBe("Ctrl+C");
		expect(winPresetMenu.find((i) => i.action === "trash")?.keycap).toBe("Del");

		const macFolderMenu = items(
			buildContextMenu({
				...file,
				target: { name: "Docs", kind: "folder" },
				platform: "darwin",
				shortcuts: {
					overrides: {
						openItem: "Mod+O",
						trash: "Mod+Backspace",
					},
				},
			}),
		);
		expect(macFolderMenu.find((i) => i.action === "open")?.keycap).toBe("⌘O");
		expect(macFolderMenu.find((i) => i.action === "trash")?.keycap).toBe("⌘⌫");

		const bgMenu = buildBackgroundContextMenu({
			clipboardCount: 1,
			platform: "win32",
			shortcuts: { overrides: { paste: "Mod+Shift+V" } },
		}).filter((e): e is FinderMenuItem => e.kind === "item");
		expect(bgMenu.find((i) => i.action === "paste")?.keycap).toBe("Ctrl+Shift+V");
	});
});

describe("buildContextMenu sidebar pin", () => {
	const folder = { ...file, target: { name: "Finance", kind: "folder" as const } };
	const actions = (input: ContextMenuInput) => items(buildContextMenu(input)).map((i) => i.action);

	it("offers 사이드바에 고정 on a folder the sidebar does not hold, after 새 폴더", () => {
		const menu = items(buildContextMenu({ ...folder, sidebarPin: "pin" }));
		expect(menu.find((i) => i.action === "pinToSidebar")?.label).toBe("사이드바에 고정");
		const order = menu.map((i) => i.action);
		expect(order.indexOf("pinToSidebar")).toBe(order.indexOf("newFolder") + 1);
		expect(order).not.toContain("unpinFromSidebar");
	});

	it("offers 사이드바에서 제거 instead for a folder the user pinned", () => {
		const menu = items(buildContextMenu({ ...folder, sidebarPin: "unpin" }));
		expect(menu.find((i) => i.action === "unpinFromSidebar")?.label).toBe("사이드바에서 제거");
		expect(menu.map((i) => i.action)).not.toContain("pinToSidebar");
	});

	it("offers neither when the sidebar already shows the folder as an OS place", () => {
		expect(actions(folder)).not.toContain("pinToSidebar");
		expect(actions(folder)).not.toContain("unpinFromSidebar");
	});

	it("never offers a pin for a file, even if the caller asks", () => {
		expect(actions({ ...file, sidebarPin: "pin" })).not.toContain("pinToSidebar");
		expect(actions({ ...file, sidebarPin: "unpin" })).not.toContain("unpinFromSidebar");
	});

	it("never offers a pin for a selection of several rows", () => {
		expect(actions({ ...folder, selectionCount: 3, sidebarPin: "pin" })).not.toContain("pinToSidebar");
	});

	it("offers no pin inside the Trash or when the whole actions section is hidden", () => {
		expect(actions({ ...folder, inTrash: true, sidebarPin: "pin" })).not.toContain("pinToSidebar");
		const hidden = { hiddenItems: [], hiddenSections: ["actions" as const], sectionOrder: [], magicActions: [] };
		expect(actions({ ...folder, sidebarPin: "pin", contextMenu: hidden })).not.toContain("pinToSidebar");
	});

	it("keeps 사이드바에 고정 when the user hides 새 폴더", () => {
		const hidden = { hiddenItems: ["builtin:newFolder" as const], hiddenSections: [], sectionOrder: [], magicActions: [] };
		expect(actions({ ...folder, sidebarPin: "pin", contextMenu: hidden })).toContain("pinToSidebar");
	});

	it("hides 사이드바에 고정 with its own id, leaving 새 폴더 and the rest of the section", () => {
		const hidden = { hiddenItems: ["builtin:pinToSidebar" as const], hiddenSections: [], sectionOrder: [], magicActions: [] };
		const menu = actions({ ...folder, sidebarPin: "pin", contextMenu: hidden });
		expect(menu).not.toContain("pinToSidebar");
		expect(menu).toContain("newFolder");
		expect(menu).toContain("compress");
	});

	it("hides 사이드바에서 제거 with the same id as 사이드바에 고정", () => {
		const hidden = { hiddenItems: ["builtin:pinToSidebar" as const], hiddenSections: [], sectionOrder: [], magicActions: [] };
		expect(actions({ ...folder, sidebarPin: "unpin", contextMenu: hidden })).not.toContain("unpinFromSidebar");
		const shown = { hiddenItems: ["builtin:newFolder" as const], hiddenSections: [], sectionOrder: [], magicActions: [] };
		expect(actions({ ...folder, sidebarPin: "unpin", contextMenu: shown })).toContain("unpinFromSidebar");
	});

	it("still offers the pin once the user shows it again", () => {
		const settings = normalizeContextMenuSettings({ hiddenItems: ["사이드바에 고정"] });
		expect(settings.hiddenItems).toEqual(["builtin:pinToSidebar"]);
		expect(actions({ ...folder, sidebarPin: "pin", contextMenu: settings })).not.toContain("pinToSidebar");
		const shown = normalizeContextMenuSettings({ ...settings, hiddenItems: [] });
		expect(actions({ ...folder, sidebarPin: "pin", contextMenu: shown })).toContain("pinToSidebar");
	});

	it("keeps 사이드바에서 제거 on a pinned sidebar row's own menu, which has no other item", () => {
		expect(buildSidebarPinMenu().map((entry) => (entry.kind === "item" ? entry.action : entry.kind))).toEqual(["unpinFromSidebar"]);
	});

	it("labels the pinned row's own menu with its one action", () => {
		const menu = buildSidebarPinMenu();
		expect(menu).toHaveLength(1);
		expect(menu[0]).toMatchObject({ kind: "item", action: "unpinFromSidebar", label: "사이드바에서 제거", tone: "default" });
	});
});
