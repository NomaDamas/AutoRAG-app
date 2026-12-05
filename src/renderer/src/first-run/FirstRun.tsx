/**
 * The first-run layer over the Finder window (DESIGN.md §3a). It asks where
 * answers are made first (Dazzi's cloud, or a local server on this computer and
 * one of its models: Figma 762:138, 762:181, 762:224), then the folders it is
 * about to read, which the person can switch on or off (Figma 156:1125, 762:271).
 * Then one progress bar while the main process sets
 * everything up (macOS prompts per folder as each folder is read), then
 * "파일을 다 읽었어요" and a guided tour over the real Finder, and the sign-in
 * sheet last (skipped when a local model was chosen: nothing then needs an account).
 *
 * The Finder is mounted (and usable) behind the layer the whole time; the
 * layer drives it only through {@link FirstRunHost}.
 */

import { errorReason } from "../../../shared/error-reason";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactElement } from "react";
import { accountLegalUrl, type AccountLegalRoute, type AccountStatus } from "../../../shared/account-contract";
import { APP_NAME } from "../../../shared/app-info";
import { modelConfigUpdates } from "../../../shared/model-config";
import type { FirstRunFolder, FirstRunFolderKind, SetupStatus } from "../../../shared/onboarding-contract";
import type { ModelCatalogEntry, ProviderSummary } from "../../../shared/settings-contract";
import { useTranslation } from "../../../shared/i18n";
import dazziLogo from "../assets/dazzi-logo.png";
import dazziMark from "../assets/dazzi-mark.png";
import { AiCloudIcon, AiLocalIcon, CheckIcon, CloudFolderIcon, DesktopFolderIcon, DocumentsFolderIcon, DownloadsFolderIcon, DriveFolderIcon, ModelSearchIcon } from "../components/icons";
import { cn } from "../lib/cn";
import { hostPlatform } from "../lib/shortcuts";
import { indexedFileCount } from "./FirstIndexDone";
import { MineGame } from "./MineGame";
import { Reveal, cancelPrewarm, prewarmReveal } from "./reveal";
import { StageLight } from "./StageLight";
import { CoachCard, CoachMarker } from "./coach";
import { ACTION_REQUIRED_STEPS, AI_HOST, canStartEarly, initialScreen, nextStep, placeBubble, revealTarget, tourSteps, type FirstRunScreen, type Rect, type TourStepId } from "./tour";

/** What the layer needs from the Finder window it sits on. */
export interface FirstRunHost {
	/** Show the AI 에이전트 tab alone (no split), with the inspector and sidebar shown. */
	arrange(): void;
	/** Ensure the AI Search tab is the active tab in view. */
	focusAi(): void;
	/** Put `text` in the AI Search composer (`focus = false` avoids stealing focus mid-typing). */
	typeDraft(text: string, focus?: boolean): void;
	/** Clear the AI 에이전트 tab's chat, as its 새 대화 button does. */
	resetAi(): void;
	/** True while the layer covers the Finder completely (the Finder is inert meanwhile). */
	setCovered(covered: boolean): void;
	/**
	 * Bring the inspector into view for the evidence step: docked when the window has room for it, else opened over
	 * the content, since a window narrower than the sidebars folds it (`useWindowPanels`).
	 */
	showInspector(): void;
	/** Close the inspector `showInspector` opened over the content, once the step that needed it is over; a docked one stays. */
	releaseInspector(): void;
}

const onboarding = (): typeof window.autorag.onboarding => window.autorag.onboarding;

const DESK_MOTION_MS = 1100;
const CINEMA_IN_MS = 650;
const CINEMA_OUT_MS = 3700;
/** The title and the floating logo fade out this long before the board and the moved progress bar come in. */
const INTRO_FADE_MS = 340;
/** How often the reading screen re-reads the run's status in case a progress event was missed. */
const SETUP_POLL_MS = 3000;

type DeskMode = "cover" | "rise" | null;

function setDeskMode(mode: DeskMode): void {
	if (mode === null) delete document.documentElement.dataset.firstRun;
	else document.documentElement.dataset.firstRun = mode;
}

function isTextTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	return target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.tagName === "SELECT";
}

/** How long the ready panel takes to arrive (`fr-panel-in`, 700ms) before a reveal started for the person may measure it. */
const READY_SETTLE_MS = 760;

