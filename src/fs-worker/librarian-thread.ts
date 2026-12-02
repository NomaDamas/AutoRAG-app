/**
 * Entry of the librarian thread, a `worker_threads` thread the fs worker starts on its first need of the librarian
 * (`librarian-client.ts`). It is the only place in the worker's process that imports `@autorag/librarian`: the import
 * takes ~2 s on whatever event loop runs it, and the worker's must stay free to answer folder listings.
 *
 * Like the fs worker it must not import `electron`.
 */

import { parentPort, workerData } from "node:worker_threads";
import { buildVersionHistory, EverythingClient, scanWithDupey } from "@autorag/librarian";
import { createDefaultContentSearch } from "../main/content-search";
import { createFileNameSearch } from "../main/file-name-search";
import { createIndexStatusService } from "../main/index-status";
import { createDefaultSearchRelevanceGate } from "../main/search-relevance-gate";
import { createDefaultSourceSearch } from "../main/source-search";
import { launchTiedToParent } from "../main/tied-launch";
import { aliasWindowsPathKey } from "../shared/worker-env-path";
import type { LibrarianThreadData } from "./librarian-contract";
import { serveLibrarian } from "./librarian-serve";
import { adaptNodePort } from "./thread-port";

if (parentPort === null) throw new Error("librarian-thread must run as a worker thread");
// This thread's `process.env` is a copy; on Windows `PATH` is `Path` there, and the librarian reads `env.PATH`.
aliasWindowsPathKey(process.env);
const { userDataDir } = workerData as LibrarianThreadData;

serveLibrarian(adaptNodePort(parentPort), {
	services: (host) => {
		const relevanceGate = createDefaultSearchRelevanceGate(process.env, process.cwd());
		return {
			fileNameSearch: createFileNameSearch({
				userDataDir,
				locations: host.locations,
				// The librarian launches the daemon detached by default; tied to this process it cannot outlive a force-kill.
				everythingFactory: (options) => new EverythingClient({ ...options, launch: launchTiedToParent }),
			}),
			contentSearch: createDefaultContentSearch(process.env, process.cwd(), relevanceGate),
			sourceSearch: createDefaultSourceSearch(process.env, process.cwd(), relevanceGate),
			scanDuplicates: (dir) => scanWithDupey(dir),
			versionHistory: async (members) => {
				const history = await buildVersionHistory(members);
				return {
					versions: history.versions.map((v) => ({
						...v,
						relation: v.relation === "different" ? "near" : v.relation,
					})),
				};
			},
			indexStatus: createIndexStatusService({ env: process.env, cwd: process.cwd(), onRefreshed: host.indexRefreshed }),
		};
	},
	// The librarian ends the MinSync children it started on `exit`, which a terminated thread never receives.
	onShutdown: () => {
		process.emit("exit", 0);
	},
});
