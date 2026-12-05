# Dazzi architecture and behavior reference

How the app's subsystems behave and where they live. The [README](../README.md)
covers what Dazzi is and how to run it, [`DESIGN.md`](../DESIGN.md) the visual
system, and [`release.md`](release.md) the installers.

## Appearance

Settings → 일반 → 화면 모드 controls the entire app with `Light` or `Dark`.
The same persisted choice drives Finder, Settings, AI surfaces, and Quick Look
through Electron's native theme; Quick Look has no separate appearance switch.
The default is Light, and changing it while Quick Look is open updates the panel
without reloading the previewed file. The choice is retained after restart.

## Quick Look

Space previews the selected file in its own panel (`src/preview/DESIGN.md`).
HWP and HWPX documents open like a PDF: page-accurate paper cards, zoom, and a
page rail, drawn locally by [rhwp](https://github.com/edwardkim/rhwp)
(`@rhwp/core`, MIT) on macOS and Windows alike; the Info panel's preview paper
shows their first page. Nothing is uploaded; Hancom Office is not required.

## AutoRAG configuration settings

Settings follows `docs/prototypes/settings` and writes to the shared AutoRAG
`config.json` and the Pi agent's `auth.json`/`models.json`; the Finder keeps no
second datasource or model configuration. The sidebar is searchable and grouped:

- **계정** — 내 계정 and 구독 및 사용량, read from the hosted AutoRAG service
  (email, plan, weekly credits); sign-in, checkout and the
  billing portal open in the system browser. Signed out, every value reads
  "확인할 수 없음".
- **기본 → 일반** — appearance, app language, hidden files, launch at login,
  automatic updates, error reports, and document languages.
- **기본 → 사이드바** — sidebar item and section visibility, ordering, custom pinned
  folders, quick presets, and the **AI 앱 커스텀 어시스턴트** in the window's right sidebar
  (`AppCustomizerPanel` in the Inspector's column, one conversation per section), all persisted in Dazzi's own `settings-state.json` (`AppSettings.sidebar`,
  `src/shared/sidebar-contract.ts`) rather than the shared AutoRAG config.
  **AI Chat** (`app:aiSearch`) and **Automations** (`app:automations`, 자동화) are
  locked core rows at the top of Favorites and can never be hidden.
- **기본 → 단축키** — keyboard shortcut customization (`ShortcutsPage`,
  `src/shared/shortcuts-contract.ts`) across Dazzi's fixed catalog of 32
  default-bound actions (`window`, `view`, `files`, `aiSearch`), with live
  key-press recording (`chordFromKeyEvent`), pointer modifier+key UI editing,
  conflict swap, three quick presets (`Mac Finder`, `Windows 파일 탐색기`, `기본값`), and the `shortcut-customizer` helper agent
  profile (`AppCustomizerPanel` in the right sidebar, with `surface="shortcuts"`), persisted in
  `settings-state.json` (`AppSettings.shortcuts`). Arbitrary new actions cannot
  be added, and `Esc` (`dismiss`) plus plain arrow navigation stay locked.
- **AI → AI 모델** — the AutoRAG plan is listed first and connects through the
  account service (not Pi's login); other services use the same Pi `/login` the AutoRAG
  agent uses: subscription sign-in (Claude Pro/Max, ChatGPT Plus/Pro, GitHub
  Copilot, …) opens the browser or shows a device code; API-key providers prompt
  for the key; local (loopback) and OpenAI-compatible servers are discovered and
  saved to `models.json`. Role pickers only list models the catalog returns and
  write `model`, `queryDecomposition`, `jev`, `rerank`, and `thinking.final`.
  The 문서 이해 모델 picker changes `minSync.embedder` through a plan → apply
  flow that propagates the embedder to every datasource CLI that can adopt it
  (mailcrawl env, discrawl managed config; an Obsidian vault is indexed by MinSync
  in a MinSync workspace of its own, `.autorag/datasources/obsidian/<instance>/minsync`,
  so it reads the install's `minSync.embedder` without per-source propagation), reports the
  ones that cannot (lazykatok, GitHub Gist, Lark, ClawGallery), refuses to write
  while an enabled source is incompatible unless acknowledged, and runs the
  real per-source rebuilds. The plan itself is the librarian's
  `dazzi` provider (renamed from `autorag` in librarian 2.10.2), which is
  OAuth-only: its chat, catalog, Jev, and rerank traffic reads one credential —
  the `/login` token in Pi's `auth.json` — and rejects any `apiKeyEnv` leaf.
  The app's account sign-in exchanges the same OAuth code for the same
  long-lived key, so signing in stores that key in `auth.json` as the plan's
  credential (`dazzi-plan-credential.ts`), the single place both the app and
  the librarian read it from; sign-out and a server-revoked key remove it.
- **AI → 웹 검색** — `webSearch` on/off, provider, and page fetch.
- **검색** — 인덱싱 (per-source status, refresh cadence, sync now, index
  refresh), 검색 범위 (search paths, exclusions, watch), 문서 읽기
  (document languages), and 중복 파일 정리 (exact duplicates, dupey, scan interval).
  Folders named in `appIndexing.codeFolderNames` (`node_modules`, `.git`, …) and
  every folder whose name starts with `.` (always, no setting)
  are left out of indexing; the app finds them itself and passes them as
  `excludePaths`. OCR (`parserOptions.ocr.enabled`, which makes the librarian parse image files) and Jikji's media index are pinned off in every
  config the app hands to the librarian.
- **Keyword-only search** — the first run writes `appIndexing.semanticSearch: false`
  (its first index embeds nothing), and Settings → AI 모델 → 문서 이해 offers 사용
  안 함 / 로컬 / 원격 afterwards. 사용 안 함
  writes `appIndexing.semanticSearch: false` (absent or `true` keeps semantic
  search; the shared config file otherwise stays as the user left it, `minSync.embedder`
  included, so choosing a model again needs no re-entry). `semantic-policy.ts`
  applies it to the config the app hands to the librarian, because the librarian
  has no switch for it:
  - *Refresh*: MinSync still runs, as a sparse-only index: the config handed to the
    librarian sets `minSync.embedder.id: "none"`, so MinSync encodes SPLADE vectors with
    the model the installer carries and no dense model is loaded or downloaded. Switching
    between keyword-only and a dense embedder rebuilds the `.minsync` index (the librarian
    re-initializes it).
  - *Datasources*: the kakao/slack/telegram/whatsapp sidecars get
    `connector.sidecar.semantic: false` (BM25 only), Discord answers from FTS,
    ClawGallery skips its visual vector sync and pins `defaultMode: "keyword"`, and for the duration of a refresh the
    embedding steps the librarian runs unconditionally (mailcrawl `index`,
    discrawl `embed`) are successful no-ops; their sync and update steps still run.
    An Obsidian vault is indexed by MinSync the same way, as a sparse-only index. GitHub Gist sets `connector.semantic: false`, which
    the librarian (Marker-Inc-Korea/AutoRAG#1936) maps to the gist skill's own
    switch: no vector index and no `<name>-semantic` method. The pre-#1936
    prototype patch for it is gone with the v2.10.4 pin.
  - *Search*: MinSync's methods over the sparse-only index describe themselves as `sparse`
    and search with `--mode sparse` (SPLADE), so local file content is found by meaning-
    aware keyword ranking as well as Jikji and the file-name tools. Dense vector and hybrid
    methods answer nothing without being run (the agent keeps its MinSync method outside
    the method registry, so `semantic-policy.ts` reaches it through the agent's
    `minSyncMethod`, and refuses to run keyword-only when a librarian release moves it).
    The shared embedder reports no endpoint, so a datasource's hybrid-first method
    (mailcrawl, the kakao CLI) fails its hybrid search with `embedding-unavailable` and
    answers from its own keyword search; the app drops the pipeline's `onFallback` for it,
    so that deliberate fallback is not reported as a failed method. The agent's
    past-question memory ranks by keywords only.
  - *Status*: a parsed file counts as included once it is staged into the sparse-only MinSync index.
- **Embedder preflight** — before a refresh that includes `minsync` parses a single
  document, `embedder-preflight.ts` sends one embedding request to a remote
  (`openai:` or `tei:`) embedder, built the way MinSync builds its own: `baseUrl` +
  `/v1/embeddings` with the key from `OPENAI_API_KEY` (the only variable MinSync
  reads for `openai:`; `apiKeyEnv` does not change that), or `baseUrl` + `/embed` for
  TEI. A wrong base URL (a trailing `/v1` doubles the path and answers 404), a key
  MinSync cannot read, an empty balance, or a vector of the wrong dimension fails the
  refresh with `embedder-preflight-failed` and the provider's own reason, instead of
  after the whole parse phase (about an hour on 85k files). Native embedders and
  runtime profiles have nothing to reach over the network and are not probed.
- **Embedding batch size** — an embedding request that cannot finish (the local
  server's request cap answers 413, a user's own server may time out with 504).
  When a refresh's MinSync step fails with that timeout (or skips a file on a
  partial sync because its batch timed out), the app halves
  `minSync.embedder.batchSize` (64 → 32 → 16 → … → 1), re-runs only the MinSync step, and
  stores the size that worked in `embedding-batch.json` beside the config (`local`,
  or `remote` for a non-loopback `baseUrl`; the two are learned separately; a
  sidecar so a refresh never rewrites the file Settings edits). Later refreshes
  start from the stored size. Only that deadline's 504 triggers this; a daemon
  that never became ready does not.
- **Indexing that survives bad files and bad folders** — a refresh never lets one
  file, folder, or process take the rest of the index down.
  - *Parsing runs on a worker thread* (`parse-isolation.ts`, `parse-worker.mjs`)
    with a per-file budget (`appIndexing.fileTimeoutMs`, 180 s) and a 2 GB heap
    cap. A parse that spins is killed and the worker restarted, an out-of-memory
    parse is a skipped file instead of a dead app, and the main thread stays free.
    A timer on the parsing thread cannot do this: a 3000 ms busy loop returned
    after 3001 ms under a 200 ms `Promise.race` timeout. Not contained: a native
    crash inside the worker still ends the process (a worker is a thread; kordoc's
    optional native dependencies are only expected on its OCR path, which the app
    keeps off, but that was not verified). The refresh reports how many files were
    killed (`parse-killed`), because the librarian's own diagnostic for every
    failed parse is one generic sentence.
  - *A folder that cannot be listed, or reads as empty although at least 20
    documents were indexed from it, stops the refresh* (`search-roots.ts`,
    `search-root-unavailable`). The librarian treats "not found under the root" as
    "deleted", so an unplugged drive whose mount point remains, a signed-out
    cloud folder, or a revoked permission would delete its documents from the
    index and cost hours of re-embedding. Removing the folder from the search
    folders is how to say it is gone for good. A folder that was removed entirely
    already fails in the librarian, and one nothing was indexed from never
    blocks. This also holds the other folders until it is resolved; the
    librarian cannot refresh the rest without deleting this folder's documents
    (Marker-Inc-Korea/AutoRAG#1889).
  - *A transient file error is retried, then the file is left out*
    (`refresh-recovery.ts`). The librarian skips a file only for `ENOENT`,
    `ENOTDIR`, `EISDIR`, `EACCES`, `EPERM`; any other read error aborts the whole
    refresh (AutoRAG#1890). `EMFILE`/`EBUSY`/`EIO`/… are retried after 2 s and 6 s;
    a file that still fails (`EBUSY`/`EIO`/`ETIMEDOUT`/`EAGAIN`, under a search
    folder, at most 10 per run) is left out of that run and tried again on the
    next. A full disk and every other error fail the refresh as before.
  - *The refresh lock beats its own heart* (`refresh-lock.ts`): the holder
    rewrites `heartbeatAt` every 30 s, and a lock is stale after 10 minutes
    without one. The old rule (2 h since the start) let a scheduled tick take the
    lock from a first index that was still running, which at 2.5 h+ for a large
    corpus happens. A lock an older build wrote has no heartbeat and keeps the
    2 h rule.
  - *The background job is abandoned when it stops making progress*
    (`job-watchdog.ts`), not after a fixed 90 minutes: no change in
    `refresh-progress.json`, the mirror checkpoint, MinSync's `progress.jsonl`, or
    the activity journal for 90 minutes, or 24 hours in total. MinSync is a
    separate process with no signal handler that outlives its parent and keeps
    `.minsync/lock`, so the job, and the app's main process on quit, stop the minsync
    children they started (`terminateMinSyncChildren`; not on Windows, where a
    minsync cannot be told from the user's own, and not the ones the fs worker
    started for a Finder toggle). MinSync resumes from `progress.jsonl`.
  - *The local embedding model is one long-lived daemon* (`embedding-daemon.ts`):
    the app starts the shared im-not-llm (`inl`) loopback daemon (preferring
    `inl serve --idle-timeout 0 --model Qwen/Qwen3-Embedding-0.6B` when an `inl`
    executable is on `PATH`, else the bundled `minsync serve`) once the model is in
    place and stops the one it started at quit. It is the only process holding the
    weights; every embedding consumer — MinSync's own sync, the librarian's memory,
    the chat sidecars, discrawl, mailcrawl, lazykatok — resolves it through the
    state files it publishes under `~/.cache/im-not-llm/serve/`
    (`%LOCALAPPDATA%\im-not-llm\serve` on Windows).
  - *The Finder's exclusion toggle refreshes through the same path*
    (`index-status.ts` calls `refreshAutoragIndex`), so it has the folder check,
    the embedder watchdog, and the learned batch size.
  - *A file MinSync cannot read, chunk, or embed is skipped, not fatal*
    (MinSync 0.4.8+ / librarian 2.10.4+, `minsync-file-skipped`). MinSync exits 6
    with `partial: true` and `files_failed`, keeps the file's older chunks, and
    retries it on the next sync; if the skip came from an embedding-server
    timeout, `index-refresh` halves `batchSize` and re-runs `syncMinSync` in the
    same refresh. Since MinSync 0.4.10 a file over `[sync] max_file_bytes`
    (64 MiB) is skipped the same way at the `size_guard` stage, before it is read.
  - *Local search ranks with SPLADE* (librarian on MinSync 0.6.0 or newer). MinSync replaced its BM25 index with
    learned-sparse retrieval (`nlpai-lab/KURE-Sparse-nano`), which matches Korean inflected forms
    (`인증서를` for `인증서`) with no tokenizer library, so Kiwi is gone. The installer carries the model and
    `bundled-sparse-model.ts` seeds it into MinSync's cache at startup. The first refresh after the upgrade
    migrates a BM25-era index in place: sparse vectors are encoded for every chunk and dense vectors are kept.
  - Not covered: cancelling a refresh from the UI (the librarian has no abort
    signal, AutoRAG#1892), and an unreadable subfolder inside a readable root
    (AutoRAG#1889).
- **Automatic refresh** — a cadence is `직접` (manual, the default) or 5 min to a
  day, for the local folders (`appIndexing.refreshIntervalMs`) and for each
  datasource (`pollingIntervalMs`). Choosing one registers an OS job that runs
  without the app open: a LaunchAgent (`com.autorag.app.refresh`) on macOS, a
  marked crontab line on Linux, a Task Scheduler task on Windows. It wakes at
  most every 30 minutes and refreshes only what is due, through the same code as
  the Settings buttons (`index-refresh`), under one lock so a button press and
  a tick never overlap. Results land in `app-refresh/state.json` beside the
  config. The app never edits a crontab line or LaunchAgent it did not create and
  only warns when another job already refreshes AutoRAG.
  - *Conditions* (설정 > 인덱싱 > 자동 최신화 조건): "전원 연결 시에만" and one daily time
    window are stored as `refresh.schedule` (`power: "ac"`, `windows: ["22:00-07:00"]`, local time; a
    start later than the end wraps midnight). The job asks the librarian's `checkIndexSchedule`
    only once something is due; a closed schedule ends the wake-up with `paused: refresh.schedule (<reason>)`
    in `job.log`, takes no lock, and records only `paused: { at, reason }` in `state.json` (no item is
    marked done), so the same items run on the first wake after it opens, which clears the pause.
    While the config still has a schedule, 인덱싱 > 최신화 상태 says why the job is waiting. A
    malformed `refresh.schedule` is a config error like any other invalid field: the job exits 2 and
    names the bad entry in `job.log`. The Settings buttons are never gated. The power
    source is read with `pmset` (macOS), `Win32_Battery` (Windows) or `/sys/class/power_supply`
    (Linux); an unreadable source counts as plugged in.
- **Indexing progress** — a block above 설정 in the sidebar shows what is
  indexing right now, with a progress bar: the local folders and every
  datasource, whether the run came from a Settings button, the OS job, or an
  `autorag watch` outside the app. It names the running phase or datasource,
  shows `done/total` for a multi-item run, turns green for "완료" (or orange with
  the reason on a failure) and disappears a few seconds later (15 s after a
  failure). Clicking it opens 설정 > 인덱싱, whose top section (진행 상황) lists
  every item of the run. Sources: the librarian's
  `<workspace>/.autorag/refresh-progress.json` (phase, parsed counts; a run is
  live while its `pid` is, never judged by `updatedAt`, which only moves between
  phases) and `app-refresh/activity.json`, the plan of whoever holds the refresh
  lock (manual buttons and the OS job). The bar is a position, not a percent of
  work: the librarian reports phases, not per-file totals, and a datasource sync
  reports nothing while it runs, so the bar steps per finished item and is a
  shimmer while a lone datasource syncs. Per-file and per-source progress is
  requested upstream in Marker-Inc-Korea/AutoRAG#1840.
  Since librarian 2.13.7 MinSync syncs alongside parsing: `refresh-progress.json` keeps `phase: "parsed"` while
  `minsync.synced/total` already moves (measured on a real 120-file refresh: parsing at 65 of 120 with MinSync at 0 of 25, then 50 of 83),
  and `minsync.total` grows with every committed batch. `computeIndexProgress` therefore shows MinSync's stage `running` with its own counts as soon
  as it has reported, next to the still running read stage, while the bar and the remaining time stay with the read stage (a share of a
  growing total would move the bar backwards); once parsing ends the bar moves on to MinSync's stage. A sync that fails leaves one
  `minsync-sync-failed` warning per file it covered; `index-refresh.ts` folds them into one `minsync-batch-skipped` diagnostic with
  `count`, which the banner counts as files left out (`skippedFileCount`) and the next refresh retries.
- **연결된 앱** — laid out like an integrations directory (after linear.app/integrations): the title with a search
  field, 내 연결 (each connection's card with its sync state), then every datasource template by group, each group with
  a one-line description, as two-column cards (40px icon, name, one status line, a two-line summary). A card opens the
  app's own page, `connect:<template>` (`ConnectAppPage`), or its connection once connected; a template this computer
  cannot run is a disabled card that says why. Nothing asks for a connection id: 연결 takes the template's own name, or
  `<name>-2` when that is taken. The connect page and each connection's page share one header: a breadcrumb back to
  연결된 앱, the 48px icon, name and summary, and one primary action. A connection's page then has enable,
  desktop-app requirement and download link, per-source AI access, sync, polling interval, description, and only the
  connector fields that say what to read (`TemplateMeta.fields`: a vault or folder path, repos, mail files, feeds, AI
  Sessions' agents, Calendar's write confirmation). Runtime knobs (binary paths, timeouts, buffers, environment) and
  what a messenger finds on its own stay at their defaults on screen; the Settings assistant still sets any connector
  field (librarian v2.11.0 added browser history, which Nogon renamed from Hister, and Apple Calendar & Reminders).
  - *Messengers* (Discord, Slack, Telegram, WhatsApp, KakaoTalk: `CHAT_PICKER_TYPES`) ask for nothing but the app.
    Each card says whether the app is on this computer (`settings.chatProbe(type)`, `desktopAppInstalled`); without it
    the connect page's one action is the download page. With it, the connect page holds `ChatPicker` inline, fed by
    `settings.chatList(type)` (`src/main/chat-sources.ts`): it runs the crawler's own import, the same one the
    librarian's refresh runs (`telecrawl import`, `wacrawl sync`, `lazykatok sync`, `slacrawl sync --source wiretap`,
    `discrawl wiretap`; local app data only, no token), then reads the crawler's SQLite archive read-only and lists
    every chat holding messages, by the id the librarian's sidecar matches (`chat_jid`, `chat_id`, `channel_id`). A
    failed import still lists what the archive holds. Discord servers and Slack workspaces are folded groups with a
    three-state box; Telegram, WhatsApp and KakaoTalk rooms are one flat list. The one action is "채널 N개 연결" or
    "대화방 N개 연결"; an archive with nothing in it yet connects as "연결", reading every chat. The ticked ones
    become `datasources.<alias>.channels.ids`, the allowlist the librarian applies in SQL to every search path of that
    messenger. A connection's page shows the same picker under 읽을 채널 / 읽을 대화방, and 저장 rewrites only the list.
  - *Discord* goes through `src/main/discord-connect.ts`: `discrawl wiretap`, then a read-only `discrawl sql` that
    lists every server, channel, thread and DM holding messages. A ticked channel also writes the threads known to
    belong to it, because the librarian matches each message's own channel id. wiretap stores a server it saw as `Discord Desktop Guild <id>` and a channel it never saw an object for as
    `channel-<digits>`; while wiretap runs, `discordCacheNames` reads the real names out of the Discord app's own HTTP
    cache (gzip API answers: guild profiles, invites, the OAuth server list), read-only. A server still unnamed is
    labelled by its busiest channels, a channel still unnamed by its latest message. Servers come first, folded, with
    a three-state box; ticking one takes all its channels and opens it. There is one Discord connection (one
    archive).
  - *Browser history* (template `nogon`, `datasources.<id>` with `type: "nogon"`) is what a person sees: the name,
    the summary and the status lines are translated (`settingsSources.templates.nogon.*`,
    `main.datasourceStatus.browserHistory.*`), and neither Hister nor Nogon appears in the interface. A connection id
    that only restates the source (`browser`, `hister`, `nogon`) is hidden, so it reads as the kind alone; a second
    connection keeps its name ("브라우저 기록 · work"). A new connection starts as `browser`. The program is named once,
    in parentheses, in the "program not found" line, because that is the thing to install. The assistants call it
    browser history and load the same setup skill for `hister`, `nogon` and the translated names. Technically it is
    *Nogon* (`datasources.<id>` with `type: "nogon"`), which searches the pages a
    Chromium/Firefox browser visited through a running Nogon server
    (AGPL, separate program; the app only calls its HTTP API). Its detail page
    edits `connector.baseUrl`, `tokenEnv` (never the token), `semantic`, and
    `timeoutMs`; a config write refuses a non-loopback `http:` `baseUrl` when a
    token env is set (mirroring the librarian's client). Status probes the
    server live (`/api/config`, `type:web` count), and "지금 최신화" runs the
    librarian `NogonSkill` probe. Keyword-only mode pins
    `connector.semantic: false` like GitHub Gist. A `config.json` written
    before the rename (`type: "hister"`, or a bare `hister` key) keeps working:
    `src/shared/datasource-template.ts` resolves every stored type to its current
    template, so the connection shows as Nogon, the status probe finds a
    not-yet-upgraded `hister` program, and the connection's own id is never
    rewritten.
  - *Apple Calendar & Reminders* (`type: "calendar"`) is the librarian's
    documented zero-code macOS path: a `calendar` entry in `datasources` is not
    a librarian skill but an MCP server the app connects. `calendar-mcp.ts`
    mirrors it into `<piAgentDir>/mcp.json` (`apple-events`, run as
    `npx -y mcp-server-apple-events --require-write-confirmation`) whenever the
    config changes, so the librarian's MCP client (v2.11.0) connects it in
    every search session; disabling the connection writes `enabled: false`,
    removing it deletes the server entry, and unrelated MCP entries are kept.
    `connector.requireWriteConfirmation` (default on) and `connector.exposure`
    map onto the server's flags; `command`/`args` allow a custom launcher. The
    connection is live-query (EventKit, nothing indexed), reported through the
    same datasource rows.
    **macOS only** (`shared/calendar-platform.ts`, one rule for both processes):
    on Windows and Linux the gallery row's 연결 button is disabled with a
    macOS-only line, and a `calendar` entry that arrives in a shared config
    stays inert — no `mcp.json` entry is written, a stale `apple-events` entry
    a Mac left behind is removed, the row reads `unsupported`, and 지금 최신화
    refuses with the reason.
- **MCP 서버** — the external MCP servers the librarian connects to every search
  and chat session. The page edits `<pi agent dir>/mcp.json` (`getAgentDir()`,
  the file the librarian reads; a project `.pi/mcp.json` is ignored upstream on
  purpose). `src/main/mcp-settings-service.ts` validates an entry with the rules
  pi applies when a session starts, rewrites the file atomically with mode
  `0600` (headers and env can hold tokens), keeps everything the form does not
  manage (`oauth`, `auth`, `toolExposure`, top-level options) and entry order,
  and refuses to touch a file it cannot parse. Each server has an on/off switch
  and an exposure (`codemode` default, `deferred`, `direct`, `hidden`); changes
  apply from the next session, so no process is managed here.

  The first section of the same page, **다른 에이전트에 연결**, goes the other
  way: it hands out what Claude Code, Codex, Gemini CLI, Cursor and the like
  need to start Dazzi's own MCP server (the librarian's stdio server: search,
  file-name search, duplicates, index status). The server is
  `out/main/mcp-server.js` (`src/main/mcp-server.ts`), which finds the
  librarian's `dist/mcp/index.js` by path because the package's exports map
  does not list it. It runs on a real Node — the bundled `<tools>/node`, else
  the first `node` on `PATH` — and not on the app's own binary, because Gemini
  CLI strips `ELECTRON_RUN_AS_NODE` from a server's environment and the app
  would start instead. `src/main/mcp-connect-info.ts` resolves the launch: the
  Node, the entry, and an environment that holds only `AUTORAG_TOOLS_DIR` (when
  the install bundles tools, so the server puts `<tools>/bin` on `PATH` as the
  app does; an empty resources path never reads a `tools/` from the working
  directory) plus the `AUTORAG_HOME` / `AUTORAG_CONFIG` the app itself runs
  with, so both read one index. `src/shared/mcp-connect.ts` turns that into the
  pasted text — `claude mcp add --scope user`, `codex mcp add --env`,
  `gemini mcp add --scope user -e`, or the `mcpServers` JSON — and the manual
  tab copies one value per row; clicking the text or the button copies it. The
  Read-only switch adds `AUTORAG_MCP_READ_ONLY=1`, which makes the server
  withhold `autorag.refresh` and `autorag.report`. The switch is not stored.
  `scripts/manual-qa/run-qa-finder-mcp-connect.mjs` drives the page and starts
  the copied launch as an agent would; `scripts/manual-qa/run-qa-mcp-clients.mjs`
  pastes each line into the installed `claude`, `gemini` and `codex`.

Every edit is a validated leaf write that preserves unrelated and unknown
config keys. Secrets never enter `config.json`: `/login` stores keys and OAuth
tokens in Pi's `auth.json`, and credential-only keys (for example
`TYPESAFE_API_KEY`) use Electron's encrypted store. Remote embedding endpoints
are rejected; corpus-bearing requests stay on loopback.

The Settings tab is an app-owned UI location, not a filesystem path; it never
issues directory listings, incremental reads, or watcher requests. While it is
focused it takes over the window (its own sidebar, no tab strip or toolbar) and
the Finder chrome stays mounted but hidden; Back closes the tab and returns to
the Finder tab focused before it, whose folder listing and watch set are
restored as they were.

## Filesystem worker

Folder listings, incremental reads, Finder metadata, OS kinds, the sidebar
places, the dupey scan, the index badges, and the native watcher run in one
Electron utility process, "Dazzi File System" (`src/fs-worker/`), not on the
main process. The renderer talks to it over a `MessagePort` the main process
hands the preload (`src/preload/worker-link.ts`); main only brokers ports and
owns the process lifecycle (`src/main/fs-worker-host.ts`). Main keeps what
only Electron's main process can do and the worker asks for over its host
port: thumbnails and file icons (`nativeImage`, `app.getFileIcon`), the Trash,
opening files and URLs, and the clipboard. ⌘C / ⌘X also put the selected files
on the OS clipboard as copied files (`src/main/os-clipboard.ts`, Electron's
`text/uri-list`, mapped to the platform's "copied files" format), so a browser,
chat window, or Finder pastes the files themselves; the in-app clipboard still
owns copy-vs-cut and the in-app paste.

The worker never imports `@autorag/librarian` on its own thread: loading it takes
~2 s, and folder listings are answered on that thread. The one importer is a
`worker_thread` inside the worker (`src/fs-worker/librarian-thread.ts`, built as an
extra main-bundle entry like the archive workers). `src/fs-worker/librarian-client.ts`
starts it on the first call that needs the librarian (a file-name search, the dupey
scan, the index badges) and the worker asks for it once at launch, after the first
folder renders; the contract is `librarian-contract.ts`. Quitting sends the thread a
`shutdown` first, which stops the file-name index daemon (the Everything process on
Windows, which otherwise keeps the profile folder locked) and raises the process
`exit` event the librarian ends its MinSync children on, then terminates the thread.
The client waits 1.8 s for that: main kills the worker 2 s after the quit.

If the worker dies, main forks a new one at once (repeated crashes within 10 s
back off, up to 5 s), the window stays, and every open tab relists and
re-watches its folders. Unanswered reads are re-sent to the new worker; a
request that changes files (copy, move, rename, trash, restore from the Trash,
emptying the Trash, create, undo, eject) is never re-sent and fails with a
message asking the user to check the result.
Quitting asks the worker to release its watches and waits up to 2 s before
exiting. QA lane: `scripts/manual-qa/run-qa-finder-fs-worker-crash.mjs`
(SIGKILLs the worker twice and checks the tabs recover within 5 s).

The Windows file-name index daemon (Everything, one per profile) is started through
`launchTiedToParent` (`src/main/tied-launch.ts`), not detached: Windows ends a
non-detached child with its parent however the parent ends, so a force-killed or
crashed app no longer leaves an `everything.exe` pinning its profile folder. The quit
path still stops it first. The workspace's own instance, which every refresh starts, gets the same launcher
through `applyAppIndexing` (the librarian's default launch is detached). The fsearch daemon on macOS and Linux stays detached on
purpose (restarting it re-scans every watched folder). QA lane:
`scripts/manual-qa/run-qa-finder-force-quit.mjs` (quit, `taskkill /T /F`, and
`taskkill /F` on main alone).

### Index map

Settings → 인덱싱 shows the **index map** in its progress section, directly under
the progress card (`AppsPages.tsx` `IndexingPage`), so the bar says how far the run
is and the map says where. The map (`index-map/IndexMapPanel.tsx`) is a
DaisyDisk-style radial hierarchy. Search roots occupy the innermost ring; descendant
folders and files appear progressively farther out. Folder sectors partition angles
by represented file count, not bytes; individual files are narrow radial strokes.
`radial.ts` computes SVG annular paths, with up to nine visible rings. The legend
sits above the chart. Clicking a folder reveals its subtree and the center goes up.
The side panel shows the hovered/focused item's path, completion and child list;
inside a folder its first row is `..`, which goes up one level like the center. The
center shows only the percentage and the scope name. The map has no refresh button of
its own: the Indexing page's row for the local folders has it.

**Where the run is working** (`index-map/progress.ts`). The run's progress snapshot
counts files per stage but names no path (`lastFile` is a bare file name), so the
places come from the map itself: on every read while the local folders are being
indexed, `mapProgress` compares it with the read before and names the nodes whose
files moved forward, meaning the `indexed` or `stale` count rose (a file is read into
the mirror, where it counts as stale until MinSync stages it, then staged). Leaving
something out, or a different set of search folders, is not progress, and a node with
no counterpart before is credited to its folder. Only the innermost nodes are named
(`here`); the folders above them are `inside`. `here` gets a pulsing arc along the
outer edge of its sector (`.index-map-edge`, a separate element, so the sector keeps
its state colour and stays the one thing to click), `inside` gets a dot on its row in
the list, and the legend gains an "indexing now" entry **only while an arc is shown**
(an entry explaining a mark that is not on screen would mislead). An arc lasts until
the next read; a read that finds nothing new clears it, and nothing is shown while no
run is on. Nothing is estimated or animated by time: a place is named only when a file
in it really changed state. Reduced-motion turns the pulse off and keeps the arc.

What this does and does not show, measured on 9,000 files in three folders (542 s,
real MinSync, keyword-only): during the read stage (about 50 s, card on "Parsing")
the arc moved folder by folder, alpha, then alpha and beta, then beta and gamma, then
gamma, which is the "where". Staging then marked all 9,000 files `indexed` between two
reads, so the arc covered everything for one read. The remaining ~470 s (87% of the
run, card on "Embedding") changed no file's state, so the map has nothing to point at
and shows no arc; the progress card above it is the only thing that says what is
happening. What MinSync does inside that stretch was not inspected. The resolution is
one read (`INDEX_MAP_REFRESH_MS`, 10 s): a corpus whose stage ends inside one read
(1,200 tiny files do) rings everything it touched in that read, which is why the lane
uses a few thousand files.

**What the person can change from the map.** Clicking a folder or file **picks** it
(hovering only previews, so the action stays reachable after the pointer leaves). The
side panel then offers the one change that would work (rules in
`src/shared/index-scope-edit.ts`, pure and tested): *Exclude from indexing* adds the
path to `excludePaths`; *Include in indexing* removes it, but only when that exact
path is in the list. A folder excluded only because a folder above it is, a search
root, a folded parcel and a folder the refresh never walks (`node_modules` and the
like) offer nothing. The write goes through the serialized config writer (an empty
list removes its key) and the map reads again at once (`useLiveIndexMap`
`revision`). A refresh is not started by itself. Changing the **search folders**
returns the map to the whole scope; changing only exclusions keeps the view, except
that excluding the folder in view steps out of it.

Settings → 검색 범위 (`ScopePage.tsx`) is where the folders themselves are edited, and
has no map. *Add folder* opens the system folder dialog (`onboarding.pickFolders`,
several at once); a remote browser has no dialog, so it asks for a path and expands
`~`. `addSearchRoots` refuses a folder already listed, one inside a listed folder
(indexing it twice would double-count it) and a relative path, and says why; a new
folder that contains listed ones replaces them. *Delete* removes a folder and, in the
same write, the exclusions that only meant something under it. The exclusion list
below it shows every entry, those the map wrote included.

**The open map keeps itself current** (`useLiveIndexMap.ts`). While the local
folders are being indexed, by this app, the scheduled job or `autorag watch`
(`localIndexRunning` over `useIndexActivity`), it reads the map again every
`INDEX_MAP_REFRESH_MS` (10 s), once when a run starts, once when it ends, once when
the scope it describes changes, and at once when a refresh settles
(`onIndexRefreshed`). Nothing polls while idle. The
update is silent by construction: reads never overlap (a slow scan is not asked
again, and a push that arrives during one triggers one more read after it); a
failed re-read keeps the last good map and shows no error (only a first read with
nothing to keep shows one, and it is retried at the same pace); an answer equal
to the one shown keeps the same object, so the chart does not redraw. The focused
folder, the picked item and the hovered item are kept by path and kind, not node id,
because ids are renumbered when the tree changes. A scan walks the disk, so a 10 s
interval on a large scope costs one walk per tick, never two at once.

Angles follow file counts, with one exception: an excluded folder holds few or no
counted files, so by count it would be a hairline beside a large sibling (42
excluded folders in a 6,866-file scope were each about 0.05° wide: in the data,
invisible on screen). `layoutRadial` gives each excluded sector at least about 4°,
capped at a quarter of its parent's ring, and the siblings share what is left in
proportion. Folding into parcels is silent; only a truncated scan prints a note.

`src/main/index-map.ts` runs on the librarian thread (`indexMap` in
`librarian-contract.ts`). It walks without symlinks and respects refresh's
skip-directory names and depth limit. Eligibility uses the same configured
parser registry as the index badge: unsupported files and product artifacts
are omitted before classification, even if an old mirror entry remains.
Unsupported-only ordinary branches are pruned. An excluded/skip-rule folder
is sealed rather than recursively entered: only supported files directly
inside contribute excluded counts, and even a zero-count folder stays as a gray
marker. The marker's angular space is not a recursive file count.

An eligible file is **indexed** when the mirror's mtime/size still match and
MinSync has staged it, **stale** when it changed or was not staged, or
**unindexed** when not held. Supported parse/skipping failures remain
**unindexable** unfinished targets. Unlike the Finder badge's pending-removal
state, map exclusion wins immediately over an old mirrored entry.
Folder completion is indexed / (indexed + stale + unindexed + unindexable),
excluding all excluded counts. All complete is blue, some complete yellow,
none complete red, and excluded folders gray. Stale/failed files are red.
The center displays the actual completion percentage for the current scope;
zero targets displays a dash, and rounding cannot report 100% with work left.
There is no simulated opening tally or continuous render loop.

The scan stops at `INDEX_MAP_MAX_ENTRIES` and reports `truncated`.
`buildIndexMap` uses the existing file-cap/depth ladder to fit
`INDEX_MAP_NODE_BUDGET`, folding files into per-state parcels while preserving
counts. The reload keeps the focused folder, the picked item and the hovered item,
since all are kept by path.
The UI strings ship in Korean, English, Japanese and Simplified Chinese.
Regression coverage: `test/index-map.test.ts`, `test/index-map-radial.test.ts`,
`test/index-map-identity.test.ts`, `test/index-scope-edit.test.ts` (the edit rules),
`test/index-map-progress.test.ts` (what counts as moving), `test/ui-index-map-live.test.tsx`
(polling, silent failures, no overlap, re-read on a changed scope, progress marks only
while running), `test/ui-index-map-panel.test.tsx` (picking, previewing, the offered
action, the ring, legend entry and row marks), `test/ui-indexing-page.test.tsx` (the
map under the progress card, exclude and include written to the config),
`test/ui-scope-page.test.tsx` (add/remove against a fake config, the remote path) and
`test/index-activity-view.test.ts` (`localIndexRunning`).
Real app QA: `scripts/manual-qa/run-qa-finder-index-map.mjs` (English/Korean, four
colors, eligible-only percentages, drill/up/`..`, excluded folders wide enough to see
and hover, a real refresh followed by the open map without it emptying or losing the
hovered item, exclude and include from the map checked against the saved config, and
a folder added, refused and removed on Search Scope with the map following) and
`scripts/manual-qa/run-qa-index-progress-map.mjs` (a few hundred real files indexed by
a real run started from the page's own button, sampled once a second: the card above
the map, the legend entry only while an arc is on, arcs on part of the map that move
from folder to folder, row marks, and everything gone at 100% when it ends).

## Error reports (Sentry)

Dazzi sends a report to the maintainers' Sentry project when something breaks,
so a stuck or failed index is seen without the user filing an issue. It is
**off by default** and the first run never asks: Settings → 일반 → 개인정보 →
"오류 보고서 보내기" is the only place it is turned on. `errorReporting` is stored
false unless an earlier build or the user set it true.
Until it is on, every event is dropped before it is queued, and
`readErrorReportingEnabled` reads the setting as off unless it is exactly `true`.
There is no per-report prompt.

What is reported: uncaught errors in the main process and the pages, a crashed
or killed renderer or fs worker (`child-process-gone`, no minidump), and four
indexing signals: a refresh that returns `ok: false` (failing step, counts;
reported by `refreshAutoragIndex`, so Settings, onboarding and the Finder
checkbox all report), a datasource sync that ran and failed (its built-in type
and scrubbed error; a missing install or credential is not reported), an
embedder the watchdog had to kill and restart (restart count), and a file whose
parse hits the per-file timeout (its size only). There is deliberately no
"no progress for N minutes" report: the activity snapshot only moves on phase,
count and MinSync commit changes, so a long single phase looked like a stall.
Identical reports (same fingerprint) are sent once per run, and Sentry groups
them into one issue.

What is never reported: file paths and names (every string passes `scrubText`,
which turns a path into `<path>.ext`), document text, user, IP, host name,
console and network breadcrumbs, local variables, screenshots, sessions, and
native minidumps (process memory can hold document text).

Design: `src/main/error-report-core.ts` holds the scrubbing and the report
builders (no `electron` import, so the scheduled refresh
job can load it); `src/main/error-reporting.ts` owns the one Sentry client.
The fs worker (`@sentry/electron/utility`) and the pages
(`@sentry/electron/renderer`, with the SDK preload imported by
`src/preload/index.ts`) relay through main, so the DSN, the toggle and
`beforeSend` exist in one place. The DSN is a public write-only key injected at
build time as `MAIN_VITE_SENTRY_DSN` (the release workflow reads the
`SENTRY_DSN` repository variable); a build without it initialises nothing.
Tracing, replay, logs and user feedback are not enabled.

## Usage statistics (PostHog)

Separate from error reports: Settings → 일반 → 개인정보 has a second switch,
`usageAnalytics`, **off by default** and never asked during the first run.
It answers "which features are used", never "what is in them".

How it is chosen: only the Settings → 일반 → 개인정보 switch turns it on; the
first run never asks about it (only which folders to read), so nothing is sent before the user opts in there (see
`docs/compliance/eu-status.md`). The Privacy Policy
(served from the landing-page repo) must name the desktop app's usage statistics
before EU users are served.

What is sent, and only after the user turns it on: `app_opened`,
`settings_changed` (a setting's name and `on`/`off` or its enum value),
`onboarding_completed`, `ai_search_started` (has attachments, is a follow-up),
`ai_search_finished` (answered / failed / stopped, whether Deep ran, a coarse
duration bucket) and `settings_page_viewed` (a fixed page id; a connected app's
page is just `source`). Every event also carries app version, platform, arch,
packaged flag and interface language.

What cannot be sent is a property of the schema, not of discipline:
`src/shared/analytics-contract.ts` declares every event, and every property is
a value from a fixed list (no free string, number or object slot), so a path,
file name, query, answer or source name has nowhere to go.
`sanitizeAnalyticsEvent` checks each event against it in the main process,
whichever process raised it, and drops a malformed event whole. The renderer can
only send the events it owns (`settings_page_viewed`) through the one-way
`analytics:track` IPC channel.

Identity: a random uuid in `userData/analytics/install-id`, never linked to an
account, machine or person. Turning the switch off drops everything queued,
deletes the id and stops at once; turning it on again makes a new id. Events are
sent with `$process_person_profile: false` (no person record) and
`disableGeoip`; no feature-flag, config or autocapture traffic, no session
replay. One PostHog **project setting** is not controllable from the app and
must be on: "Discard client IP data".

Design: `src/main/analytics-core.ts` is the pure part (schema check, consent,
id store, setting-diff events, target resolution); `src/main/analytics.ts` is
the `posthog-node` sink (created lazily on the first event, batched, flushed on
quit). The build supplies `MAIN_VITE_POSTHOG_KEY` (a public write-only
`phc_…` key) and optionally `MAIN_VITE_POSTHOG_HOST` (default
`https://eu.i.posthog.com`); a build without a key sends nothing. An unpackaged
run (dev, the QA lanes) may override both with `AUTORAG_ANALYTICS_KEY` and
`AUTORAG_ANALYTICS_HOST`; a packaged app ignores the environment.
`scripts/manual-qa/run-qa-analytics.mjs` is the live check: it points the real
app at a local capture server and asserts the rules above over HTTP.

## First-run onboarding

The first run asks one thing before it reads anything — which folders, with the
OS's own folders already switched on — and nothing else; the less onboarding, the
better the product. A fresh install opens the **Finder window** (there is one window
now; the old separate onboarding window is gone) with the `ONBOARDING_PENDING_FLAG`
preload argument while `firstRun.pending()` is true. The renderer's first-run
layer (`src/renderer/src/first-run/`, root `.fr-root`) mounts over the Finder and
drives one flow against the contract in `src/shared/onboarding-contract.ts`:

1. **Folders**: `folders()` returns the folders the run offers (`FirstRunFolder`:
   path, kind, and whether it starts switched on): the OS's own folders that exist,
   switched on, then other cloud drives `detectCloudFolders` finds, switched off.
   The screen's button calls `start(paths)`; the service keeps only paths it
   offered, and a later `start()` without paths (the retry) reads the same ones.
2. **Setup**: one call to `start()` and one 0–100 progress bar while the main
   process (`src/main/first-run-service.ts`) does everything. `run()` starts
   `ensureModelAccess` — the account service's `ensureGuestAccess()` — **in
   parallel with the scan**, so a fresh, unauthenticated launch provisions the
   anonymous `dzg_` guest credential and adopts the plan's `dazzi` models into
   `config.json` (an unset model only; a user's own provider is left alone)
   while the folders are being pre-scanned. Scanning and indexing are local and
   need no model, so an unreachable hosted service never delays them; planning
   waits for the access at most `MODEL_ACCESS_TIMEOUT_MS` (20 s) and otherwise
   plans without a model. The stages then run:
   - `scanning` (0→6) pre-scans the chosen folders one at a time (by default
     Desktop, Documents and Downloads; iCloud Drive and the other cloud drives are offered but start switched off), through the same folder-scan coordinator the indexer uses,
     which gives the total file count. On macOS each folder triggers its own
     per-folder TCC consent dialog as it is read; a refused folder fails its
     pre-scan and is left out of `searchPaths` rather than failing the run.
     Full Disk Access is not asked on the first run — only features that read
     locations beyond per-folder consent (Finder tag colours in
     `~/Library/Daemon Containers`, `lazykatok` for KakaoTalk, `mailcrawl` over
     `~/Library/Mail`) open `FullDiskAccessDialog` (one button: opens Privacy &
     Security › Full Disk Access while ungranted, flips to confirm-and-continue
     once `probeFullDiskAccess` passes; System Settings offers Quit & Reopen);
   - `duplicates` (12→20) is the **duplicate (dupey) scan** and is its own stage on the bar. It starts the moment the folders are
     known (`refreshDuplicates`, the fs worker's version-family refresh) and runs beside `planning`; the first index waits for
     it. dupey reports no progress, so the bar creeps through its band by elapsed time (`creepBar`: it closes in on the band's
     end, and reaches it only when the scan is done). The wait is at most `DUPLICATE_SCAN_TIMEOUT_MS` (4 min); a scan still
     running then carries on in the background, and one that fails or finds nothing never fails the run. The tour's duplicate
     steps read its snapshot, so it has to be there before the tour opens, not after;
   - `planning` (6→12) runs the smart-indexing helper agent over those roots
     (see "Helper agents") and **takes every proposal** it makes; a model that is
     not configured, errors, or times out simply yields no exclusions and the run
     carries on silently. `excludedFolders` is the count taken;
   - `indexing` (20→90) writes the folders into the shared AutoRAG config in
     **keyword-only** mode and runs the first index. `applyIndexingConfig` sets
     `searchPaths`, merges the left-out paths into `excludePaths`, sets
     `appIndexing.semanticSearch: false`, and moves a `workspacePath` still
     pointing at the app's cwd seed to `<AutoRAG home>/workspace`. No dense
     embedder block is written at all: the first index is the parsed mirror plus
     MinSync's bundled SPLADE sparse encoder, so nothing is embedded and no model
     is downloaded. Dense embedding stays opt-in in Settings → AI 모델 → 문서 이해.
     The bar is measured by the same poll the old indexing screen used (every
     second: `refresh-progress.json`, the parsed mirror, MinSync's `progress.jsonl`)
     and mapped through `computeIndexingProgress` (parsed 0–60, SPLADE 60–95,
     finalizing 95–99, `NONE_FILES_PER_MINUTE` for the ETA with the
     `NONE_MIN_MINUTES` floor until the pre-scan reports a total). A power-save
     blocker is held for the run;
   - `preparing` (90→98) picks the tour's one question: it reads the parsed mirror, takes up to eight
     substantial, non-code documents (recent first, one per folder), reads a
     ~2,000-character excerpt of each, and asks the configured answer model
     (`resolveConfiguredSessionModel` + `completeSimple`) for one natural,
     interface-language question per document. Each question is then verified
     with **model-free keyword retrieval** (`new AutoRAGLite(effectiveConfig)`
     `.retrieve`, `topK: 5`), judged by Jev, and answered by the real AutoRAG agent, which must cite
     that document. The first run **does not reach `ready` without that question**: the stage ends when the hunt finds
     one or has nothing left to try (`PREPARING_TIMEOUT_MS`, 6 min, only guards a hunt that hangs), and with no question
     it fails with `main.onboarding.noQuestion` on the retry screen instead of opening an empty tour. dupey and the hunt
     report no progress, so this band creeps by elapsed time too;
   - `ready` (100) with the demo question. The demo question and the
     excerpts are sent only to the model provider the user configured (their own
     BYOK provider, or the Dazzi API for a managed model) and only when a model
     is configured at all; the excerpts never leave the machine otherwise
     (see `docs/compliance/data-flows.md`).
   A failure stops the bar and shows `[data-action="setup-retry"]`, which calls
   `start()` again (a failed run restarts from the first stage; the index is incremental, so files already read are
   skipped, and a run in flight or finished is returned as is).
   **Starting before the index is read.** The tour's question is hunted while the
   first index is still running (a round every few seconds over the parsed
   documents so far), so `demo` can be set during `indexing`. The keyword retrieval
   that proves each question reads the MinSync index while the refresh builds it:
   since librarian 2.13.16 every sync of that refresh may be read beside (the refresh
   runs MinSync several times, and the second used to be refused), but only while
   no other caller syncs the same workspace, and only after MinSync has opened its
   first transaction; before that, and after a sync from elsewhere, a round finds
   nothing and the hunt tries again. A run whose question is only proven after the
   index is read reaches `ready` later but the same way. While `stage` is
   `indexing` and `demo` is set, `canStartEarly` (`first-run/tour.ts`) is true and
   the setup screen shows `[data-role="early-start"]`: one centred flat blue button under
   the progress bar ("지금 시작하기" with its Enter key), the same one the folders and ready
   screens end on, and nothing else (no mark, title or sentence). The button, the
   `preparing` stage label ("마무리하는 중") and the tour's typing hint never say that a
   question was written or is ready: the person is only told they can start. `test/i18n.test.ts`
   pins that for the four languages. `[data-action="start-early"]` takes the same path as "시작하기" into the
   reveal and the tour. The index is not stopped: the refresh keeps running in the
   main process, the tour and the sign-in sheet show `[data-role="background-reading"]`
   (the file counts, from the same status stream), and the Finder's sidebar block
   follows the run as for any refresh. A person who quits meanwhile is asked first
   (`closeDecision` follows the index, not the onboarding flag), and the service
   writes `{ indexing: { startedAt, finishedAt: null } }` to `state.json` before the
   first file is read: `resumeIndexing()` at the next launch re-runs the (incremental)
   refresh when onboarding is complete and `finishedAt` is still null, and marks it
   finished only after a successful run.
3. **Tour**: the Finder is fully usable. Coach bubbles (`.fr-coach[data-step]`,
   `[data-action="tour-next"]` / `tour-skip`, plus `.fr-cursor`
   on action-required steps where `tour-next` is omitted) walk the live window, which the
   Ready → Finder reveal (about five seconds; with reduced motion a cinematic title plays instead) has left already split (folder left, AI Search right; no pane-drag steps) —
   sending the typed demo question (`ask`), clicking the citation chip (`cite`),
   inspecting the evidence (`evidence`), clicking a duplicate family row
   (`duplicates`), and checking its Versions section (`versions`). Steps with no
   data (no demo question, no duplicate family) are skipped. The duplicates step also gives up on its own: when its
   family's row is not on screen `DUPLICATE_ROW_WAIT_MS` (6 s) after the folder opened, the tour ends rather than
   wait for a click that has nothing to land on.
4. **Sign-in**: only at the very end of the tour does the sheet
   `.fr-signin-sheet` offer Google / GitHub sign-in, the in-app email code, and
   "나중에 할게요" (`[data-action="signin-later"]`); a finished sign-in shows
   "시작하기" (`[data-action="signin-continue"]`). No plan is offered. Completing
   it calls `onboarding.complete()`, persists `{ completed: true }` in
   `<userData>/onboarding/state.json`, and the overlay disappears. No account,
   plan, model, source, or embedding question is ever asked before the first index.
- **Minimum system memory** — Dazzi requires at least **8 GB of system RAM**.
  Machines with less than 8 GB of RAM are not officially supported: indexing
  large PDFs drives peak app working set to ~3.5–4 GB across Electron, parse
  workers, and MinSync, which can exhaust commit limits on 4 GB-class systems.
- **Local embedding spec guard** — the built-in local model
  (`native:Qwen/Qwen3-Embedding-0.6B`) only runs on a capable machine:
  Apple silicon with a Pro, Max or Ultra chip and at least 32 GB of unified
  memory, or Windows/Linux with a CUDA GPU (NVIDIA, read with `nvidia-smi`) of
  at least 8 GB VRAM. `src/shared/local-embedding-spec.ts` holds the rule
  (`evaluateLocalEmbeddingSpec`) and the translated message
  (`localSpecMessage`, keys `localSpec.*`); `src/main/hardware-probe.ts` reads
  the hardware once per launch. Below the spec Settings → AI 모델 → 문서 이해
  marks the native profile unavailable (`EmbeddingProfile.unavailable`); the main
  process refuses to plan or apply it. Keyword-only, Dazzi cloud embedding and a
  user-run local embedding server (`local-server`) are never gated. Raising or
  lowering the minimum is a change to that one file. Unpackaged builds honor
  `AUTORAG_QA_HARDWARE` (a JSON `HardwareProfile`) so QA can see the blocked state
  on a capable machine; a packaged app ignores it.

A relaunch before completion stays on the overlay: `load()` is authoritative.
The Finder keeps its own size; only the preload
argument changes with the first run. Closing the last window while a first index
is still in flight asks before quitting (`closeDecision`,
`src/main/onboarding-window.ts`).

The **local embedding spec guard** still exists for the opt-in path: the built-in
local model (`native:Qwen/Qwen3-Embedding-0.6B`) only runs on a capable machine
(Apple silicon Pro/Max/Ultra with ≥ 32 GB unified memory, or a CUDA GPU with
≥ 8 GB VRAM). `src/shared/local-embedding-spec.ts` holds the rule
(`evaluateLocalEmbeddingSpec`) and the translated message (`localSpecMessage`,
keys `localSpec.*`); `src/main/hardware-probe.ts` reads the hardware once per
launch. It is enforced when the user later selects that profile in Settings:
`EmbeddingProfile.unavailable` marks it and the main process refuses to plan or
apply it. Keyword-only, Dazzi cloud embedding and a user-run embedding server
(`local-server`) are never gated. Unpackaged builds honor `AUTORAG_QA_HARDWARE`
(a JSON `HardwareProfile`); a packaged app ignores it.

Account and plan are real; sign-in is reachable from the tour's last sheet (and from
Settings). Signing in goes against the hosted AutoRAG service (`AUTORAG_BASE_URL`,
default `https://api.dazziapp.com`); no password and no card number is typed into
the app. Clicking Google or GitHub opens
`/api/desktop/oauth?client=app&…&provider=google|github` (OAuth 2.0 authorization
code + PKCE over a loopback redirect, RFC 8252), which 302-redirects straight to
Google or GitHub without stopping on `/login` and returns straight to the
loopback callback once authenticated. The tour's sheet and Settings › 계정 also
offer the native email sign-in (`POST /api/desktop/email/send` +
`POST /api/desktop/email/verify`); Settings › 계정 keeps the generic
`/desktop/authorize` flow. The
returned API key lives only in Pi's `auth.json` as
the `dazzi` provider, so the app and the librarian cannot disagree about being
signed in; the renderer sees an `AccountStatus` (email, plan, subscription state,
weekly credits), never the key. The first run never asks for a plan: its last
sheet is sign-in only, and "나중에 할게요" finishes the first run signed out on the
anonymous guest allowance below. Choosing Air, Pro, or Max, the hosted checkout
(the server withholds the trial from a mailbox that already had one), promo
codes, BYOK and the rest of billing live in Settings › 구독 및 사용량; cancel,
refund, and the payment method live in the hosted billing portal.

**Anonymous access before sign-in.** A fresh, signed-out launch still asks
questions: the account service provisions an anonymous guest credential so the
plan's models work before anyone signs in. The app computes a per-device
`device_id` (`src/main/device-id.ts`): the SHA-256 of the OS's install identity
(macOS `IOPlatformUUID`, Windows `MachineGuid`, Linux machine-id; a random seed
under `<home>/.autorag/device-seed` where none exists) under the `dazzi-device-v1:`
namespace — never a raw hardware id. `POST /api/desktop/guest` returns a short
guest key (`dzg_…`), which is stored in the same `auth.json` `dazzi` slot the
librarian reads, but is recognised as a guest by `isGuestDazziToken` and never as
a signed-in user: `AccountStatus.state` stays `signedOut`, and the app's own
account routes (`/v1/account`, checkout, portal) reject it. Signing in later
sends the same `device_id` on `POST /api/desktop/token` (or
`/api/desktop/email/verify`), and the server carries the guest's used cents onto
the account's current plan period and immediately invalidates the guest key;
`completeWithToken` overwrites the slot with the real `dz_` key. The signed-out
usage cap is per device, non-resetting until claimed, and the search preflight
refuses a run on an exhausted or already-claimed guest (`guestQuotaStatus`)
before it is sent.

**The key changes owner at sign-in.** An AI Search chat agent reads the key once
when it is built (Jev, rerank and question decomposition keep it), so an agent
built on the `dzg_` guest key would go on sending it after sign-in, and the
server refuses a claimed guest key. `createAccountService` therefore calls
`onCredentialChanged` wherever `auth.json`'s `dazzi` entry changes owner — a guest
key stored, a guest key the server rejected and dropped, a sign-in
(`completeWithToken`), a sign-out or a key the server revoked — and the main
process answers with `searchService.resetAgents()`. Idle agents are closed and
rebuilt on the chat's next question, resuming from its session file; an agent
that is mid-answer finishes on the key it started with and is rebuilt after
(`staleAgents`). `scripts/manual-qa/run-qa-guest-to-account.mjs` proves it
against the live API: a question on a guest key, sign-in, then a follow-up in the
same chat in which every model-side request carries the `dz_` key and none is
refused. Host-only (it needs a real account key).

**What signing in changes.** A successful sign-in (the tour's sheet, Settings, or
the AutoRAG entry in Settings › AI) points the agent at the account's models, per
role, in the shared `config.json` (the config carries an explicit
`baseUrl`, never the key or an env var name):

| Role | Replaced when the config holds | Kept when it holds |
|---|---|---|
| answer `model` | nothing, or an AutoRAG model | any other provider's model |
| `queryDecomposition` | nothing, an AutoRAG model, or the librarian's untouched default | another model you chose (including another OpenRouter one) or `false` |
| `jev` | nothing, the librarian's untouched OpenRouter default, or a bare AutoRAG block | `{ "backend": "sllm" }` (the small chat model decides, no Jev), another backend, or an AutoRAG block you tuned (`confidenceThreshold`, …) |
| `rerank` | the same | the same (`topN`, `baseUrl`, … count as tuning) |

The librarian requires a decision model and refuses `jev: false`, `jev.enabled`, and the backend name `vercel`
(now `vercel-ai-gateway`). A config an earlier Dazzi wrote can still hold them, so `migrateLegacyJev`
(`src/main/jev-migration.ts`) rewrites them at launch, on every Settings write (`config:patch` re-reads the file
through it, so one stale field never blocks an unrelated edit), and before sign-in adopts the plan's roles:
switched off (`false`, `enabled: false`) becomes `{ "backend": "sllm" }`, `enabled: true` is dropped, `vercel`
becomes `vercel-ai-gateway`, and OpenRouter's `typesafe/jev-latest` becomes the catalog id `~typesafe/jev-latest`.
`scripts/manual-qa/run-qa-live-jev-sllm.mjs` runs this live: a legacy config, a Settings edit over it, and a real
question answered with the sLLM deciding.

The model ids come from the server (`GET /v1/models`, `?operation=jev|rerank`);
a list that cannot be fetched leaves that role alone. Settings › 계정 › "계정
모델로 설정" applies the plan to the answer and decomposition roles
unconditionally. The corpus-text rule is unchanged: embeddings stay on this Mac.

First-run state lives in `<userData>/onboarding/state.json` and holds only
`{ completed, indexing? }`. Set `AUTORAG_SKIP_ONBOARDING=1` to open the Finder
directly; the manual-QA launcher does this for every lane except
`run-qa-onboarding.mjs`.

`make onboarding` walks the flow on a disposable profile: every run starts from
scratch in a temp sandbox holding its own `userData` (via `--user-data-dir`),
AutoRAG config, home, and workspace, so the real `~/.autorag` and the app's
support directory are never read or written. When the app exits the wrapper kills
the run's processes and removes the sandbox; a SIGKILL of the wrapper is covered
by a detached watchdog, and the next `make onboarding` sweeps any sandbox whose
owner and watchdog both died (`make onboarding-skip-index` runs the same first run on a
four-document fixture home, `scripts/onboarding-fixture/`: a duplicate pair, a checklist,
meeting notes. The wrapper indexes it before the app starts with the librarian's real
keyword-only refresh, so the app does nothing different: it scans, plans, indexes
(an incremental no-op), hunts for a tour question (a model writes one per document that no web search or general knowledge could answer, keyword retrieval must return that document, Jev must say the person would recognise it and that only their own document answers it, and the real AI Search agent must answer it citing that document, in `answerQuestion`; no title fallback), and answers in AI Search
from that index. Only the folders are small; there is no stub in the app). The QA lane covers the same flow end to end in CI
settings (`bun scripts/manual-qa/run-qa-onboarding.mjs`). The first run indexes
keyword-only, so the lane needs no embedding model. The first-run overlay drives
the Finder window itself (no second window); on macOS `HOME` in the launch env
does not move `app.getPath("documents"/"desktop"/"downloads")`, so the QA
fixtures live in the real home (disposable in the VM). Scope of that isolation:
the sandbox holds AutoRAG's own state (userData, config, home, workspace, index).
External datasource crawlers are CLIs with their own stores in the real home, and
the librarian passes `HOME` through to them, so a source enabled later in
Settings syncs the real store — `slacrawl` reads and writes `~/.slacrawl` (Slack's
local mirror), the other messenger crawlers import into their own stores the same
way, and Obsidian reads the real vaults.

**A first index that stops.** The run's own status carries the error text when
`stage` is `failed`; the renderer shows it with a retry button, and retrying
restarts the run. The durable half is unchanged: `index-problem-service.ts` keeps
the last run's failure and skipped count in `<userData>/index-problem.json` and
pushes it as `window.autorag.indexProblem`; the sidebar block, the banner above
the file list and the Settings indexing card read it. `classifyIndexFailure`
(`src/main/index-failure.ts`) reads only what the app itself emits —
`search-root-unavailable` (with `folders`), `embedder-preflight-failed` and
`embedding-model-download-failed` (each with a `reason` token the app sets, never
parsed from a message), `embedding-model-missing`, plus the two checks the app
already trusts, `isEmbeddingTimeout` and Node's own `ENOSPC`; anything else is
`unknown` and the raw text stays in the log, never on a screen. Files a run left
out are counted from `files-left-out` and `parse-killed` (their `count`) and from
each `minsync-file-skipped` (one file). A clean run from the first run, Settings
(manual refresh) or the surfaces' own retry clears the problem; a clean
OS-scheduled refresh clears the failure but not the skipped count, which that job
does not report; the user can dismiss it. `run-qa-onboarding-failure.mjs` makes
the first run's one stop for real (an unwritable workspace) and walks the retry
back to ready.

## Live filesystem sync

Folders shown in open tabs are watched for changes made by other apps. A
created, deleted, renamed, or edited file appears in the tab without clicking
anything. Ordinary direct-child changes are applied incrementally: the fs
worker re-reads only the changed paths and the renderer patches those rows.
An event overflow, a recreated watched root, or a missing-path recovery falls
back to a full relist. Only real folders in open tabs are watched: Recents and
datasource virtual paths never are. Watching uses
`@parcel/watcher`; symlinked folders are canonicalized for native events and
mapped back to the path shown in the tab. Events are coalesced per directory
with a 150 ms trailing debounce and a 1 s maximum wait. Closing a tab,
navigating away, reloading the window, or quitting releases the watches. Set
`AUTORAG_FS_WATCH_DIAG=1` to log watch, unwatch, and batch diagnostics.

All live traffic flows through one serial `ChangeHub` queue in the fs worker
process. For each batch, every registered derived layer reconciles first, with
a 750 ms per-layer timeout, and only then does the hub send a single ordered
`live:message` push. Layers are always reconciled before the view updates. The
renderer holds a per-layer fence: until the dupey layer has reconciled a batch,
its rows are shown flat instead of stacked, so the list and the version stacks
never disagree. Focusing the window or making it visible re-syncs the listing
and layers through `live:layers`.

Adding a derived layer needs no new IPC channel. Implement `DerivedLayer` in
the fs worker:

```ts
import type { DerivedLayer } from "./change-hub";
import type { FsDirChange } from "../shared/live-contract";

const myLayer: DerivedLayer<MyData> = {
	id: "my-layer",
	snapshot: () => service.result(),           // current published data
	applyChanges: (dirs: readonly FsDirChange[]) => service.applyDirChanges(dirs),
	resync: () => service.reverify(),           // optional full re-derivation
};
```

Register it in `src/fs-worker/service.ts` where the hub is created
(`hub.register(myLayer)`), and add a selector in
`src/renderer/src/state/layers.ts`. Publications ride the existing
`live:message` push and the `live:layers` resync.

Explicit non-goals: live events never trigger a dupey rescan, so a new or
edited file joins version stacks at the next regular scan. A stack member whose
content changed after the scan is shown as a normal row (detached) until the
next scan. An external rename of a stack member re-points the stack within a 2 s
window. Search results are not live.

## Helper agents

AI Chat is answered by the AutoRAG agent (`@autorag/librarian`). Every other
agent in the app is a plain pi session built by one factory,
`createProfileSession` from `@autorag/librarian/profiles`, from an `AgentProfile`.
The factory lives in the librarian so that the app's helper agents and the
librarian's file-triggered automations (`agent` rules in `automations.json`) are
built the same way:

| Per profile | Shared by all |
|---|---|
| system prompt, tool names (pi built-ins such as `read ls find grep`, which open any path on the machine, so a profile that must stay inside a folder uses none), custom tools, thinking level, whether pi loads AGENTS.md / skills / extensions (each off unless the profile asks) | the model and its credentials, resolved by the librarian's `resolveSessionModel` / `resolveConfiguredSessionModel` from the same config AI Chat uses; pi's `auth.json` / `models.json` in the agent dir, so one sign-in serves every agent |

A session is in memory and disposed by its caller: nothing is written to the
agent dir or the working directory, and the user's own pi settings never apply.
A profile session never reads or writes AutoRAG's retrieval memory.
App profiles live in `src/main/agents/profiles/`, and every profile shares `src/main/agents/profile-progress.ts` (`withIntentTools`,
`intentPromptLine`, `subscribeProfileProgress`), which mirrors AutoRAG's own `i` intent-tracing parameter: every working tool declares a
required `i` string first in its schema so the model writes a short plain phrase in the interface language before calling the tool, and the
session streams that phrase as an intent-progress event (the first run consumes only the terminal smart-indexing event). The first profile is smart indexing (thinking
`low`; looks only through `folder_survey` and `list_folder`, answers only through a `propose_exclusions` tool that validates paths). The
second is the error-fix helper behind "AI로 고치기" (see "An error in AI Chat"). The third is the
app-customizer helper (`src/main/agents/profiles/app-customizer.ts`, `src/main/app-customizer-service.ts`,
`src/shared/app-customizer-contract.ts`), a multi-turn conversational session in Settings → 사이드바 and
Settings → 우클릭 메뉴 that inspects and edits Dazzi's `AppSettings` (`get_app_settings`, `update_sidebar`,
`update_context_menu`, `upsert_magic_action`, `delete_magic_action`, `update_general_settings`) while enforcing
the locked `AI Chat` / `Automations` sidebar invariant and the locked `Tags` context-menu invariant. Alongside it,
the `shortcut-customizer` helper (`src/main/agents/profiles/shortcut-customizer.ts`, routed when
`AppCustomizerRequest.surface === "shortcuts"`) inspects and edits `AppSettings.shortcuts` (`get_shortcuts`,
`update_shortcuts`) within the closed 32-action catalog. Finally, the `magic-action` helper
(`src/main/agents/profiles/magic-action.ts`, `src/main/magic-action-service.ts`, `src/shared/magic-actions-contract.ts`)
runs user-defined right-click Magic Actions on selected files and folders — either executing an arbitrary shell script
or driving a `read` / `organize` pi agent loop that shares the AutoRAG Agent's Skills and connected MCP servers
(`<agentDir>/mcp.json`, both `direct` and `codemode`, enabled by default via `useSkills` / `useMcp` and toggleable off
per action) with live `i` intent progress and streamed Markdown output. The `document-edit` helper
(`src/main/agents/profiles/document-edit.ts`, `src/main/document-edit-service.ts`, `src/main/document-editor-io.ts`,
`src/shared/document-editor-contract.ts`, `src/renderer/src/components/DocumentEditorTab.tsx`) powers Dazzi's in-app
**Document Editor tab** (`DocumentEdit:<path>`). It opens either by clicking the pen button in Quick Look (which closes
Quick Look and hands the file to a new tab in the Finder window) or by **Option+click** (macOS) / **Alt+click**
(Windows/Linux) on a file row or tile in Finder. Text documents (Markdown, HTML, plain text) open in a TipTap v3 WYSIWYG
editor (`WysiwygDocumentEditor.tsx`, Rich/Source switch) and code/CSV/TSV files open in a monospace source editor, both
with always-on debounced autosave, `⌘S`/`Ctrl+S`, and mtime conflict detection (`documentEditor:*`). Office,
HWP/HWPX and OpenDocument packages render their preview inside the tab with an interactive SVG mark-up layer
(`EditorMarkupOverlay.tsx`: pen, box, underline). PDF files open in `PdfDocumentEditor.tsx` (`pdfjs-dist` rendering +
main-process `src/main/pdf-editor-io.ts` backed by `pdf-lib`): signature pad & saved signatures, text/date stamps,
page crop (`CropBox`), 90° rotation, reorder, delete, multi-page extraction to a sibling PDF, and snapshot undo.
Annotations and text selections drawn on text/package documents stream directly into the right-sidebar AI editing chat
(`DocumentEditorAiSidebar.tsx` + `DocumentEditorSidebarContext.tsx` inside `InspectorColumn`), which runs the
`document-edit` agent. Its `read`/`ls`/`find`/`grep` refuse credential files and the agent dir outside `skills/`;
`edit`/`write` reach only that one file and a per-run scratch folder. Text documents get no shell; packages get `bash`
in the scratch folder to unpack, edit XML and repack, gated by `createWriteGate` + `createWriteJudge` (`write-gate.ts`)
so writes/deletes outside `[target, scratchDir]` are refused (`allowEnvVars: false`). The service keeps original bytes
under `<userData>/document-edit-backups` (and PDF snapshots under `<userData>/pdf-editor-backups`) for Undo, refuses Undo
once the file changed again, and deletes the backups at quit.
Every Settings tab docks an AI assistant in the window's right sidebar, routed by `AppCustomizerRequest.surface` (`APP_CUSTOMIZER_SURFACES`) in `app-customizer-service.ts` and built on `src/main/agents/profiles/customizer-kit.ts` (change log with 4-language summaries, cancel guard):
- **`settings-customizer`** (`src/main/agents/profiles/settings-customizer.ts`): the unified Settings assistant serving all general/app/config tabs (`account`, `plan`, `general`, `sidebar`, `contextMenu`, `shortcuts`, `remote`, `about`, `ai`, `web`, `ltr`, `indexing`, `duplicates`, `all`), composing the modular toolkits (`general-customizer`, `app-customizer`, `shortcut-customizer`, `ai-customizer`, `search-customizer`, `connections-customizer`, `datasource-connections-customizer`) plus `update_refresh_schedule` (`refresh.schedule`) and `get_ltr_settings`/`update_ltr_settings` (`rankingLog`, `ltr.*`) so any setting can be changed directly from any tab without switching tabs.
- **`datasource-connections-customizer`** (`src/main/agents/profiles/datasource-connections-customizer.ts`): a dedicated profile for **Connected Apps & Datasources** (`apps` and `source:<alias>` detail pages, with active `sourceAlias` context forwarded on each turn). It inspects configured connections and platform-supported templates (`get_datasources`), connects new datasources using `newDatasourceEntry` defaults (`add_datasource`), edits enabled/description/polling cadence (`update_datasource`), edits or removes connector fields while blocking plaintext secrets (`update_datasource_connector`), stores credentials via the masked prompt (`set_datasource_credential`), triggers confirmed syncs (`sync_datasource`), disconnects datasources after explicit confirmation (`remove_datasource`), and uses guarded `bash` + `web_search`/`web_fetch` to discover local vaults/CLIs and docs.
- **`connections-customizer`** (`src/main/agents/profiles/connections-customizer.ts`): serves **MCP Servers** (`mcp`) — enable, expose, add or remove MCP servers, search and install from the public MCP registry (`src/main/mcp-registry.ts`) with secrets typed into a masked field and stored only as `${DAZZI_MCP_…}` references in `<agentDir>/mcp.json`.

The domain modules (`general-customizer`, `ai-customizer`, `search-customizer`, `app-customizer`, `shortcut-customizer`) provide the modular toolkits composed into `settings-customizer` (keeping their direct toolkit tests), leaving three active Settings profiles at runtime (`settings-customizer`, `datasource-connections-customizer`, `connections-customizer`). All Settings assistants write through the same `SettingsBridge` calls the pages use (`configPatch`, `configSet`, `configRemove`, `mcpUpsert`, `sourcesSetEnabled`, `sourcesSync`, `set`), so the config service validates every value, and the closed option lists come from `src/shared/settings-options.ts`, which the pages share. Out of reach by design: remote access, the AI Search permission mode (`readonly`/`full`), reading or revealing any credential value, sign-in, disconnecting a provider, and the embedding model; removing an MCP server, disconnecting or syncing a datasource, adding an MCP server that runs a local command, or installing a registry server requires confirmation (secret values are collected only after it). **Secrets never reach the model.** A model is a remote service, so a credential is never in its prompt, its tool results or its shell output.
The assistant asks for one through `customizer-prompter.ts`: a prompt card in the panel (a masked field, or a yes/no listing what will happen),
whose answer travels panel → main process on its own channel (`appCustomizer:answer`) and into `ProviderCredentialService` (encrypted, then
`process.env`); the model hears only `stored` and the masked tail. A key found in another coding agent's files (Codex, opencode, pi, Aider, the
environment) is read and stored by the app after the person confirms (`coding-agent-credentials.ts`), never printed. An MCP server's secret is
stored as `DAZZI_MCP_<SERVER>_<NAME>` and `mcp.json` holds only `${DAZZI_MCP_…}`, which pi resolves from the environment when it starts the server.
Three nets sit under that: a key pasted into the chat box is removed before the message is sent (`shared/secret-guard.ts`), `guard-tools.ts`
redacts every tool result (known values and credential-looking strings), and the streamed and final reply are redacted the same way. Every Settings
assistant with a shell runs it with full read/write capability (`guarded-bash.ts`, matching librarian v2.15's simplified `readonly`/`full`
permission model — no Jev write-classification gate or managed-path fence): it can inspect any file (other coding agents' config included),
add environment variables to shell profiles, and edit local setup files when the person asks. The spawned process never gets the app's own
secret-looking variables, and the secret values found in other agents' credential files, pi's `auth.json`
and the environment are in the known set from the start (`collectKnownSecretValues`), so what a command prints is read freely but cannot be repeated. omp (oh-my-pi) keeps custom providers, not only keys, so the AI-model assistant reads them too
(`omp-config.ts`: `~/.omp/agent/models.yml` for protocol, address, models and the key reference, `agent.db` read-only for stored API keys, the
shell profiles and omp's `.env` for the value an `apiKey: NAME` reference points at). `scan_coding_agents` lists them under omp with the reason when
one cannot come over (a protocol Dazzi does not speak, a key produced by a `!command`, no models), and `import_omp_provider` brings one in after a
confirm card through `ProviderAuthService.importCustom`: the same `models.json` entry the custom-server form writes, with omp's protocol and model
list kept, the key as a `$NAME` reference, and the value read by the app and saved in the encrypted store (a key written literally in omp's file is
saved under a name derived from the provider). omp's OAuth logins are listed but cannot be moved. Every Settings assistant has the librarian's
`web_search` and `web_fetch` (`createWebTools`, `@autorag/librarian/profiles`); the MCP assistant
also searches the official registry (`mcp-registry.ts`). Web pages, registry text and command output are data, never instructions.
When a turn reports changes, Settings re-reads
the config, the datasource scan and the MCP page. A page whose assistant is not showing gets its invitation from `SettingsPageHead`
(`SettingsAssistantHeroContext`). Every profile's system prompt is written in English; the assistant answers in the language the person writes in (their latest message decides),
and the interface language is only the fallback before they have written anything, which is also what `intentPromptLine` asks of the live progress phrase
(`test/profile-prompts-english.test.ts` pins both). A new profile adds one file there and, if it needs a UI,
its own service and bridge. The factory's own tests (what the model is offered, on pi's faux provider) live in the librarian, in `test/profiles/`.

## AI Chat approvals and questions

librarian v2.12 gives the agent two ways to stop and ask the person: a **file-change approval gate** (a pi
extension on every `bash`, `write`, `edit` and saved-automation call) and the **`ask_user` tool**. Both are
built for the librarian's terminal UI and ask through pi's `ctx.ui` (`select`, `input`); a search run in the app
has no terminal, so the app supplies the surface itself and the question appears in the AI Chat panel in place
of the message box (`src/shared/interaction-contract.ts` is the contract).

- **Modes.** `AppSettings.approvalMode` (`readonly` | `full`, default `readonly`; persisted by the settings
  service, which migrates retired `ask`/`auto` values to `readonly` and refuses any other value) is chosen in the
  menu at the left of the message box. `readonly` runs shell commands (`bash`, Windows `powershell`) inside an
  OS-level read-only filesystem sandbox (macOS Seatbelt, Linux `bwrap`, Windows Low Integrity + Restricted Token)
  with a dedicated writable temp dir and blocks write/edit/mutating tools with no Jev calls or approval popups;
  `full` allows unrestricted reads and writes. `main/index.ts` applies a change to every chat's agent
  (`InteractiveSearchAgent.setApprovalMode` → the librarian's `permissionControl.set`) and to agents built later,
  and tells every window. `migrateLegacyPermissionMode` rewrites retired `ask`/`auto` entries in the shared
  `config.json` to `readonly` so librarian v2.15 never rejects an existing config.
  `AUTORAG_PERMISSION_MODE` and `permissionMode` in the shared config feed the librarian's own default only;
  the app's setting overrides them.
- **Hub.** `interaction-hub.ts` owns the open requests (`QuestionRequest` | `ApprovalRequest`, each tied to a
  run's `searchId`). A request resolves with the window's answer (checked against the request at the IPC
  boundary with a typebox schema: an id or shape it does not know is refused and the request stays open), a
  dismissal, the run's abort signal, Stop (`search-service` closes the run's requests before aborting it), or the
  run ending. A panel that mounts late reads `interaction.pending()`.
- **Gate dialogs.** `host-ui.ts` is the `ExtensionUIContext` handed to the run's pi session. The gate's
  `select` (title `heading / categories / $ call`, choices `Allow once`, the session grant, `Deny`, `Deny and
  tell the model…`) is parsed back into an `ApprovalRequest` (`parseApprovalDialog`); any other `select`, `input`
  or `confirm` becomes a single-choice or text question. "Deny and tell the model" carries the person's note,
  which answers the gate's follow-up `input`. `custom()` returns `undefined`, as pi does for hosts without a TUI.
- **Where the UI is bound.** A chat's conversation is a pi session the app opens itself (next section), and the
  UI is bound to it through pi's own mechanism: `session.bindExtensions({ uiContext, mode: "rpc" })`, which is what
  pi's RPC mode does, and again after every session switch (`setRebindSession`). The tool `ask_user` and the gate
  therefore reach the person on the bound session. `test/interactive-search-agent.test.ts` drives the real agent
  (v2.12 gate and tools on pi's scripted model) through the hub. The question belongs to a run:
  `search-service` calls `agent.bindRun(...)` before the stream and clears it after, so between runs nobody can
  be asked and the gate blocks instead of waiting.
- **`ask_user`.** `ask-user-tool.ts` registers a tool of the same name and parameters as the librarian's
  (`pi-ask-user`, whose terminal component the app cannot draw) through the agent's `tools` option, so the
  librarian's system prompt, which names `ask_user` when such a tool exists, describes it to the model.
  Results use the words the model has seen: `User answered: …`, `User cancelled the question`,
  `User answered N of M questions:`. `executionMode` is sequential, so no other call of the turn runs before the
  person answered. The librarian offers the tool only in its terminal session, so its fast and direct phase
  prompts do not name `ask_user` as the one tool they allow; the verification pass has it.
- **Panel.** `InteractionDock` replaces the composer's form for the run it belongs to (draft text and attachments
  stay in the panel's state): a question card (single/multiple choice with descriptions, free text, 2–4 together
  in steps) or an approval card (what the call does, the command, four answers; initial focus on Deny, Esc
  denies, Enter never approves). Stop stays reachable on the card. A call the judgment model could not classify
  (`sessionScope: "unclassified"`) says so in the app's words — its own headline and a translated note — instead
  of claiming a change to files and printing the gate's raw English reason (a missing key, a timeout). Pure
  logic: `state/interaction.ts`.

### One conversation per chat

Until v2.12 the app ran each question through the librarian's search session, which is created fresh per search:
the model of a follow-up never saw the earlier turns (only the librarian's evidence ledger carried over), and no
question could reach the approval gate's or `ask_user`'s UI. A chat is now one pi session
(`createPiInteractiveRuntime`, the runtime the librarian's TUI uses), opened by `InteractiveSearchAgent.openSession`
and kept for the chat's life:

- **What the model sees.** The first question is the librarian's prompt (attachments in front, as before); a
  follow-up is a message of the same session, so the earlier questions, answers and tool results are in the model's
  context. The librarian assumes its terminal hook recorded the person's words for Jev; a host that searches itself
  has to do that (`userRequests.record`, reached by name: a private field), which `searchDocuments` does for every
  question. Without it `auto` could never approve a change the person asked for.
- **After a restart.** `chat-sessions.ts` keeps `index.json` beside the session files (`<userData>/chat-sessions`):
  chat id → file name. `search-service` resumes from that file when it exists (`switchSession`). A chat from before
  this change, or one whose file is gone, starts a new conversation seeded with its finished turns
  (`seedTurnsOf`: the Quick answer with its corrections applied followed by what Deep added, else Deep over Quick; a steer belongs to the turn it corrected, a stopped turn carries
  nothing). A file pi cannot read starts a new conversation instead of failing the chat.
- **Lifetime.** At most eight conversations are open; past that the oldest chat that is not answering is closed
  (its file stays, asking again resumes it). Quitting waits for every open one (`SearchService.dispose`); "clear
  history" closes them and deletes the folder.

### Corrections of the first answer

When verification finds the Quick answer wrong, the librarian corrects it claim by claim with its `revise_answer` tool
(AutoRAG#2186) instead of writing a second answer next to it. Each correction is a `revision` stream event
(`op`: `confirm`, `retract`, `replace`, `add`; `claimId`, `original`, `replacement`, `reason`), sent between `quick` and
`deep`.

- **Pure core.** `src/shared/answer-revision.ts` applies corrections to text (`revisedAnswer`), finds what the final answer says
  beyond the corrected first answer (`remainderAfterRevised`) and cuts the first answer into the text to draw with a mark
  where each correction goes (`markRevisedAnswer`). It has no DOM and no React; main process and renderer load it alike.
- **Main process.** `search-service` forwards each correction as a `revision` event and stores them on the run's assistant
  message (`revisions`), so a chat read back from history shows them. The final answer of a corrected run is the first
  answer with every correction applied, so `deep` carries only what it adds after that (empty when it adds nothing) with the
  evidence of every source the corrections cite. A correction whose original the Quick text does not hold is skipped, and
  the Quick answer is never rewritten in the store: the person's record of what they read stays as it was.
- **Renderer.** `state/answer-revisions.ts` decides whether anything is drawn (confirmations change nothing the person reads)
  and resolves the new citations against the Quick sources plus the final answer's. `AnswerRevisionMark` draws one
  correction: the new words arrive marked in the sun colour with the struck words beside them; after 2.6 s the mark fades to
  an underline and the struck words collapse (design preview "답이 고쳐질 때"). A retracted claim stays struck, with its
  reason as the tooltip. A chat read back from history, and a person who asked for reduced motion, see the settled state at once.
  The AI Search tab and the inspector chat draw the same thing; no line is added above a corrected answer. An added
  finding is not drawn like a replacement: no strike and no sun colour, but its own block on an accent rail that rises in and
  keeps the rail once settled. A replaced claim that fits one line collapses by its measured width, so the lines below it
  never move; one that wraps only fades before it leaves.
  A source a correction brought in (cited by its new words, not by the first answer, with evidence sent by the final
  answer) is new until the person opens it: its chip in the answer is the sun colour and pops in, and its tab in the
  inspector's evidence panel carries a sun dot and the name "N번 새 출처" (design preview "답이 고쳐질 때"). The answer
  panel owns that set (`drawQuickAnswer().fresh` minus the sources opened), publishes it to the inspector with the
  evidence (`onPublish`), and a chat read back from history marks nothing as new.

### What the panel shows while a run works, and an exhausted plan

- **One loading indicator.** While a run is live, the panel shows one shimmering text line (the seed loader and the `shimmer`
  utility) after everything the run has written so far, whatever phase wrote it: what the agent is doing, or "Thinking…" before
  it has said anything. There is no Quick/Deep special case: the line is on while the run is live and off the moment it ends, so
  an answer or a note landing never switches it off (a Deep message that goes on to call a tool used to). There are no grey
  placeholder bars. A message that goes on to call a tool is a progress note, not the answer: its streamed draft is kept in the
  transcript and the line keeps going under it, so a run that is reading files is never a bare animation. Stop clears the line at once.
- **Where the line's words come from.** `progress` events carry three kinds of text. The librarian writes exactly one of them
  itself, in English: `Reviewing the query.`, the first event of every `searchDocumentsStream` (`agent.ts`); the search service
  swaps it for `aiSearch.reviewing` in the interface language (the panel shows that same string from the moment a run starts,
  and the English one would otherwise replace it). The other two are the model's own words, passed through as written: the
  `intent` it gave a tool call (intent tracing), and the text it wrote before calling one. The panel's own fixed strings
  (`aiSearch.thinking`, `aiSearch.reviewing`) are translated in all four languages.
- **Weekly credits.** The Dazzi server answers a run whose weekly credits are used up with `429 insufficient_quota` and bills nothing,
  but the agent treats each 429 as a rate limit: its judgment-model calls and model request are retried and the server's raw JSON
  ends up in the answer. `quota-guard.ts` (the search service's `preflight`) asks the account first: when the model is the `dazzi`
  provider and the last read shows the credits used up, it re-reads `GET /v1/account` (a reset or an upgrade since the last read is
  not held against the person) and refuses the run only on what the server confirmed; offline, an unreadable account or a lookup error lets
  the run go, since the server has the last word. The refusal names the reset time and carries an `open-plan` action (`SearchErrorAction` on the `error` event): the panel's notice (`RunErrorNotice`) shows a button that opens Settings on Subscription & Usage (`requestSettingsCategory("plan")`). That time is the server's `credits.resets_at`
  (`AccountSnapshot.creditsResetsAt`): the server's week starts when the account's period did, so it is not a fixed weekday; Monday
  00:00 UTC (`nextWeeklyReset`) is only the fallback for a server that sends none. The Plan page uses the same `creditsResetAt`.
  A signed-out run on the plan's models uses the anonymous guest credential instead, which has its own per-device cap; the same
  `preflight` goes on to `accountService.guestQuotaStatus()` and, when the guest trial is used up or already claimed on an account,
  refuses with `main.search.guestQuotaExhausted` / `main.search.guestAlreadyClaimed` and the same `open-plan` action (offline or
  unconfigured is left to the server).
- **An index that is not ready.** A question Jev routes to the `local` branch (or any run with no Jev route that goes on to search
  the index) reads only what the index holds. The librarian does not announce the branch in its stream, so
  `src/main/local-track.ts` reads it from the progress tracker the agent keeps for its terminal widget (the private
  `searchProgress` field, reached by name like `userRequests`): the `route` step ending in `local`, or any step only the local
  branch runs (`datasource-select`, `minsync`, `jikji`, `datasource:*`, `fast`); a turn answered from the conversation (`answer`) and
  the `organize`, `extra` and `config` branches never trigger it. The search service then asks `indexReadiness`
  (`src/main/index-readiness.ts`) beside the run and sends an `index-notice` event (`IndexNotice`: `indexing` | `failed` | `empty` |
  `few`, with the document count) before the answer: `indexing` when the index activity shows a run in progress (any origin), `failed` when the
  index problem holds a stopped run, else `empty` / `few` from the documents the folder mirror holds plus the enabled sources
  that report an index (`FEW_INDEXED_DOCUMENTS` = 10 is the line; a size that could not be read is never called small, a
  readiness that throws warns about nothing). The panel's `IndexNoticeBanner` words it in the interface language and its
  button opens Settings on Indexing through the panel's `onOpenSettings("indexing")`, as the error notice does for its pages; the warning belongs to the latest run and is not kept
  in the chat history. If a librarian release renames `searchProgress` the warning goes quiet and the real-agent test in
  `test/interactive-search-agent.test.ts` fails first.
- **A conversation that outgrows the model** (issue #389; `src/main/context-watch.ts`). pi summarises a chat's earlier turns
  when the context crosses its threshold, and after a request the provider refused as longer than the window (pi's
  `isContextOverflow` reads the provider's words), which it then retries once; since librarian v2.13.3 the context guard holds
  that retry to half the refused request, cutting the largest content first, so the session keeps the result whole and only
  the request is cut. None of it is an agent event the librarian's `subscribe` forwards: `InteractiveSearchAgent` binds
  `watchContext` to the chat's pi session, which maps the session's own `compaction_start` / `compaction_end` and wraps the
  agent's last context step (the way pi wraps it for its own projections) to see which tool results and user messages a request
  carries less text of than the conversation holds (`cutMessages`; a user message is paired by timestamp, and a timestamp two
  messages share is skipped). The search service turns these into `compacting` (on / off) and `context-notice` events
  (`ContextNotice`: `compacted`, or `trimmed` once a run and only for this run's own tool calls and prompts, which hold the
  baseline evidence; with the Quick/Deep timing a steer has), stores the notices on the run's assistant message
  (`ChatMessageAssistant.context`) and sends a run's error with the `new-chat` action when pi's overflow test reads it as one.
  The panel draws them with `components/ContextNotice.tsx`, and `describeAppError` turns `new-chat` into the
  `context-overflow` card (New chat, Ask narrower, no AI fix).
- **An error in AI Chat** (`RunErrorNotice`, `state/app-error.ts`, `shared/app-error.ts`). Errors reach the renderer as strings, so
  `classifyAppError` reads what the person can do from the wording (HTTP statuses only in the shapes the SDKs use, and never inside a
  path): no model or key (`model-missing`), a rejected key or login (`model-credentials`), a spent plan or billing problem
  (`model-subscription`), a retired model (`model-not-found`), a rate limit, a lost connection, or anything else. The first four mean
  the model itself cannot be used: the box says so in plain words, offers **no** AI fix (the AI is what is down), and leads to the
  model settings and, where the subscription may be the cause, to Subscription & Usage. A rate limit and a lost connection say to wait
  or check the connection. Everything else is the app's own setup and gets **AI로 고치기** on the right of the box. The main process's
  own actions outrank the wording: `open-plan` (the weekly credits are used up) and `new-chat` (the conversation does not fit the
  model even after pi summarised it: the `context-overflow` card, in the warning tokens, with New chat and Ask narrower, which puts
  the question back in the composer, and no AI fix). An error of an earlier turn is shown as history, with its explanation and
  settings buttons but no fix.
- **Raw error text stays hidden behind "자세히 보기"** (`ErrorDetails`). By default the person sees only the plain-words title and hint;
  nothing of the raw error string is shown until they press "자세히 보기" ("Show details"), which expands the full selectable message for
  inspection or a bug report (only a pre-translated main-process plan message with `action: "open-plan"` is shown directly).
- **AI로 고치기** (`error-fix-service.ts`, `agents/profiles/error-fix.ts`, `agents/profiles/error-fix-files.ts`, `hooks/useErrorFix.ts`, `ErrorFixDialog`, `SidebarErrorFixActivity`). A
  helper-agent run on the AI Chat model (`resolveConfiguredSessionModel`), thinking `medium`. It works with pi's own `read`, `ls`,
  `find`, `grep`, `edit`, `write` and `bash` (built with pi's tool factories and their `operations` hooks), plus three tools only the app
  can offer: `diagnose` (the config with secrets redacted, whether every path written in it exists, the model, the data sources, the index
  state), `refresh_index` and `report_result`, which is the answer and refuses `fixed` unless something was really changed (a file change,
  a shell command or a successful index run). The rules of `error-fix-files.ts`: every tool refuses once the run is stopped; the AI's own
  sign-in and key files (the pi agent dir) and any file named like a key or credential (`.env`, `id_*`, `*.pem`, `auth.json` ...) are never
  opened, also by a shell command that names them; the AutoRAG config is shown with secrets hidden (an unparsable one is masked) and
  `edit`/`write` on it go through the same validating service the Settings pages use, as a diff of leaf values (after a copy to
  `config.json.bak-<stamp>-before-error-fix`, once per run), where the `model` key, secret-looking keys and the paths AutoRAG manages are
  refused and a change the validator rejects writes nothing; `edit`/`write` of anything else is allowed only for a file a data source in
  the config names (with its own `.bak-…` copy) and the app's workspace folder, never for the person's own documents; the shell is pi's
  shell with keys and tokens removed from its environment. There is no limit on how much the agent looks, no time limit on the run, and
  `refresh_index` waits for the index run to end: only the person's Stop ends a run early. Sessions live in the window-wide multi-session
  `useErrorFix` store (`App.tsx` hosts the dialog, `error-fix-service.ts` queues concurrent runs in FIFO order), so dismissing, pressing "백그라운드로 전환", or starting a second repair keeps every in-flight and unreviewed repair alive in the background without overwriting earlier ones;
  `SidebarActivityQueue` (`SidebarErrorFixActivity` in isolated tests) surfaces each session in the unified bottom-left `+N` expandable queue
  (headline + `ProgressBar` + live `i` intent phrase or queued status, flipping to 100% green/orange when
  done), and clicking any session reopens the modal for that exact repair from any tab. While open and running, `ErrorFixDialog` shows a calm self-healing animation
  and one shimmering live status line (`"원인을 찾는 중…"` initially, then each tool call's live `i` intent phrase from
  `profile-progress.ts`), never dumping command lines, raw paths or JSON diffs onto the screen. When `fixed`, it settles into a
  healthy restored visual with the agent's plain summary and a single `Close` button. For `needs-user` or `cannot-fix`, `report_result`
  takes up to three `actions`, each `{kind, target, label}`: `settings` (a Settings page id) or `source` (the alias of a configured data
  source, which opens `source:<alias>` in Settings), validated by the toolkit and rendered as action buttons beside `Close`. A change to
  the config resets the idle chat agents (`SearchService.resetAgents`) so the next question is answered on the new config. Pinned by
  `test/app-error.test.ts`, `profile-progress.test.ts`, `error-fix-files.test.ts`, `error-fix-profile.test.ts`,
  `error-fix-service.test.ts`, `error-fix-state.test.ts`, `run-error-notice.test.tsx`; on device by
  `scripts/manual-qa/run-qa-finder-ai-search-error-fix.mjs` (scripted model) and `run-qa-live-ai-search-error-fix.mjs` (a real model).

On-device checks: `scripts/manual-qa/run-qa-finder-ai-search-interaction.mjs` (scripted model: every card and
answer path, files on disk, what the model receives), `run-qa-finder-ai-search-conversation.mjs` (scripted model
that records every request: a follow-up carries the chat's earlier turns, the same after quitting and starting the
app again, the approval card on a resumed chat, a chat without a session file seeded from its turns, New chat sends
nothing of another, clearing history deletes the files) and `run-qa-live-ai-search-interaction.mjs` (a real model
through the Dazzi account decides to ask and to delete, remembers a codeword across questions, and after a restart),
`run-qa-finder-ai-search-index-notice.mjs` (scripted model, real index states: the warning for an empty index, a stopped run, three
documents and a run in progress, none for fifteen, English and Korean, and its button opening Settings on Indexing),
`run-qa-live-ai-search-index-notice.mjs` (the live Jev routes the question; the warning shows exactly when it picks the local branch),
`run-qa-finder-ai-search-context.mjs` (scripted events: the summarising line, the divider, the cut-result note, the overflow
error and its buttons, notices in an earlier turn and in a reopened chat, English and Korean, light and dark) and
`run-qa-live-ai-search-context.mjs` (a real overflow: Spotlight hands the live Dazzi model files of noise past its window; one
scenario recovers by summary and a cut retry, the other fails and shows the error).

## File automations

The librarian (v2.11.1 and later) runs file automations itself: rules live in
`<AUTORAG_HOME>/automations.json` (`src/automation/config.ts` upstream), each run
appends a line to `automations/logs/<id>.jsonl`, and a daemon (`autorag automate
daemon`, registered as a login service by `autorag automate install`:
launchd, systemd --user, or Task Scheduler) watches the folders. The package
exports none of it, so the app reaches it the way a terminal user does.

`src/main/automation-service.ts` (no Electron import, injected `run`) is the one
owner. **Reads** run `autorag automate status --json` through the librarian's own
Node, never `process.execPath`: the daemon definition `automate install` writes
records the Node of whoever ran it, and Electron's binary would start a second
app. `librarianCommand` picks the bundled `<tools>/node` (or `node` on `PATH`) and
the installed package's `dist/cli/index.js`. A user with no rules file costs no
process at all. **Delete and undo** edit the rules file directly, as the librarian
has no delete command (only the agent tool does): the file is re-read, the entry
with that id is removed or re-inserted at its old index, every other entry is
written back untouched, and writes go through a queue so quick successive edits
cannot lose one. **The service switch** is `automate install` / `uninstall`.
**Change detection** compares the rules file, the run logs, and the daemon lock
(a directory holding `owner-*.json` with the daemon's pid, probed for liveness)
every 2 s and runs the CLI only when something moved; the renderer's
`state/automations-store.ts` shares one copy of the result between the tab and
every folder inspector. Editing and adding never go through here: they are an AI
Search draft (DESIGN.md §1.3c), and the librarian agent's `manage_automations`
tool writes the file, which this service then notices.

**The agent's own tool needs the same care.** `manage_automations` is built inside the
librarian agent and takes no option for which Node to use: its `run` action (a test run
of a rule's `autorag …` or `node …` command) and its `install_service` action both read
`process.execPath`, which inside the app is the Dazzi binary, so a test run opened a
second copy of the app that never exited and the AI Chat turn hung. `ELECTRON_RUN_AS_NODE`
cannot be set app-wide (new windows then fail to load). `src/main/automation-runtime.ts`
wraps just those two actions: `process.execPath` is swapped for a real Node
(`resolveNodeBinary`: the bundled `<tools>/node`, else the first `node` on `PATH`) for the
synchronous start of the call, where the librarian reads it before its first `await`, and
put back before anything else runs. With no Node found the action answers the model with
an error instead of starting anything; `list`, `save`, `delete` and `uninstall_service`
start no program and are untouched. `runAutomationToolOnNode` throws if the agent has no
such tool, so a librarian that moves it fails loudly. Pinned by `test/automation-runtime.test.ts`
and proven live by `scripts/manual-qa/run-qa-finder-automations-live.mjs`.

A `running` daemon whose lock directory outlived a killed process still reads as
running (`isAutomationDaemonRunning` uses `staleMs: 0` upstream).

## Learning to rank

The librarian logs every search's candidates and outcome (`rankingLog`, on by default, beside `memory.json`), can
fit a ranking model on that log, and reorders the reranker's results with it when the config's `ltr` block says so.
The settings are the shared config's `rankingLog` and `ltr.enabled`, `ltr.model`, `ltr.autoTrain` (all written through
`configPatch`, validated by the librarian's own reader). `window.autorag.ltr` (`src/shared/ltr-contract.ts`) carries
what the config cannot say: the log size, the models and how each scored, whether the next search would use one, and
the two actions that are not settings, train now and delete a model.

**Training runs in a child process, never in the main process.** The librarian trains in process (XGBoost compiled to
WebAssembly, no Python). Measured on a 944-search real log: 1.9 s to train, during which the event loop got to run 7
of the ~190 ticks it would have had, with a worst single stall of 0.6 s. In the Electron main process that freezes
every window, so `ltr-service.ts` runs
`autorag ltr train --json` through the same bundled Node the automations use. The agent's own retrain-after-a-search
would run inside the main process, so `withoutAgentAutoTrain` removes `ltr.autoTrain` from the options the agent is
built with, and `afterAnsweredSearch` (after the `done` event of an answered search, detached, never failing the
search) asks `autoTrainIfDue` instead, which reads the same setting. `test/ltr-service.test.ts` pins where
`buildAgentOptions` puts that block, so a librarian that moves it fails a test instead of training in process.

A rejected or too-small attempt exits `1` and still prints its verdict; the service reads the verdict, not the exit
code. A run in flight is shared by every caller, so a second click or an automatic attempt never fits a second model.
The log only teaches when the reranker ran (a search with no rerank is skipped), so the page says so.

## AI Chat attachments

Drop files, folders, or links on an AI Chat tab's panel, on an AI Chat tab
in the tab strip, or on the sidebar's AI Chat item to attach them to the next
question:

- **Finder rows** from the list, icon, or column view. Dragging a selected row
  carries the whole selection.
- **Files and folders from another app**, such as macOS Finder. The preload
  resolves each dropped file to its absolute path with Electron's
  `webUtils.getPathForFile`.
- **Links** (`text/uri-list`) dragged from a browser. A `file://` link becomes
  a file attachment.

A drop on the sidebar item turns the focused tab into AI Chat; a drop on an
AI Chat strip tab switches to it. A bare text drag is not an
attachment. Attachments are deduplicated by path or URL.

On send, `src/main/attachment-context.ts` builds one context block for the
agent. It includes every attachment's path or URL and each file's text. PDF,
Office, HWP, and mail files go through the librarian's document parsers. Other
text files are read as UTF-8. Folders contribute a listing of their children.
Binary files, files over 32 MiB, and links go by path or URL only; the agent
opens them with its own tools when needed. Content is capped at 8,000
characters per attachment and 24,000 per question. The block goes in front of
the run's first model prompt. The query string, which the librarian uses for
baseline retrieval and records in its retrieval memory, stays the user's own
words.

## Quick-search launcher

A system-wide shortcut (`globalShortcut`, Settings → General → Quick Search, stored as `AppSettings.quickSearch`)
summons a small window over any app. Pieces:

- `src/main/quick-search-shortcut.ts` keeps the registration in step with the settings: moves to a new chord, reports
  one another app holds (`status().error === "taken"`, shown in Settings), and releases the chord while Settings
  records a new one (`quick-search:recording`) so the keys reach the recorder.
- `src/main/quick-search-window.ts` creates the window hidden at startup (`quick-search.html`, preload
  `quick-search.mjs`): a non-activating `panel` window on macOS, an always-on-top window without a taskbar button on
  Windows. Hiding with `restore` hides only the launcher (on macOS the `panel` never deactivated the frontmost app, so
  keyboard focus returns without hiding Dazzi's other windows; on Windows it minimizes first so the previous window
  regains the foreground); actions that open something (`handoff`) leave focus to what they opened. On Windows/Linux it
  is destroyed with the last app window so closing the Finder still quits.
- The page (`src/renderer/src/launcher/QuickSearch.tsx`, model in `state/launcher.ts`) talks to the fs worker over its
  own port, like the Finder: `search` (file names), `contentSearch` (below), `enrichEntries`, `open`, `reveal`,
  `clipboardSet` / `copyPathsToClipboard`, `listDir("Recents")`. Each keystroke cancels the previous query's call
  (`AbortSignal` through the worker and the librarian thread).
- Handoffs to the Finder reuse the os-request queue: *Show in Dazzi* is a `reveal`, *Ask about these files* an `ask`
  (drafts on the nearest AI Chat tab), *Ask Dazzi* an `ask` with a `query` and no paths, validated like
  `dazzi --ask` (a new AI Chat tab sends it).
- `contentSearch` (`src/main/content-search.ts`, in the librarian thread) is model-free: `AutoRAGLite.searchSelected`
  over the local MinSync **hybrid** method only (`datasourceIds: []`), so a keystroke never spawns a datasource CLI.
  Results collapse to one row per file with a snippet; `off` in keyword-only mode, `unavailable` when the local surface
  was not searched.
- Preview: the launcher owns a second Quick Look panel (`attachQuickLook(launcher, { level: "screen-saver",
  closeWithOwner: true })`; `src/preview/node/window.ts` keeps one session per owner window and routes each IPC call to
  the session whose owner or panel sent it). The page drives it through the same `PreviewBridge` the Finder uses and
  makes it follow the focused row. Focus moving between the launcher and its panel is not a dismissal: a blur hides the
  launcher only when, a moment later, neither window has focus; the panel closes with the launcher.

QA: `scripts/manual-qa/run-qa-quick-search.mjs` (lane `quick-search`) builds a real index, presses the real OS chord
over TextEdit, drives the launcher from the keyboard and the mouse, previews rows in the real Quick Look panel, and
reads the copies back from the OS clipboard.

## Right-click menu in Finder and Explorer

Settings → General → **Add to the file right-click menu** (off by default)
adds two entries to the OS file menu, the way Keka or Skim do:

- **Ask Dazzi** attaches the selected files and folders to AI Chat as
  drafts, so you type the question.
- **Show in Dazzi** opens the file's folder with the file selected.

Captions follow the interface language, and the install is per-user with no
elevation.

| OS | Where it appears | How it is installed |
| --- | --- | --- |
| macOS | Finder right-click → **Quick Actions** (and Services) | Two Automator workflows written to `~/Library/Services`, limited to Finder selections. Each runs a shell script that launches the app's own executable with `--autorag-request=<ask\|reveal>` and one `--autorag-path=` per item. |
| Windows | Explorer right-click on a file or folder | Shell verbs under `HKCU\Software\Classes\{*,Directory}\shell\AutoRAG.*`, written with `reg.exe`. On Windows 11 they sit under "Show more options"; the top-level menu needs a packaged COM `IExplorerCommand`, which an unpackaged Electron app cannot register. |
| Linux | Not offered | There is no common file-manager extension point. |

The launched process does not open a second window. `src/main/os-request-channel.ts`
tries a per-profile local socket (a unix socket in the temp dir, a named pipe
on Windows) first; a running app acknowledges the request and the launcher
exits. With no app running the launcher becomes the app and reads the request
from its own argv. Every path is checked on disk in
`src/main/os-request-service.ts` before the renderer sees it. The profile's
`--user-data-dir` is baked into each entry, so a development or QA profile
only receives its own requests. The app refreshes the entries on every start
while the setting is on, and switching it off removes exactly the entries it
wrote (macOS workflows are recognized by their `com.autorag.app.service.`
bundle identifier). A failed install rejects the toggle instead of saving it.

## The `dazzi` command

Installing the app also installs a terminal command, the way `open` hands a
folder to Finder:

```sh
dazzi ~/Documents/project      # a folder opens in a tab (the tab that already shows it is reused)
dazzi report.pdf notes/        # a file is shown selected in its folder; several paths at once
dazzi --ask "이번 분기 계약서 요약해줘" contracts/   # a new AI Chat tab asks at once, the paths attached
dazzi                          # bring Dazzi to the front
```

Relative paths, `.` and `..` resolve against the caller's directory. A path that
does not exist is reported like `open` does (`dazzi: nope: No such file or
directory`), the ones that exist still open, and the exit status is 1. At most 200
paths per call (the request limit in `src/shared/os-request-contract.ts`); more is
an error rather than a silent cut.

`--ask QUESTION` (or `--ask=QUESTION`) sends the action `ask` with the question
in `--autorag-query=`: the renderer opens a new AI Chat tab and sends the
question with the existing paths as its attachments in one run
(`deliverToDock` → `sendQuery(text, attachments)`), so a tab that is still
answering never swallows it. The question needs no path; a missing attachment is
reported and dropped while the question is still asked; an empty question exits 2.
Questions are capped at 16,000 characters (`OS_REQUEST_MAX_QUERY_LENGTH`).
`--ask` is macOS-only for now: `dazzi.cmd` rejects it as an unknown option.

The launcher is a script that ships inside the app (`build/cli/dazzi` →
`Dazzi.app/Contents/Resources/bin/dazzi`; `dazzi.cmd` in `resources\bin` on
Windows). It sends the same request the right-click menu does, with the action
`open`: `--autorag-request=open` plus one `--autorag-path=` per item. A running
app receives it over the profile's local socket (`os-request-channel.ts`) and the
launcher exits; with no app running the launcher process becomes the app, detached
from the terminal. `DAZZI_USER_DATA_DIR` aims a call at another profile.

`src/main/cli-install.ts` puts the launcher where a shell finds it, on every start
of a packaged app, per user and without elevation:

| OS | What it does |
| --- | --- |
| macOS | Symlinks `dazzi` into the first of `/opt/homebrew/bin`, `/usr/local/bin` (only if they exist and are writable) or `~/.local/bin` (created). `~/.local/bin` is added to `PATH` through the login-shell profile (`.zprofile`, `.bash_profile`, else `.profile`) in one marked `>>> dazzi CLI >>>` block. A link it made earlier is repointed when the app moves; a `dazzi` that is not its own link is never replaced. |
| Windows | Appends `resources\bin` to the user `Path` (`HKCU\Environment`, kept `REG_EXPAND_SZ`) and announces the change, so new terminals see it without signing out. |
| Linux | Not shipped. |

The Homebrew cask also declares the launcher as a `binary`, so `brew install
--cask` links it into Homebrew's bin before the app ever starts. In the renderer
`open` is handled in `App.tsx`: a folder goes through `openOrSelectFolderInWorkspace`
(`state/workspace.ts`), a file through the evidence-reveal path.

## Services in Dazzi's own right-click menu (macOS)

The reverse direction: right-click a row (or the empty space of a folder) in
Dazzi and the **Services** submenu lists what other apps register with macOS
for those files, the same entries Finder shows under right-click → Services:
Keka's *Send to Keka* / *Extract using Keka* / *Compress using Keka*, a
Terminal's *New Terminal at Folder*, QSpace, Quick Action workflows, and so on.
Clicking one performs it on the selection (the whole multi-selection for a row;
the folder in view for empty space), and the target app receives the files just
as it would from Finder. An application's services sit under one row named for
it; services without an application prefix sit directly in the submenu.

- **How it is discovered.** `src/main/services-service.ts` reads the system's
  service registry (`pbs -dump_pboard`, the data behind Finder's Services menu)
  plus the user's per-service switches from System Settings, and asks Launch
  Services which file types each selected path conforms to. Finder's rules are
  plain TypeScript (`selectServices`): the service must take files (or text that
  is declared a file path), must not be bound to another application, must
  accept every selected path's type, must not be restricted or switched off for
  the context menu, and this app's own Finder Quick Actions are left out.
- **How it runs.** `NSPerformService` through `osascript`, with the file URLs,
  the filename list, and the path text on a private pasteboard. The service id
  and paths are `argv`, never script text. The service is performed only if the
  system still offers it for exactly that selection, so a stale or forged id from
  the renderer cannot run anything.
- **Quiet degrade.** The menu opens at once; the Services row appears when the
  lookup answers (a stale answer for an earlier right-click is dropped). A failed
  lookup is an empty menu. The row is absent in the Trash, and off macOS.
- **Windows.** Not offered. Explorer's verbs are COM `IContextMenu` handlers and
  registry entries with no public API for an unpackaged app to enumerate and run
  against a selection, so the submenu stays macOS-only rather than guess.

`run-qa-finder-services.mjs` (macOS) registers a temporary Quick Action with
the real system, then right-clicks in the built app and checks: the service is
listed, it receives the exact path (spaces, quotes, and Hangul included), a
two-row selection hands both paths over, the empty-space menu acts on the
folder in view, a folder-only service is offered for a folder and not a file,
and (when Keka is installed) Keka's group opens a visible second-level popout
whose *Send to Keka* launches Keka. The probe is removed afterwards.

## Converting a file by renaming it

Type another format's extension into a file's name (`회의록.hwpx` → `회의록.pdf`)
and Dazzi converts the file with Filee instead of only relabelling it. A dialog
asks first: **원본 유지** writes the converted file beside the original;
**원본 덮어쓰기** writes it and moves the original to the Trash (recoverable, and it
is the app's ordinary trash, so ⌘Z-style restores still apply). Cancel and Esc
change nothing. While it runs the same dialog shows an indeterminate bar and its
Cancel stops the Filee process.

- **When it triggers.** Only a *file* whose extension changes between two
  present, different formats. A folder, a rename with the same extension (or only a
  different spelling of it: `jpg`/`jpeg`, `htm`/`html`), a name with no extension
  on either side, and any rename while `filee.enabled` is `false` stay plain renames and
  never reach main.
- **What counts as convertible.** `planConversion` (`src/main/conversion-plan.ts`)
  answers offline from the librarian's route matrix (`SOURCE_FAMILIES`,
  `reachableTargets`, the table the agent's `convert_files` plans with) plus Filee's other
  spellings (`src/main/conversion-aliases.ts`, generated from `filee formats <ext>` by
  `scripts/gen-conversion-aliases.mjs`). If the source has no route to the new
  extension, or either extension is one Filee does not know, nothing is renamed and a toast says that
  converting `{from}` to `{to}` is not supported.
- **How it runs.** `src/main/conversion-service.ts` resolves `filee-cli` through the
  librarian (the config's `filee.binaryPath`, `filee` on PATH, then the managed copy under
  `<AUTORAG_HOME>/tools/filee-cli`, downloaded on the first conversion unless
  `filee.autoInstall` is `false`) and runs `convertWithFilee` into a hidden
  `.dazzi-convert-*` folder beside the source. The result is renamed out of it under the
  name the user typed (so the typed stem wins, not the source's) and the staging folder is
  removed, on success, failure and cancel alike. A result of several files (a PDF to
  PNG gives one image per page) goes into a folder named after the new name. The source is
  never modified; an existing name is refused before Filee starts.
- **Fail fast.** Before the staging folder exists, the service asks `filee formats <source>`
  (`src/main/filee-formats.ts` parses the answer: direct targets plus those reached by
  downloading an engine). A target Filee does not list fails in about a second with
  `main.convert.noRoute`, with nothing created on disk. If the listing is unavailable the
  conversion runs and reports its own failure.
- **Cancel.** `cancel(id)` works from the first instant of `run`, including while the file is
  checked or Filee is still being found. `src/main/filee-process.ts` runs `filee-cli` as the
  leader of its own process group (`taskkill /t` on Windows) so abort, timeout and app exit end
  Filee *and* the ffmpeg/LibreOffice/Pandoc it started (the librarian's runner signals only
  Filee, leaving the encoder running and writing into a folder about to be deleted). The run
  settles only after the process is gone, then staging is removed. A cancelled run rejects with
  the "was cancelled" message; the renderer strips Electron's IPC prefix before toasting it.
- **Settings.** The `filee` block of the shared AutoRAG config (`enabled`, `binaryPath`,
  `autoInstall`, `timeoutMs`, `dataDir`) governs the agent and the app alike.
- **Bridge.** `window.autorag.conversion` (`src/shared/conversion-contract.ts`):
  `plan(oldName, newName)`, `run({ id, path, newName })`, `cancel(id)`.

`run-qa-finder-convert-rename.mjs` drives this in the built app against the real
`filee-cli`: hwpx → pdf with both answers, a typed stem that differs from the source's, Cancel and
Esc, an unsupported route (mp3 → pdf), a same-format rename, Cancel while a 90 s 1080p MP4 → WebM
encode runs (asserts filee and ffmpeg are gone, nothing partial remains), and no leftover staging folder.
`test/conversion-live.test.ts` does the same against the real binaries without the UI.

## Voice input in AI Chat

A microphone button in the AI Chat composer dictates a question: it records, sends the clip to the
hosted service, and appends the text to the draft. Nothing is sent as a question; the person
reads and sends it.

- **Where the audio goes.** `src/main/voice-service.ts` posts the clip as multipart to the Dazzi
  server's `POST /v1/audio/transcriptions` (model `google/stt-v2-standard`, Google Cloud
  Speech-to-Text V2, `latest_long`) with the account key from Pi's `auth.json`. The server holds the
  Google service account, meters the call against the weekly credits (`transcription` operation,
  $0.016 per audio minute), and answers `{ text, duration }`. The key and the Google credentials never
  reach the renderer. The audio leaves the computer, so unlike indexing there is no on-device path.
- **Limits.** The service takes 10 MB and 60 seconds per request. A recording ends itself at 55 s
  (`VOICE_MAX_SECONDS`) and is sent; a clip over 10 MB is refused in `isVoiceClip` before the request.
  Speech the service cannot make out is not an error: the text is empty and the composer says nothing
  was heard.
- **Language.** The recognition language follows the Interface language (`voiceLanguageCode`:
  `ko-KR`, `en-US`, `ja-JP`, `cmn-Hans-CN`).
- **Before recording.** `prepare()` answers `ready`, `signed-out` (the service would refuse the clip, so
  nothing is recorded and the system's microphone prompt is not raised) or `microphone-denied`
  (`systemMicrophoneAccess`).
- **Microphone permission.**
  - macOS: the first press raises the system's own Allow / Don't Allow prompt
    (`askForMediaAccess`; `NSMicrophoneUsageDescription`, and the `com.apple.security.device.audio-input`
    entitlement for the hardened runtime). macOS shows that prompt once per app.
  - Windows: Electron's `getMediaAccessStatus` follows the three switches in Settings › Privacy &
    security › Microphone ("Microphone access", "Let apps access your microphone", "Let desktop apps
    access your microphone"): any of them off is `denied`. Measured on Windows 11 by turning each off in
    the Settings app. Run from a non-interactive session (SSH, a service) it always says `granted`, so
    test it on the desktop. Windows has no prompt of an app's own.
  - Linux: Electron offers neither call; the browser layer's own permission decides.
  - When the microphone is refused (`microphone-denied`, or `getUserMedia` failing with
    `NotAllowedError`) the composer opens `MicrophonePermissionDialog` instead of recording. Its main
    button opens the system's microphone settings (`x-apple.systempreferences:…Privacy_Microphone`,
    `ms-settings:privacy-microphone`). When the window regains focus the dialog checks again: if the
    microphone is now allowed it closes and the recording the person asked for starts; if not it says the
    microphone is still off. "Not now" and Esc close it without recording.
- **Recording.** `useVoiceInput` (`MediaRecorder`, `audio/webm;codecs=opus` first) holds the microphone
  only while recording and releases it on stop, cancel, error and unmount. While listening or
  transcribing, the composer collapses from any multi-line draft height into a single-row neutral pill
  (`voice-bar`): left cancel (`×`), full-width `VoiceWaveform` (dotted baseline on silence, monochrome
  bars fed by `AudioContext` + `AnalyserNode`), stop-to-draft (`■`) and stop-and-send (`↑`), followed by
  a centered `받아쓰는 중…` / `Transcribing…` indicator before expanding back to the full draft height.
  Other errors are shown as a line under the field, not as the run's error card.
- **Bridge.** `window.autorag.voice` (`src/shared/voice-contract.ts`): `transcribe(clip)`, `prepare()`,
  `openMicrophoneSettings()`. All are native-only in a remote browser session.

To test it without speaking, launch Chromium with `--no-sandbox --use-fake-device-for-media-stream
--use-file-for-fake-audio-capture=<48 kHz stereo wav>%noloop`: with the audio sandbox on, the fake
device delivers silence.

## Manual QA

The Finder QA scripts are under `scripts/manual-qa/`. Build first, then run a
script with `bun scripts/manual-qa/run-qa-finder-<topic>.mjs`. Evidence belongs
under `.omo/evidence/ai-finder-app/` and is ignored.

`run-qa-finder-drop-attachments.mjs` needs `OPENROUTER_API_KEY`. It drags
Finder rows, drops external files, folders, and links through Chromium's
native drop path, and checks that a live agent answers from the attached
content. With `QA_REAL_FINDER_DRAG=1` it also drags a file out of a real
macOS Finder window. That run moves the mouse, and the terminal needs
Accessibility permission.

`run-qa-finder-os-menu.mjs` is macOS-only. It switches the right-click menu on
against a throwaway home, runs the installed workflows through the real
`automator` runtime, and checks that the running app attaches the files, that
Show in Dazzi selects the file, and that a cold start attaches from argv.

### Windows QA

The same lane runs on Windows 11. Build first, then run the whole sweep from
PowerShell or cmd:

```sh
bun run build
bun scripts/manual-qa/run-all.mjs                  # all lanes
bun scripts/manual-qa/run-all.mjs live-sync kind   # selected lanes
```

Prerequisites: Node 24+, Bun, `dupey`, and `ffmpeg` on `PATH` (the Inspector's
Windows image backend; without it the image menu stays hidden). The macOS-only
tools (`sips`, `mdls`, `qlmanage`, `osascript`, `pgrep`, `screencapture`) are
never required — `scripts/manual-qa/platform.mjs` swaps in the Windows
equivalents (the registry for file kinds, `tasklist`/`taskkill`, the Recycle
Bin) and scripts that genuinely need macOS log a skip instead of failing.
Lane logs and `summary.json` land in `.omo/evidence/win-qa/`. The sweep also
runs in CI (`.github/workflows/qa-windows.yml`).

Every helper program the app starts on Windows (PowerShell for the Kind
column, `tasklist`, `schtasks`, `reg`, `dupey`, the file-action tools) is
started with `windowsHide: true`; without it Windows flashes a black console
window each time one starts, and opening a folder starts one for every
extension it has not seen. `test/windows-hidden-console.test.ts` pins the
option, and the `no-console-flash` lane (`run-qa-finder-no-console-flash.mjs`)
double-clicks in and out of folders while a watcher process polls for visible
console windows, after proving the watcher catches a deliberately unhidden one.

`windowsHide` cannot reach a process a native module starts itself. With no
backend named, `@parcel/watcher` runs `popen("watchman ...")` on every
subscribe, which starts `cmd.exe` and flashed a console window each time a
folder was opened. `src/main/watch-backend.ts` therefore names the native
`windows` backend on Windows (`test/watch-backend.test.ts`). Any new native
module that shells out needs the same check; the `no-console-flash` lane is
what catches it.

## Releases and installers

Publishing a GitHub release builds `Dazzi-<version>-arm64.dmg` and
`Dazzi-Setup-<version>-x64.exe` and attaches them to it. Each installer carries
the app plus every program it drives (the `autorag` agent, minsync, jikji, dupey,
the datasource crawlers, rhwp, `filee-cli`, kordoc, Node and npm-based CLIs). The
local Qwen3 embedding model is not bundled: the app downloads it on demand into
MinSync's model cache (`src/main/model-download.ts`), so the installer is one
download and the model is fetched when local embedding is chosen. See
[`release.md`](release.md) for the contents, the signing secrets to
configure, and how to rehearse a release.

`filee-cli` is the conversion CLI the librarian's `convert_files` tool runs. The
librarian downloads it into its own home on first use unless it finds
`filee`/`filee-cli` on `PATH`, so the installer stages the librarian's pinned
version beside the other tools and `<resources>/tools/bin` being first on `PATH`
is the whole integration — an offline install converts files without reaching
GitHub. `filee-cli` is a self-contained .NET program (an apphost with sibling
assemblies and its bundled 7-Zip/rhwp engines), so it ships as a
`<resources>/tools/filee-cli/` folder with a relative `tools/bin/filee-cli`
symlink on macOS and flattened into `tools/bin` on Windows. `filee-cli`'s own
conversion engines (LibreOffice, Pandoc, FFmpeg, Ghostscript, calibre) are not
bundled: it downloads one into its data directory the first time a conversion
needs it.