export function FirstRun({
	host,
	onDone,
}: {
	readonly host: FirstRunHost;
	readonly onDone: () => void;
}): ReactElement | null {
	const [screen, setScreen] = useState<FirstRunScreen | null>(null);
	const [status, setStatus] = useState<SetupStatus | null>(null);
	const [platform] = useState(hostPlatform);
	const [leaving, setLeaving] = useState(false);
	/** The person tapped the logo: the setup screen is a game board until they start the app. */
	const [playing, setPlaying] = useState(false);
	const hostRef = useRef(host);
	hostRef.current = host;

	useEffect(() => {
		let live = true;
		void onboarding()
			.load()
			.then(async (snapshot) => {
				if (!live) return;
				if (!snapshot.pending) {
					onDone();
					return;
				}
				const current = await onboarding().status();
				if (!live) return;
				setStatus(current);
				setScreen(initialScreen(current));
			})
			.catch((error: unknown) => console.error("[first-run] load failed", error));
		const off = onboarding().onProgress((next) => {
			if (live) setStatus(next);
		});
		return () => {
			live = false;
			off();
		};
	}, [onDone]);

	/** Where answers are made; `localModel` turns true once a local model is written to the config. */
	const [aiChoice, setAiChoice] = useState<AiChoice>("cloud");
	const [server, setServer] = useState<ServerDraft | null>(null);
	const [localModel, setLocalModel] = useState(false);
	const chooseAi = useCallback((choice: AiChoice) => {
		setAiChoice(choice);
		setScreen(choice === "local" ? "server" : "folders");
	}, []);

	/** Every screen before the ready one sits on the intro's light, laid thin; the ready screen draws the same light over the reveal's background (below). */
	const lit = screen === "ai" || screen === "server" || screen === "model" || screen === "folders" || screen === "setup";
	const covering = screen === "ai" || screen === "server" || screen === "model" || screen === "folders" || screen === "setup" || screen === "ready";
	useEffect(() => {
		hostRef.current.setCovered(covering);
		if (covering) setDeskMode("cover");
	}, [covering]);
	useEffect(() => () => setDeskMode(null), []);

	// The folder screen starts the run; it survives a reload because main owns it.
	const startWith = useCallback((folders: readonly string[]) => {
		setScreen("setup");
		void onboarding()
			.start(folders)
			.then(setStatus)
			.catch((error: unknown) => console.error("[first-run] start failed", error));
	}, []);
	// The progress stream drives the bar; a slow poll backs it up, so a missed event never leaves the reading screen stuck once main is done.
	useEffect(() => {
		if (screen !== "setup") return;
		const timer = window.setInterval(() => {
			void onboarding()
				.status()
				// The bar only moves forward within a run, so an answer older than the last event is dropped.
				.then((next) => setStatus((previous) => (previous !== null && next.stage !== "failed" && (next.progress < previous.progress || (next.progress === previous.progress && next.stage === previous.stage)) ? previous : next)))
				.catch(() => undefined);
		}, SETUP_POLL_MS);
		return () => window.clearInterval(timer);
	}, [screen]);
	// A finished run goes to the ready screen, unless a game is on: then the same "ready" call is offered under the board.
	useEffect(() => {
		if (screen === "setup" && status?.stage === "ready" && !playing) setScreen("ready");
	}, [screen, status?.stage, playing]);
	// A failed run shows its retry panel; once it recovers the screen starts over from the logo.
	useEffect(() => {
		if (status?.stage === "failed") setPlaying(false);
	}, [status?.stage]);
	const startGame = useCallback(() => setPlaying(true), []);
	const stopGame = useCallback(() => setPlaying(false), []);

	const begin = useCallback(() => {
		if (leaving) return;
		setLeaving(true);
		hostRef.current.arrange();
		hostRef.current.setCovered(false);
		setDeskMode("rise");
		window.setTimeout(() => {
			setScreen("tour");
			setLeaving(false);
		}, 520);
		window.setTimeout(() => setDeskMode(null), DESK_MOTION_MS + 80);
	}, [leaving]);

	// The Finder behind the ready screen is laid out for the tour as soon as the screen shows, so the reveal's first frames do not wait on it.
	// Also prewarm the desktop backdrop windows while the person reads the ready screen so clicking "시작하기" has zero BrowserWindow spawn hitch.
	useEffect(() => {
		if (screen !== "ready") return;
		hostRef.current.arrange();
		prewarmReveal();
		const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (!reduced) window.autorag?.onboarding?.prewarmRevealBackdrop?.();
		return () => {
			window.autorag?.onboarding?.setRevealBackdrop?.(null);
		};
	}, [screen]);
	/** Ready → Finder through the reveal (design-mockups/finish-reveal/v5v7-hybrid.html); reduced motion keeps the plain rise. */
	const [revealing, setRevealing] = useState(false);
	const [cinemaSkipped, setCinemaSkipped] = useState(false);
	const beginReveal = useCallback(() => {
		if (leaving || revealing) return;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			cancelPrewarm();
			begin();
			return;
		}
		// The Finder stays under its "cover" mode; the reveal overrides it inline (switching the html attribute restyles the whole document).
		setRevealing(true);
	}, [leaving, revealing, begin]);
	const releaseDesk = useCallback(() => setDeskMode(null), []);
	/**
	 * The start under the game board: the game closes onto the ready screen, which plays the reveal by itself once its
	 * panel has settled (the reveal measures where the sunflower sits), so both starts end in the same intro.
	 */
	const revealAfterGame = useRef(false);
	const beginFromGame = useCallback(() => {
		if (leaving) return;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			begin();
			return;
		}
		revealAfterGame.current = true;
		setPlaying(false);
		setScreen("ready");
	}, [leaving, begin]);
	useEffect(() => {
		if (screen !== "ready" || !revealAfterGame.current) return;
		revealAfterGame.current = false;
		const timer = window.setTimeout(() => setRevealing(true), READY_SETTLE_MS);
		return () => window.clearTimeout(timer);
	}, [screen]);
	/** At the mockup's dim: the Finder is fully in, the tour's first bubble takes over (the reveal already said hello, so no cinema). */
	const revealToTour = useCallback(() => {
		hostRef.current.setCovered(false);
		setCinemaSkipped(true);
		setRevealing(false);
		setScreen("tour");
	}, []);

	const finish = useCallback(() => {
		void onboarding()
			.complete()
			.catch((error: unknown) => console.error("[first-run] complete failed", error))
			.finally(onDone);
	}, [onDone]);

	if (screen === null) return <div className="fr-root" data-screen="loading"><div className="fr-stage" /></div>;
	return (
		<div className="fr-root" data-screen={screen}>
			{covering ? (
				<div className={cn("fr-stage", lit && "fr-stage--lit", leaving && "fr-stage--leaving", (screen === "ready" || revealing) && !leaving && "fr-stage--reveal")}>
					{lit ? <StageLight /> : null}
					<div className="fr-drag" />
					{screen === "ai" ? <AiChoiceScreen initial={aiChoice} onChoose={chooseAi} /> : null}
					{screen === "server" ? (
						<ServerScreen
							draft={server}
							onBack={() => setScreen("ai")}
							onLater={() => setScreen("folders")}
							onConnected={(next) => {
								setServer(next);
								setScreen("model");
							}}
						/>
					) : null}
					{screen === "model" && server?.provider ? (
						<ModelScreen
							provider={server.provider}
							onBack={() => setScreen("server")}
							onDone={() => {
								setLocalModel(true);
								setScreen("folders");
							}}
						/>
					) : null}
					{screen === "folders" ? <FoldersScreen onStart={startWith} onBack={() => setScreen(aiChoice === "local" && server?.provider ? "model" : aiChoice === "local" ? "server" : "ai")} /> : null}
					{screen === "setup" ? <SetupScreen status={status} playing={playing} onPlay={startGame} onStop={stopGame} onStart={beginFromGame} /> : null}
					{screen === "ready" ? <ReadyScreen status={status} onStart={beginReveal} /> : null}
					{screen === "ready" && !leaving ? <Reveal playing={revealing} onTour={revealToTour} onEnd={revealToTour} onRelease={releaseDesk} /> : null}
					{/* After the reveal in the document, so the ready screen's light paints over the reveal's background and under the panel. Paused once Reveal starts so two shaders never compete. */}
					{screen === "ready" && !leaving ? <StageLight paused={revealing} /> : null}
				</div>
			) : null}
			{screen === "tour" ? <Tour host={host} demo={status?.demo ?? null} platform={platform} skipCinema={cinemaSkipped} onEnd={() => (localModel ? finish() : setScreen("signin"))} /> : null}
			{screen === "signin" ? <SignInSheet platform={platform} onFinish={finish} /> : null}
			{screen === "tour" || screen === "signin" ? <BackgroundReading status={status} /> : null}
		</div>
	);
}

/** The app-icon tile, or (`mark`) the bare sunflower the folder, reading and ready screens draw (Figma 156:1125, 162:1244, 162:1308). */
function Logo({ className, mark = false }: { readonly className?: string; readonly mark?: boolean }): ReactElement {
	return <img className={cn("fr-logo", className)} src={mark ? dazziMark : dazziLogo} alt="" draggable={false} />;
}

/** The stage screens' secondary action (Figma 762:224): plain text with a faint Del key, a step below the blue button. */
function BackButton({ onBack }: { readonly onBack: () => void }): ReactElement {
	const { t } = useTranslation();
	useDeleteToGoBack(onBack);
	return (
		<button type="button" className="fr-btn fr-btn--back fr-btn--stage" data-action="first-run-back" onClick={onBack}>
			{t("firstRun.back")}
			<kbd className="fr-kbd fr-kbd--faint">Del</kbd>
		</button>
	);
}

/** Delete (or Backspace) outside a text field goes back a screen, as the faint Del key on the back button says. */
function useDeleteToGoBack(onBack: () => void): void {
	const backRef = useRef(onBack);
	backRef.current = onBack;
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if ((event.key !== "Delete" && event.key !== "Backspace") || event.isComposing || isTextTarget(event.target)) return;
			event.preventDefault();
			event.stopPropagation();
			backRef.current();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, []);
}

/* -------------------------------------------------------------- AI choice */

type AiChoice = "cloud" | "local";

/** What the server screen keeps when the person goes on or comes back: the form, and the provider it saved. */
interface ServerDraft {
	readonly label: string;
	readonly baseUrl: string;
	readonly provider: ProviderSummary | null;
}

/** The message alone: Electron wraps a handler's error as "Error invoking remote method 'x': Error: <message>". */
function errorText(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error);
	return text.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, "");
}

/** Ollama's own address; LM Studio users change the port. */
const DEFAULT_LOCAL_SERVER_URL = "http://localhost:11434";

