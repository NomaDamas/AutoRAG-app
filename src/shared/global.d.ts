import type { PreviewBridge } from "../preview/shared/contract";
import type { PlayerBridge } from "../player/shared/contract";
import type { AccountBridge } from "./account-contract";
import type { AnalyticsBridge } from "./analytics-contract";
import type { ActionsBridge } from "./actions-contract";
import type { AppCustomizerBridge } from "./app-customizer-contract";
import type { AutoRagBridge } from "./bridge";
import type { ConversionBridge } from "./conversion-contract";
import type { DefaultFileManagerBridge } from "./default-file-manager-contract";
import type { ErrorFixBridge } from "./error-fix-contract";
import type { DocumentEditorBridge } from "./document-editor-contract";
import type { MagicActionBridge } from "./magic-actions-contract";
import type { FsBridge } from "./fs-contract";
import type { IndexActivityBridge } from "./index-activity-contract";
import type { GmailBridge } from "./gmail-contract";
import type { InteractionBridge } from "./interaction-contract";
import type { IndexProblemBridge } from "./index-problem-contract";
import type { LiveBridge } from "./live-contract";
import type { ModelDownloadBridge } from "./model-download-contract";
import type { OnboardingBridge } from "./onboarding-contract";
import type { OsRequestBridge } from "./os-request-contract";
import type { SearchBridge } from "./search-contract";
import type { SettingsBridge } from "./settings-contract";
import type { ServicesBridge } from "./services-contract";
import type { RemoteAccessBridge } from "./remote-contract";
import type { RemoteRelayBridge } from "./remote-relay-contract";
import type { VoiceBridge } from "./voice-contract";
import type { QuickSearchSettingsBridge } from "./quick-search-contract";
import type { AppUpdateBridge } from "./update-contract";
import type { AutomationBridge } from "./automation-contract";
import type { DemoBridge } from "./demo-contract";
import type { LtrBridge } from "./ltr-contract";
import type { ToolVersionsBridge } from "./tool-versions-contract";

declare global {
	interface Window {
		readonly autorag: AutoRagBridge & {
			readonly fs: FsBridge;
			readonly actions: ActionsBridge;
			readonly analytics: AnalyticsBridge;
			readonly appCustomizer: AppCustomizerBridge;
			readonly appUpdate: AppUpdateBridge;
			readonly toolVersions: ToolVersionsBridge;
			readonly account: AccountBridge;
			readonly automations: AutomationBridge;
			readonly demo: DemoBridge;
			readonly ltr: LtrBridge;
			readonly conversion: ConversionBridge;
			readonly defaultFileManager?: DefaultFileManagerBridge;
			readonly errorFix: ErrorFixBridge;
			readonly documentEditor: DocumentEditorBridge;
			readonly magicAction: MagicActionBridge;
			readonly gmail: GmailBridge;
			readonly indexActivity: IndexActivityBridge;
			readonly interaction: InteractionBridge;
			readonly indexProblem: IndexProblemBridge;
			readonly live: LiveBridge;
			readonly modelDownload: ModelDownloadBridge;
			readonly onboarding: OnboardingBridge;
			readonly voice: VoiceBridge;
			readonly osRequests: OsRequestBridge;
			readonly preview: PreviewBridge;
			/** The playlist video player window; absent in a remote browser session. */
			readonly player?: PlayerBridge;
			readonly search: SearchBridge;
			readonly settings: SettingsBridge;
			readonly services: ServicesBridge;
			readonly remote: RemoteAccessBridge;
			/** Dazzi E2EE relay: same-account machines, remote Finder browsing, and outbound agent tokens. */
			readonly remoteRelay: RemoteRelayBridge;
			/** Moves the window for a remote machine's screen, whose own drag areas Electron ignores; absent in a browser session. */
			readonly windowDrag?: import("./window-drag-contract").WindowDragBridge;
			/** The launcher's global shortcut, for Settings; absent in a remote browser session. */
			readonly quickSearch?: QuickSearchSettingsBridge;
			/** Absolute path of a dropped File (Electron `webUtils.getPathForFile`); "" when it has none on disk. */
			readonly pathForFile: (file: File) => string;
		};
		readonly autoragIsRemote?: boolean;
	}
}
