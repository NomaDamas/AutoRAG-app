# Dazzi Design System (v7 Bloom)

Implementation contract and design specification for **Dazzi** (powered by AutoRAG) — the AI Finder
desktop app (Electron + React + TypeScript, hand-written CSS, macOS Native
Finder fidelity) whose backend is the AutoRAG agent.

---

## Reference Contract & Foundations

The design strictly reproduces the **v7 Bloom macOS Native Finder** philosophy. Nothing is reinterpreted or approximated.

| Resource | Path / Pointer |
|---|---|
| **Design Reference** | `docs/design-reference/ai-finder/design_handoff_ai_finder_v7_bloom/AI Finder v7.html` |
| **Tokens & Theming** | `src/renderer/styles/tokens.css` (Surfaces, Typography, Radii, Shadows, Accents) |
| **Component Styles** | `src/renderer/styles/shell.css`, `src/renderer/styles/finder.css`, `src/renderer/styles/sidebar.css` |


### Global appearance
The persisted `AppSettings.appearance` value is the only appearance control and
accepts `light` or `dark`. The main process applies it through Electron's
`nativeTheme.themeSource` before creating the Finder and pre-warmed Quick Look
windows, and each preload mirrors it into `data-appearance` before the first
paint. Both renderers therefore use the same appearance; Quick Look has no
separate theme setting. Switching Appearance in Settings updates Finder,
Settings, AI surfaces, and an already-open Quick Look window without reloading
its file. The default is light and the choice survives restart.
---

## 1. Atmosphere & Design Principles