/** Where answers are made (Figma 762:138): Dazzi's cloud, the default, or a local server on this computer. */
function AiChoiceScreen({ initial, onChoose }: { readonly initial: AiChoice; readonly onChoose: (choice: AiChoice) => void }): ReactElement {
	const { t } = useTranslation();
	const [choice, setChoice] = useState<AiChoice>(initial);
	const go = useCallback(() => onChoose(choice), [onChoose, choice]);
	useEnterToStart(go, true);
	const tile = (value: AiChoice, icon: ReactElement, badge: boolean): ReactElement => (
		<button type="button" role="radio" aria-checked={choice === value} className="fr-ai-tile" data-choice={value} data-state={choice === value ? "on" : "off"} onClick={() => setChoice(value)}>
			<span className="fr-ai-tile-icon">{icon}</span>
			<span className="fr-ai-tile-radio" aria-hidden="true" />
			<span className="fr-ai-tile-title">
				{t(`firstRun.ai.${value}.title`, { app: APP_NAME })}
				{badge ? <em className="fr-ai-tile-badge">{t("firstRun.ai.recommended")}</em> : null}
			</span>
			<span className="fr-ai-tile-body">{t(`firstRun.ai.${value}.body`, { app: APP_NAME })}</span>
		</button>
	);
	return (
		<section className="fr-panel fr-ai">
			<Logo className="fr-logo--stage" mark />
			<h1 className="fr-title fr-title--stage">{t("firstRun.ai.title")}</h1>
			<p className="fr-lead fr-lead--stage">{t("firstRun.ai.lead")}</p>
			<div className="fr-ai-tiles" role="radiogroup" aria-label={t("firstRun.ai.title")}>
				{tile("cloud", <AiCloudIcon />, true)}
				{tile("local", <AiLocalIcon />, false)}
			</div>
			<div className="fr-actions fr-actions--stage">
				<button type="button" className="fr-btn fr-btn--primary fr-btn--stage" data-action="ai-continue" onClick={go}>
					{t("firstRun.ai.continue")}
					<kbd className="fr-kbd">↵</kbd>
				</button>
			</div>
		</section>
	);
}

/** A local server's address (Figma 762:181): one card of label-left rows, saved and probed with the same call Settings uses. */
function ServerScreen({
	draft,
	onBack,
	onLater,
	onConnected,
}: {
	readonly draft: ServerDraft | null;
	readonly onBack: () => void;
	readonly onLater: () => void;
	readonly onConnected: (draft: ServerDraft) => void;
}): ReactElement {
	const { t } = useTranslation();
	const [label, setLabel] = useState(draft?.label ?? t("settingsCore.ai.server.defaultLocal"));
	const [baseUrl, setBaseUrl] = useState(draft?.baseUrl ?? DEFAULT_LOCAL_SERVER_URL);
	const [apiKey, setApiKey] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const ready = label.trim().length > 0 && /^https?:\/\/[^\s/]+/iu.test(baseUrl.trim());
	const connect = useCallback(() => {
		if (!ready || busy) return;
		setBusy(true);
		setError(null);
		const settings = window.autorag.settings;
		const editing = draft?.provider?.id;
		void (async () => {
			try {
				const before = new Set((await settings.providersList()).map((provider) => provider.id));
				const providers = await settings.providersUpsert({
					...(editing === undefined ? {} : { id: editing }),
					kind: "local",
					label: label.trim(),
					baseUrl: baseUrl.trim(),
					...(apiKey.trim().length > 0 ? { apiKey: apiKey.trim() } : {}),
				});
				const provider = providers.find((entry) => (editing === undefined ? entry.kind === "local" && !before.has(entry.id) : entry.id === editing)) ?? null;
				if (provider === null) throw new Error(t("main.errors.provider.serverUnreachable"));
				onConnected({ label: label.trim(), baseUrl: baseUrl.trim(), provider });
			} catch (cause) {
				setError(errorText(cause));
				setBusy(false);
			}
		})();
	}, [ready, busy, draft, label, baseUrl, apiKey, onConnected, t]);
	useEnterToStart(connect, ready && !busy);
	return (
		<section className="fr-panel fr-server">
			<Logo className="fr-logo--stage" mark />
			<h1 className="fr-title fr-title--stage">{t("firstRun.server.title")}</h1>
			<p className="fr-lead fr-lead--stage">{t("firstRun.server.lead")}</p>
			<div className="fr-rows">
				<label className="fr-row">
					<span className="fr-row-label">{t("settingsCore.ai.server.name")}</span>
					<input className="fr-row-input" value={label} disabled={busy} onChange={(event) => setLabel(event.target.value)} />
				</label>
				<label className="fr-row">
					<span className="fr-row-label">{t("settingsCore.ai.server.baseUrl")}</span>
					<input className="fr-row-input" value={baseUrl} disabled={busy} spellCheck={false} onChange={(event) => setBaseUrl(event.target.value)} />
				</label>
				<label className="fr-row">
					<span className="fr-row-label">{t("settingsCore.ai.server.apiKeyOptional")}</span>
					<input className="fr-row-input" type="password" value={apiKey} disabled={busy} placeholder={t("settingsCore.ai.server.optionalPlaceholder")} onChange={(event) => setApiKey(event.target.value)} />
				</label>
			</div>
			{error !== null ? (
				<p className="fr-row-error" role="alert">
					{error}
				</p>
			) : null}
			<button type="button" className="fr-link" data-action="server-later" onClick={onLater}>
				{t("firstRun.server.later")}
			</button>
			<div className="fr-actions fr-actions--stage">
				<BackButton onBack={onBack} />
				<button type="button" className="fr-btn fr-btn--primary fr-btn--stage" data-action="server-connect" disabled={!ready || busy} onClick={connect}>
					{busy ? t("firstRun.server.connecting") : t("firstRun.server.connect")}
					{busy ? null : <kbd className="fr-kbd">↵</kbd>}
				</button>
			</div>
		</section>
	);
}

