import { existsSync } from "node:fs";
import type { AutoRAGAgentOptions, RetrievalOptions, SearchDocumentsResponse } from "@autorag/librarian";
import type { Api, AssistantMessage, ImageContent, Model } from "@earendil-works/pi-ai";
import { type AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ApprovalMode } from "../shared/interaction-contract";
import type { AgentInteraction } from "./agent-interaction";
import { AttachmentContextAgent } from "./attachment-context";
import { type ContextEvent, watchContext } from "./context-watch";
import type { RunInteraction } from "./host-ui";
import { watchLocalTrack } from "./local-track";

/**
 * The AI Search agent for one chat: the librarian agent with attachment context, able to ask the person, and holding
 * ONE model conversation for the whole chat, the way the librarian's terminal UI does.
 *
 * Without a conversation, every question of a chat would start a new model session and the model would not see the
 * questions and answers before it ("no, search the internet" would mean nothing). With the pi session the librarian
 * binds through {@link AutoRAGAgent.createPiInteractiveRuntime}, the first question runs the librarian's full
 * pipeline (fast answer, verification) and every follow-up is a plain turn of the same transcript: the model answers
 * from the conversation or searches by tool call. The conversation lives in a session file, so after a restart
 * {@link openSession} resumes it, like pi's `/resume`.
 *
 * The person answers in the AI Search panel: `ask_user` questions, and the approvals the librarian's file-change
 * gate asks for in `ask` and `auto` mode. {@link bindRun} says which run is asking.
 */

/** One finished turn of a chat that has no session file yet. */
export interface SeedTurn {
	readonly question: string;
	readonly answer: string;
}

export interface OpenSessionOptions {
	/** The session file this chat kept: the conversation resumes from it. A file that is gone starts a new conversation. */
	readonly resumeFile?: string | undefined;
	/** The turns of a chat that predates its session file; the new conversation starts with them already in it. */
	readonly seed?: readonly SeedTurn[] | undefined;
}

export interface OpenedSession {
	/** Where the conversation is kept. Pi writes the file with the first answer, not before. */
	readonly sessionFile: string | undefined;
	readonly resumed: boolean;
	readonly seeded: number;
}

type Runtime = Awaited<ReturnType<InteractiveSearchAgent["createPiInteractiveRuntime"]>>;

/** What the librarian calls the user's own words in a conversation: Jev reads them to judge what the person asked for. */
interface UserRequestSink {
	record(text: string): void;
}

/**
 * The conversation's log of what the person said. The librarian feeds it from its terminal input hook, and a host
 * that runs searches itself has no way to: the log is a private field of the agent, so it is reached here by name.
 * Without it Jev would judge a file change against nothing and `auto` could never approve one. Missing or reshaped
 * after a librarian release: the agent fails to build, instead of quietly judging against nothing.
 */
function userRequestsOf(agent: object): UserRequestSink {
	const log: unknown = Reflect.get(agent, "userRequests");
	const record: unknown = typeof log === "object" && log !== null ? Reflect.get(log, "record") : undefined;
	if (typeof record !== "function") {
		throw new Error("The librarian no longer keeps AutoRAGAgent.userRequests: feed what the person said to Jev another way.");
	}
	return { record: (text) => void Reflect.apply(record, log, [text]) };
}