### 1.1 "macOS Finder That Thinks"
The application is not an isolated AI chatbot; it is a **living macOS Finder browser enhanced with continuous grounded AI assistance**.
- **Material & Surfaces:** Soft translucent sidebar with backdrop blur (`blur(18px)`), crisp white canvas, clean 1px hairline dividers (`--border: #E3E3EA` / `#D9DADD`).
- **Restraint & Typography:** Bold type is strictly reserved for primary titles and top-level section headers (`font-weight: 600`). All setting item labels, descriptions, and list rows maintain comfortable regular weights (`font-weight: 400` / `500`).
- **One bundled typeface:** The UI is set in Pretendard Variable (SIL OFL 1.1), shipped in `src/renderer/styles/fonts/` and declared in `fonts.css`, so Latin and Korean glyph widths — and with them line breaks and the fit of fixed-size controls — are identical on every OS. `--font-sans` starts with it; the OS UI fonts after it only cover glyphs it lacks. `body` sets `font-variant-ligatures: none` because Pretendard rewrites `1x2` as `1×2`, and file names must be drawn as stored.
- **Permanent Multi-Pane Architecture:** 
  - Left navigation (Sidebar) lists the live OS places in groups (`Favorites`, `Cloud`, `Locations`), plus `Connections` when a connected app has a folder to show, with **AI Chat** above Recents; see §1.5.
  - Center area hosts the tab strip. A tab shows a folder, Settings, or the AI Chat chat — AI Chat is a tab, not a bottom dock.
  - Right panel (Info / Evidence) is a **right sidebar** that mirrors the left one: a full-height column from the window top, so the toolbar spans only the center column and its view, Sort, Group, and Share controls end at the inspector's edge. Its head (as tall as the toolbar, a drag region) carries the hide button flush left; while it is hidden the toolbar's last button shows it again, the way the show-sidebar button sits at the toolbar's start. The choice and the width persist (`autorag.shell.inspector`, `autorag.shell.inspectorWidth`), and the column keeps its width while the window grid slides it shut. Layout: `components/InspectorColumn.tsx`; live check: `scripts/manual-qa/right-sidebar.e2e.ts`.
  - **Showing and hiding a sidebar.** Either sidebar slides: the window grid runs its column to or from zero over `--dur-sidebar` (250ms) / `--ease-sidebar` (ease-in-ease-out: AppKit's default animation timing, an approximation of Finder's sidebar, whose own curve was not measured) and the content column takes or gives the room, its panes following 1:1. Only a toggle slides (`windowColumnsSlide`, `src/renderer/src/state/window-layout.ts`): a sidebar dragged wider follows the pointer, and Settings opening or closing changes the columns at once. The left sidebar's content stays where it is and is cut off by its column's edge; the inspector, anchored to its column's left edge, travels with it. The toolbar's ends move over the same time (`Toolbar.tsx`: the lead that holds the traffic lights' room and the show-sidebar button, the trail that holds the show-inspector button, and the padding for the window's own buttons), so its controls go straight from one resting place to the other and never pass under the traffic lights. What a slide leaves behind stays drawn until it is over, `inert` and out of the accessibility tree (`useLingering`): the inspector's body while its column shuts, a show button while its sidebar comes back over it. Settings keeps the window's left column at the sidebar's width while it is open, so its own sidebar slides inside it instead: a slot in `SettingsView` runs its width to or from zero with the same token and curve, the sidebar keeps its width inside and is cut off the same way, and Settings' show buttons (left and right) stay drawn while their sidebar comes back. `prefers-reduced-motion: reduce` changes all of it at once. This slide was removed in `ca25ad45` (#375) without a stated reason and is back by a product decision. `test/ui-window-layout.test.ts`, `test/ui-sidebar-slide.test.tsx`, `test/ui-settings-takeover.test.tsx`.


### 1.2 Sort and grouping controls
The Finder toolbar exposes Sort and Group pop-up controls beside the view-mode
segmented control. Sort writes the shared `SortState` used by list column headers
and applies in icon, list, column, and search layouts. Grouping is visual only:
`state/grouping.ts` splits the same rows into section headers without creating
folders or changing entry identity; the virtualized list and icon views account
for header height in their window geometry, and column panes render the same
sections inline, each pane windowed on its own scroller (27px rows; issue #103,
`ColumnPane` in `components/ColumnBrowser.tsx`) — a 5,000-file pane keeps tens of
rows mounted, and a keyboard/reveal target outside the window is mounted for one
commit so `scrollIntoView` finds it; check: `scripts/manual-qa/run-qa-finder-column-large.mjs`. Native Finder criteria are populated by a background
`fs:finderMetadata` call, separate from the `fs:enrichEntries` call that fills
OS kinds and tile icons: creation time comes from the real filesystem birth
time, tags and comments use Finder extended attributes with Spotlight fallback,
dimensions read only the first 256 KiB of the image, Date Added / Date Last
Opened / rating use Spotlight, and Application uses Launch Services' default
opener. Those helper processes are far slower than the icon pool on a USB/HDD
volume, so icons never wait for them; each result patches only its own fields
on whatever rows are on screen when it lands. Both the metadata and thumbnail
queues serve the newest request first, so leaving a folder of thousands of
photos never stalls the next one. Unknown values remain unknown; they are never
replaced with modification time or an unrelated application.
Pure behavior is covered by `test/ui-sort.test.ts` and `test/ui-grouping.test.ts`.
### 1.3 Path bar
The path bar under the Finder list is one line at every window size and never shows a text ellipsis. When the trail does not fit, whole folders fold into one "…" button, the way Windows Explorer's address bar does, so every folder left on the bar reads in full: middle segments fold first, left to right (`Users`, the home folder, …), then the root (`Macintosh HD`, `C:`), then the parent of the current location. The bar then reads `root › … next › current` (no separator after "…"), or `… current` once the root is folded too. The current location or selected file never folds; only when even "…" and it do not fit does its label narrow with its last `--fade-label` (14px) faded out, and below 32px the trail stays pinned to its end and fades in from the leading edge. "…" opens a dropdown above the bar listing the folded folders in path order (the macOS volume prefix is listed but not clickable); a pick goes there, Escape or a click elsewhere closes it, and opening it never turns the bar into the path editor. Logic: `src/renderer/src/state/path-fit.ts` (`test/ui-path-fit.test.ts`), `components/PathBar.tsx` (`test/ui-path-bar-overflow.test.tsx`); visual check: `scripts/manual-qa/run-qa-finder-path-bar.mjs`.

**Editing the path.** A folder segment navigates. A click anywhere else on the bar (the gap between segments, the strip after the trail, the volume or selected-file segment) swaps the trail for a text field holding the full path, all selected. The bar keeps a 24px right padding, so that strip exists even when the trail fills the width. Enter goes to the typed location: an absolute POSIX, drive or UNC path, `~/…`, a `file://` URL, a quoted path, or a path relative to the folder in view. A folder opens in the tab; a file opens its folder with the file selected. A location that does not exist shows a toast and leaves the field open with the text selected. Escape, a click elsewhere, or any navigation closes the field. Enter and Escape stay inside the field, and the trail stays mounted (invisible) under it, so the fit never goes stale. Resolution: `resolvePathInput` in `src/renderer/src/state/paths.ts` (`test/ui-paths.test.ts`); field behaviour: `test/ui-path-bar-edit.test.tsx`.

While typing, direct child folders matching the last segment appear in a fixed-height list above the bar. The active candidate supplies an inline ghost suffix; ↑/↓ changes it, Tab accepts it without navigating, Enter opens the accepted path, and clicking a candidate opens it directly. Completion preserves `~/` and relative-path spelling and discards slower responses for superseded drafts. Resolution: `completePath` in `src/renderer/src/state/paths.ts` (`test/ui-path-completion.test.ts`); live Electron behaviour: `scripts/manual-qa/path-bar.e2e.ts`.

A typed path can differ from the disk in case (`/volumes/ssd1/autorag`) or Unicode form (a Korean name typed NFC, stored NFD); a case-insensitive volume (the APFS and NTFS default) still opens it. The tab and the path bar still show the on-disk spelling: `fs.stat` maps every segment back to its directory entry, matched by case and Unicode form and confirmed by inode, and never resolves a symlink. The renderer then navigates to the path it gets back. Logic: `onDiskPath` in `src/main/fs-entry.ts` (`test/fs-entry.test.ts`).
### 1.3 Finder list density
The list view follows the Bloom Finder density contract: file rows are 24px high, names and metadata use 12px text, default file names use the primary near-black ink, and alternate rows use `#F4F5F5`. A focused selection fills the complete row with the accent color immediately, with no background-color transition and no visible corner rounding; an unfocused selection remains muted gray. Virtualized row geometry and keyboard reveal scrolling use the same 24px stride. The top Finder chrome uses larger 32px controls with 18px glyphs so navigation, sorting, view mode, and folder actions remain easy to target.
Fresh windows start with the sidebar at its minimum 180px width and the inspector at its minimum 300px width; user-resized values remain persisted.

**Window size and narrow windows.** The window opens at 1200×780 (or the display's work area, if smaller) and shrinks like Finder down to 640×420 (`src/main/window-size.ts`, `test/window-size.test.ts`). The content (list, tabs, AI chat) keeps `CONTENT_MIN_WIDTH` (440px). When the window cannot fit a sidebar beside that, the sidebar folds instead of squeezing the content: the inspector folds first and the left sidebar keeps the room (`fitWindowPanels` in `state/window-layout.ts`). A folded sidebar's show button opens it over the content, and Escape, a press outside it, or a navigation from it closes it again; widening the window docks it again (`hooks/useWindowPanels.ts`, `test/ui-window-panels.test.tsx`). Folding never changes the remembered show/hide choice. Dragging a sidebar wider stops where the content keeps its minimum, so a drag never folds the sidebar it widens. Below `TOOLBAR_FULL_WIDTH` (560px plus the room for the traffic lights or the show-sidebar button), the toolbar goes compact: the Icons/List/Columns segmented control becomes one View pop-up, Sort and Group drop their chevrons, and the folder title truncates (`components/Toolbar.tsx`, `test/ui-toolbar-compact.test.tsx`). Settings follows its own content width, not the window's (`.settings-main` is a CSS container). Narrow pages lose the wide side margins, rows put their control under the label below 520px, and the page starts below the floating show-sidebar button. The first-run tour's evidence step opens a folded inspector. Live checks across 13 window sizes, plus the overlays, the drag clamp, AI chat and Settings pages: `scripts/manual-qa/run-qa-finder-window-sizes.mjs`; the first run at 640×420, 820×560 and 1200×780: `scripts/manual-qa/run-qa-onboarding-window-sizes.mjs`.

**Opening and closing a folder in the list (seungwonme/AutoRAG-app#19).** A folder opened or closed in place (its triangle, →/←) animates as in Finder's list view over `--dur-disclosure` (220ms) and `--ease-disclosure`: the triangle turns 90°, the folder's rows slide out from behind its row (cut off at its bottom edge, so they appear to come from underneath it), and every row below slides down by their height; closing is the same motion backwards. Column and icon views do not animate. The motion is read off the rows, not off the click: `detectDisclosureChange` (`state/disclosure-motion.ts`) fires when two consecutive row lists differ by exactly one folder's block of rows, so a folder whose listing is still loading turns its triangle at the click and slides its rows once when they arrive, and a refresh, sort, rename or navigation never animates. The list stays virtualized: the window runs on the list *without* the block, and only the block rows that can reach the screen are drawn (`drawnBlockRows`: at most one screenful, even for a 5,000-row folder), while the scroll height counts all of them. One number drives it, the openness 0..1, which `hooks/useDisclosureMotion.ts` writes as `--slide-q` on the rows container from a rAF loop (no React renders per frame); `styles/base.css` turns it into a `translateY` on every row below and a `clip-path` on the block rows, and `FileList` marks the rows with `data-slide="block" | "ghost" | "below"`. Input is never held back: the rows stay clickable (a closing block's rows are `pointer-events: none` and `aria-hidden`), a second toggle mid-motion turns the same folder around from its current openness, a different folder replaces the running motion, and any other change of the rows ends it. The rows after the block are striped as they will be once settled, so the last frame is the settled list (an odd-sized block swaps their stripes when the motion starts). `prefers-reduced-motion: reduce` starts no motion and turns the triangle at once. Option-click "expand all" is not implemented in this app, so it has no motion of its own. Pure logic: `test/ui-disclosure-motion.test.ts`; hook: `test/ui-disclosure-motion-hook.test.tsx`; the real `FileList`: `test/ui-file-list-disclosure.test.tsx`.

**Keeping the focused row in view in the list (seungwonme/AutoRAG-app#23).** As in Finder and in the icon and column views (`scrollIntoView({ block: "nearest" })`), ↑/↓ leave the list where it is while the focused row is fully visible, and a row past an edge scrolls by exactly what sticks out, so its bottom (or top) lands on the viewport's bottom (or top) edge: no fixed lead, one row per press when a key is held. The rule is `scrollTopToReveal` (`state/selection.ts`) and works from row geometry (`groupedRowTop`, the 24px row, the scroller's `scrollTop` and `clientHeight`), never from the row's element, so it holds for a row the virtual window has not mounted. `hooks/list-reveal.ts` applies it: it measures the rows container's own top (a version-family banner can sit above it inside the scroller) and uses the settled rows, so while a folder opens or closes (above) the scroll waits for the motion to end instead of chasing rows that are still moving or being clamped by a scroller that is not yet as tall as it will be. Nothing overlays the top of the list (the column header is a viewport of its own and group headers scroll with the rows), so no row hides behind one. One case is deliberately different: a *reveal* (Show in Enclosing Folder, a search hit or evidence source, `⌥↑`, a row just created) of a row that is entirely off screen keeps `SCROLL_LEAD` (80px) of context above it, because the person has not walked there row by row and the reveal flash would otherwise play on the very edge of the list; a revealed row that is already visible, or partly so, follows the rule above. The app has no Page Up/Down, Home/End or ⌘↑/⌘↓ row-selection keys (`⌘↑`/`⌥↑` is Enclosing Folder); any later one asks for a `step` through the same request. Pure rule: `test/ui-selection.test.ts`; DOM: `test/ui-list-reveal.test.tsx`.

**Icon view marquee.** A drag that starts on empty space in the icon view draws a rubber-band rectangle (`--accent` 1px border over `--accent-soft`) and selects every tile it touches, as Finder does: a plain drag replaces the selection, ⌘ toggles the touched tiles, ⇧ adds them, and holding past the top or bottom edge scrolls and keeps extending. A press that never moves clears the selection. Hits come from the virtualized layout math, not the mounted tiles, so a rectangle that scrolls past the window still selects what it covers. A drag that starts on a tile stays the row drag. Geometry: `src/renderer/src/state/marquee.ts` (`test/ui-marquee.test.ts`); pointer handling: `src/renderer/src/hooks/useMarquee.ts`.

**Batch file operations.** Trash, move, copy, and duplicate report a per-path outcome (`FsBatchResult`). Rows that went away (trashed, moved out) leave the listing, the column panes, expanded folders, search hits, and the selection right away instead of waiting for the watcher. A partial batch never looks done: the toast names both counts and the first failure's verbatim reason, and the failed rows stay on screen and stay selected. On macOS the iCloud Drive file provider (`~/Documents` and `~/Desktop` with Desktop & Documents sync) sometimes refuses the rest of a batch after the first one or two items with "you don't have permission to access it", and the refusal sticks to each file for 10–50 s. `fs:trash` clears it by renaming the item to a hidden sibling and straight back, then retries once (`trashOne` in `src/main/fs-service.ts`). The item keeps its name, so the Trash entry and Put Back look the same as Finder's.

**Undo and redo history (issue #89).** ⌘Z walks a bounded stack of the last 100 file operations instead of one record, and ⇧⌘Z redoes what ⌘Z took back; a new operation clears the redo side. The stack lives in the fs worker (`createFsService` in `src/main/fs-service.ts`): every recorded step is reversible and applying it returns its inverse, so undo and redo are the same walk over two stacks. Copy and duplicate undo by deleting the created row, move by moving it back with Finder-style collision naming, rename by taking the old name back (a retaken name fails instead of overwriting), New Folder / New File by deleting the created row (redo recreates it from the same template), trash by Put Back, and Put Back by trashing again. Compress and extract are produced by the action service, so the renderer reports each output through `recordCreated` and ⌘Z moves it to the Trash — recoverable, never a hard delete. A step that cannot apply reports its path with the verbatim reason, the toast names the operation (`historyToast`: "이름 변경 취소", "복사 다시 실행"), and the steps that did apply stay reversible. Emptying the Trash drops every step that would put a payload back. The history is per session and in memory only. QA: `scripts/manual-qa/run-qa-finder-undo-history.mjs`.

**Trash restore and empty (issue #86).** The Trash location behaves like Finder's: its rows carry the items' original names (Windows reads them from the `$I` records in `src/main/recycle-bin.ts`; macOS lists `~/.Trash` directly), and Put Back — the toolbar button, the row menu, or ⌘Z right after a trash — moves the payload back to the folder it came from. macOS keeps no per-item origin on disk, so `fs:trash` records one in an app-owned store (`src/main/trash-store.ts`, `trash.json` under userData); Windows needs none because the `$I` record is the origin. A payload nobody can place fails with its verbatim reason instead of a guess. A restore is itself undoable: ⌘Z re-trashes the row. 휴지통 비우기 permanently deletes every payload (on Windows its `$I` record goes with it; Finder's `.DS_Store` stays) only after a confirm dialog (`ConfirmDialog`), which Escape and the cancel button both dismiss, and the batch result names what went and each refusal. Automated checks: `test/fs-service.test.ts`, `test/trash-store.test.ts`; on-device lane: `scripts/manual-qa/run-qa-finder-trash-restore.mjs`.

### 1.3a AI Chat tabs
AI Chat is a tab view like Settings (`AI_SEARCH_PATH`, `src/renderer/src/state/tabs.ts`). Each AI Chat tab owns its chat; the panel stays mounted while its tab is in the background or browses a folder, and unmounts when the tab closes. Entry points:
- **Sidebar → Favorites → AI Chat**: the *focused* tab becomes AI Chat (a navigation, so Back returns to the folder).
- **`⌘K`**: the nearest open AI Chat tab, else a new one; the composer is focused. The toolbar has no AI Chat control.
- **Inspector "AI 요약"** and the sidebar search's **내용** chip: always a *new* AI Chat tab, with the file attached or the query sent.
- **Drops**: Finder rows, OS files, and links attach when dropped on the AI Chat panel, on an AI Chat strip tab (it switches to that tab; dwelling springs it open), or on the sidebar AI Chat item (the focused tab becomes AI Chat). A Finder row dropped on an AI Chat tab is attached, never moved.

**Row drag: inside vs. outside the app.** Electron cannot run one drag as both kinds — a native file drag (`webContents.startDrag`) never comes back to the window as an in-app drop, and an HTML5 drag never hands the OS real files — so the row drag is pointer-driven (`src/renderer/src/lib/row-drag.ts`) and the window edge is the switch (`src/renderer/src/state/row-drag.ts`). A press becomes a drag after 4px. **Inside the window** it is an in-app drag: a name ghost (with a count for a multi-row drag) follows the pointer, and the module dispatches `dragenter`/`dragover`/`drop`/`dragend` carrying the Finder payload to whatever is under it, so a folder tab (dwelling springs it open) and AI Chat keep their own handlers. In a listing, a folder row takes the rows; anywhere else in a pane — a file row or empty space — they land in the folder that pane shows (`backgroundDropDir`), the whole listing highlighted. Rows move; ⌥ (pressed before or during the drag) copies, and an ⌥-drop into the rows' own folder duplicates them Finder-style ("name copy"). The cursor shows the verb the target under the pointer applies (`html[data-row-drag]`): the `dropEffect` it wrote on `dragover` (`copy` over a gap between Favorites rows, where a drop pins the folder and moves nothing, and over AI Chat, which attaches; `move` or, with ⌥, `copy` over a folder row), and no-drop where nothing accepted. A `DataTransfer` built by script ignores `dropEffect` writes, so `lib/row-drag.ts` gives its own one a plain property to read the write back from; a target that accepted without writing a verb moves the rows, ⌥ copies. Escape cancels. **Once the pointer leaves the window** the in-app drag ends and the main process starts the OS file drag over `fs:startDrag` with every dragged path, so the rows reach Finder, Mail, or any other app as real files; the drag image is the first row's OS icon, and the OS shows its own copy/move badge. A drag that went out stays native.

A drop on a **Finder drop target** — a folder row, a folder tab, or the listing background — is a file transfer instead: OS files and folders dragged in from another app land in that folder, copied by default and moved with `⌥` (an in-app row drag keeps Finder's own default, moving, and `⌥` copies). Only absolute paths resolved through Electron's `webUtils.getPathForFile`, a `file:` URI-list line, or the Finder's own row payload are trusted; a web link resolves to no local path and does nothing. Name collisions take Finder-style numbering in main (`uniqueChild`), and the transfer is the same recorded copy/move `⌘Z` undoes. Logic: `state/attachments.ts` (`readDropPaths`, `isFileTransferDrag`) and `state/file-transfer.ts` (`dropTransferOp`, `planTransfer`); tests: `test/ui-attachments.test.ts`, `test/ui-file-transfer.test.ts`.

A Settings or AI Chat tab lists no rows: ⌘T opens a folder tab on the last folder it showed, and a filename search returns the tab to that folder. Pure behavior: `test/ui-tabs.test.ts`; on-device check: `scripts/manual-qa/run-qa-finder-ai-search-tab.mjs`.

**Settings takes over the window.** Settings is still a tab (`SETTINGS_PATH`), but while it is the focused tab it is not drawn inside the strip: `App` hides the Finder chrome (left sidebar, tab strip, toolbar, panes — kept mounted, so tabs, chats and scroll positions survive) and draws `SettingsView` across the left column and the content. The left column becomes Settings' own sidebar at the Finder sidebar's width: a head with a back button and the 설정 title at the top-left (level with the macOS traffic lights), then the search and the pages. The tab strip and the toolbar (view / sort / group) are gone; the page starts at the window's top edge, and an empty 36px strip over its top padding keeps the window draggable and holds the one button that brings the right sidebar back while it is hidden. The right sidebar is unchanged: on 사이드바, 우클릭 메뉴, and 단축키 it hosts that page's AI assistant. **Back** closes the Settings tab and returns to the tab focused before it (`closeSettingsInWorkspace`; the window's last tab shows its folder instead); the left sidebar's hidden state is one switch for both: Settings hides its own sidebar while the Finder's is hidden, its head then offers the show button beside the traffic lights, and Back leaves the Finder's sidebar as Settings left it. Pure behavior: `test/ui-workspace.test.ts`, `test/ui-window-layout.test.ts`, `test/ui-settings-takeover.test.tsx`; on-device check: `scripts/manual-qa/run-qa-settings-takeover.mjs`.

**Steering a running search (issue #176).** The composer stays live while a search runs. **Enter** steers that search: the text is a correction of the search in flight, not a new question. Main hands it to the running agent (`search:steer` → `AutoRAGAgent.steer`), which delivers it before the run's next model request (also between phases), cuts an in-flight retrieval or the baseline prefetch short, and always runs the verification phase, so the Deep answer follows the correction. **⌥Enter** queues the text as the next question, asked once the run ends; a queued question shows as a dashed "다음 질문" chip with an × to cancel it. **Esc** / Stop stops the whole search, and questions queued behind it go back into the composer unasked. A steer shows as a right-aligned user bubble where it was sent: above the Quick answer when sent before it, between Quick and Deep when sent after it. While no model request has taken it yet, the bubble wears a dashed accent outline whose ring breathes, with a pulsing dot and "반영 대기 중 · 다음 단계에 전달됩니다"; `steer-delivered` turns it into a solid bubble with a check and "검색에 반영됨". A steer the run never took (it ended first) is struck through. A steer the run refuses (past its last model request) becomes the next question instead. Steers carry text only; drafted attachments stay in the tray for the next question. History keeps each steer as a user turn tagged `before-quick` / `after-quick`. Pure behavior: `test/ui-steering.test.ts`, `test/search-service.test.ts`; on-device check: `scripts/manual-qa/run-qa-finder-ai-search-steer.mjs`.

The inspector follows the focused tab and shows one full-height view: a folder tab shows **Info** for its selection, and an AI Chat tab shows **Evidence** — the cited sources of that tab's answer, numbered, with excerpts. A citation chip selects its source. A source title acts by kind: a local file opens its folder in a new tab with the file selected, a datasource id (`/kakao/…`) is plain text, and an `http(s)` page opens in the OS default browser through `fs:openUrl` (`shell.openExternal`). Main re-checks the scheme with the shared `webUrl`, so `file:` and custom schemes are refused. On-device check: `scripts/manual-qa/run-qa-finder-evidence-panel.mjs`.


**Evidence Folder (Ask-as-Smart-Folder).** At the top of the Evidence view, beside the numbered citation tabs, sits the **근거 폴더 / Evidence Folder** button (`[data-action="evidence-folder"]`). Clicking it collects every unique local file cited across all turns of the current AI Chat conversation (`collectSessionEvidence`, `sessionEvidencePaths` in `src/renderer/src/state/evidence.ts`), creates a temporary folder populated with symlinks (falling back to hardlinks/copies on restricted platforms) via `fs.createEvidenceFolder` (`src/main/fs-service.ts`), and opens it in a new Finder tab (`openEvidenceFolderTab` in `src/renderer/src/state/tabs.ts`). Because the entries are symlinks inside a real temporary directory, zero extra disk space is consumed while Inspector Info, Quick Look (`Space`), inline rename (`⌘R`, renaming the link without touching the source file), and copy/paste or drag-out (`copy`/`move` dereference symlinks into standalone files at the destination, even after the Evidence Folder is removed) work identically to any folder. Closing an Evidence Folder tab (`×` or `⌘W`) opens a confirmation `ConfirmDialog`; confirming closes the tab and deletes the temporary directory (`fs.removeEvidenceFolder`), and navigating that tab outside the Evidence Folder cleans up the temporary directory and strips its paths from back/forward history (`retainEvidenceFolder`). Returning to the conversation in AI Chat (or restoring it from Chat History) and clicking **근거 폴더 / Evidence Folder** recreates the temporary folder on demand. Automated checks: `test/ui-evidence.test.ts`, `test/ui-tabs.test.ts`, `test/ui-workspace.test.ts`, `test/fs-service.test.ts`; on-device check: `scripts/manual-qa/run-qa-finder-evidence-folder.mjs`.
**Excerpt formats.** An excerpt is a chunk cut out of a parsed document, so its markup is rarely whole: a spreadsheet or HWP table arrives as HTML rows with no `<table>` around them, often starting inside a cell (`…</td><td>`) and ending inside a tag (`<td`), and a markdown table may have lost its header row. `splitExcerpt` (`src/renderer/src/state/excerpt-format.ts`) cuts each excerpt into parts by line: lines carrying a block-level tag (and lines between them while an element is still open) are **HTML**; consecutive `|` lines, with or without the header and delimiter rows, are a **pipe table**; everything else is **markdown** for `parseAnswerBlocks`. Tags inside a code fence or an inline code span stay code. `repairHtmlFragment` drops a partial tag at either end, opens the table/row/cell that leading orphan closing tags belong to, wraps bare rows and cells in a table (the HTML parser discards `<tr>`/`<td>` outside one), and closes what is left open. `components/EvidenceBlocks.tsx` then runs HTML through `sanitizeMarkdownHtml`, the same allowlist the Quick Look markdown preview uses (no scripts, handlers, remote images, or non-web links; relative images resolve against the cited file's folder, or are dropped for datasource and web sources). Both table forms render compact in a bordered frame that scrolls sideways inside the narrow column. An `http(s)` link in chunk HTML opens in the OS browser; any other link is inert. Pure behavior: `test/ui-excerpt-format.test.ts`, `test/ui-evidence-excerpt.test.tsx`; on-device check: evidence 5 of `scripts/manual-qa/run-qa-finder-evidence-panel.mjs`.

**Tables in answers.** A GFM pipe table in an answer (the model's own `| a | b |` rows) renders as a table, not as literal pipes. `parseAnswerBlocks` (`src/renderer/src/state/answer-markdown.ts`) reuses the evidence table parser (`pipeTableLength` / `pipeTable` in `excerpt-format.ts`) and emits a `table` block with header, column alignment, and `<br>` in-cell breaks; a table inside a code fence stays code, and a lone `|` line stays a paragraph. `components/PipeTable.tsx` is the one table frame shared with the Evidence panel; answer cells render their inline markdown through the same segment renderer as prose, so `[n]` citation chips in a cell stay clickable (an unresolved one is dropped). Pure behavior: `test/ui-answer-markdown.test.ts`, `test/ui-answer-table.test.tsx`; on-device checks: `scripts/manual-qa/run-qa-finder-ai-search-table.mjs` (seeded; runs in the VM) and `scripts/manual-qa/run-qa-live-ai-search-table.mjs` (a real model through the Dazzi service; needs an account key, so it runs on this machine, not in the VM).

**Links in answers and evidence.** `parseInline` reads an `http(s)` URL as a `link` segment in three spellings: a markdown link `[label](https://…)` (optional `"title"`, a `<url>` destination, one level of balanced parentheses), an `<https://…>` autolink, and a bare URL in a sentence. A bare URL is the longest run of ASCII URL characters, so a Korean particle (`…/docs에서`) ends it, and a trailing `. , ; : ! ? ' *` or a `)` with no `(` to close stays text. Only `http(s)` becomes a link: `[x](javascript:…)`, `file:`, `mailto:`, relative paths, and scheme-less hosts (`www.…`) keep their old reading as text, and `[1](3쪽)` is still a citation chip followed by text. A label holds bold and code but never another link (a URL used as its own label is one link); `**[label](url)**` and `**https://…**` put the weight on the link. `components/AnswerLink.tsx` renders the segment for answer prose (`AiSearchPanel`) and Evidence excerpts (`EvidenceBlocks`) as a real `<a href>` (focusable, Enter works) whose click, Cmd/Ctrl-click, and middle click are all cancelled, so the Finder window never navigates or opens another window; the URL goes to `ImageActions.onOpenUrl` → `fs:openUrl` (`shell.openExternal`; main re-checks `webUrl`). Pure behavior: `test/ui-answer-markdown.test.ts`, `test/ui-answer-links.test.tsx`; on-device checks: `scripts/manual-qa/run-qa-finder-ai-search-links.mjs` (seeded; runs in the VM) and `scripts/manual-qa/run-qa-live-ai-search-links.mjs` (a real model through the Dazzi service; needs an account key, so it runs on this machine, not in the VM).

**Code in answers and evidence.** A fenced block keeps the fence's language word (`parseAnswerBlocks` returns `{ kind: "code", text, language }`, the first word of the info string, lowercased) and `components/CodeBlock.tsx` draws it coloured, in answers and in evidence excerpts alike. `src/preview/ui/highlight.ts` is the one highlight.js setup of the app, shared with Quick Look's code views: `highlightGrammar` resolves a fence word (`python`, `py`, `tsx`, `shell`, `yml`, `html`, ...) through the extension table, a few fence aliases, then highlight.js's own aliases; a fence with no language or no grammar stays plain text. `highlightCode` escapes every character of the source and adds only highlight.js's `<span class>` tokens, so the HTML it returns is safe to set as `innerHTML`. The token colours are `src/preview/ui/syntax.css` (the `--ql-syntax-*` palette, light and dark), scoped to `.ql-lines` (Quick Look) and `.hl-code` (answers, evidence) and imported by both stylesheets, so one source reads the same in either place. Pure behavior: `test/ui-code-highlight.test.tsx`, `test/ui-answer-markdown.test.ts`; on-device checks: `scripts/manual-qa/run-qa-finder-ai-search-code.mjs` (seeded; runs in the VM) and `scripts/manual-qa/run-qa-live-ai-search-code.mjs` (a real model, through the Dazzi service or `QA_OPENROUTER_MODEL`; needs a key, so it runs on this machine, not in the VM).

**Images in answers and evidence.** `parseInline` (`src/renderer/src/state/answer-markdown.ts`) reads three spellings as image references: a markdown image `![alt](ref)` (plain or `<ref>` form), inline code holding an absolute image path or URL, and a bare absolute image path in a sentence (it ends at the extension, so a Korean particle or a final period stays text). A markdown image renders only as the picture; a path the model wrote in a sentence stays as text, and its picture appears under the line. `imageTarget` resolves each reference, and `components/AnswerImage.tsx` renders it:
- **Local, drawable** (`viewerForExtension` = `image`): the picture streams through `autorag-preview://`, the same protocol Quick Look uses (`img-src` already allows it). In answer prose it has no caption, since the Evidence panel already names each source, and the full path shows on hover. In evidence excerpts it is captioned with the file name. Clicking it opens Quick Look.
- **Local, not drawable** (HEIC, TIFF): a card with the name and path. Clicking it opens Quick Look, which converts the file.
- **Missing or unreadable**: when `<img>` errors, a card with the name, the path, and "이미지를 불러올 수 없습니다". No broken image.
- **Web image**: never fetched from model output. A card shows the URL and opens the page in the OS browser through the same `webUrl`-checked path as a web source.
- **Relative link**: in an evidence excerpt it resolves against the cited file's folder (`resolveRelative`); in an answer there is no document to resolve against, so the card shows the link as written.

An image evidence source shows the picture itself in the Evidence paper. Pure behavior: `test/ui-answer-markdown.test.ts`; on-device check: `scripts/manual-qa/run-qa-finder-ai-search-images.mjs`.

**The message box wraps and scrolls.** The AI Chat composer (`components/ComposerField.tsx`) is a `textarea` over a toolbar row inside one `rounded-14` frame: the field on top, the approval-mode pill bottom-left, Send/Stop bottom-right. A long draft wraps instead of running off one line (including a string with no spaces) and the field grows with it, up to eight rows (`COMPOSER_MAX_ROWS`); past that it scrolls inside itself, so the person can always read what they typed. **Enter** sends, **Shift+Enter** adds a line, and an IME's confirming Enter never sends. A sent question keeps its line breaks in the bubble (`whitespace-pre-wrap`). Clicking the frame's padding focuses the field.

**Approval mode and questions.** Inside the AI Chat message box's rounded frame, bottom-left, sits a pill with the mode (`components/ApprovalModeMenu.tsx`): **Ask**, **Auto** or **Full** (the default), each a shield icon; Full is drawn in the warning tokens, since it changes files without asking. The popover (`role="menu"`, `menuitemradio`) opens above the pill and names what each mode does and works with arrows, Home/End, Enter, Esc and a click outside; every tab shows the same mode (`interaction.onMode`). While the agent waits for the person, `components/InteractionDock.tsx` takes the composer's place (the same width as the message box, `rounded-12`, `bg-input`); the draft text and attachments come back with the box. A **question card** lists options as large click targets (radio or checkbox look, title and muted description, number keys 1-9, arrows move, free text under "Write your own answer", Enter sends, Shift+Enter breaks the line, a Hangul IME's composing Enter never sends); a single choice answers at once, several picks or free text need Send; 2-4 questions show a `1 / 3` counter, Back / Next and an answered count, and Skip dismisses. An **approval card** shows a shield, what the call does (category chips), the command in a monospace block, and Allow once / allow for this session / Deny / "Deny and tell the model…" (an inline note); initial focus is on Deny, Esc denies, and Enter on the card never approves. A Stop button stays on both cards. Pure behavior: `test/interaction-state.test.ts`, `test/interaction-dock.test.tsx`, `test/approval-mode-menu.test.tsx`; on-device checks: `scripts/manual-qa/run-qa-finder-ai-search-interaction.mjs` and `run-qa-live-ai-search-interaction.mjs`.

**When the conversation outgrows the model (issue #389).** pi summarises a chat's earlier turns when they no longer fit the model, and retries a request the provider refused as too long; the librarian's context guard then cuts the largest content out of the request. The panel shows each step where it happened, all in the run's own muted tone (`components/ContextNotice.tsx`): while the summary is written, the run's status line reads "대화가 길어 이전 내용을 요약하는 중…" with the fold glyph (`CompactIcon`) in accent, in place of "생각하는 중…", with the same shimmer. Once it is in, a **divider** crosses the column — hairlines (`bg-divider`) either side of a centred `rounded-full` pill (`bg-window`, `border-border`, the fold glyph and "이전 대화를 요약했어요") — with one `text-badge` line under it saying the model keeps only a summary of what came before. A result this run searched for that a request carried only part of gets one quiet row, "너무 큰 검색 결과는 일부만 사용했어요", whose colour stays in a 20px `bg-warn-bg` badge with the scissors glyph (`TrimIcon`), like the error card's icon badge. Notices sit before the Quick answer or between Quick and Deep, like steers, are kept with the answer in the chat history, and come back with it. A run that fails because the conversation still does not fit (the main process's `new-chat` verdict, from pi's own overflow test) shows the error card in the warning tokens with "모델이 한 번에 읽을 수 있는 양을 넘었어요", **새 대화** (accent) and **범위 좁혀 다시 묻기** (puts the question back in the composer), and no AI fix. Pure behavior: `test/context-watch.test.ts`, `test/search-service.test.ts`, `test/app-error-view.test.ts`, `test/run-error-notice.test.tsx`; on-device: `scripts/manual-qa/run-qa-finder-ai-search-context.mjs` (scripted, English and Korean, light and dark) and `run-qa-live-ai-search-context.mjs` (a real overflow on the live Dazzi API).

### 1.3b Split panes
The Finder area is a workspace of panes (`src/renderer/src/state/workspace.ts`). A pane is one tab strip, its active tab's view, and that tab's path bar; Settings and AI Chat tabs belong to panes like folder tabs. Every strip tab can be dragged, PyCharm-style:
- **Onto a pane's edge band** (outer 30% of its body, nearest edge wins): that pane splits and the tab becomes the new half — left/right side by side, top/bottom stacked. A split in the same direction as its parent becomes a sibling taking half the target's share instead of nesting.
- **Onto a pane's body middle**: the tab merges into that pane after its last tab.
- **Onto a tab strip**: the tab is inserted at the caret (tab midpoints decide the gap); in its own strip this reorders.

While dragging, an accent outline previews the result — the half that would become the new pane, the whole pane for a merge, or the strip with an insertion caret — and glides between zones. A drop that would change nothing (a pane's only tab onto its own body or edge) shows no preview. Panes opening, closing, or moving glide with `--dur-pane` / `--ease-pane`, and a new pane fades in (`paneIn`); window resizes and seam drags track 1:1, and reduced motion keeps only the fade. A 1px seam separates neighbors; dragging it resizes them (about 220px minimum each), and at a T-junction the seam that runs through wins.

**Opening a tab.** A tab that joins a strip already on screen (⌘T, the `+`, "open in a new tab", a tab dropped in from another pane) grows in from zero width over `--dur-tab` (250ms) / `--ease-tab` (ease-in-ease-out: AppKit's default animation timing, picked as an approximation of Finder's tab bar, whose own curve was not measured) while its neighbours give up the room: every tab shares the strip by `flex-grow`, so the `tabOpen` keyframes (`styles/base.css`) only run the new tab's `flex-grow`, inline padding and opacity up from 0 and the others follow in the same layout pass. Its view is shown at once; only the strip moves. The tabs a strip starts with (launch, a pane created by a split) are drawn in place, and `TabSegment` (`components/TabStrip.tsx`) fixes the class at mount so a re-render neither cuts the motion short nor replays it. `prefers-reduced-motion: reduce` places the tab at once and only fades it in. `test/ui-tab-strip-motion.test.tsx`.

**Closing a tab.** A tab that leaves a strip (⌘W, its `×`, a drag to another pane) shrinks away over the same `--dur-tab` / `--ease-tab` while its neighbours take the room back: `tabClose` is `tabOpen` run backwards. The workspace still drops the tab at once (its view is gone and the next tab is active in the same update); only the strip keeps drawing it, as a closing segment in the place it had (`mergeStrip`, `src/renderer/src/state/tab-strip-motion.ts`), until `animationend` or a timer read from `--dur-tab` takes it out. A closing segment is not a tab: it carries no `.tab` class or `data-tab-id` (the tab drop layer and the QA scripts count `.tabs .tab`), is `inert` and `aria-hidden`, and shows the title without buttons. A tab closed while it is still opening turns around where it is instead of jumping to full width first (`closeHeadStart`: the close starts as far in as the open had left to run, which is exact only while `--ease-tab` is symmetric). `prefers-reduced-motion: reduce` keeps no closing segment, so the tab is gone at once. A pane whose last tab closes takes its strip with it, so nothing shrinks there. `test/ui-tab-strip-motion.test.tsx`.

A pane whose last tab closes or leaves disappears and its share goes to its neighbor, so the panes always tile the area and a lone pane is full width again. The window's last tab never closes. The workspace remembers tab focus, newest first: closing the focused pane returns focus to the pane of the tab focused before it (not a geometric neighbor), closing an active tab shows that pane's previously focused tab, and new tabs — ⌘T, Evidence "Show in Finder", "Show in Enclosing Folder", AI 요약 — open in the focused pane, which is the pane of the last focused tab. Only the focused pane answers the keyboard, and with more than one pane its active tab carries an accent underline; the toolbar, sidebar, inspector, and context menu follow it. ⌘K focuses an AI Chat tab already on screen in any pane before opening one; ⌘, selects the open Settings tab wherever it is. Pure behavior: `test/ui-workspace.test.ts`; on-device check: `scripts/manual-qa/run-qa-finder-split-panes.mjs`.

### 1.3c Automations tab
The librarian's file automations (a folder to watch, a trigger, a command; stored in `<AUTORAG_HOME>/automations.json`) are listed in a tab view like Settings (`AUTOMATIONS_PATH`, `src/renderer/src/state/tabs.ts`), reached from **Sidebar → Favorites → Automations** (right under AI Chat; the focused tab becomes the list, so Back returns, and an open Automations tab is focused instead of opening a second). The visual spec is `docs/prototypes/automations`.
- **List.** One Finder-style row per rule: its plain-language name (`ruleTitle`: "새 PDF → Dazzi에게 맡기기"), the watched folder (the user's standard folders in the interface language, several folders as "Notes 외 1곳"), the last run, and a status dot (green after a clean run, orange after a failure, hollow before any run). The footer says whether the background service runs the rules and offers 켜기 / 끄기; it is hidden for a user with no rules file. A rules file the librarian refuses shows its reason instead of an empty list; an empty file invites adding the first rule.
- **Inspector.** Selecting a rule shows its trigger → action, last run, and a three-row summary (언제 / 하는 일 / 문제); 전체 정보 adds the machine fields. A folder's own inspector lists the rules that watch it (recursive watch: also a folder inside a watched one), and a file shows nothing new. **With nothing selected, inside a folder some rule watches, the panel is about that folder** (`state/inspector-target.ts`), so its rules are readable without selecting anything; a folder nothing watches, a search, and a multi-selection keep the Finder's empty or summary panel. That folder is not a row of the listing, so the panel shows no size or date it does not know, and offers no 휴지통.
- **Space** opens an in-renderer Quick Look card (언제 / 하는 일 / 대상 폴더) that follows ↑/↓; **Enter** or double click edits; **Delete** / **⌘⌫** asks to delete; **Esc** closes the topmost layer. Right click offers the same actions.
- **Edit and add are an AI Chat draft, never a sent question.** They open a NEW AI Chat tab whose composer already holds a request in the interface language ("이 자동화 규칙을 수정해줘 — downloads-pdf-summary (다운로드에 PDF 파일이 새로 생기면). 바뀔 내용: " / "새 자동화 규칙을 만들어줘. 언제, 어떤 파일에, 무엇을 할지: ") and stops where the person types; nothing is sent until they press Enter, and the librarian agent's `manage_automations` tool then writes the file. The delivery path is `deliverToAi({ draft })` → `AiDockHandle.prefill` (`state/ai-delivery.ts`); a query beats a draft, and a summary run owns the turn.
- **Delete** confirms once (the folder and its files stay), removes only that entry from the rules file (every other entry is kept as written, unknown fields included), and a toast offers 실행 취소 for 5 s, which puts the entry back at its old position.
- Rules changed behind the app's back (the agent, another window, the CLI) appear without a click: the main process polls cheap file signatures and pushes `automations:changed` only when the CLI-backed snapshot differs.
Pure behavior: `test/ui-automations*.test.ts(x)`, `test/ui-automation-*.test.tsx`, `test/ui-ai-delivery.test.ts`, `test/automation-service.test.ts`; on-device check: `scripts/manual-qa/run-qa-finder-automations.mjs`.

### 1.4 Info panel metadata
Selecting an entry reads its rich metadata on demand through `fs:details` (`FsFileDetails`): kind, size, where, absolute path, creation/modified/accessed/change times, symlink target, permission string, owner, group, and inode; image files additionally carry an EXIF block (`FsImageMetadata`) read by `src/main/image-metadata.ts` (exifr) — dimensions, make, model, lens, ISO, aperture, shutter, focal length, capture time, and more. The panel body scrolls, so a photo's full tag list never stretches the column.

The preview paper above the metadata shows the file's real content, not a type icon: `fs:previewIcon` renders a 640px Quick Look thumbnail in the main process (same bounded pool, single-flight map, and LRU cache as the 128px listing tier, keyed `(path, mtime, size)` and served through the `autorag-thumb://` protocol's optional `size` parameter; generation runs on its own two-permit lane so a slow listing batch never makes the panel wait). There is no fixed frame: the image takes the panel's full width and its own aspect ratio sets the height (capped at 70vh), so a portrait PDF fills the column instead of letterboxing. The paper is that frame from the very first paint — while the tier loads it is a blank sheet at the last known aspect, then the content fades in and the aspect-ratio transition settles the height, so nothing ever snaps. A process-local `(path, mtime) → preview + aspect` cache means re-selecting a file renders the final layout within a frame or two, with no repeat IPC. The compact bordered box (listing icon or letter tile) only appears for folders and files the OS provably has no preview for.

HWP and HWPX are the one exception to the OS thumbnailer: neither macOS nor Windows can draw them without Hancom's plug-in, so the renderer draws the paper itself with rhwp (`src/preview/ui/rhwp.ts`, the engine Quick Look pages HWP with) — the first page as an SVG data URL, read through `autorag-preview://`, with only the most recent 24 kept in the paper cache since each is a full page of SVG.

Scrollbars are deliberately unstyled (base.css §7): any `::-webkit-scrollbar` rule forces Chromium's classic scrollbars, which consume layout width and visibly shift the preview and metadata rows whenever the panel starts or stops scrolling. Leaving them untouched keeps the macOS-native overlay scrollbars that float above the content, so no surface ever changes width; on-device check: `scripts/manual-qa/run-qa-finder-overlay-scrollbars.mjs`.

A multi-selection replaces the single-file panel with the aggregate view (`src/renderer/src/state/inspector-multi.ts`): a fan of up to five of the selection's own preview papers, each sheet dog-eared (`.page-curl`) and drop-shadowed, deeper sheets rotated wider and stepped further out, focused file in front; then the "N개 항목" title, the per-kind breakdown with the total size ("PDF document 2개 · 1 KB", tails folded into 외 N종), and 생성한/수정한 날짜 date ranges that collapse to one date on a shared day. Per-file affordances — the index chip, the Versions family — stay single-selection only; the action bar holds just "압축" (see Compression below). On-device check: `scripts/manual-qa/run-qa-finder-inspector-preview.mjs`.

The list is expanded by default and the "간략히 / 전체 정보" button collapses it to the core summary (kind, size, where, path, created, modified); the button only appears when there is a non-core row to hide. Labels, ordering, and the collapse rule live in `src/renderer/src/state/inspector-info.ts`; automated check: `test/ui-inspector-info.test.ts`; on-device check: `scripts/manual-qa/run-qa-finder-info-metadata.mjs`.

### 1.5 Sidebar places
Every sidebar row comes from the OS, through `fs:locations` (`src/main/places.ts`); nothing is a fixed provider or drive list, and a group with no rows is not rendered.
- **Favorites** — the **AI Chat** app row (§1.3a), then Recents, then Finder's standard places: the home folder, Applications, Desktop, Documents, Downloads, Music, Movies, Pictures, Trash (`~/.Trash`). On Windows the same slots use Explorer's names and the real known-folder paths (OneDrive folder redirection honored), Program Files, and the user's `$Recycle.Bin\<SID>`, whose `$R` payloads are listed under their original names (`src/main/recycle-bin.ts`); the Trash row restores and empties its contents (§ "Batch file operations"). A missing folder stays in its slot, dimmed.
- **Cloud** — exactly the drives connected to the OS, one row per account: iCloud Drive plus every `~/Library/CloudStorage/<Provider>-<account>` File Provider domain on macOS (e.g. `Google Drive - me@example.com`, `OneDrive - Personal`); the `SyncRootManager` roots registered for the user's SID and a Google Drive virtual drive letter on Windows.
- **Connections** (own group, between Cloud and Locations; not rendered when empty) — one **Discord** row per enabled Discord datasource (`datasources.<name>` that is not `false` or `enabled: false`, whose `type`, else its name, is `discord`) whose attachments folder holds something of the user's. It is a connection of the app, not a drive the OS mounts, so it is not in Cloud. The librarian saves a connection's attachments under `<AUTORAG_HOME>/attachments/discord/<connection>/<server>/<channel>/<original name>` (`~/.autorag/...` by default on macOS, Linux and Windows; the folder name is the librarian's `sanitizeIdSegment` of the name), and the row opens that folder like any other, so browsing, Quick Look and open all work. One connection reads "Discord"; several read "Discord - <name>". A sync that downloaded nothing still writes `download-status.json`, `.discrawl/` and `.lock/`, so the check looks for a file at any depth below the top level, ignoring those and dot entries: a folder with only the sync's bookkeeping, or only empty server/channel folders, shows no row. A disabled or removed connection shows none, whatever is left on disk. The same three entries are hidden from listings, from the live patch of a watched connection folder (the sync rewrites the status file constantly) and from file-name search (index hits and the walk), and only at the top of a connection folder: a `download-status.json` in a channel folder is the user's. The row's status dot follows the Discord datasources (`state/source-status.ts`: attention beats syncing). `src/main/discord-attachments.ts` repeats the librarian's folder rules because the worker must not load the librarian; the test compares its `sanitizeIdSegment` with the librarian's. It reads `AUTORAG_HOME` and `AUTORAG_CONFIG` from the worker's environment.
- **Locations** — the boot disk (`/`, or the system drive) plus every browsable mounted volume: `/Volumes/*` mount points without `nobrowse`, or every other drive letter. Each carries an eject button flush right; ejecting moves tabs out of the volume first (so no watcher holds it), then runs `diskutil unmount` (macOS), `net use X: /delete` for network drives, or the shell Eject verb (Windows). A refusal surfaces verbatim in the toast.

The fs worker (`src/fs-worker/`, see `docs/architecture.md` "Filesystem worker") polls a cheap signature every 2s (volume names and device ids, cloud domains, and which Discord attachment folders are shown) and pushes `fs:locationsChanged`, so a volume, cloud account or Discord attachment folder that comes or goes updates the sidebar without a restart. The dupey scan walks only `scanned` places (Desktop, Documents, Downloads, cloud drives, the Discord attachment folders) — never the home folder or a whole disk. Rows are 28px with 12px labels and 14px glyphs. A plain click opens that row in the current tab. Command-click (Ctrl-click on Windows and Linux) opens a folder row in a new tab in the focused pane and leaves the current tab where it was; AI Chat and Automations are views, so the modifier does not change them. Automated checks: `test/places.test.ts`, `test/discord-attachments.test.ts`, `test/ui-places.test.ts`, `test/ui-source-status.test.ts`, `test/ui-sidebar-app-rows.test.tsx`; on-device checks: `scripts/manual-qa/run-qa-finder-sidebar-places.mjs` (attaches and ejects a real disk image) and `scripts/manual-qa/run-qa-finder-discord-attachments.mjs` (the Discord row against a throwaway AutoRAG home).

**Sidebar customization.** Settings → 사이드바 (`SidebarPage`, `src/shared/sidebar-contract.ts`) lets the user show or hide individual sidebar places, cloud drives, mounted volumes, and Finder tags, reorder Favorites or sections, pin custom folders to Favorites, or apply quick presets. The AI assistant in the window's right sidebar is offered only on 우클릭 메뉴: there the Inspector's column (same width, resize grip, and toolbar toggle) shows that section's assistant (`AppCustomizerPanel`) instead, so the page beside it stays interactive. The panel has no header of its own (the page already names the section; the toolbar toggle hides it); its only Dazzi mark is the centered one in the empty state, and new chat sits beside send once a conversation exists. `SettingsView` renders the panels into one node it publishes through `SettingsAssistantContext` and App moves that node into the column (`components/settings/SettingsAssistantDock.tsx`), so it keeps its conversation and running turn while the sidebar is hidden or Settings loses focus; hiding the sidebar brings back the page's AI hero, which reopens it. 사이드바 and 단축키 have no hero and leave the column to the Inspector. **AI Chat** (`app:aiSearch`) and **Automations** (`app:automations`) are locked at the top of Favorites (`LOCKED_SIDEBAR_ITEM_IDS`) and can never be hidden. Customization state lives in Dazzi's `settings-state.json` (`AppSettings.sidebar`) and updates the live Finder sidebar immediately over `settings:changed`. Automated checks: `test/sidebar-customization.test.ts`, `test/app-customizer-service.test.ts`, `test/ui-sidebar-settings.test.tsx`.

**Pinning folders from the sidebar.** Settings is not the only way in. Drop a folder between two Favorites rows and it pins there; an insertion line (`data-drop-line`, accent, 2px) marks the gap, which is how a pin reads differently from a drop ON a row (the AI Chat item keeps its accent ring and its attach drop, and wins a Finder drag over it). The folder comes from Finder rows (the in-app drag of `lib/row-drag.ts`) or from another app. A Finder row drag says what it holds before the drop, so a drag of only files gets no line and the no-drop cursor, and a mixed one pins its folders only. A drag from another app is opaque until the drop (before it the browser reveals that files are coming, not which of them are folders), so it always draws the line and shows the copy cursor; on the drop its files are skipped, and a drop that holds no folder changes nothing. The cursor over the gap is `copy` in both cases, because a pin leaves the folder where it is. A folder's right-click menu offers **사이드바에 고정** (after 새 폴더, in the actions section, single folder only, never in the Trash); on a folder the user already pinned it reads **사이드바에서 제거**, and right-clicking a pinned sidebar row offers the same, closing with Esc alone (`useSidebarRowMenu` stops the key before the window keymap's dismiss, which would also close Quick Look or a rename and clear the search). Both labels are one item to the context menu customization, `builtin:pinToSidebar`: Settings → 우클릭 메뉴 lists it in the actions section after 새 폴더, and the `app-customizer` agent resolves the pin and unpin names in all four languages to it, so hiding it takes both off the file menu (hiding the whole actions section does too). The pinned sidebar row's own menu is not the file menu and keeps its one item whatever is hidden. The customizable Favorites rows (OS places and pins, not the two app rows) drag to reorder, with the same line. Every path writes `customFavorites` / `favoritesOrder` through `src/shared/sidebar-favorites.ts`, the helper Settings → 사이드바 calls, so a pin made in either place is the same value. Pinning a folder the sidebar already draws changes nothing; a folder that exists but is hidden (an OS place or a pin hidden in Settings) is shown again at the gap instead of added twice. Logic: `state/sidebar-pins.ts`, `hooks/useSidebarPins.ts`, `hooks/useFavoritesDrop.ts`, `hooks/useSidebarRowMenu.ts`; checks: `test/sidebar-pins.test.ts`, `test/sidebar-favorites.test.ts`, `test/ui-sidebar-pins.test.tsx` (the row drag cursor over Favorites and the row menu's Esc), `test/ui-row-drag.test.ts`, `test/ui-context-menu.test.ts`, `test/context-menu-customization.test.ts`, `test/ui-context-menu-settings.test.tsx`, `test/app-customizer-service.test.ts`.

**Shortcut customization.** Settings → 단축키 (`ShortcutsPage`, `src/shared/shortcuts-contract.ts`) edits Dazzi's closed catalog of 28 default-bound shortcuts (`window`, `view`, `files`, `aiSearch`) via direct key-press recording (capture-phase listener decoding physical key codes across IME/Option layouts), pointer modifier+key UI selection, one-click conflict swapping, or presets. `Esc` (`dismiss`) and plain arrow navigation stay locked, and arbitrary unbound actions cannot be created. State lives in `settings-state.json` (`AppSettings.shortcuts`) and updates `state/keymap.ts`, `AiSearchPanel`, and live keycap/tooltip hints immediately. Automated checks: `test/shortcuts-customization.test.ts`, `test/shortcut-customizer-service.test.ts`, `test/ui-shortcuts-settings.test.tsx`.

**Showing and hiding the sidebars from the keyboard.** `toggleSidebar` (⌥⌘S) and `toggleInspector` (⇧⌘P) are in the catalog's `view` group, window-wide and usable while typing: the chords Apple documents for Finder's Sidebar and Preview pane, which the inspector stands in for. On macOS ⌃⌘S (what Finder's View menu shows) also toggles the left sidebar, as a fixed second key in `state/keymap.ts`: the chord grammar has one Mod, so ⌃⌘S cannot be a binding of its own (it decodes as `Mod+S`); it applies only while `toggleSidebar` keeps its default and nothing is bound to `Mod+S`, and the Document Editor tab keeps it for Save. A held chord toggles once. Bindings saved before these two actions existed keep a chord that is now one of their defaults, and the newcomer takes a chord those bindings gave up (`ADDED_AFTER_CUSTOMIZATION`, `normalizeShortcutBindings`). Every show and hide button of the two sidebars (the Finder's and Settings') names its key in its tooltip, `Hide sidebar (⌘⌥S)`, and follows a key rebound in Settings; the accessible name stays the label alone (`useShortcutTitle`). `test/shortcuts-sidebar-toggle.test.ts`, `test/ui-sidebar-slide.test.tsx`.

**Background activity queue & indexing progress.** Above the 설정 row sits one unified expandable queue (`SidebarActivityQueue`, `src/renderer/src/components/SidebarActivityQueue.tsx`, aggregated by `state/sidebar-activity-queue.ts`): it combines local folder indexing, queued datasource syncs (`src/main/refresh-queue.ts`), persistent index problems, multi-session AI error repairs (`hooks/useErrorFix.ts`), multi-session Magic Actions (`hooks/useMagicAction.ts`), background file operations (`hooks/useBackgroundTasks.ts` for Reduce Size and format conversion), and on-device model downloads without any producer overwriting another. Each card stays minimal to fit 159px cleanly: one short title (`로컬 폴더`, `slack`, `demo.mp4`), optional `%` and `+N` pill badge (`+1`, `+2`, …), and the 4px `ProgressBar`, while phase/origin/mode details live in the tooltip and in Settings. When two or more tasks are running or queued, the footer renders only the primary active card with a subtle stacked-card top lip and `+N` badge, expanding upward in a compact popover on hover or `:focus-visible` to list the remaining items. Tones follow StatusDot's palette: accent while running, muted track while queued, `--ok-dot` for done, `--error-orange-dot` for failure. Indexing done lingers 4 s, failure 15 s, then unmounts. Clicking an indexing entry opens 설정 > 인덱싱 (`requestSettingsCategory`), where the same snapshot renders as the 진행 상황 card with one row per item. The indexing snapshot is derived in the main process (`src/main/index-activity.ts`) from `refresh-progress.json`, `app-refresh/activity.json` and, through `src/main/index-progress-tracker.ts`, MinSync's `progress.jsonl`, and pushed on change over `indexActivity:changed`; the renderer never polls. Automated checks: `test/index-activity.test.ts`, `test/index-activity-view.test.ts`, `test/index-progress.test.ts`, `test/index-progress-tracker.test.ts`, `test/ui-index-progress.test.tsx`, `test/refresh-queue.test.ts`, `test/background-file-tasks.test.ts`, `test/error-fix-queue.test.ts`, `test/ui-sidebar-activity-queue.test.tsx`.

**A problem the last run left behind (issue #283).** The block above is the run's own snapshot and disappears with it, so what a failed or partial run leaves is kept separately and survives a relaunch: the main process owns the record (`src/main/index-problem-service.ts`, `window.autorag.indexProblem`), one window-wide subscription reads it (`hooks/useIndexProblem.ts`), and a pure mapping turns it into copy (`state/index-problem.ts`, `describeIndexProblem`). While a run is in flight the sidebar block stays exactly as described above; otherwise the problem takes its place — the same error tone, `sideTitle` over `sideDetail` — and stays until the index works again or the user dismisses it. The same record also draws one line above the file list (`components/IndexProblemBanner.tsx`, `role="alert"`, one accent button plus a `common.close` dismiss that hides it until a later run leaves a new problem) and the Settings > 인덱싱 진행 상황 card (인덱싱 멈춤 in the error tone, or 인덱싱 완료 with a skipped-files warning row) with the primary action, the quieter second one, and 닫기. A failure always outranks the skipped count; 임베딩 방식 바꾸기 leads only when the embedder itself refused and otherwise stays as the alternative, taking the user to the embedding choice on Settings > AI (`requestSettingsCategory("ai")`), while 다시 시도 / 이어서 받기 / 다시 확인 calls the bridge's retry; with `retrying` set, every surface shows 다시 시도하는 중이에요 and no buttons. The wording is the one agreed in `docs/prototypes/onboarding-failure` and lives under `indexProblem.*` in all four locale files. Checks: `test/index-problem-view.test.ts`, `test/ui-index-problem-banner.test.tsx`.

Instant Search's filename search answers from the platform name index first, through `src/main/file-name-search.ts`: on macOS/Linux, the user's XDG `fsearch-cli` database (shared with the FSearch app) when populated, else AutoRAG's own `<workspacePath>/.autorag/fsearch/fsearch.db` and its short `/tmp` watch socket; on Windows, the bundled voidtools Everything. The scope bar's folder pill narrows the index request to the folder in view before its result cap. When no index is installed or no database answers, the search falls back to the bounded disk walk over the `scanned` places. On macOS/Linux `fsearch-cli` runs straight in the fs worker without loading `@autorag/librarian`; on Windows Everything runs on its own librarian thread, separate from content/datasource retrieval. The app warms the index at launch — a `fsearch-cli watch` daemon on macOS/Linux, the Everything instance on Windows — and deliberately leaves it running across quits, because restarting a watch over a whole-machine database re-scans every monitored folder. Automated checks: `test/file-name-search.test.ts`, `test/fs-service.test.ts`, `test/fs-worker-service.test.ts`; on-device check: `scripts/manual-qa/run-qa-finder-fsearch-search.mjs`.

**Whole search (⌘F).** The sidebar field has one compact mode with no chips or helper copy below it: Enter commits the query to every surface at once and the file names land first in milliseconds, because content and datasource retrieval run on a dedicated second librarian thread (`searchLibrarian` in `src/fs-worker/service.ts`) that never contends with the file-name index. A tab strip above the list (`components/WholeSearch.tsx`, state in `state/whole-search.ts`, fan-out in `hooks/useWholeSearch.ts`) groups the answers in a fixed order — 파일 이름, 문서 내용 (`src/main/content-search.ts`), then one tab per configured datasource the librarian can run, in config order (`src/main/source-search.ts`, one `searchSelected` per datasource so a slow one never holds the rest back). Both local document content and datasources share a two-stage relevance gate (`src/main/search-relevance-gate.ts`, decision backends in `src/main/decision-model.ts`): hits containing an exact query word or passing a `<= 20%` Myers bit-parallel edit-distance check (`approx-string-match`) show automatically without a model call, while purely vector-retrieved candidates coalesce onto a single shared query `state`, fan their `noul` questions out in parallel batches to Jev (falling back to the configured `sllm` decision model when Jev is unreachable, and failing open offline), and keep only `P(relevant) >= 0.5` so unrelated chat/vector noise drops to `0` instead of filling `topK`. Clicking **폴더에서 보기** on a document-content hit opens its enclosing folder in a **new tab** (`openTabRevealing`) so the search tab stays intact. Datasources are asked only on commit, never per keystroke, because a query may start a messenger CLI. A question for the model goes through **Ask AI Chat** on the right of the tab strip, which opens an AI Chat tab and sends the same query. Automated checks: `test/whole-search.test.ts`, `test/source-search.test.ts`, `test/search-relevance-gate.test.ts`, `test/ui-tabs.test.ts`; on-device: `run-qa-finder-sidebar-search.mjs` (VM) and `run-qa-live-whole-search.mjs` (host, real config and datasources).

### 1.5a Finder tags (macOS only)
The sidebar gains a **Tags** group, the row menu a colour-dot row plus a **Tags…** submenu, and rows a coloured dot. All three read and write the tags Finder itself uses; there is no app-private tag store. Windows and Linux show none of it (`FsTagCatalog.supported` is false and no `Tags` group renders) — the Windows design is tracked in #19.
- **Where tags live.** A file's tags are the extended attribute `com.apple.metadata:_kMDItemUserTags`, a binary plist array of `"<name>"` / `"<name>\n<N>"` (N = the label colour when the tag was assigned: 1 gray, 2 green, 3 purple, 4 blue, 5 yellow, 6 red, 7 orange). The colour Finder draws comes from its **registry** (`FinderTagDict` in the iCloud key-value store under `~/Library/Daemon Containers/*/Data/com.apple.kvs`), not from the file: a tag recoloured later keeps the old suffix on files that already carry it. The app draws the registry's colour and falls back to the file's suffix for a tag the registry does not list (`tagDotsOf`, `src/renderer/src/state/tags.ts`).
- **Sidebar.** The Tags group lists the tags Finder pins in its own sidebar, in Finder's order (the registry's `p` flag; `FavoriteTagNames` when the registry is unreadable; the seven colour tags on a Mac that never customized them). A row is the tag's colour dot and name; it opens `tag://<name>`, a virtual listing like Recents: real entries with their real paths, nothing created, pasted, dropped into, or watched there. The catalog is re-read when the window regains focus, because tags are created and recoloured in Finder and nothing signals it.
- **Colours need Full Disk Access.** macOS keeps the registry in `~/Library/Daemon Containers`, which it hides from a process that lacks Full Disk Access: `readdir` fails with `EPERM` and `sqlite3` with `authorization denied` (measured on a packaged build started from LaunchServices; a terminal that has the grant reads it fine, which is why a dev run shows colours the installed app does not). The names still come from `FavoriteTagNames` in Finder's preferences, but every custom tag then has colour 0 and draws as a hollow ring. Neither the file suffix nor Spotlight's `kMDItemFSLabel` can stand in: both hold the colour at assignment time, not Finder's current one (a measured sidebar tag drew gray from its files and orange in Finder). So `FsTagCatalog.colorsDenied` is set when the registry was refused (not when it is merely absent), and the sidebar adds a **Show tag colors** row under the Tags group that opens the one-button Full Disk Access card (`FullDiskAccessDialog`: opens System Settings › Full Disk Access while ungranted, and flips to "확인하고 계속" once granted; System Settings itself offers Quit & Reopen). Checks: `test/finder-tags.test.ts`, `test/ui-sidebar-app-rows.test.tsx`, `test/full-disk-access-dialog.test.tsx`.
- **Row menu.** Between Services and the Trash group, as in Finder: one row of the seven colour dots (red, orange, yellow, green, blue, purple, gray) with a caption line under it, then a **Tags…** submenu of every tag Finder knows. Each dot is the tag Finder pins for that colour (a Mac that renamed Red to "Research" shows Research under the red dot; a colour with no pinned tag uses the OS's colour name), so a tag is one click away with no trip into the submenu. The dot under the pointer (or keyboard focus) grows to 125% and shows a white **+** in its centre, or a **−** when every selected row already carries the tag, so it is clear which tag a click will touch; a dot the selection already carries rests as a small check. The caption spells it out — `Add “Research”` or `Remove “Research”` — and reads "Tags" while the pointer is off the dots. A click toggles the tag on the whole selection and closes the menu; choosing a ticked tag removes it, any other state adds it to all (Finder's rule). The submenu stays for tags with no colour. The menu never shows tags in the Trash.
- **Row dots.** List, icon, and column views draw one dot per tag, overlapped like Finder's, with the tag names on the tooltip and accessible name. A tag with no colour is a hollow ring. Colours are `--tag-*` tokens (the values of `NSWorkspace.fileLabelColors`).
- **Writes.** `fs.setTags(paths, { add, remove })` reads each file's current array, changes only the named entries (the others keep their text, colour suffix included), and writes a binary plist with `xattr`, the way Finder does. `NSURLTagNamesKey` is not used: it stores `Red\n0` for the standard tags and a different suffix than Finder. Each path reports on its own (`FsBatchResult`); a path that cannot be tagged fails with the verbatim reason. The app does not create, rename, recolour, or delete a tag in Finder's registry — only Finder can.
- **Reads.** `tag://<name>` asks Spotlight (`mdfind 'kMDItemUserTags == "<name>"cd'`); it covers indexed volumes only. Spotlight trails a write by about 2 s, so the app overlays its own writes from the last 15 s on the answer: a tag view opened right after tagging is already right.

Automated checks: `test/finder-tags.test.ts`, `test/ui-tags.test.ts`, `test/finder-metadata.test.ts`. Agent tools for tags (search, create, delete, assign) are specified in Marker-Inc-Korea/AutoRAG#1830; this app does not call them.

### 1.6 macOS application bundles
A `.app` is a directory on disk, but macOS treats it as one launchable item, and so does the app. `buildFsEntry` reports such a directory as `kind: "file"` with ext `app` — on darwin only (`src/main/fs-entry.ts`). Everything keyed on the kind then follows: the row gets an OS-provided tile icon and the OS kind ("Application", Finder's own answer), where a folder gets neither; Enter and double-click launch the bundle through `shell.openPath` instead of navigating into its `Contents/`; and the Size cell keeps "—", because the entry is still a directory whose byte count would be the folder's own rather than the app's. Off macOS the same directory stays a folder.

The app's own icon comes from the native thumbnail lane, which renders a bundle exactly like a document (`"app"` in `NATIVE_THUMBNAIL_EXTENSIONS`, `src/main/file-icon.ts`) — at the 128px listing tier and at the Inspector's 640px preview tier. Should generation produce nothing, the tile falls back to the `app` kind's letter tile (`--tile-app`); it is the one entry in `KIND_ORDER` that is not part of the reference KD map. Automated checks: `test/fs-entry.test.ts`, `test/file-icon.test.ts`, `test/entries.test.ts`; on-device check (lists and launches a real hand-built bundle): `scripts/manual-qa/run-qa-finder-app-bundles.mjs`.

---

## 2. Keyboard Shortcuts

| Shortcut | Scope | Behavior |
|---|---|---|
| `⌘,` | Global | Open or focus Settings tab |
| `⌘T` | Window | Open new Finder tab |
| `⌘W` | Window | Close current Finder tab |
| `⇧⌘T` | Window | Reopen the most recently closed folder tab (like a browser): same folder, back/forward history, selection and column chain, back in its old strip slot when it returns to the pane it left. Repeats through the last 20; Settings and AI Chat tabs are not remembered |
| `⌘F` | Window | Focus Instant Search bar |
| `⇧⌘G` | Window | Turn the path bar into a text field holding the current path (Finder's Go to Folder). Enter goes there, in the current tab: a folder opens, a file opens its folder with the file selected; `~` expands to the home folder, pasted quotes and trailing separators are ignored, and a missing path toasts and stays. Escape or leaving the field cancels. Double-clicking the bar's empty part does the same. `⌘L` does the same while this binding is still the default |
| `⌘K` | Window | Show the nearest AI Chat tab (or open one) and focus its composer |
| `Enter` | AI Chat composer, search running | Steer the running search with the typed correction |
| `⌥Enter` | AI Chat composer, search running | Queue the typed text as the next question |
| `Escape` | AI Chat, search running | Stop the whole search |
| `⌘Z` | Finder | Undo the newest file operation (copy, move, duplicate, rename, New Folder / File, trash, Put Back, compress, extract); repeats back through the last 100 |
| `⇧⌘Z` | Finder | Redo the operation the last ⌘Z took back |
| `⇧⌘N` | Finder | New folder in the folder in view (inline rename starts at once) |
| `⌥⌘N` | Finder | New text file in the folder in view (inline rename starts at once) |
| `⌘R` | Finder | Inline rename of the single selected row (same state as the row menu's Rename) |
| `⌥↑` | Finder | Go up to the enclosing folder; the folder just left is selected and scrolled into view |
| `⌘D` | Finder | Duplicate the selected rows next to themselves (undoable with ⌘Z) |
| `⇧↑` / `⇧↓` | File List | Grow or shrink the selection from its anchor (the row last clicked or moved to with a plain arrow), as in Finder and Explorer; a shift-click keeps the same anchor. The icon view adds `⇧←` / `⇧→`. Not in the column view yet; Shift with an arrow is reserved, so it cannot be bound to another action |
| Mouse back / forward buttons | Window | Same as the toolbar's Back and Forward (the tab's history, also on Settings and AI Chat tabs); a press at either end of the history does nothing |
| `Space` | File List | Quick Look preview of the selected file or folder (`src/preview/DESIGN.md`) |
| `⌥Space` / `Alt+Space` | System-wide | Summon or dismiss the quick-search launcher over any app (§2a); the chord is set in Settings → General → Quick Search |
| `Enter` | Search Bar | Commit search with Filenames |
| `⌥ Enter` | Search Bar | Commit search with Content |
| `Escape` | Window | Dismiss dropdowns, clear active search focus |

---

## 2a. Quick-search launcher

A Raycast/Spotlight-style window the system-wide shortcut (default `⌥Space` on macOS, `Alt+Space` on Windows) summons
over whatever app is in front: one text field, one result list, and a floating footer. Everything works from the
keyboard and everything works with the mouse. The look follows [Tinycast](https://github.com/abue-ammar/tinycast)'s
palette on macOS 26's Liquid Glass.

- **Material.** The window is a transparent panel and the material goes behind the page (`data-material` on `.qs`).
  `src/main/native/mac-glass.mm` (`vendor/mac-glass.node`, built by `scripts/build-mac-glass.mjs` with the other macOS
  addons) puts an `NSGlassEffectView` with a 26px corner radius behind the web content on macOS 26 (`glass`); on an
  earlier macOS it puts a behind-window `NSVisualEffectView` masked to the same rounded rectangle (`vibrancy`). Without the
  addon the window takes Electron's own `under-window` vibrancy, and off macOS it is an opaque window in the system colour
  (`solid`). `src/main/quick-search-material.ts` makes the choice (`test/quick-search-material.test.ts`) and the preload
  hands it to the page, so the sheet tints only as much as the material lacks. The `--qs-*` tokens carry the glass: the
  26px radius, the tints, the specular rim, the washes for rows and keycaps, the footer capsule. Keep the window's own
  shadow: macOS 26's glass hairline follows the system corner radius, which matches the glass; squaring the corners
  (`roundedCorners: false`) traced a square frame past them.
- **Layout.** A 20px search field on a 36px row with a search glyph, and at its right the `Ask AI ⌥↩` hint (shown once
  something is typed; it asks the typed question). Rows are one line: a 26px file tile, the name, and at the right the
  folder the file lives in; a content hit adds its matched passage under the name. Section labels (Recent, File Names,
  Contents, Ask AI) are 12px medium. The footer floats over the list, which dissolves into it so a notice or path never
  prints over a half-faded row: a 36px round button at the left (the `⌘K` actions menu), the focused file's folder (or a
  notice) in the middle, and a capsule at the right with the primary action and `↩` (Open, or Ask AI on the Ask row) and
  `Actions ⌘K`. Preview, copy and the rest live in the actions menu and on their keys.
- **No `backdrop-filter`.** It does nothing in this transparent window (measured with page screenshots, with and
  without the list's mask or the sheet's `overflow`), so nothing on the page can blur what is behind it. The footer
  capsule, the round button and the actions menu are therefore see-through lenses (a top-lit gradient and a hairline rim,
  no blur), and while the menu is open the list behind it steps back with a plain `filter: blur` and lower opacity
  (`data-menu="open"` on `.qs`) so rows never show through the menu as crisp text. A selected row is a lighter piece of
  glass (white wash and hairline), not a grey slab. The list's scrollbar is hidden: it would be a hard dark line on the
  glass. Verify glass changes in the QA VM over a colourful backdrop (`bun run qa script --vm`), never on the host.

- **Results.** Empty query: the Finder's Recents. Typed: *File Names* (the file-name index, ranked prefix → word start →
  substring, shorter and newer first), then *Contents* (the local MinSync hybrid index, one row per file with the
  matched passage, terms marked; files already listed by name are not repeated), then the *Ask Dazzi* row. At most 8 rows
  per section. Keyword-only mode and an index that is not ready say so under the list.
- **Placement.** Centred on the display under the pointer, a fifth of the way down its work area; 750 × 475; above
  full-screen apps and on every Space / virtual desktop. Clicking anywhere else hides it.

| Key | Action |
|---|---|
| `↑` / `↓`, `⇧↑` / `⇧↓` | Move the selection / extend it (copies and drags carry the whole range) |
| `⌘↑` / `⌘↓` | First / last row |
| `↩` | Open the file (Ask row: ask the question) and hand the foreground to it |
| `Space`, `⌘Y` | Quick Look the focused row; it follows `↑`/`↓` and closes on `Space` again. `Space` previews only while it cannot be part of the query (empty field, after moving through the rows, or with the preview open); `⌘Y` previews any time |
| `⌘↩` | Show in Finder / Explorer |
| `⇧⌘↩` | Show the file selected in the Dazzi Finder |
| `⌥↩` | Ask Dazzi the typed question in a new AI Chat tab |
| `⌥⌘↩` | Attach the selected files to AI Chat, to ask about them |
| `⌘C` | Copy the selected files (they paste as files in other apps); copies the text instead while text in the field is selected |
| `⇧⌘C` | Copy the selected paths as text |
| `⌘K` | Action panel for the row (arrows + `↩`, or click) |
| `Esc` | Close the panel → close the preview → clear the query → hide and give the foreground back to the previous app |

Mouse: click selects, `⇧`-click extends, double-click opens, a row drags out as the real file(s), the Ask AI hint, the
round button, the capsule's two halves and the panel entries are buttons. On Windows the chords use `Ctrl` for `⌘` and `Alt` for `⌥`.

## 3. Inspector file actions

The Info half's bottom bar is data-driven, not a fixed four buttons.

- **Which actions** a file offers comes from `src/renderer/src/state/file-actions.ts`:
  the base set is 열기 · 다른 앱으로 열기 · 압축 · 공유 · AI 요약, plus 압축 해제
  for `.zip`, an 이미지 편집 menu for images, a 동영상 변환 menu for video, and
  용량 줄이기 for every type the machine can shrink (below).
  Quick Look, 경로 복사, and 휴지통 are deliberately absent — Space, the row
  context menu, ⌘⌫, and the Info chips already cover them.
- The same headline actions sit in the row context menu (`state/context-menu.ts`):
  다른 앱으로 열기 in the open group, and 새 폴더 · 압축 해제(`.zip` only) · 압축 ·
  공유 in a group above 휴지통으로 이동. The same capability gates apply, the Trash
  offers none of them, and a multi-selection keeps only the batch-meaningful
  items — 압축 packs the whole selection into one `Archive.zip`, 공유 opens one
  sheet, and 압축 해제 disappears. The menu's 다른 앱으로 열기 is the Inspector's
  `기타…`: the full application chooser, one launch for the whole selection.
- **Context menu customization & Magic Actions.** Settings → 우클릭 메뉴
  (`ContextMenuPage`, `src/shared/context-menu-contract.ts`, `src/shared/magic-actions-contract.ts`)
  follows the exact layout and workflow of Settings → 사이드바: the user can show or
  hide built-in right-click items (including 사이드바에 고정 / 제거, one item, `builtin:pinToSidebar`) and sections, reorder sections, apply quick presets,
  create/edit/reorder custom **Magic Actions**, or converse with the `app-customizer`
  pi helper agent (`AppCustomizerPanel` in the right sidebar, with `surface="contextMenu"`). **Tags**
  (`builtin:tags` and the `tags` section) is locked (`LOCKED_CONTEXT_MENU_ITEM_IDS`)
  and can never be hidden; keyboard shortcuts on built-in items remain standard
  visual hints and are not reassigned here. Each Magic Action filters by selection
  cardinality (`single` / `multiple` / `any`), target kind (`file` / `folder` / `any`),
  and optional file extensions, and executes either an arbitrary shell script
  (`execution.kind === "script"`, receiving target paths in `"$@"`, `DAZZI_FILES_JSON`,
  `DAZZI_FILE`, and `DAZZI_FILE_COUNT`) or an in-memory pi agent loop
  (`execution.kind === "agent"`, `mode: "read" | "organize"`, `src/main/agents/profiles/magic-action.ts`).
  Agent Magic Actions share the AutoRAG Agent's installed Skills (`<agentDir>/skills` & user skills)
  and connected MCP servers (`<agentDir>/mcp.json`, e.g. Aside MCP) by default (`useSkills: true`,
  `useMcp: true`), and each can be toggled off per action in the Settings editor or via AI customization;
  `app-customizer` itself never loads skills or MCP servers.
  Live progress (`i` intent shimmer) and streamed output appear in `MagicActionDialog`
  and can be minimized to `SidebarMagicActionActivity` in the sidebar footer.
  Automated checks: `test/context-menu-customization.test.ts`, `test/magic-action-service.test.ts`,
  `test/ui-context-menu.test.ts`, `test/ui-context-menu-settings.test.tsx`, `test/ui-magic-action-dialog.test.tsx`;
  on-device checks: `scripts/manual-qa/run-qa-finder-context-menu-customizer.mjs`,
  `scripts/manual-qa/run-qa-live-context-menu-magic-actions.mjs`.
- **다른 앱으로 열기** opens an in-app menu, not the native chooser. The first
  rows are the applications the OS itself registers for the file's type
  (Launch Services `URLsForApplicationsToOpenURL`, via
  `actions:open-with-applications`), default first and marked `(기본)`, each with
  its own icon. `기타…` is pinned last and is the only entry that opens the
  full application chooser. A named application must be one the OS offered for
  that file; main refuses anything else. Off macOS the OS list cannot be read,
  so the menu is just `기타…`.
- **Whether an action is real** comes from `actions:capabilities` in main: the
  macOS share sheet, the image engine, and video container conversion
  (`ffmpeg`) are probed once per session. A missing engine removes the button
  instead of failing on click.
- **이미지 편집 → ○○로 변환** converts any image (HEIC/HEIF, JPEG, PNG, WebP,
  AVIF, GIF, TIFF, BMP) into every other format the machine can write, listed
  most common first: JPEG · PNG · WebP · HEIC · AVIF · GIF · TIFF · BMP, minus
  the source's own format. On macOS `sips` writes everything except WebP, and
  `sips --formats` decides which of them this macOS can write (AVIF is newer);
  WebP needs an `ffmpeg` that lists a WebP encoder. Elsewhere `ffmpeg` is the
  whole engine: its `-encoders`/`-muxers` lists gate each format (HEIC needs
  `libx265` + `heif`, AVIF an AV1 encoder + `avif`), and GIF gets a per-image
  palette. Resizing (최대 ○px) keeps the source format and is not offered for
  GIF, because both engines resize one frame and would drop an animation.
- **용량 줄이기** is one flat button (`reduceSize`) in the Inspector's bottom-right
  bar, shown only when the file's extension is in `capabilities.reducibleExtensions`.
  Clicking it opens `ReduceSizeDialog`, which lets the user pick **compression
  strength** (`light` / `balanced` / `max`) and **output mode**:
  - **원본 대체 (default)** moves the original safely to the OS Trash and replaces
    it in place under its exact name — zero `-reduced` clutter.
  - **사본으로 저장** writes a single `<stem>-reduced.<ext>` sibling (`reducedCopyName`),
    recycling any prior `-reduced` copy through the Trash so `-reduced 2 .. 8`
    duplicates never accumulate.
  Every family stages in `.dazzi-reduce-*` first and keeps the same format:
  PDF (`pdf-lib` + `fflate` level-9 `/FlateDecode` re-deflate + `/DCTDecode` JPEG
  re-encode at 1600/1280/960px + Filee `compress-pdf`, picking the smallest valid
  output and consulting Filee whenever `light` saves <15%), JPEG (`ffmpeg` `mjpeg`
  when present — avoiding `sips`'s EXIF bloat — else `sips`, with automatic
  step-down when an already-compressed source shrinks <12%), HEIC (`sips` on
  macOS, `ffmpeg` elsewhere), PNG (perceptual 256/144/64-color `palettegen` +
  Floyd-Steinberg/Sierra dithering + mixed-filter deflate) and WebP,
  MP4/M4V/MOV/MKV (`libx264` crf 25/28/33 with VBV `-maxrate` capped at
  65%/42%/24% of the probed source video bitrate + original/1080p/720p cap),
  WebM (VP9 + Opus, VBV-capped), and MP3/M4A/AAC/Opus (bitrate stepped to
  72%/50%/35% of the probed source audio bitrate, keeping cover art). Once started,
  the same dialog turns into a live
  progress card (`ProgressBar` — determinate `%` from `ffmpeg -progress pipe:1`,
  shimmer on PDF/stills) with a Cancel button (or Esc) that kills the child
  process tree via `actions:cancel`. Animated PNG/WebP are refused, and outputs
  not smaller than the source are discarded.
- **Adding an action** is two edits: one entry in `suggestedActions` (label,
  icon, and the `ActionRequest` it runs) and one `case` in
  `createActionService.run` (`src/main/action-service.ts`). The bar, the menu,
  the IPC channels, and the capability gating need no change.
- Action outputs never overwrite: `uniqueChild` numbers them Finder-style
  (`photo.jpeg`, `photo 2.jpeg`). Extraction offers every format the shared
  `archiveFormatOf` predicate recognizes — zip, tar, tar.gz/tgz, gz, 7z, rar, and
  tar.bz2/tar.xz — writing into a hidden staging folder beside the destination
  (removed on any failure) and then renaming it into place, flattening a single
  wrapper folder that matches the archive stem. Entry names are normalized to
  NFC before any path check (Mac tools store Hangul decomposed; Windows cannot
  match that against the composed name), and zip names written without the
  UTF-8 flag are recovered as UTF-8 or CP949, so a Korean Windows archive no
  longer extracts as `ÇÑ±Û.txt`. The wasm engine is a vendored rebuild with a
  UTF-8 locale (`scripts/libarchive-wasm/`); its licenses are
  recorded in `THIRD_PARTY_NOTICES.md`.
- Compression writes zip (default) or 7z. The Inspector's action bar offers "압축" only
  for a multi-selection (`selectionActions` in `state/file-actions.ts`; packing one item
  is not worth an archive, so a single file or folder gets none) as one menu button
  (like "이미지 편집") whose items "ZIP으로 압축" / "7z로 압축" send a `compress`
  request with `format: "zip"` / `"7z"` for every selected row, writing one archive. The
  context menu keeps its "압축" and "7z로 압축" rows.
  The 7z writer (`src/main/sevenzip-writer.ts`) writes solid LZMA blocks (up to
  32 MiB each, so redundancy between files is shared): the LZMA encoder is
  WebAssembly (`lzma-wasm`) running in `src/main/lzma-worker.mjs`, so the main
  thread never blocks. A block whose sample does not shrink (jpg, mp4, zip)
  is stored as Copy rather than spending seconds in the encoder, and one file over
  256 MiB — beyond the wasm encoder's 32-bit memory — is deflated on its own.
  Entry names are written NFC. RAR is extract-only: the format is proprietary
  and RARLAB's license forbids building a compressor.

---

## 3a. First run

- **Principle: the less onboarding, the better the product.** The first run asks
  one question only: which folders to read, already answered (the OS default
  folders switched on). The defaults are the product: those folders, smart-indexing exclusions taken as proposed, keyword-only
  indexing (parsed mirror + MinSync's bundled SPLADE encoder; dense embedding is
  opt-in in Settings), and sign-in at the very end.
- There is **one window**. The Finder window opens with the pending flag and
  carries the first-run layer, `src/renderer/src/first-run/FirstRun.tsx`
  (pure logic in `first-run/tour.ts`, styles in `styles/first-run.css`, copy
  under `firstRun.*`). The main-process side is `src/main/first-run-service.ts`.
- Screens (`.fr-root[data-screen]`): `folders` (Figma 156:1125: the logo,
  "Dazzi가 이 폴더들을 읽을게요", one chip per folder — Desktop, Documents,
  Downloads switched on; iCloud Drive and the other cloud drives found on the computer
  (`~/Library/CloudStorage` Google Drive / Dropbox / OneDrive, `~/Dropbox`)
  switched off and drawn dashed (no cloud drive is read until the person switches it on) — a click switches a chip, "폴더 N개 읽기" starts
  the run over the switched-on ones (Enter presses it; with none on it is
  disabled; a profile with no folder to offer skips it). The folder, reading
  and ready screens draw the bare sunflower (`dazzi-mark.png`), not the icon
  tile → `setup` (Figma 162:1244: "파일을 읽고 있어요", one 540 × 12 progress
  bar, the current stage with files read on the left and minutes left on the
  right; macOS prompts per folder as each chosen folder is read, refused folders
  are left out, and the run keeps the machine awake) → `ready` (Figma 162:1308:
  the Dazzi logo with a green check badge, "파일을 다 읽었어요", one "시작하기"
  button at the same height as the folder screen's; Enter presses it) → `tour` → `signin`.
  "시작하기" on `ready` plays the Arc/Dia-inspired liquid-glass reveal
  (`first-run/reveal.tsx`, WebGL GLSL shader & Canvas 2D fallback in
  `first-run/reveal-shader.ts`, 4-act clock in `first-run/reveal-timing.ts`, 4.7 s total with tour hand-off at 4.25 s; desktop
  spotlight backdrop in `src/main/reveal-backdrop.ts`): the copy dissolves while the
  sunflower glides to center, the stage darkens to obsidian, and the main process dims
  every connected display behind the Dazzi window via borderless click-through backdrop
  windows (`onboarding:revealBackdrop`, zero OS permissions required, automatically torn
  down on settle, window close, or safety timeout); a premultiplied-alpha WebGL shader
  renders a breathing 3D liquid-glass sphere with Fresnel prism dispersion, studio
  speculars, and soft solar corona rays behind the sunflower; "Dazzi" cascades in
  letter-by-letter with a 3D spring tilt and blur settle while a silk light sweeps the
  sunflower; then a simplex-warped organic aperture melts outward from behind the Dazzi
  mark with a warm golden-ice rim as the desktop dimmer lifts, revealing the live Finder
  pulling into crisp focus (sidebar, toolbar, and panes arriving in turn) before handing
  off directly to the tour's first step without the welcome cinema. Reduced motion keeps
  the plain rise. The Finder is laid out for the tour and its blurred first frame prepared
  while `ready` is up, so the click only starts the clock. While `setup` runs, the floating logo is a
  button: tapping it fades the title and description out, the progress bar glides
  below, and a 16×16 Minesweeper with 40 hidden sunflowers (`dazzi-mark.png`) in
  place of mines fades in (`first-run/MineGame.tsx`, rules in
  `first-run/minesweeper.ts`; Figma 166:83). Above the board: the sunflowers left
  and the clock ("47.6 초") as pills, the flag hint in the middle, and ✕, which
  goes back to the floating logo (or to `ready` if the run finished meanwhile).
  Left click opens, right click / Shift+click flags, middle click or a click on an
  open number chords; the first click always opens a patch; the clock runs from
  the first open cell. A finished board reveals every sunflower and swaps the hint
  for an underlined "다시하기" (Figma 162:2507; a faster win says "새 기록이에요!"),
  and the next click on the board also starts over. If setup finishes mid-game the
  board stays and the progress bar is replaced by a card with the sunflower,
  "파일을 다 읽었어요" and "시작하기" (Figma 162:2850; Enter presses it). The blue
  first-run buttons are flat: no shadow or glow. Full Disk Access is never asked here; it is
  asked by `FullDiskAccessDialog` (one state-dependent button) only when Finder
  tag colours, KakaoTalk, or Apple Mail under `~/Library/Mail` is used.
- While the layer covers the window the Finder behind it is mounted, `inert`,
  and held under the stage by `html[data-first-run="cover"]`. "시작하기"
  splits the window (the current folder on the left, AI Search on the right,
  sidebar and inspector shown) and `html[data-first-run="rise"]` springs the
  Finder up from below. Motion is spring `linear()` curves on transform and
  opacity only; `prefers-reduced-motion` turns it off.
- The tour opens with a letterboxed, dimmed title card ("Welcome to Dazzi, the
  AI Finder" / "the AI File Explorer" on Windows), then coach marks: a
  spotlight on the real control plus a bubble; everything but the bubble lets
  clicks through. Interactive steps (`ask`, `cite`, `duplicates`) hide the Next
  button and place an animated guide cursor (`.fr-cursor`) over the live target
  control so the person acts on the real UI to move on. The window is already
  split (folder left, AI Search right) when the tour opens; the tour never asks
  for a drag. With a verified
  demo question (`SetupStatus.demo`: written by a model from one of the person's own parsed documents while indexing is still running, returned from that document by keyword retrieval, judged by Jev (0.9 or above that the person would recognise it as theirs, 0.7 or above that only their own document can answer it, not a web search or general knowledge), and finally run through the real AI Search agent: only a question whose real answer cites that document is offered, so what the tour types is already known to answer; with no such question there is no demo and the steps are skipped) the question types itself into the
  composer without stealing focus mid-typing, the person clicks send (or presses
  Enter) themselves, then clicks a citation chip to open the evidence panel.
  With a version family the folder tab opens without pre-selecting the row;
  clicking the stacked row unfolds the stack and reveals the inspector's
  Versions section. Steps the data does not support are skipped, never faked.
- `signin` ends the first run: one compact sheet with the Dazzi logo, Google
  and GitHub sign-in, the in-app email code (send, then a 6-digit code), the
  legal links, and "나중에 할게요". No plan is chosen here (plans live in
  Settings › 구독 및 사용량); signing in shows "로그인을 완료했어요" with one
  "시작하기" button. Either way finishing calls `onboarding.complete()`, so the
  next launch opens the Finder straight away.
- `make onboarding` walks this on a disposable profile; the end-to-end check is
  `scripts/manual-qa/run-qa-onboarding.mjs` (screenshots in
  `.omo/evidence/onboarding/`).

## 3b. Contextual tutorials

- Anything the first run does not need to teach waits until the person reaches
  it. `src/renderer/src/first-run/Tutorials.tsx` (steps and the once-per-profile
  flags `autorag.tutorial.<id>.seen` in `first-run/tutorial-steps.ts`, copy
  under `tutorials.*`) watches the Finder and starts one tutorial on the first:
  - visit to **자동화** (`automations`);
  - right-click on a file or folder (`contextMenu`);
  - opening Settings (`remoteAccess`, desktop only).
- **Explaining is not enough, so the person makes a real example and watches it
  work.** Offer steps run an effect through `window.autorag.demo`
  (`shared/demo-contract.ts`, `main/demo-service.ts`) or navigate the Finder
  (`App.tsx` `runTutorialEffect`); later steps wait for the real UI or the real
  disk to show the result:
  - `automations`: the rule is **made by the AI, not by the app**. The offer
    writes a request into an AI Search draft ("when a photo lands in Downloads,
    save a black-and-white copy in `Downloads/흑백`, using Filee's grayscale
    preset, `appendFiles` on, the output folder excluded") and the person
    presses send; the librarian's `manage_automations` tool builds the rule (the
    permission prompt is the person's to answer). The rule appearing in the
    list is the next step. Then the window is split into Downloads (left) and a
    practice-photo folder (right) holding the bundled sample photo
    `IMG_0001.jpg` (`src/main/demo-assets/`, a downscaled NASA public-domain
    image), and the person drags it into Downloads. The tutorial polls the
    output folder with `fs.listDir` and finishes when a new picture appears
    there (`grayCopy`), then shows that folder. The background service is
    started when the request is made, so the first photo is seen.
  - `contextMenu`: adds the Magic Action `dazzi-demo-glance` ("내용 한눈에
    보기", a script that prints a text file's size and first lines) and a sample
    file, opens the sample folder, and waits for the person to right-click the
    sample and click the new menu item; the result dialog is explained, and the
    last step offers Settings › 우클릭 메뉴 for making their own.
  - `remoteAccess` creates nothing: it never turns the switch on for the person.
- The practice photo is a *copy into a sub-folder*, not a rename in place: the
  librarian's loop guard forbids an agent rule from renaming a file the rule
  matches (NomaDamas/AutoRAG-app#475), and a sub-folder excluded from the rule
  cannot re-trigger it. The "n / m" counter counts the steps still to come, so
  it never reads "1 / 1".
- Everything the demo makes is real. It is left in place when the tutorial ends;
  the copy says it is practice and may be deleted. Nothing the person made is
  touched. The one new file the tutorial writes outside its practice folder is
  the AI's own rule and its output folder, in the person's real Downloads.
- Same coach marks as the tour (`.fr-spot`, `.fr-coach`, `.fr-cursor`); clicks
  pass through, Escape or 건너뛰기 ends one, and a step whose target stays gone
  for 4 s (or a wait that lasts 45 s) ends it. One runs at a time, never during
  the first run, and never when `AUTORAG_SKIP_ONBOARDING=1`
  (`OnboardingSnapshot.tutorials`), so QA lanes are unaffected. `demo.*` is
  native-only: a remote browser session cannot write files on the host.
- **Progress is measured, never timed (seungwonme/AutoRAG-app#5).** The bar, the stage lines, the
  remaining time and the "may be stalled" warning come from `IndexProgressSnapshot`
  (`src/shared/index-progress.ts`), the one computation that the sidebar activity entry and
  Settings > Indexing share (the first-run setup bar has its own keyword-only
  estimate in `src/main/onboarding-progress.ts`). Four stages (탐색,
  파싱, 임베딩, 마무리) each count one unit, files, with skipped and failed files
  apart from the finished ones, so a count can never pass its total. A
  keyword-only run (semantic search off) still runs MinSync, as a sparse keyword
  index, so it has the same four stages and only the third is named 키워드 색인
  (`keyword` instead of `embed`) on both screens; it counts files and takes
  the same share of the bar. The bar sits on fixed stage shares (parse 10%,
  embedding or keyword index 80%, finalize 10%): reading is quick and MinSync's
  work is nearly all of a run. It is filled only by measured completion, and
  MinSync's stage is filled by bytes once the staged sizes are known (a few large
  files cannot show as nearly done), by files before. A stage that cannot be
  measured (discovery, the final tidy-up, a MinSync stage whose files are all
  counted but not yet closed) draws as a working
  bar with the stage name instead of a percent, so a number never sits at 95%
  while work remains.
  The remaining time is the rate of the last 10 minutes of observed
  movement (bytes when the staged sizes are known, files otherwise), named for the
  stage it is about, and reads "계산 중" until a minute of movement has been seen.
  Ten minutes without a finished file, with files left, shows a stalled warning
  that says whether MinSync's heartbeat is still arriving. Its minute count
  grows on screen every minute, but screen readers hear the warning once (a
  hidden alert holds the words from when it appeared or changed kind, and the
  visible line is `aria-hidden`), not again every minute (`StalledWarning`).

---

## 4. Verification & Testing Guardrails

- All UI components and behaviors are backed by automated tests:
  - Unit & contract tests via Vitest (`bun run test`).
  - Strict TypeScript validation (`bun run typecheck`).
  - Headless browser automation via Playwright verifying actual DOM bounding boxes, focus preservation, and animation lifecycle transitions.