/** One of the connected server's models (Figma 762:224), written to the config as the answer model the way Settings writes it. */
function ModelScreen({ provider, onBack, onDone }: { readonly provider: ProviderSummary; readonly onBack: () => void; readonly onDone: () => void }): ReactElement {
	const { t } = useTranslation();
	const [query, setQuery] = useState("");
	const [picked, setPicked] = useState<string | null>(provider.models[0]?.id ?? null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const needle = query.trim().toLowerCase();
	const shown = needle.length === 0 ? provider.models : provider.models.filter((model) => `${model.id} ${model.name}`.toLowerCase().includes(needle));
	const entry: ModelCatalogEntry | null = provider.models.find((model) => model.id === picked) ?? null;
	const done = useCallback(() => {
		if (entry === null || busy) return;
		setBusy(true);
		setError(null);
		void window.autorag.settings
			.configPatch(modelConfigUpdates(entry))
			.then(onDone)
			.catch((cause: unknown) => {
				setError(errorText(cause));
				setBusy(false);
			});
	}, [entry, busy, onDone]);
	useEnterToStart(done, entry !== null && !busy);
	return (
		<section className="fr-panel fr-model">
			<Logo className="fr-logo--stage" mark />
			<h1 className="fr-title fr-title--stage">{t("firstRun.model.title")}</h1>
			<p className="fr-lead fr-lead--stage fr-lead--ok">{t("firstRun.model.connected", { name: provider.name })}</p>
			<div className="fr-rows" role="radiogroup" aria-label={t("firstRun.model.title")}>
				<label className="fr-row fr-row--search">
					<ModelSearchIcon className="fr-row-icon" />
					<input className="fr-row-input" value={query} placeholder={t("firstRun.model.search")} onChange={(event) => setQuery(event.target.value)} />
				</label>
				{shown.map((model) => (
					<button
						key={model.id}
						type="button"
						role="radio"
						aria-checked={model.id === picked}
						className="fr-row fr-row--model"
						data-state={model.id === picked ? "on" : "off"}
						onClick={() => setPicked(model.id)}
					>
						<span className="fr-row-radio" aria-hidden="true" />
						<span className="fr-row-model">{model.name}</span>
					</button>
				))}
				{shown.length === 0 ? <p className="fr-row fr-row--empty">{t("firstRun.model.none")}</p> : null}
			</div>
			{error !== null ? (
				<p className="fr-row-error" role="alert">
					{error}
				</p>
			) : (
				<p className="fr-row-hint">{t("firstRun.model.hint")}</p>
			)}
			<div className="fr-actions fr-actions--stage">
				<BackButton onBack={onBack} />
				<button type="button" className="fr-btn fr-btn--primary fr-btn--stage" data-action="model-done" disabled={entry === null || busy} onClick={done}>
					{t("firstRun.model.done")}
					<kbd className="fr-kbd">↵</kbd>
				</button>
			</div>
		</section>
	);
}

/* ---------------------------------------------------------------- folders */

/** Brand names stay as they are in every language; the OS's own folders are translated. */
const CLOUD_LABELS: Readonly<Partial<Record<FirstRunFolderKind, string>>> = {
	iCloudDrive: "iCloud Drive",
	googleDrive: "Google Drive",
	dropbox: "Dropbox",
	oneDrive: "OneDrive",
};

function FolderIcon({ kind }: { readonly kind: FirstRunFolderKind }): ReactElement {
	switch (kind) {
		case "desktop":
			return <DesktopFolderIcon className="fr-folder-chip-icon" />;
		case "documents":
			return <DocumentsFolderIcon className="fr-folder-chip-icon" />;
		case "downloads":
			return <DownloadsFolderIcon className="fr-folder-chip-icon" />;
		case "iCloudDrive":
			return <CloudFolderIcon className="fr-folder-chip-icon" />;
		default:
			return <DriveFolderIcon className="fr-folder-chip-icon" />;
	}
}

/** Before anything is read: the folders the first run will read, each one a chip that switches it on or off. */
function FoldersScreen({ onStart, onBack }: { readonly onStart: (folders: readonly string[]) => void; readonly onBack: () => void }): ReactElement {
	const { t } = useTranslation();
	const [folders, setFolders] = useState<readonly FirstRunFolder[] | null>(null);
	const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
	const startRef = useRef(onStart);
	startRef.current = onStart;

	useEffect(() => {
		let live = true;
		void onboarding()
			.folders()
			.then((offered) => {
				if (!live) return;
				// Nothing to choose from: read what there is rather than ask about nothing.
				if (offered.length === 0) {
					startRef.current([]);
					return;
				}
				setFolders(offered);
				setChosen(new Set(offered.filter((folder) => folder.selected).map((folder) => folder.path)));
			})
			.catch((error: unknown) => console.error("[first-run] folders failed", error));
		return () => {
			live = false;
		};
	}, []);

	const count = folders?.filter((folder) => chosen.has(folder.path)).length ?? 0;
	const start = useCallback(() => {
		if (folders === null || count === 0) return;
		startRef.current(folders.filter((folder) => chosen.has(folder.path)).map((folder) => folder.path));
	}, [folders, chosen, count]);
	useEnterToStart(start, count > 0);
	const toggle = (path: string): void =>
		setChosen((previous) => {
			const next = new Set(previous);
			if (next.has(path)) next.delete(path);
			else next.add(path);
			return next;
		});

	return (
		<section className="fr-panel fr-folders">
			<Logo className="fr-logo--stage" mark />
			<h1 className="fr-title fr-title--stage">{t("firstRun.folders.title", { app: APP_NAME })}</h1>
			<p className="fr-lead fr-lead--stage">{t("firstRun.folders.lead")}</p>
			<div className="fr-folder-chips" role="group" aria-label={t("firstRun.folders.groupLabel")}>
				{(folders ?? []).map((folder) => {
					const on = chosen.has(folder.path);
					return (
						<button
							key={folder.path}
							type="button"
							className="fr-folder-chip"
							data-state={on ? "on" : "off"}
							data-folder-kind={folder.kind}
							aria-pressed={on}
							title={folder.path}
							onClick={() => toggle(folder.path)}
						>
							<FolderIcon kind={folder.kind} />
							<span>{CLOUD_LABELS[folder.kind] ?? t(`firstRun.folders.kind.${folder.kind as "desktop" | "documents" | "downloads"}`)}</span>
						</button>
					);
				})}
			</div>
			<div className="fr-actions fr-actions--stage">
				<BackButton onBack={onBack} />
				<button type="button" className="fr-btn fr-btn--primary fr-btn--hero fr-btn--stage" data-action="folders-start" disabled={count === 0} onClick={start}>
					{count > 0 ? t("firstRun.folders.start", { count }) : t("firstRun.folders.startNone")}
					{count > 0 ? <kbd className="fr-kbd">↵</kbd> : null}
				</button>
			</div>
		</section>
	);
}

/* ------------------------------------------------------------------ setup */

function SetupScreen({
	status,
	playing,
	onPlay,
	onStop,
	onStart,
}: {
	readonly status: SetupStatus | null;
	readonly playing: boolean;
	readonly onPlay: () => void;
	/** The game's ✕: back to the floating logo (and to the ready screen if the run finished meanwhile). */
	readonly onStop: () => void;
	readonly onStart: () => void;
}): ReactElement {
	const { t } = useTranslation();
	const stage = status?.stage ?? "idle";
	const progress = Math.max(0, Math.min(100, Math.round(status?.progress ?? 0)));
	const [fading, setFading] = useState(false);
	const dockRef = useRef<HTMLDivElement>(null);
	/** Where the progress bar was when the logo was tapped, so it can glide down to its place under the board. */
	const dockFrom = useRef<number | null>(null);
	const done = playing && stage === "ready";
	const earlyReady = canStartEarly(status);
	useEnterToStart(onStart, done || earlyReady);
	const readyCount = useReadyCount(status);
	const closeGame = useCallback(() => {
		setFading(false);
		onStop();
	}, [onStop]);

	// A failed run drops the game; once it recovers the screen starts over from the floating logo.
	useEffect(() => {
		if (stage === "failed") setFading(false);
	}, [stage]);

	useEffect(() => {
		if (!fading) return;
		const timer = window.setTimeout(() => {
			dockFrom.current = dockRef.current?.getBoundingClientRect().top ?? null;
			onPlay();
		}, INTRO_FADE_MS);
		return () => window.clearTimeout(timer);
	}, [fading, onPlay]);

	useLayoutEffect(() => {
		const dock = dockRef.current;
		const from = dockFrom.current;
		dockFrom.current = null;
		if (!playing || dock === null || from === null) return;
		const dy = from - dock.getBoundingClientRect().top;
		if (dy === 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		const easing = getComputedStyle(document.documentElement).getPropertyValue("--fr-spring-rise").trim() || "ease-out";
		dock.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 900, easing });
	}, [playing]);

	if (stage === "failed") {
		return (
			<section className="fr-panel fr-setup" data-state="failed">
				<Logo className="fr-logo--sm fr-logo--still" />
				<h1 className="fr-title">{t("firstRun.setup.failedTitle")}</h1>
				<p className="fr-lead">{t("firstRun.setup.failedLead")}</p>
				<div className="fr-actions">
					<button type="button" className="fr-btn fr-btn--primary" data-action="setup-retry" autoFocus onClick={() => void onboarding().start()}>
						{t("firstRun.setup.retry")}
					</button>
				</div>
			</section>
		);
	}
	const total = status?.totalFiles ?? 0;
	const processed = Math.min(status?.processedFiles ?? 0, total);
	const remaining = status?.remainingMinutes ?? null;
	// Every hook is called above the failed return: a run that fails changes what is rendered, never how many hooks run.
	return (
		<section className="fr-panel fr-setup" data-mode={playing ? "game" : "intro"}>
			{playing ? null : (
				<div className={cn("fr-intro", fading && "fr-intro--fading")}>
					<button type="button" className="fr-logo-btn" data-action="game-start" aria-label={t("firstRun.game.invite")} disabled={fading} onClick={() => setFading(true)}>
						<span className="fr-logo-ring" />
						<Logo className="fr-logo--stage fr-logo--breathe" mark />
						<span className="fr-invite">{t("firstRun.game.invite")}</span>
					</button>
					<h1 className="fr-title fr-title--stage">{t("firstRun.setup.title")}</h1>
					<p className="fr-lead fr-lead--stage">{t("firstRun.setup.lead", { app: APP_NAME })}</p>
				</div>
			)}
			{playing ? <MineGame onClose={closeGame} /> : null}
			<div className="fr-dock" ref={dockRef}>
				{done ? (
					<div className="fr-dock-ready" data-role="dock-ready">
						<Logo className="fr-logo--dock" mark />
						<div className="fr-dock-copy">
							<h1 className="fr-title fr-title--dock">{t("firstRun.ready.title")}</h1>
							<p className="fr-dock-lead">{t("firstRun.ready.lead", { count: readyCount.toLocaleString() })}</p>
						</div>
						<button type="button" className="fr-btn fr-btn--primary fr-btn--stage" data-action="first-run-start" onClick={onStart}>
							{t("firstRun.ready.start")}
							<kbd className="fr-kbd">↵</kbd>
						</button>
					</div>
				) : (
					<>
						<div className="fr-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label={t("firstRun.setup.title")}>
							<div className="fr-progress-fill" style={{ transform: `scaleX(${progress / 100})` }} />
						</div>
						<div className="fr-progress-meta">
							<span className="fr-progress-now">
								<span className="fr-stage-label" key={stage}>{t(`firstRun.setup.stage.${stage}`)}</span>
								{stage === "indexing" && total > 0 ? (
									<span title={status?.recentFile ?? undefined}>{t("firstRun.setup.files", { processed: processed.toLocaleString(), total: total.toLocaleString() })}</span>
								) : null}
							</span>
							<span>{remaining !== null ? t("firstRun.setup.remaining", { minutes: Math.max(1, remaining) }) : null}</span>
						</div>
						{canStartEarly(status) ? (
							<div className="fr-early" data-role="early-start">
								<button type="button" className="fr-btn fr-btn--primary fr-btn--hero fr-btn--stage" data-action="start-early" autoFocus onClick={onStart}>
									{t("firstRun.early.start")}
									<kbd className="fr-kbd">↵</kbd>
								</button>
							</div>
						) : null}
					</>
				)}
			</div>
		</section>
	);
}