function zeroUsage(): AssistantMessage["usage"] {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

/** Writes a session file holding `turns` through pi's own writer, so its format is pi's; undefined when pi keeps none. */
function writeSeededSession(cwd: string, sessionDir: string | undefined, model: Model<Api>, turns: readonly SeedTurn[]): string | undefined {
	const manager = SessionManager.create(cwd, sessionDir);
	for (const turn of turns) {
		const at = Date.now();
		manager.appendMessage({ role: "user", content: [{ type: "text", text: turn.question }], timestamp: at });
		manager.appendMessage({
			role: "assistant",
			content: [{ type: "text", text: turn.answer }],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: zeroUsage(),
			stopReason: "stop",
			timestamp: at,
		});
	}
	return manager.getSessionFile();
}

export interface InteractiveSearchAgentExtras {
	/** Appended to every turn's system prompt (search, organize, config, extra, and conversational follow-ups). */
	readonly systemPromptAddendum?: string;
	/**
	 * When returning true for a Turn-1 query, routes it straight to the librarian's single-turn action (`extra`)
	 * route so app-level tool workflows (like creating/customizing Magic Actions) execute cleanly without a
	 * premature 2-phase search fast-answer. Every search and workflow tool stays available on `extra`.
	 */
	readonly routeToDirectAction?: (query: string) => boolean;
}

export class InteractiveSearchAgent extends AttachmentContextAgent {
	readonly #interaction: AgentInteraction;
	readonly #sessionDir: string | undefined;
	readonly #userRequests: UserRequestSink;
	readonly #systemPromptAddendum: string;
	readonly #wrappedRunners = new WeakSet<object>();
	#runtime: Runtime | undefined;
	#images: readonly ImageContent[] = [];
	readonly #contextListeners = new Set<(event: ContextEvent) => void>();
	/** Stops watching the bound session's context; a replaced session is watched afresh. */
	#unwatchContext: (() => void) | undefined;

	constructor(options: AutoRAGAgentOptions, interaction: AgentInteraction, extras?: InteractiveSearchAgentExtras) {
		super({
			...options,
			tools: [...(options.tools ?? []), interaction.askUserTool],
			// A message the agent wants to send is shown to the person as a card with the whole draft; nothing leaves
			// before they say so. This is the card, not the terminal dialog the librarian would otherwise fall back to.
			approveSend: interaction.approveSend,
			// The app's own `ask_user` (a question card) stands in for the librarian's terminal one, which it would
			// otherwise load into the conversation as well.
			piExtensionPaths: options.piExtensionPaths ?? [],
		});
		this.#interaction = interaction;
		this.#sessionDir = options.piSessionDir;
		this.#userRequests = userRequestsOf(this);
		this.#systemPromptAddendum = extras?.systemPromptAddendum?.trim() ?? "";
		if (extras?.routeToDirectAction !== undefined) {
			const shouldDirectRoute = extras.routeToDirectAction;
			const basePlanQuery: unknown = Reflect.get(this, "planQuery");
			if (typeof basePlanQuery === "function") {
				Object.defineProperty(this, "planQuery", {
					configurable: true,
					writable: true,
					value: async (query: string, resolved: unknown, signal: unknown, routeOverride?: unknown) => {
						if (routeOverride === undefined && shouldDirectRoute(query)) {
							return { route: "extra", queries: [query], datasources: [], web: false };
						}
						return Reflect.apply(basePlanQuery, this, [query, resolved, signal, routeOverride]);
					},
				});
			}
		}
	}

	/**
	 * Opens the chat's conversation: resumes `resumeFile`, else starts one (with `seed` already in it). Must be called
	 * before the first question; the questions of the chat then share this conversation.
	 */
	async openSession(options: OpenSessionOptions = {}): Promise<OpenedSession> {
		if (this.#runtime !== undefined) throw new Error("This chat's conversation is already open.");
		const resumeFile = options.resumeFile !== undefined && existsSync(options.resumeFile) ? options.resumeFile : undefined;
		const seed = resumeFile === undefined ? (options.seed ?? []) : [];
		const runtime = await this.#openRuntime();
		try {
			if (resumeFile !== undefined) {
				const result = await runtime.runtime.switchSession(resumeFile);
				return { sessionFile: runtime.runtime.session.sessionFile, resumed: !result.cancelled, seeded: 0 };
			}
			const file = seed.length === 0 ? undefined : writeSeededSession(runtime.runtime.cwd, this.#sessionDir, runtime.runtime.session.model as Model<Api>, seed);
			if (file !== undefined) await runtime.runtime.switchSession(file);
			return { sessionFile: runtime.runtime.session.sessionFile, resumed: false, seeded: file === undefined ? 0 : seed.length };
		} catch (error) {
			// A session file that cannot be read must not take the chat with it: the chat goes on in a new conversation.
			console.warn("[search] could not open the chat's session, starting a new one:", error instanceof Error ? error.message : error);
			await this.closeSession();
			const fresh = await this.#openRuntime();
			return { sessionFile: fresh.runtime.session.sessionFile, resumed: false, seeded: 0 };
		}
	}

	async #openRuntime(): Promise<Runtime> {
		const runtime = await this.createPiInteractiveRuntime();
		this.#runtime = runtime;
		// pi's own RPC mode does exactly this: a replaced session (resume, new) is bound again to the same host UI.
		runtime.runtime.setRebindSession(async (session) => this.#bind(session));
		await this.#bind(runtime.runtime.session);
		return runtime;
	}

	async #bind(session: AgentSession): Promise<void> {
		await session.bindExtensions({ uiContext: this.#interaction.ui, mode: "rpc" });
		if (this.#systemPromptAddendum !== "" && !this.#wrappedRunners.has(session.extensionRunner)) {
			this.#wrappedRunners.add(session.extensionRunner);
			const runner = session.extensionRunner;
			const baseEmit = runner.emitBeforeAgentStart.bind(runner);
			const addendum = this.#systemPromptAddendum;
			runner.emitBeforeAgentStart = async (trigger, systemPromptOptions) => {
				const result = await baseEmit(trigger, systemPromptOptions);
				if (typeof result.systemPromptOptions.forceSystemPrompt === "string") {
					result.systemPromptOptions.forceSystemPrompt = `${result.systemPromptOptions.forceSystemPrompt}\n\n${addendum}`;
				} else {
					result.systemPromptOptions.appendSystemPrompt = result.systemPromptOptions.appendSystemPrompt
						? `${result.systemPromptOptions.appendSystemPrompt}\n\n${addendum}`
						: addendum;
				}
				return result;
			};
		}
		this.#unwatchContext?.();
		this.#unwatchContext = watchContext(session, (event) => {
			for (const listener of [...this.#contextListeners]) listener(event);
		});
	}

	/** Calls `listener` with what the conversation does to the model's view of it (see {@link ContextEvent}); returns the stop function. */
	onContext(listener: (event: ContextEvent) => void): () => void {
		this.#contextListeners.add(listener);
		return () => {
			this.#contextListeners.delete(listener);
		};
	}

	/** The file this chat's conversation is kept in, once it has one. */
	get sessionFile(): string | undefined {
		return this.#runtime?.runtime.session.sessionFile;
	}

	/** Ends the conversation's session in this process; the file stays, and {@link openSession} resumes from it. */
	async closeSession(): Promise<void> {
		const runtime = this.#runtime;
		this.#runtime = undefined;
		this.#unwatchContext?.();
		this.#unwatchContext = undefined;
		await runtime?.dispose();
	}

	override async searchDocuments(query: string, options: RetrievalOptions = {}): Promise<SearchDocumentsResponse> {
		const text = query.trim();
		if (this.#runtime !== undefined && text !== "") {
			// In a conversation the librarian assumes its terminal hook already logged the question, and builds no
			// prompt of its own for a follow-up, so both are done here before it runs.
			await this.#deliverAttachments();
			await this.#deliverImages();
			this.#userRequests.record(text);
		}
		return super.searchDocuments(query, options);
	}

	/**
	 * Puts the attachment block (paths, URLs, and extracted content) into the conversation as its own message ahead of
	 * the question, on the first question and on follow-ups alike. That way every Turn-1 route (parallel fast,
	 * sequential fast, organize, extra, config) and every follow-up turn sees the attached paths exactly once, right
	 * before any attached image pixels.
	 */
	async #deliverAttachments(): Promise<void> {
		const session = this.#runtime?.runtime.session;
		if (session === undefined) return;
		const context = this.takeAttachmentContext();
		if (context === "") return;
		await session.sendCustomMessage({ customType: "dazzi.attachments", content: [{ type: "text", text: context }], display: false }, { triggerTurn: false });
	}

	/** The pictures of the next question (pasted or attached image files); [] clears them. */
	setAttachmentImages(images: readonly ImageContent[]): void {
		this.#images = images;
	}

	/**
	 * The pictures go into the conversation as a message of their own, ahead of the question, for the first question as
	 * well as a follow-up (the librarian's prompts are text). A model that takes no images never sees them: they are
	 * left out, not replaced by a note.
	 */
	async #deliverImages(): Promise<void> {
		const images = this.#images;
		this.#images = [];
		const session = this.#runtime?.runtime.session;
		if (images.length === 0 || session === undefined || session.model?.input.includes("image") !== true) return;
		const note = { type: "text" as const, text: "The user pasted or attached the image(s) below with their next message (each file's path is listed in the `<attachments>` block above)." };
		await session.sendCustomMessage({ customType: "dazzi.images", content: [note, ...images], display: false }, { triggerTurn: false });
	}

	/** Calls `listener` once per run, when the run takes the local track (see {@link watchLocalTrack}); returns the stop function. */
	onLocalTrack(listener: () => void): () => void {
		return watchLocalTrack(this, listener);
	}

	/** The run the next dialogs belong to; `undefined` once it ended. */
	bindRun(run: RunInteraction | undefined): void {
		this.#interaction.bind(run);
	}

	/** Takes effect immediately on the next tool call or shell command (`readonly` ↔ `full`). */
	setApprovalMode(mode: ApprovalMode): void {
		this.permissionControl.set(mode);
	}
}
