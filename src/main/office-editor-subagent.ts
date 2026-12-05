import { readFile, rm } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import type { SubagentDefinition, SubagentResult } from "@autorag/librarian";
import type { DocumentEditEvent } from "../preview/shared/annotation";
import { officeEditorKind } from "../shared/office-editor-contract";
import type { DocumentEditService } from "./document-edit-service";

export const OFFICE_EDITOR_SUBAGENT_NAME = "office-editor";

export const OFFICE_EDITOR_SUBAGENT_DESCRIPTION =
	"Edits Hangul (.hwp, .hwpx), Word (.docx, .docm, .dotx, .odt), Excel (.xlsx, .xlsm, .ods), and PowerPoint (.pptx, .pptm, .potx, .ppsx) files in place using Dazzi's IeumOffice-backed structured document engines. Preserves formatting and saves an untouched original copy beside the file. Pass the document's absolute path in `files`.";

export const OFFICE_EDITOR_SUBAGENT_GUIDANCE = [
	"- Delegate edits to Hangul (.hwp/.hwpx), Word (.docx/.odt), Excel (.xlsx/.ods), and PowerPoint (.pptx) files to `office-editor`; never hand-edit Office XML via bash or scripts.",
	"- Put the document's absolute path in `files` and write `task` as the user's request plus any specific cells, slides, or paragraphs to update. One file per task; use `tasks` for several files.",
	"- Read-only questions about an Office file do not need `office-editor`: search or read the document instead.",
	"- Before every edit the subagent saves an untouched original copy next to the file and reports its path: tell the user where the original copy is.",
	"- Relay the subagent's summary in the user's language and say which file changed.",
].join("\n");

const OFFICE_EXT_PATTERN = "docx|docm|dotx|odt|xlsx|xlsm|ods|pptx|pptm|potx|ppsx|hwp|hwpx";
const QUOTED_OFFICE_PATH = new RegExp(`["'\`“”]((?:\\/|[A-Za-z]:\\\\)[^"'\`“”\\n]*?\\.(?:${OFFICE_EXT_PATTERN}))["'\`“”]`, "giu");
const BARE_OFFICE_PATH = new RegExp(`(?:^|[\\s(])((?:\\/|[A-Za-z]:\\\\)[^\\s"'\`“”]*?\\.(?:${OFFICE_EXT_PATTERN}))(?=$|[\\s),.;:!?])`, "giu");

export function officeTargets(task: string, files: readonly string[]): readonly string[] {
	const fromFiles = files.filter((file) => isAbsolute(file) && officeEditorKind(extname(file)) !== null);
	if (fromFiles.length > 0) return [...new Set(fromFiles)];
	const quoted = [...task.matchAll(QUOTED_OFFICE_PATH)].map((match) => match[1] ?? "").filter((p) => p.length > 0);
	const bare = [...task.replace(QUOTED_OFFICE_PATH, " ").matchAll(BARE_OFFICE_PATH)].map((match) => match[1] ?? "").filter((p) => p.length > 0);
	return [...new Set([...quoted, ...bare].filter((path) => isAbsolute(path)))];
}

export interface OfficeEditorSubagentDeps {
	readonly service: Pick<DocumentEditService, "start" | "cancel">;
	readonly saveOriginalCopy: (path: string) => Promise<string>;
	readonly makeRunId?: () => string;
}

export function createOfficeEditorSubagent(deps: OfficeEditorSubagentDeps): SubagentDefinition {
	const makeRunId = deps.makeRunId ?? (() => `subagent-office-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
	return {
		name: OFFICE_EDITOR_SUBAGENT_NAME,
		description: OFFICE_EDITOR_SUBAGENT_DESCRIPTION,
		guidance: OFFICE_EDITOR_SUBAGENT_GUIDANCE,
		mutatesFiles: true,
		async run({ task, files }, { signal, onUpdate }): Promise<SubagentResult> {
			const targets = officeTargets(task, files);
			if (targets.length === 0) {
				return { output: "No Office document to edit: give the file's absolute path in `files`.", isError: true };
			}
			const reports: string[] = [];
			const changedFiles: string[] = [];
			let failed = false;
			for (const path of targets) {
				if (signal?.aborted === true) {
					reports.push(`${path}: cancelled before it started.`);
					failed = true;
					break;
				}
				let originalCopy: string;
				try {
					originalCopy = await deps.saveOriginalCopy(path);
				} catch (copyError) {
					reports.push(`${path}: refused to edit because saving the untouched original copy failed (${copyError instanceof Error ? copyError.message : String(copyError)}).`);
					failed = true;
					continue;
				}

				const runId = makeRunId();
				let finalReply = "";
				let errorMessage: string | null = null;
				const onAbort = (): void => {
					void deps.service.cancel(runId);
				};
				signal?.addEventListener("abort", onAbort, { once: true });
				try {
					const outcome = await deps.service.start(
						runId,
						{ path, instruction: task, marks: [] },
						{
							send: (event: DocumentEditEvent) => {
								if (event.type === "progress") onUpdate?.(event.text);
								else if (event.type === "done") finalReply = event.reply;
								else if (event.type === "error") errorMessage = event.message;
							},
							screenshot: async () => null,
						},
					);
					if (outcome.changed) {
						changedFiles.push(path);
						reports.push(`${path}: updated (original copy saved at ${originalCopy}).${finalReply ? `\n${finalReply}` : ""}`);
					} else {
						const originalStillPresent = await readFile(originalCopy).then(() => true, () => false);
						if (originalStillPresent) await rm(originalCopy, { force: true }).catch(() => undefined);
						if (errorMessage !== null) {
							reports.push(`${path}: failed — ${errorMessage}`);
							failed = true;
						} else {
							reports.push(`${path}: unchanged.${finalReply ? `\n${finalReply}` : ""}`);
						}
					}
				} finally {
					signal?.removeEventListener("abort", onAbort);
				}
			}

			return {
				output: reports.join("\n\n"),
				...(failed && changedFiles.length === 0 ? { isError: true } : {}),
			};
		},
	};
}