/**
 * The first index carries on behind the app once the person started it early: through the tour and the sign-in
 * sheet this keeps saying so, with the same counts the setup screen showed, so the person knows why search is not
 * complete yet. Gone when the files are read.
 */
function BackgroundReading({ status }: { readonly status: SetupStatus | null }): ReactElement | null {
	const { t } = useTranslation();
	if (status === null || status.stage === "ready" || status.stage === "failed" || status.stage === "idle") return null;
	const total = status.totalFiles;
	const processed = Math.min(status.processedFiles, total);
	const progress = Math.max(0, Math.min(99, Math.round(status.progress)));
	return (
		<div className="fr-bg" data-role="background-reading" role="status">
			<span className="fr-coach-spinner" aria-hidden="true" />
			<span className="fr-bg-text">
				{total > 0 ? t("firstRun.background.counts", { processed: processed.toLocaleString(), total: total.toLocaleString() }) : t("firstRun.background.reading")}
			</span>
			<span className="fr-bg-percent">{progress}%</span>
		</div>
	);
}

/**
 * The file count the ready caption shows. It only grows: a status that briefly reports fewer
 * files (a late tick, a poll answer, `processedFiles` still 0 while `totalFiles` is known) must not
 * change the sentence under the title once it is on screen. What it counts is {@link indexedFileCount}.
 */
function useReadyCount(status: SetupStatus | null): number {
	const best = useRef(0);
	best.current = Math.max(best.current, indexedFileCount(status));
	return best.current;
}

/** Enter starts the app: captured, so it never reaches the Finder's own shortcuts behind the layer. */
function useEnterToStart(onStart: () => void, active: boolean): void {
	const startRef = useRef(onStart);
	startRef.current = onStart;
	useEffect(() => {
		if (!active) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Enter" || event.isComposing) return;
			event.preventDefault();
			event.stopPropagation();
			startRef.current();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [active]);
}

/* ------------------------------------------------------------------ ready */

function ReadyScreen({ status, onStart }: { readonly status: SetupStatus | null; readonly onStart: () => void }): ReactElement {
	const { t } = useTranslation();
	useEnterToStart(onStart, true);
	const count = useReadyCount(status);
	return (
		<section className="fr-panel fr-ready">
			<div className="fr-done-mark">
				<Logo className="fr-logo--stage" mark />
				{/* The reveal's light sweep, clipped to the sunflower itself. */}
				<span className="fr-reveal-sweep" aria-hidden="true" style={{ maskImage: `url(${dazziMark})`, WebkitMaskImage: `url(${dazziMark})` }}>
					<span />
				</span>
				<span className="fr-status-mark" aria-hidden="true">
					<CheckIcon size={18} />
				</span>
			</div>
			<h1 className="fr-title fr-title--stage">{t("firstRun.ready.title")}</h1>
			<p className="fr-lead fr-lead--stage">{t("firstRun.ready.lead", { count: count.toLocaleString() })}</p>
			<button type="button" className="fr-btn fr-btn--primary fr-btn--hero fr-btn--stage" data-action="first-run-start" autoFocus onClick={onStart}>
				{t("firstRun.ready.start")}
				<kbd className="fr-kbd">↵</kbd>
			</button>
		</section>
	);
}

/* ------------------------------------------------------------------- tour */

type AnswerState = "idle" | "running" | "done" | "failed";

/** Where each step's spotlight frames. */
function anchorFor(step: TourStepId, citeReady: boolean): string | null {
	switch (step) {
		case "ask":
			// The visible input box, not the composer strip around it (which spans the pane and, on an empty chat, the greeting).
			return `${AI_HOST} form.composer .compose-box`;
		case "cite":
			return citeReady ? `${AI_HOST} .assistant-msg` : `${AI_HOST} .ai-body`;
		case "evidence":
			return ".inspector-column";
		case "anything":
			return `${AI_HOST} form.composer .compose-box`;
	}
}

/** How long `.fr-lap-glow` stays on the chat bar: its light's lap and fade (first-run.css) with room to spare. */
const LAP_GLOW_MS = 1400;

/**
 * 완료 at the tour's end: the app's yellow/blue AI light runs once around the chat bar (first-run.css `.fr-lap-glow`)
 * and the field takes the caret, so the next question is the person's own.
 */
function lapChatBar(): void {
	const box = document.querySelector<HTMLElement>(`${AI_HOST} form.composer .compose-box`);
	if (box === null) return;
	box.classList.remove("fr-lap-glow");
	void box.offsetWidth; // restart the animation if it is still running
	box.classList.add("fr-lap-glow");
	window.setTimeout(() => box.classList.remove("fr-lap-glow"), LAP_GLOW_MS);
	box.querySelector<HTMLTextAreaElement>("textarea")?.focus();
}

/** Exact clickable target the animated cursor taps on during click-required steps. */
function clickTargetFor(step: TourStepId, ready: boolean): string | null {
	switch (step) {
		case "ask":
			return ready ? `${AI_HOST} form.composer button.send[type="submit"]` : null;
		case "cite":
			return ready ? `${AI_HOST} .cite` : null;
		default:
			return null;
	}
}

function Tour({
	host,
	demo,
	platform,
	skipCinema = false,
	onEnd,
}: {
	readonly host: FirstRunHost;
	readonly demo: SetupStatus["demo"];
	readonly platform: string;
	/** The reveal already introduced the app: go straight to the first step. */
	readonly skipCinema?: boolean;
	readonly onEnd: () => void;
}): ReactElement {
	const { t } = useTranslation();
	const skipCinemaRef = useRef(skipCinema);
	const [cinema, setCinema] = useState<"off" | "on" | "out">("off");
	const [step, setStep] = useState<TourStepId | null>(null);
	const [typed, setTyped] = useState(0);
	const [answer, setAnswer] = useState<AnswerState>("idle");
	const [cited, setCited] = useState(false);
	const hostRef = useRef(host);
	hostRef.current = host;
	const question = demo?.question ?? "";

	useEffect(() => {
		if (skipCinemaRef.current) return; // No title card to wait through: the first step opens from the effect below.
		const on = window.setTimeout(() => setCinema("on"), CINEMA_IN_MS);
		const out = window.setTimeout(() => setCinema("out"), CINEMA_OUT_MS - 600);
		const off = window.setTimeout(() => {
			setCinema("off");
			setStep(stepsRef.current[0] ?? null);
		}, CINEMA_OUT_MS);
		return () => {
			window.clearTimeout(on);
			window.clearTimeout(out);
			window.clearTimeout(off);
		};
	}, []);

	const steps = tourSteps({ demo: question.length > 0 });
	const stepsRef = useRef(steps);
	stepsRef.current = steps;
	const stepRef = useRef(step);
	stepRef.current = step;

	// The evidence step frames the inspector, which a narrow window has folded: open it for the step, and fold it again
	// after, so it does not cover the chat the next step points at.
	useEffect(() => {
		if (step !== "evidence") return;
		hostRef.current.showInspector();
		return () => hostRef.current.releaseInspector();
	}, [step]);

	// After the reveal there is no cinema timer to wait on, so the first step opens at once. A tour with nothing to show ends rather than sit empty.
	useEffect(() => {
		if (!skipCinemaRef.current || stepRef.current !== null) return;
		if (steps.length > 0) setStep(steps[0] ?? null);
		else onEnd();
	}, [steps, onEnd]);

	const advance = useCallback(() => {
		const current = stepRef.current;
		if (current === null) return;
		const next = nextStep(steps, current, { cited });
		if (next === null) {
			if (current === "anything") lapChatBar();
			onEnd();
		} else setStep(next);
	}, [steps, cited, onEnd]);

	// The answer's progress, from the search stream the panel itself listens to.
	useEffect(() => {
		const off = window.autorag.search.onEvent?.((event) => {
			const current = stepRef.current;
			if (current !== "ask" && current !== "cite") return;
			if (event.type === "done" || event.type === "error" || event.type === "cancelled") {
				// The citation chips render with the final answer; look once it has painted.
				window.setTimeout(() => {
					const hasCite = event.type === "done" && document.querySelector(`${AI_HOST} .cite`) !== null;
					setCited(hasCite);
					setAnswer(event.type === "done" ? "done" : "failed");
				}, 250);
			} else {
				setAnswer((state) => (state === "idle" ? "running" : state));
			}
			if (current === "ask") setStep("cite");
		});
		return () => off?.();
	}, []);

	// At `ask`, type the personalized question into the composer without stealing focus mid-animation,
	// then focus the composer and reveal the send cursor once the full question is in place.
	useEffect(() => {
		if (step !== "ask" || question.length === 0) return;
		hostRef.current.focusAi();
		setTyped(0);
		let index = 0;
		let timer = 0;
		const type = (): void => {
			index += 1;
			const done = index >= question.length;
			hostRef.current.typeDraft(question.slice(0, index), done);
			setTyped(index);
			if (!done) timer = window.setTimeout(type, 18 + Math.random() * 22);
		};
		timer = window.setTimeout(type, 260);
		return () => window.clearTimeout(timer);
	}, [step, question]);

	// A first answer that fails is never shown: the chat is cleared and the tour ends, so the person meets the app, not an error.
	useEffect(() => {
		if (answer !== "failed") return;
		hostRef.current.resetAi();
		onEnd();
	}, [answer, onEnd]);

	const askReady = step === "ask" && typed >= question.length;
	const citeReady = step === "cite" && answer === "done" && cited;
	const citeFallbackNext = step === "cite" && answer === "done" && !cited;

	// The question is up in the chat as soon as it is sent: the card moves on to "답을 찾고 있어요" then, not when the
	// answer's first event arrives (which can take a while).
	useEffect(() => {
		if (step !== "ask" || !askReady) return;
		const onSubmit = (event: Event): void => {
			if (!(event.target instanceof Element) || event.target.closest(`${AI_HOST} form.composer`) === null) return;
			window.setTimeout(() => {
				if (stepRef.current === "ask") setStep("cite");
			}, 0);
		};
		document.addEventListener("submit", onSubmit, true);
		return () => document.removeEventListener("submit", onSubmit, true);
	}, [step, askReady]);

	// `cite` with a chip advances only when the user clicks the real control.
	useEffect(() => {
		if (step !== "cite" || !citeReady) return;
		const expectedStep = step;
		const targetSelector = clickTargetFor(step, true);
		if (targetSelector === null) return;
		const onClick = (event: MouseEvent): void => {
			if (!event.isTrusted || !(event.target instanceof Element) || event.target.closest(targetSelector) === null) return;
			window.setTimeout(() => {
				if (stepRef.current === expectedStep) advance();
			}, 0);
		};
		document.addEventListener("click", onClick);
		return () => document.removeEventListener("click", onClick);
	}, [step, citeReady, advance]);

	const showNext = step !== null && (ACTION_REQUIRED_STEPS[step] !== true || citeFallbackNext);
	const nextBlocked = !showNext;

	// Enter moves on at readout steps (`evidence`, `anything`, or an uncited answer fallback), never bypassing action steps.
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Enter" || event.isComposing || isTextTarget(event.target) || nextBlocked || stepRef.current === null) return;
			event.preventDefault();
			event.stopPropagation();
			advance();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [advance, nextBlocked]);

	const subtitle = platform === "win32" ? t("firstRun.cinema.subtitleWindows") : t("firstRun.cinema.subtitleMac");
	const index = step === null ? 0 : steps.indexOf(step);
	const waiting = step === "cite" && (answer === "idle" || answer === "running");
	const noCite = step === "cite" && answer === "done" && !cited;
	const isFallbackDemo = demo?.fallback === true;
	const title =
		step === null
			? ""
			: waiting
				? t("firstRun.tour.cite.waitingTitle")
				: noCite
						? t("firstRun.tour.cite.noCiteTitle")
						: step === "ask" && isFallbackDemo
							? t("firstRun.tour.ask.fallbackTitle")
							: t(`firstRun.tour.${step}.title`);
	const body =
		step === null
			? ""
			: waiting
				? t("firstRun.tour.cite.waitingBody")
				: noCite
						? t("firstRun.tour.cite.noCiteBody")
						: step === "ask" && isFallbackDemo
							? t("firstRun.tour.ask.fallbackBody")
							: t(`firstRun.tour.${step}.body`);
	const last = step !== null && nextStep(steps, step, { cited }) === null;
	const clickReady = step === "ask" ? askReady : step === "cite" ? citeReady : false;

	return (
		<>
			{cinema === "off" ? null : (
				<div className={cn("fr-cinema", cinema === "out" && "fr-cinema--out")} aria-live="polite">
					<div className="fr-cinema-bars" />
					<div className="fr-cinema-copy">
						<Logo className="fr-logo--cinema" />
						<h1 className="fr-cinema-title">{t("firstRun.cinema.title", { name: APP_NAME })}</h1>
						<p className="fr-cinema-sub">{subtitle}</p>
					</div>
				</div>
			)}
			{/* While the question types nothing covers the screen: the spotlight, the card, the sunflower and the ring come
			    at once when it is all there, the sunflower already on 보내기, so nothing travels into place. */}
			{step === null || (step === "ask" && !askReady) ? null : (
				<Coach
					step={step}
					selector={anchorFor(step, citeReady)}
					clickSelector={clickTargetFor(step, clickReady)}
					last={last}
					index={index}
					count={noCite ? index + 1 : steps.length}
					title={title}
					body={body}
					waiting={waiting}
					showNext={showNext}
					nextDisabled={nextBlocked}
					nextLabel={last ? t("firstRun.tour.finish") : t("firstRun.tour.next")}
					onNext={advance}
					onSkip={onEnd}
				/>
			)}
		</>
	);
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
	if (a === null || b === null) return a === b;
	return Math.abs(a.left - b.left) < 0.5 && Math.abs(a.top - b.top) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
}

/** A spotlight on the anchor, the sunflower (with a ring on a small click target), and the card beside it (Figma 156:591). */
function Coach({
	step,
	selector,
	clickSelector,
	last,
	index,
	count,
	title,
	body,
	waiting,
	showNext,
	nextDisabled,
	nextLabel,
	onNext,
	onSkip,
}: {
	readonly step: TourStepId;
	readonly selector: string | null;
	readonly clickSelector: string | null;
	/** The last step: 완료 alone, no 건너뛰기. */
	readonly last: boolean;
	readonly index: number;
	readonly count: number;
	readonly title: string;
	readonly body: string;
	readonly waiting: boolean;
	readonly showNext: boolean;
	readonly nextDisabled: boolean;
	readonly nextLabel: string;
	readonly onNext: () => void;
	readonly onSkip: () => void;
}): ReactElement {
	const { t } = useTranslation();
	const [rect, setRect] = useState<Rect | null>(null);
	const [clickRect, setClickRect] = useState<Rect | null>(null);
	const [size, setSize] = useState({ width: 320, height: 160 });
	const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
	const bubbleRef = useRef<HTMLDivElement>(null);

	// A target the cursor will point at is brought into the window once, when it appears (a long answer in a short
	// window leaves the first citation chip above the chat's top).
	useEffect(() => {
		const element = clickSelector === null ? null : document.querySelector<HTMLElement>(clickSelector);
		if (element !== null) revealTarget(element, window.innerHeight);
	}, [clickSelector]);

	// Track the spotlight anchor, click target, and drag source/destination against the live Finder layout every frame.
	useEffect(() => {
		let frame = 0;
		const measure = (query: string | null): Rect | null => {
			const element = query === null ? null : document.querySelector(query);
			const box = element?.getBoundingClientRect();
			return box === undefined || box.width === 0 || box.height === 0 ? null : { left: box.left, top: box.top, width: box.width, height: box.height };
		};
		const tick = (): void => {
			const nextRect = measure(selector);
			const nextClick = measure(clickSelector);
			setRect((previous) => (sameRect(previous, nextRect) ? previous : nextRect));
			setClickRect((previous) => (sameRect(previous, nextClick) ? previous : nextClick));
			setViewport((previous) => (previous.width === window.innerWidth && previous.height === window.innerHeight ? previous : { width: window.innerWidth, height: window.innerHeight }));
			frame = window.requestAnimationFrame(tick);
		};
		tick();
		return () => window.cancelAnimationFrame(frame);
	}, [selector, clickSelector]);

	useLayoutEffect(() => {
		const element = bubbleRef.current;
		if (element === null) return;
		const width = element.offsetWidth;
		const height = element.offsetHeight;
		setSize((previous) => (previous.width === width && previous.height === height ? previous : { width, height }));
	});

	// While the answer is written the card waits at the window's right middle; the answer itself puts it below.
	const place = placeBubble(rect, viewport, size, step === "cite" ? (waiting ? "right-middle" : "below") : undefined);
	const pad = 6;
	const spot: CSSProperties =
		rect === null
			? { left: viewport.width / 2, top: viewport.height / 2, width: 0, height: 0, opacity: 0.55 }
			: { left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 };
	return (
		<div className="fr-tour">
			{/* Drawn anew when it first finds its target, so it opens out from that target's centre (first-run.css). */}
			<div key={rect === null ? "none" : "spot"} className={cn("fr-spot", rect === null && "fr-spot--none")} style={spot} />
			<CoachMarker target={clickRect} spot={clickRect === null ? rect : null} data={{ "data-target-step": step }} bounds={viewport} avoid={{ left: place.left, top: place.top, width: size.width, height: size.height }} />
			<div ref={bubbleRef} className="fr-coach" data-step={step} data-side={place.side} style={{ left: place.left, top: place.top }} role="dialog" aria-label={title}>
				<CoachCard
					key={step}
					title={title}
					body={body}
					index={index}
					count={count}
					waiting={waiting}
					skip={
						last && showNext ? null : (
							<button type="button" className="fr-coach-link" data-action="tour-skip" onClick={onSkip}>
								{t("firstRun.tour.skip")}
							</button>
						)
					}
				>
					{showNext ? (
						<button type="button" className="fr-coach-link fr-coach-link--primary" data-action="tour-next" disabled={nextDisabled} onClick={onNext}>
							{nextLabel}
						</button>
					) : null}
				</CoachCard>
			</div>
		</div>
	);
}

/* ----------------------------------------------------------------- sign-in */

const OTP_LENGTH = 6;
const RESEND_COOLDOWN_SECONDS = 60;

function openLegal(baseUrl: string | undefined, route: AccountLegalRoute): void {
	const open = window.autorag?.fs?.openUrl;
	if (typeof open === "function") void open(accountLegalUrl(baseUrl, route));
}

/** The end of the first run: Google, GitHub, or an in-app email code, or "나중에 할게요". No plan choice here; plans live in Settings. */
export function SignInSheet({ platform, onFinish }: { readonly platform: string; readonly onFinish: () => void }): ReactElement {
	const { t } = useTranslation();
	const [account, setAccount] = useState<AccountStatus | null>(null);
	const [email, setEmail] = useState("");
	const [sentTo, setSentTo] = useState<string | null>(null);
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [resendIn, setResendIn] = useState(0);
	// Marketing email is opt-in: the box starts empty and only a tick is sent to the account.
	const [marketingOptIn, setMarketingOptIn] = useState(false);
	const marketingRecorded = useRef(false);
	const account$ = window.autorag.account;
	useEffect(() => {
		let live = true;
		void account$
			.status()
			.then((next) => {
				if (live) setAccount(next);
			})
			.catch(() => undefined);
		const off = account$.onChanged((next) => {
			if (live) setAccount(next);
		});
		return () => {
			live = false;
			off();
		};
	}, [account$]);
	useEffect(() => {
		if (resendIn <= 0) return;
		const timer = window.setTimeout(() => setResendIn((seconds) => seconds - 1), 1000);
		return () => window.clearTimeout(timer);
	}, [resendIn]);

	const signedIn = account?.state === "signedIn";
	const signingIn = account?.state === "signingIn";
	// Whichever way the sign-in finished (Google, GitHub, email code), the account now exists.
	useEffect(() => {
		if (!signedIn || !marketingOptIn || marketingRecorded.current) return;
		marketingRecorded.current = true;
		void account$.setMarketingConsent(true, "app-signup").catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
	}, [account$, marketingOptIn, signedIn]);
	const signIn = (provider: "google" | "github"): void => {
		setError(null);
		void account$
			.signIn({ provider })
			.then(setAccount)
			.catch((reason: unknown) => setError(errorReason(reason)));
	};
	const requestCode = async (address: string): Promise<void> => {
		const trimmed = address.trim();
		if (trimmed.length === 0 || busy) return;
		setError(null);
		setBusy(true);
		try {
			const result = await account$.sendEmailOtp(trimmed);
			if (!result.ok) {
				setError(result.error);
				return;
			}
			setSentTo(result.email);
			setCode("");
			setResendIn(RESEND_COOLDOWN_SECONDS);
		} catch (reason) {
			setError(errorReason(reason));
		} finally {
			setBusy(false);
		}
	};
	const submitEmail = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		void requestCode(email);
	};
	const submitCode = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		if (sentTo === null || code.length !== OTP_LENGTH || busy) return;
		setError(null);
		setBusy(true);
		void account$
			.verifyEmailOtp(sentTo, code)
			.then((next) => {
				setAccount(next);
				if (next.state !== "signedIn" && next.error !== null) setError(next.error);
			})
			.catch((reason: unknown) => setError(errorReason(reason)))
			.finally(() => setBusy(false));
	};
	const resetEmail = (): void => {
		setSentTo(null);
		setCode("");
		setError(null);
		setResendIn(0);
	};
	const visibleError = error ?? account?.error ?? null;

	return (
		<div className="fr-sheet-scrim">
			<section className="fr-signin-sheet" role="dialog" aria-label={t("firstRun.signin.title", { app: APP_NAME })} data-state={signedIn ? "done" : signingIn ? "busy" : sentTo !== null ? "code" : "pick"}>
				{signedIn ? (
					<div className="fr-signin-done">
						<div className="fr-signin-mark">
							<Logo className="fr-logo--sm" />
							<span className="fr-signin-check" aria-hidden="true">
								<svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
									<path d="M20 6 9 17l-5-5" />
								</svg>
							</span>
						</div>
						<h2 className="fr-title fr-title--sheet">{t("firstRun.signin.signedIn")}</h2>
						{account?.account?.email ? <p className="fr-signin-email">{account.account.email}</p> : null}
						{account?.offline === true ? (
							<p className="fr-signin-note fr-signin-offline">
								<svg width={14} height={14} viewBox="0 0 14 14" aria-hidden="true">
									<circle cx="7" cy="7" r="7" fill="var(--notice-warn-badge)" />
									<rect x="6.1" y="3.2" width="1.8" height="5" rx="0.9" fill="#fff" />
									<circle cx="7" cy="10.4" r="1.1" fill="#fff" />
								</svg>
								{t("firstRun.signin.offline")}
							</p>
						) : null}
						<button type="button" className="fr-btn fr-btn--primary fr-btn--wide" data-action="signin-continue" autoFocus onClick={onFinish}>
							{t("firstRun.signin.continue")}
						</button>
						<button type="button" className="fr-link" onClick={() => void account$.signOut().then(setAccount)}>
							{t("firstRun.signin.otherAccount")}
						</button>
					</div>
				) : (
					<>
						{signingIn ? null : (
							<div className="fr-signin-head">
								<Logo className="fr-logo--sm" />
								<h2 className="fr-title fr-title--sheet">{t("firstRun.signin.title", { app: APP_NAME })}</h2>
							</div>
						)}
						{signingIn ? (
							<div className="fr-signin-busy">
								{/* A true circle centred in its box, so turning it does not wobble. */}
								<svg className="fr-signin-spinner" viewBox="0 0 34 34" fill="none" aria-hidden="true">
									<circle cx="17" cy="17" r="12.87" pathLength="100" stroke="currentColor" strokeWidth="3.75" strokeLinecap="round" strokeDasharray="79.4 20.6" />
								</svg>
								<p className="fr-signin-busy-words" role="status">
									<strong>{t("firstRun.signin.busy")}</strong>
									<small>{t("firstRun.signin.busyNote")}</small>
								</p>
								<button type="button" className="fr-signin-cancel" onClick={() => void account$.cancelSignIn().then(setAccount)}>
									{t("firstRun.signin.cancel")}
								</button>
							</div>
						) : sentTo !== null ? (
							<form className="fr-signin-form" onSubmit={submitCode}>
								<p className="fr-signin-note">{t("firstRun.signin.codeSentNote", { email: sentTo })}</p>
								<label className="fr-field">
									<span>{t("firstRun.signin.codeLabel")}</span>
									<input
										type="text"
										inputMode="numeric"
										pattern="[0-9]{6}"
										maxLength={OTP_LENGTH}
										className="fr-input fr-input--code"
										value={code}
										placeholder="000000"
										autoComplete="one-time-code"
										autoFocus
										onChange={(event) => setCode(event.target.value.replace(/\D/gu, "").slice(0, OTP_LENGTH))}
									/>
								</label>
								<button type="submit" className="fr-btn fr-btn--primary fr-btn--wide" disabled={busy || code.length !== OTP_LENGTH}>
									{busy ? t("firstRun.signin.verifyingCode") : t("firstRun.signin.verifyCode")}
								</button>
								{visibleError !== null ? (
									<p className="fr-signin-error" role="alert">
										{visibleError}
									</p>
								) : null}
								<p className="fr-signin-links">
									<button type="button" className="fr-link" disabled={busy || resendIn > 0} onClick={() => void requestCode(sentTo)}>
										{resendIn > 0 ? t("firstRun.signin.resendIn", { seconds: resendIn }) : t("firstRun.signin.resendCode")}
									</button>
									<span aria-hidden="true">·</span>
									<button type="button" className="fr-link" disabled={busy} onClick={resetEmail}>
										{t("firstRun.signin.useDifferentEmail")}
									</button>
								</p>
							</form>
						) : (
							<div className="fr-signin-form">
								<button type="button" className="fr-btn fr-btn--secondary fr-btn--brand" data-signin="google" disabled={busy} onClick={() => signIn("google")}>
									<GoogleMark />
									{t("firstRun.signin.google")}
								</button>
								<button type="button" className="fr-btn fr-btn--secondary fr-btn--brand" data-signin="github" disabled={busy} onClick={() => signIn("github")}>
									<GithubMark />
									{t("firstRun.signin.github")}
								</button>
								<div className="fr-divider">{t("firstRun.signin.or")}</div>
								<form className="fr-signin-form" onSubmit={submitEmail}>
									<label className="fr-field">
										<span>{t("firstRun.signin.emailLabel")}</span>
										<input
											type="email"
											className="fr-input"
											value={email}
											placeholder={t("firstRun.signin.emailPlaceholder")}
											autoComplete="email"
											onChange={(event) => setEmail(event.target.value)}
										/>
									</label>
									<button type="submit" className="fr-btn fr-btn--primary fr-btn--wide" data-signin="email" disabled={busy || email.trim().length === 0}>
										{busy ? t("firstRun.signin.sendingCode") : t("firstRun.signin.continueEmail")}
									</button>
								</form>
								<label className="fr-consent">
									<input type="checkbox" data-consent="marketing" checked={marketingOptIn} disabled={busy} onChange={(event) => setMarketingOptIn(event.target.checked)} />
									<span>
										<strong>{t("firstRun.signin.marketingOptIn")}</strong>
										<small>{t("firstRun.signin.marketingOptInHint")}</small>
									</span>
								</label>
							</div>
						)}
						{visibleError !== null && (signingIn || sentTo === null) ? (
							<p className="fr-signin-error" role="alert">
								{visibleError}
							</p>
						) : null}
						{signingIn ? null : (
							<button type="button" className="fr-link fr-signin-later" data-action="signin-later" onClick={onFinish}>
								{t("firstRun.signin.later")}
							</button>
						)}
						{signingIn || sentTo !== null ? null : (
							<div className="fr-signin-legal">
								<p>{t("firstRun.signin.agreeLead")}</p>
								<p className="fr-signin-legal-links">
									<button type="button" className="fr-link fr-link--inline" onClick={() => openLegal(account?.baseUrl, "terms")}>
										{t("firstRun.signin.agreeTerms")}
									</button>
									<span className="fr-signin-legal-rule" aria-hidden="true" />
									<button type="button" className="fr-link fr-link--inline" onClick={() => openLegal(account?.baseUrl, "privacy")}>
										{t("firstRun.signin.agreePrivacy")}
									</button>
									<span className="fr-signin-legal-rule" aria-hidden="true" />
									<button type="button" className="fr-link fr-link--inline" onClick={() => openLegal(account?.baseUrl, "acceptableUse")}>
										{t("firstRun.signin.agreeUse")}
									</button>
								</p>
							</div>
						)}
					</>
				)}
			</section>
		</div>
	);
}

function GoogleMark(): ReactElement {
	return (
		<svg width={16} height={16} viewBox="0 0 24 24" aria-hidden="true">
			<path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
			<path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
			<path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
			<path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
		</svg>
	);
}

function GithubMark(): ReactElement {
	return (
		<svg width={16} height={16} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
			<path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
		</svg>
	);
}
