import { create } from "zustand";
import { moveCanvasNodes } from "./appControl";
import type { PendingAsk } from "./asks";
import type { PairRequest } from "./mobilePairing";
import type { PendingPermission, ResolvedBy } from "./permissionView";
import { invoke } from "@tauri-apps/api/core";
import { homeDir as getHomeDir } from "@tauri-apps/api/path";
import { emit as emitTauriEvent } from "@tauri-apps/api/event";
import { reportError } from "./reportError";
import {
  type AnyThemeId,
  type ThemePref,
  applyTheme,
  currentThemeSignature,
  isPluginThemeId,
  resolveActiveTheme,
  resolveThemeId,
  systemPrefersDark,
  readStoredPref,
  themeSignature,
  writeStoredPref,
} from "./themes";
import type { TerminalRenderer } from "./terminalRenderer";
import { initialRoute, lastRouteWrite, savedRoutePath, type OpenBehavior } from "./startup";
import { projectOfSavedPath } from "./homeOffer";
import { router } from "./router/history";
import { sessionInFront } from "./inFront";
import {
  parseRoute,
  resolveRoute,
  sameRoute,
  type Exists,
  type ProjectMode,
  type Route,
} from "./router/routes";
import {
  coverExit,
  coverExitRoute,
  existsForApply,
  followActiveTab,
  isWorkspaceRoute,
  mirrorOf,
  centerModeOf,
  projectModeOf,
  projectRoute,
  routeOfGlobalView,
  sameMirror,
  type Mirror,
} from "./routeMirror";
import { pageKindOf, shortcutAction } from "./shortcutScope";
import { parseAutoSaveMode, saveRefusal, type AutoSaveMode } from "./autoSave";
import { parseLspChoices, parseLspPref, type LspChoice, type LspPref } from "./lsp/lspModel";
import { addTabInBackground, insertTabAt, joinGroup, openBeside, repairLayout } from "./layout";
import {
  evened,
  neighbour,
  rects,
  setWeightsAt,
  treeOf,
  withTree,
  type DropZone,
  type GridNode,
  type Side,
} from "./grid";
import { cycleShownRef, nearestOnRef, offTabs, shownTabAt, type IsOff } from "./sessionHeader";
import { pushDiff, popDiff, closeDiffs, diffQueueState, type PendingDiff } from "./ideBridge";
import { chatDrafts, diffDrafts, roomDrafts } from "./drafts";
import { carriedNotice, missingInUse, missingNotice, newlyMissing } from "./accountHealth";
import { mergeSlices } from "./storeSync";
import { accountKey, type UsageMetric } from "./usageRows";
import type { Chain, RoutesView, TaskKind, TaskKindInfo } from "./routing";
import { AGENTS, type AgentId, type AgentInfo, DEFAULT_AGENT, agentForNewSession, type McpServer } from "./agents";
import { likeDefaults, mcpStateFrom, readJson } from "./storedShape";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { updateErrorText, type LastUpdateCheck } from "./updateMessages";
import { relaunch } from "@tauri-apps/plugin-process";
import { ask } from "@tauri-apps/plugin-dialog";
import {
  FIRST_STEPS_HIDDEN_KEY,
  WELCOMED_KEY,
  readWelcomeState,
} from "./welcome/welcomeState";
import * as registry from "./monaco/registry";
import { atOrUnder, movedPath } from "./paths";
import { couldNot, rawText, sayFailure } from "./plainError";
import { list as listExtensions, subscribe as subscribeExtensions } from "./extensions/registry";
import {
  moveTab as reduceMoveTab,
  reopenTabAt as reduceReopenTabAt,
  splitTab as reduceSplitTab,
} from "./layout";
import { cleanupEdits } from "./trim";
import {
  appendItem,
  clearUnread,
  doneNotice,
  historyOnOpen,
  leavesUnread,
  markUnread,
  type ChatItem,
  type RootChat,
  type TurnDone,
} from "./rootChat";
import type { ChatScope } from "./rootChatOptions";
import {
  addDecision,
  approvalFocus,
  approveFailure,
  removeDecision,
  type PendingDecision,
} from "./rootProposals";
import { projectsNeedingRoutes, type RoutesByProject } from "./pendingDecisionRouting";
import { inProfile, mountedInWindow, profileNameProblem, type Profile, type WindowProfile } from "./profiles";
import { type CanvasState, adoptBoard, canvasFromStored, emptyCanvas, migrateNotes, parseCanvas } from "./canvas";
import type { ContinuityFeed } from "./continuityFeed";
import {
  BOARD_ENABLED_KEY,
  CANVAS_ENABLED_KEY,
  CONTINUITY_VIEW_ENABLED_KEY,
  canOpenCanvas,
  readViewPref,
  resolveCenterMode,
  toggledMode,
  writeViewPref,
  type CenterMode,
  type ViewPrefs,
} from "./centerViews";
import type * as Monaco from "monaco-editor";
import { FIRST_SETTINGS_TAB, type AnySettingsTab } from "./settingsNav";
import { sensitiveTrust } from "./newSessionOptions";
import { runtimeOf, type PluginDescriptor, type PluginPermission } from "./plugins/types";
import { pluginHost } from "./plugins/host";
import { appPluginHost } from "./plugins/app/host";
import { latestWins, type BootState } from "./plugins/app/boot";
import { feedSession, syncAppPlugins } from "./plugins";
import {
  DEFAULT_FORMAT_CONFIG,
  mergeFormatOptions,
  hasFormatter,
  type PrettierOptions,
} from "./format/options";
import { formatWithFallback } from "./format/fallback";
import {
  launchResumeTargets,
  legacyPinsToMigrate,
  parseLifecycle,
  type SessionLifecyclePrefs,
} from "./sessionLifecycle";

// ---- Types (mirror the Rust serde structs, rename_all = "camelCase") ----
export type ToastKind = "info" | "error";
/** One thing a toast offers to do, e.g. "Open" the note it is about. */
export interface ToastAction {
  label: string;
  run: () => void;
}
export interface Toast {
  id: string;
  body: string;
  kind: ToastKind;
  action?: ToastAction;
}
export type SessionRole = "worker" | "conductor";

/** See `AppState.pendingCommand`. */
export type AppCommand =
  | { kind: "add-project" }
  | { kind: "new-session"; projectId: string; conductor: boolean }
  /** Open the Work page's quick-add box. The Work page consumes it (components/WorkPanel.tsx). */
  | { kind: "new-task" };

export interface Session {
  id: string;
  name: string;
  useWorktree: boolean;
  worktreePath?: string | null;
  branch?: string | null;
  agent: AgentId;
  /** Optional; absent = "worker". The project's orchestrating Conductor is "conductor". */
  role?: SessionRole;
  /** Registered Claude account id; absent = inherit the global default account. */
  accountId?: string | null;
  // ---- Trust boundaries (Feature 4; only enforced under private mode) ----
  clearance?: Clearance;
  /** Asymmetric silo: this session may read others but no other agent may read it. */
  silo?: boolean;
  /** Must run against a local model and receive no cloud MCP (siloed sensitive-data agent). */
  localOnly?: boolean;
  /** Reads nothing but its own work (memory addendum 1; `src/isolation.ts`). Absent = off. */
  isolated?: boolean;
  /** A Conductor that started private workers: it stays private. */
  keptPrivate?: boolean;
  channels?: string[];
  /** A CONCRETE model id pinned for this session, as chosen by a route or by hand. Takes
   *  precedence over `modelTier`. Only acted on for agents whose `supportsModelFlags` is
   *  true, and only at the next spawn. */
  model?: string | null;
  modelTier?: string | null;
  effort?: string | null;
  /** The endpoint this session was switched to, as the agent's own provider slug. Absent =
   *  follow the agent's active endpoint, which is every session never switched. */
  provider?: string | null;
  /** The agent's own captured conversation id (agy), for resume. Set by the backend. */
  agentConversationId?: string | null;
  /** User stopped this session's processes without deleting it (persisted). Its terminal
   *  stays mounted and keeps its scrollback; starting it resumes the conversation. */
  stopped?: boolean;
  /** The person allowed this private session to start although its agent uses a cloud model
   *  or keeps its own memory (`cloudConsent.ts`). Rust owns it; mirrored here. */
  cloudConsent?: boolean;
  /** The agent's last persisted activity (running | needsInput | done | idle), written by
   *  the Rust hook listener on every change. Decides what resumes at launch. */
  agentState?: string | null;
  /** MCP registry names this session may load; absent/null = inherit everything. */
  mcpServers?: string[] | null;
  /** Pinned "keep running": the idle auto-stop skips it. Persisted in the Rust store
   *  (absent = false) so a paired phone reads and sets the same pin. */
  keepRunning?: boolean;
  /** Conduit answers this session's permission prompts with Allow (agy only). */
  autoApprove?: boolean;
  /** Starts with Claude Code's agent teams on, so it can lead a team (Claude only). */
  agentTeams?: boolean;
}

/** A registered agent account (mirrors the Rust serde struct, camelCase). */
export interface Account {
  id: string;
  label: string;
  configDir: string;
  /** Which agents this account is signed in for (assignment eligibility + usage bar). */
  agents: AgentId[];
}

/** Per-agent default account map: agent id -> account id (mirrors the Rust HashMap). */
export type DefaultAccounts = Partial<Record<AgentId, string>>;

// ---- Trust boundaries (Feature 4) — mirror the Rust serde structs (camelCase) ----
export type Clearance = "public" | "internal" | "confidential";

export interface TrustSettings {
  privateMode: boolean;
}

/** A trust update applied to one session (the "mark sensitive" action / policy editor). */
export interface SessionTrust {
  clearance: Clearance;
  silo: boolean;
  localOnly: boolean;
  channels: string[];
  modelTier?: string | null;
  effort?: string | null;
  /** Absent or null keeps the stored value (Rust's `SessionTrust.isolated`). */
  isolated?: boolean | null;
}

/** A local sensitivity-scanner hit (offline; assists the manual "mark sensitive" decision). */
export interface SensitivityHit {
  kind: string;
  hint: string;
}

// ---- OpenCode local provider — mirror the Rust serde structs (camelCase) ----

/** Endpoint-provider types and rules live in their own module -- `store.ts` cannot be
 *  imported under the node-env vitest, and these need to be testable. Re-exported here so
 *  call sites keep one import path (same arrangement as `accountKey` / `usageRows.ts`). */
export {
  LOCAL_PRESETS,
  isLocalPreset,
  providerReady,
  allowedForLocalOnly,
  EMPTY_PROVIDER,
} from "./providers";
export type { ProviderSettings, EndpointView } from "./providers";
import type { ProviderSettings, EndpointView } from "./providers";

/** The old name, kept for OpenCode's own call sites. */
export type OpenCodeSettings = ProviderSettings;

/** One agent's OpenRouter spend (mirrors the Rust `OpenRouterUsage`). Dollars, not a
 *  fraction: `limit`/`remaining` are null for an uncapped key, which is normal. */
export interface OpenRouterUsage {
  agent: AgentId;
  label: string;
  spent: number;
  limit: number | null;
  remaining: number | null;
  usageDaily: number | null;
  usageWeekly: number | null;
  usageMonthly: number | null;
  isFreeTier: boolean;
  /** "live" | "disconnected" (no key held) | "unavailable" (key rejected / shape moved). */
  source: string;
}

/** What a live model switch actually did (mirrors the Rust `ModelSwitch`). */
export interface ModelSwitch {
  /** True when the agent's own command was sent, so the conversation continues. */
  live: boolean;
  command: string;
  /** Why it was not live. Empty when it was. */
  reason: string;
}

/** One entry in an agent profile section (mirrors the Rust `ProfileItem`). */
export interface ProfileItem {
  name: string;
  detail: string;
  /** Full text for items that have one (a memory document, a SKILL.md); null for a bare row. */
  body?: string | null;
  /** What this item is addressed by when written back — a skill's DIRECTORY name.
   *  Null for rows that cannot be acted on. */
  key?: string | null;
  /** Whether the item is active, for things that can be inactive. Null = not applicable.
   *  READ-ONLY: Hermes' agent side reads `skills.disabled` from its own config.yaml and
   *  never sees Conduit's overlay, so this is state to show, not a control. */
  enabled?: boolean | null;
}

/** One section of what an agent knows/can reach. Sections the agent has no concept of are
 *  absent, never present-and-empty — a blank "Memory" heading reads as amnesia. */
export interface ProfileSection {
  id: string;
  title: string;
  items: ProfileItem[];
  /** Where these were read from, so the panel can point at the real file. */
  source: string;
}

export interface AgentProfile {
  sections: ProfileSection[];
  /** This agent exposes nothing Conduit can read, so the panel says so plainly. */
  unsupported: boolean;
}

/** One probed local inference server (detect_local_providers). */
export interface LocalProviderStatus {
  preset: string;
  label: string;
  baseUrl: string;
  running: boolean;
  detail: string;
  needsKey: boolean;
}

/** A model the local server offers (list_local_models). */
export interface LocalModel {
  id: string;
  /** Context window when the server reports it (Ollama does) — used to autofill limits. */
  context?: number | null;
  detail: string;
  /** Tool-calling support (Ollama reports it; null/undefined = unknown). */
  tools?: boolean | null;
}

/** Verdict of the live tool-calling probe (probe_tool_call). */
export interface ToolProbeResult {
  native: boolean;
  detail: string;
}

export type TabKind = "session" | "file";

export interface WsTab {
  kind: TabKind;
  ref: string; // sessionId (session) | absolute file path (file)
  /** Preview (transient, italic) tab: the next preview open in its group replaces it.
   *  Pinned by editing, double-click, or an explicit (non-preview) open. Mirrored in
   *  the Rust WsTab struct so it survives layout persistence. */
  preview?: boolean;
  /** Set ONLY on a foreign session tab -- one borrowed from another project into this
   *  layout's panes, so two projects can sit side by side. Absent means "this layout's own
   *  project", which is what every tab written before this feature is. Read it through
   *  `tabProjectId` (layout.ts), never directly, so the absent case stays handled in one
   *  place. Mirrored in the Rust WsTab struct or persistence would drop it. */
  projectId?: string;
}

/** A recently closed file tab, restorable via ⌘⇧T (explicit closes only). */
export interface ClosedTab {
  projectId: string;
  groupId: string;
  index: number;
  ref: string;
}

/** Mirror of fsops::FileContent (serde camelCase). read_file resolves (never rejects);
 *  inspect error/binary/readOnly before creating an editable model. */
export interface FileContent {
  content: string;
  truncated: boolean;
  binary: boolean;
  readOnly: boolean;
  size: number;
  mtimeMs: number;
  error: string | null;
}

/** Mirror of fsops::FileStat — returned by write_file (and Phase 2 stat_file). */
export interface FileStat {
  mtimeMs: number;
  size: number;
  exists: boolean;
}

/** Mirror of hotexit::HotExitEntry (serde camelCase). */
export interface HotExitEntry {
  path: string;
  content: string;
  mtimeMs: number;
}

export interface EditorGroup {
  id: string;
  tabs: WsTab[];
  activeRef: string | null;
}

export interface ProjectLayout {
  groups: EditorGroup[];
  activeGroupId: string | null;
  weights: number[]; // parallel to groups[], normalized to sum ~1
  /** The pane grid: a tree of splits whose leaves are group ids. ABSENT means one row of
   *  `groups` with `weights`, which is every layout written before the grid. Read it
   *  through `treeOf` (grid.ts), never off the object, and write it only via `withTree`. */
  grid?: GridNode | null;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  sessions: Session[];
  layout?: ProjectLayout | null;
  /** Per-agent default account for this project's sessions (beats the global default). */
  defaultAccounts?: DefaultAccounts;
  /** Profile this project is visible under (sidebar filter); absent/null = Default. */
  profileId?: string | null;
  /** User-CHOSEN accent colour; absent/null = derive (or no colour when auto is off).
   *  Resolved everywhere through resolveProjectColor (layout.ts). */
  color?: string | null;
  /** The product (a sidebar group of projects) this project is under; absent/null = loose.
   *  An id naming no known product is drawn as loose (sidebarArrange.ts). */
  productId?: string | null;
}

/** A product: a named, coloured group of projects in the sidebar. Grouping only. It has no
 *  position of its own: it is drawn where its first member sits in `projects`. */
export interface Product {
  id: string;
  name: string;
  color?: string | null;
  /** The profile it was made in; only decides where an EMPTY product shows. */
  profileId?: string | null;
}

// ---- Task board (Conductor board) ----
export interface BoardColumn { id: string; name: string }
export interface BoardClaim { by: string; at: number; leaseUntil: number }
export interface BoardComment { by: string; at: number; text: string }
export type Stage =
  | "requested" | "discovery" | "requirement_draft" | "business_clarification"
  | "ux_input" | "architecture_input" | "implementation_plan" | "implementation"
  | "verification" | "blocked" | "done";
export interface WorkflowHistory { at: number; by: string; from: Stage; to: Stage; note: string }
export interface Workflow {
  kind: string; stage: Stage; resumeState: Stage | null;
  blockedQuestion: string | null; history: WorkflowHistory[];
}
export interface BoardCard {
  id: string; title: string; body: string; column: string; order: string;
  labels: string[]; createdBy: string; createdAt: number; updatedAt: number;
  workflow: Workflow | null; links: { workItem: string | null; pr: string; branch: string };
  comments: BoardComment[]; claim: BoardClaim | null;
}
export interface BoardSnapshot { columns: BoardColumn[]; cards: BoardCard[] }

// ---- Continuity (presence + handoffs) — mirror the Rust serde structs (camelCase) ----
export interface Presence { sessionId: string; status: "active" | "idle" | "gone"; lastSeenAt: string }
export interface CardHandoff {
  cardId: string; id: string; fromLabel: string | null; context: string;
  state: string | null; suggestedNextActions: string | null; status: string; createdAt: string;
}
export interface ContinuityView { presence: Presence[]; handoffs: CardHandoff[] }

// The read-only running-memory feed (decisions + messages). Types live beside their pure
// formatting helpers in continuityFeed.ts; re-exported here so consumers can keep pulling
// every store type from one place.
export type { ContinuityFeed, FeedDecision, FeedMessage } from "./continuityFeed";

/** Center pane mode, per project: the terminal workspace, the task board or the Continuity
 *  view (type lives in centerViews.ts, store-free; gated by the three view prefs). The spatial
 *  canvas used to be a third mode here, per project; it is now the global board
 *  (`canvas`/`canvasOpen` below), which is not a project's mode to be in — it can be open
 *  regardless of which project (if any) is selected. Every mode is an OVERLAY over the
 *  still-mounted terminals — none of them may unmount or reparent a TerminalView. */
export type { CenterMode } from "./centerViews";

/** Now, Work, Docs, one hired agent's chat (`agent:<id>`; see src/agents), or one
 *  project's Lead (`lead:<project id>`; spelled and read by src/leadClick.ts). Defined
 *  beside the route mirror, which is its only writer. */
export type { GlobalView } from "./routeMirror";
import type { GlobalView } from "./routeMirror";
export type PaletteKind = "quickopen" | "commands";
export type SessionStatus = "idle" | "running" | "needsInput" | "done";

/** A one-shot install command for tmux plus its button caption (mirrors Rust
 *  `tmux::InstallHint`). */
export interface TmuxInstallHint {
  command: string;
  label: string;
}

/** One session's context-window fill (mirrors Rust `context_window::ContextUsage`). */
export interface ContextUsage {
  /** Input tokens in play for the next turn: fresh input plus everything cached. */
  used: number;
  /** The model's context window — the denominator. */
  window: number;
  /** `used / window`, already clamped to 0..1 by the backend. */
  fraction: number;
  /** The model the latest usage line named, when it named one. */
  model: string | null;
  source?: string;
  observedAt?: number;
}

export interface LiveState {
  status: SessionStatus;
  /** Short "what it's doing now" label while running (from PreToolUse). */
  activity?: string;
  /**
   * Claude's permission mode as the hook stream last reported it ("default",
   * "acceptEdits", "plan", "bypassPermissions"). Hook-carried, so it lags a Shift+Tab
   * until the next hook fires; absent entirely on CLIs too old to send it.
   */
  permissionMode?: string;
  /** True between a PreCompact event and the next activity, for a "compacting" hint. */
  compacting?: boolean;
  /**
   * When `status` was last asserted, epoch ms. Drives the done-holdoff and the staleness
   * rules in `statusRules.ts` — see that file for why the frontend needs its own copy of
   * the clock rather than trusting the event order.
   */
  updatedAt?: number;
  /** What a `needsInput` session is waiting for. Only meaningful at that status. */
  needsKind?: import("./statusRules").NeedsKind;
  /**
   * When the session ENTERED its current status, epoch ms. `updatedAt` moves every time
   * the same status is asserted again (each tool call re-asserts `running`, a repeated
   * notification re-asserts `needsInput`); this does not, so "working 12 min" and
   * "waiting 4 min" on the Now page mean what they say.
   */
  since?: number;
  /**
   * The turn that just ended died on an API error (Claude's `StopFailure`): its short
   * kind (`rate_limit`, `unknown`, ...; `nowList.failureKind`). Cleared by the next status
   * a hook asserts; kept when a finished session is merely marked seen.
   */
  failed?: string;
  /**
   * The agent's process said goodbye (`sessionend`) and nothing has started since. Under
   * tmux its pane is then a bare shell, so text sent to the session would run as a shell
   * command: the Now page refuses a reply while this is set. Cleared by `sessionstart`
   * and by any later status.
   */
  ended?: boolean;
}

const EMPTY_LIVE: LiveState = { status: "idle" };

export interface ContextMenuState {
  x: number;
  y: number;
  kind: "session" | "project" | "rootchat" | "product";
  /** Empty string for kind "rootchat" — root chats live above all projects. */
  projectId: string;
  sessionId?: string;
  rootChatId?: string;
  /** For kind "product". */
  productId?: string;
}

import type { TopTab, BottomTab, PluginTabId } from "./rightTabs";
export type { TopTab, BottomTab, PluginTabId };

// ---- Claude ambient (status + usage) — mirror Rust serde camelCase ----
export interface StatusComponent { name: string; status: string; }
export interface StatusIncident { name: string; status: string; impact: string; shortlink: string; }
export interface ClaudeStatus {
  indicator: "none" | "minor" | "major" | "critical" | "unknown";
  description: string;
  components: StatusComponent[];
  incidents: StatusIncident[];
  ok: boolean;
}
export interface ModelTokens { model: string; tokens: number; }
export interface LocalUsage {
  date: string;
  tokensByModel: ModelTokens[];
  totalTokens: number;
  sessions: number;
  messages: number;
}
import type { TranscriptItem } from "./chatItems";
export type { TranscriptItem } from "./chatItems";

/** resetsAt is an RFC3339 timestamp string (the endpoint's format). */
export interface PlanWindow { label: string; pctUsed: number; resetsAt: string | null; }
export interface ClaudeUsage {
  local: LocalUsage;
  plan: PlanWindow[] | null;
  /** "stale" = this poll failed (the endpoint rate-limits) and a recent good read stood in
   *  for it. The numbers are real, just not from this minute -- see claude_usage.rs.
   *  "expired" = the endpoint refused the saved sign-in; a `claude` run on the account renews it. */
  planSource: "live" | "stale" | "expired" | "unavailable" | "disconnected";
}
/** One account's Claude usage (mirrors Rust ClaudeAccountUsage). accountId null = env default. */
export interface ClaudeAccountUsage {
  accountId: string | null;
  label: string;
  usage: ClaudeUsage;
}

// ---- Command Code usage — mirrors Rust commandcode_usage.rs (camelCase) ----

/** Command Code's two rolling windows, read from its own `/alpha/billing/credits`.
 *  Reuses `PlanWindow` because the shape is identical, which is what lets the meter
 *  component render Claude and Command Code without knowing which it is looking at. */
export interface CommandCodeUsage {
  windows: PlanWindow[] | null;
  /** "disconnected" = not signed in (run `cmd login`); "unavailable" = signed in but the
   *  call failed or answered a shape we do not know. Different states because different
   *  things fix them. */
  source: "live" | "unavailable" | "disconnected";
  /** Whether this account is currently capped. `false` is the normal state — extra
   *  pay-as-you-go credits bypass the windows entirely. */
  limited: boolean;
}
export interface CommandCodeAccountUsage {
  accountId: string | null;
  label: string;
  usage: CommandCodeUsage;
}

// ---- Codex rate limits from local rollout token_count events ----
export interface CodexUsage {
  windows: { kind: "fiveHour" | "weekly"; usedPercent: number; resetsAt: number }[];
  stale: boolean;
}

// ---- Antigravity (agy) usage — mirror Rust agy_usage.rs (camelCase) ----
export interface AgyBucket {
  bucketId: string;
  label: string; // "Weekly" | "5-hour"
  remainingFraction: number; // 0..1
  resetsAt: string | null;
  disabled: boolean;
}
export interface AgyGroup {
  displayName: string; // "Gemini Models" | "Claude & GPT Models"
  buckets: AgyBucket[];
}
export interface AgyContext {
  usedPercentage: number;
  contextWindowSize: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}
export interface AgyUsage {
  /** Resolved account this snapshot belongs to; null = env default. Keys agyUsageByAccount. */
  accountId: string | null;
  planTier: string | null;
  email: string | null;
  groups: AgyGroup[];
  context: AgyContext | null;
  agentState: string | null;
  updatedAt: number; // epoch ms
}
// The map key for an account snapshot lives in `usageRows.ts` (which must stay importable
// without this file) and is re-exported here so its many callers did not have to move.
export { accountKey };

// ---- Usage bar view preferences (user-configurable; persisted in localStorage) ----
export interface UsagePrefs {
  /** How the usage bar renders. "selected" reproduces the pre-multi-account single panel. */
  layout: "selected" | "stacked" | "summary" | "lowAlertOnly";
  /** Which windows to show. Off-by-one agents just skip the windows they don't have. */
  windows: { fiveHour: boolean; weekly: boolean; weeklyOpus: boolean; context: boolean; credit: boolean };
  /** Row order: most-critical (least remaining) first, or alphabetical by label. */
  sort: "critical" | "label";
  /** Which direction every meter reads. Defaults to "used" -- what each agent's own usage
   *  view shows -- and applies to the number AND the bar together; see `meterView`. */
  metric: UsageMetric;
  /** A window at or below this % remaining is "low" (drives the hot color + lowAlertOnly). */
  lowThresholdPct: number;
}
export const DEFAULT_USAGE_PREFS: UsagePrefs = {
  layout: "selected",
  windows: { fiveHour: true, weekly: true, weeklyOpus: true, context: true, credit: true },
  sort: "critical",
  metric: "used",
  lowThresholdPct: 20,
};
const USAGE_PREFS_KEY = "conduit.usagePrefs";
function readUsagePrefs(): UsagePrefs {
  try {
    const raw = localStorage.getItem(USAGE_PREFS_KEY);
    if (!raw) return DEFAULT_USAGE_PREFS;
    // Field by field: a stored `layout: 5` or `windows: "x"` used to be spread straight
    // into the prefs the usage bar reads.
    return likeDefaults(DEFAULT_USAGE_PREFS, JSON.parse(raw), {
      layout: ["selected", "stacked", "summary", "lowAlertOnly"],
      sort: ["critical", "label"],
      metric: ["used", "remaining"],
    });
  } catch {
    return DEFAULT_USAGE_PREFS;
  }
}
function writeUsagePrefs(p: UsagePrefs): void {
  try {
    localStorage.setItem(USAGE_PREFS_KEY, JSON.stringify(p));
  } catch {
    /* quota — non-fatal */
  }
}

// ---- Auto-update ----
export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string;
  date?: string;
}
export type UpdatePhase = "idle" | "checking" | "available" | "downloading" | "error";

const SKIPPED_VERSION_KEY = "conduit.skippedVersion";

/** The live Update handle from the updater plugin. Not serializable, so it lives
 *  outside the store; the store holds only the display metadata + phase. */
let pendingUpdate: Update | null = null;

const DEFAULT_AGENT_KEY = "conduit.defaultAgent";
/** Read once at store creation; the migration from the old setup flag is persisted here
 *  so it is decided one time (see welcome/welcomeState.ts). */
const _initWelcome = (() => {
  const read = readWelcomeState(
    (key) => localStorage.getItem(key),
    () => new Date().toISOString(),
  );
  for (const [key, value] of read.writes) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* per-machine memory only; the in-memory state still holds for this run */
    }
  }
  return read.state;
})();
const TELEMETRY_OPTOUT_KEY = "conduit.telemetryOptOut";
function readTelemetryOptOut(): boolean {
  // Default: anonymous telemetry ON (opt-out model). Absent key => not opted out.
  return localStorage.getItem(TELEMETRY_OPTOUT_KEY) === "1";
}
function readDefaultAgent(): AgentId {
  const v = localStorage.getItem(DEFAULT_AGENT_KEY);
  return AGENTS.some((a) => a.id === v) ? (v as AgentId) : DEFAULT_AGENT;
}

const MCP_KEY = "conduit.mcp";
const MCP_BAK_KEY = "conduit.mcp.bak";
/** The MCP registry, read by shape (`mcpStateFrom`, storedShape.ts). It is read inside the
 *  store's initializer, where a throw is a blank window: a stored `null` used to be one, and
 *  `{}` left `mcpServers` undefined for the MCP page to trip on. A value that is present but
 *  is not a registry reads as empty, and is copied to `conduit.mcp.bak` first: the next
 *  change to the list would otherwise write over the only copy of the person's servers. */
function readMcpState(): { servers: McpServer[]; enabled: Record<string, AgentId[]> } {
  const empty = { servers: [] as McpServer[], enabled: {} as Record<string, AgentId[]> };
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(MCP_KEY);
  } catch {
    return empty;
  }
  if (!raw) return empty;
  const read = readJson(raw, mcpStateFrom, null);
  if (read) return read as { servers: McpServer[]; enabled: Record<string, AgentId[]> };
  try {
    localStorage.setItem(MCP_BAK_KEY, raw);
  } catch {
    /* the backup is best-effort */
  }
  return empty;
}
function persistMcp(servers: McpServer[], enabled: Record<string, AgentId[]>): void {
  try { localStorage.setItem(MCP_KEY, JSON.stringify({ servers, enabled })); } catch { /* quota — non-fatal */ }
}

const PLAN_CONNECTED_KEY = "conduit.planConnected";
/** Per-account "plan usage connected" flags, keyed by accountKey (env default = "default").
 *  Migrates the legacy boolean ("1") to `{ default: true }`. */
export function readPlanConnected(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(PLAN_CONNECTED_KEY);
    if (raw === "1") return { default: true };
    if (raw === "0" || raw == null) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}
function writePlanConnected(v: Record<string, boolean>): void {
  try {
    localStorage.setItem(PLAN_CONNECTED_KEY, JSON.stringify(v));
  } catch {
    /* quota — non-fatal */
  }
}

// LEGACY: "keep running" pins used to live here, per machine. They are now
// `Session.keepRunning` in the Rust store (a paired phone reads and sets it). `load` copies
// any pins left here into the store ONCE, then removes this key; nothing writes it any more.
const KEEP_RUNNING_KEY = "conduit.keepRunning";
function readKeepRunning(): Record<string, true> {
  try {
    const v = JSON.parse(localStorage.getItem(KEEP_RUNNING_KEY) ?? "{}");
    const out: Record<string, true> = {};
    if (v && typeof v === "object") for (const k of Object.keys(v)) if (v[k] === true) out[k] = true;
    return out;
  } catch {
    return {};
  }
}
function clearLegacyKeepRunning(): void {
  try {
    localStorage.removeItem(KEEP_RUNNING_KEY);
  } catch {
    /* non-fatal */
  }
}

/** Whether this app run has applied the launch rule yet (see `load`). */
let launchDecided = false;
/** Whether `load` has chosen the launch route. Until then the route mirror mirrors without
 *  resolving and the store-change re-resolve is off: with no projects loaded every project
 *  route would resolve to home, and a dev reload's address-bar route would be thrown away
 *  before `load` could honour it. */
let routeReady = false;
/** The last WORKSPACE route shown (a project, the canvas or home): what a room or
 *  Now/Work/Docs covers, and where leaving one goes back to (`coverExit`). Runtime only. */
let lastWorkspace: Route | null = null;

// Session lifecycle prefs (Settings → Sessions); the rules live in sessionLifecycle.ts.
// The legacy restore switch below is read once, only to carry over an explicit opt-out.
const SESSION_LIFECYCLE_KEY = "conduit.sessionLifecycle";
function readSessionLifecycle(): SessionLifecyclePrefs {
  try {
    return parseLifecycle(
      localStorage.getItem(SESSION_LIFECYCLE_KEY),
      localStorage.getItem(RESTORE_SESSIONS_KEY),
    );
  } catch {
    return parseLifecycle(null, null);
  }
}
function writeSessionLifecycle(v: SessionLifecyclePrefs): void {
  try {
    localStorage.setItem(SESSION_LIFECYCLE_KEY, JSON.stringify(v));
  } catch {
    /* quota — non-fatal */
  }
}

// Restore-on-open: eagerly spawn (and resume) every session of the ACTIVE project on launch /
// project switch, instead of waiting for a click. Default ON. Same persisted-pref pattern.
const RESTORE_SESSIONS_KEY = "conduit.restoreSessionsOnOpen";
function readRestoreSessionsOnOpen(): boolean {
  try {
    return localStorage.getItem(RESTORE_SESSIONS_KEY) !== "0"; // default on (absent => true)
  } catch {
    return true;
  }
}
function writeRestoreSessionsOnOpen(v: boolean): void {
  try {
    localStorage.setItem(RESTORE_SESSIONS_KEY, v ? "1" : "0");
  } catch {
    /* quota — non-fatal */
  }
}

// IDE announce: Claude sessions connect back to Conduit as their IDE (diff review,
// selection context). Default ON. Same persisted-pref pattern as restore-on-open.
const ANNOUNCE_IDE_KEY = "conduit.announceAsIde";
function readAnnounceAsIde(): boolean {
  try {
    return localStorage.getItem(ANNOUNCE_IDE_KEY) !== "0"; // default on (absent => true)
  } catch {
    return true;
  }
}
// Which checkers fill the IDE channel's getDiagnostics (ide_diagnostics.rs). Per machine.
// TypeScript defaults ON (incremental tsc, low priority); Rust defaults OFF because
// `cargo check` takes the target dir's lock and would make an agent's own build wait.
const IDE_DIAG_KEY = "conduit.ideDiagnostics";
export type IdeDiagnosticsPrefs = { typescript: boolean; rust: boolean };
function readIdeDiagnostics(): IdeDiagnosticsPrefs {
  const fallback = { typescript: true, rust: false };
  try {
    const raw = localStorage.getItem(IDE_DIAG_KEY);
    if (!raw) return fallback;
    const v = JSON.parse(raw) as Partial<IdeDiagnosticsPrefs>;
    return {
      typescript: typeof v.typescript === "boolean" ? v.typescript : fallback.typescript,
      rust: typeof v.rust === "boolean" ? v.rust : fallback.rust,
    };
  } catch {
    return fallback;
  }
}
function writeIdeDiagnostics(v: IdeDiagnosticsPrefs): void {
  try {
    localStorage.setItem(IDE_DIAG_KEY, JSON.stringify(v));
  } catch {
    /* quota — non-fatal */
  }
}

function writeAnnounceAsIde(v: boolean): void {
  try {
    localStorage.setItem(ANNOUNCE_IDE_KEY, v ? "1" : "0");
  } catch {
    /* quota — non-fatal */
  }
}

// Root chat workspace root: the directory the HQ chats read from (their spawn cwd).
// Empty = the Rust side falls back to the home directory. Same persisted-pref pattern.
const WORKSPACE_ROOT_KEY = "conduit.workspaceRoot";
function readWorkspaceRoot(): string {
  try {
    return localStorage.getItem(WORKSPACE_ROOT_KEY) ?? "";
  } catch {
    return "";
  }
}

// Which project (if any) a launch lands on, and the memory that feeds it. The decision
// itself lives in `./startup` so it can be tested; these only persist its inputs. The
// last-project memory is written by a subscription at the bottom of this file rather than
// by each caller, so a new place that changes the selection cannot forget to record it.
// Auto project colours: whether projects without a chosen colour derive one from their id
// (the cross-project panes feature) or stay neutral. Default ON — the shipped behavior.
// Per-machine preference, same persisted-pref pattern as the toggles around it.
// Agents (and the services connected through them): whether Conduit runs its agents engine
// at all. Default ON. Off, the sidebar's Agents and Services sections are gone and nothing
// starts the engine; a scheduled agent spends the user's Claude plan, so this is theirs to
// switch. Per-machine preference, same pattern as the toggles around it.
const AGENTS_ENABLED_KEY = "conduit.agentsEnabled";
function readAgentsEnabled(): boolean {
  try {
    return localStorage.getItem(AGENTS_ENABLED_KEY) !== "0"; // default on (absent => true)
  } catch {
    return true;
  }
}
function writeAgentsEnabled(v: boolean): void {
  try {
    localStorage.setItem(AGENTS_ENABLED_KEY, v ? "1" : "0");
  } catch {
    /* quota — non-fatal */
  }
}

const AUTO_PROJECT_COLORS_KEY = "conduit.autoProjectColors";
const LSP_PREF_KEY = "conduit.languageServers";
const LSP_CHOICES_KEY = "conduit.lspProjects";
function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode / quota: the choice lasts for this run */
  }
}
function readAutoProjectColors(): boolean {
  try {
    return localStorage.getItem(AUTO_PROJECT_COLORS_KEY) !== "0"; // default on (absent => true)
  } catch {
    return true;
  }
}
function writeAutoProjectColors(v: boolean): void {
  try {
    localStorage.setItem(AUTO_PROJECT_COLORS_KEY, v ? "1" : "0");
  } catch {
    /* quota — non-fatal */
  }
}

const OPEN_BEHAVIOR_KEY = "conduit.openBehavior";
/** Pre-router launch memory: a bare project id. Read once as a migration when
 *  `conduit.lastRoute` is absent, and removed the first time a route is written. */
const LAST_PROJECT_KEY = "conduit.lastProject";
/** The launch memory: the last PROJECT route, formatted (`/project/abc/board`). Rooms,
 *  Now/Work/Docs and the canvas are runtime-only and never written here. */
const LAST_ROUTE_KEY = "conduit.lastRoute";
function readOpenBehavior(): OpenBehavior {
  try {
    return localStorage.getItem(OPEN_BEHAVIOR_KEY) === "none" ? "none" : "last";
  } catch {
    return "last";
  }
}
function writeOpenBehavior(v: OpenBehavior): void {
  try {
    localStorage.setItem(OPEN_BEHAVIOR_KEY, v);
  } catch {
    /* quota — non-fatal */
  }
}
function readLastProject(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY);
  } catch {
    return null;
  }
}
function readLastRoute(): string | null {
  try {
    return localStorage.getItem(LAST_ROUTE_KEY);
  } catch {
    return null;
  }
}
function writeLastRoute(path: string | null): void {
  try {
    // null (home) forgets: closing the last project must not leave the next launch
    // pointed at a project the user deliberately closed.
    if (path) localStorage.setItem(LAST_ROUTE_KEY, path);
    else localStorage.removeItem(LAST_ROUTE_KEY);
    localStorage.removeItem(LAST_PROJECT_KEY);
  } catch {
    /* quota — non-fatal */
  }
}

// Multi-window profiles: "window" = picking a profile opens (or focuses) a separate OS
// window permanently pinned to it, like Obsidian vaults, instead of re-filtering this
// one. Read ONCE at module init into `WINDOWED` below — restart-gated, so a mid-session
// flip cannot leave an already-open window straddling both models. Same persisted-pref
// pattern as the toggles above.
const PROFILE_WINDOW_MODE_KEY = "conduit.profileWindowMode";
function readProfileWindowMode(): "switch" | "window" {
  try {
    return localStorage.getItem(PROFILE_WINDOW_MODE_KEY) === "window" ? "window" : "switch";
  } catch {
    return "switch";
  }
}
function writeProfileWindowMode(v: "switch" | "window"): void {
  try {
    localStorage.setItem(PROFILE_WINDOW_MODE_KEY, v);
  } catch {
    /* quota — non-fatal */
  }
}
/** Boot-frozen: whether THIS launch runs in multi-window profiles mode. A change to the
 *  `profileWindowMode` preference takes effect only after restarting Conduit — read this,
 *  never `profileWindowMode` (state), to decide behavior. */
export const WINDOWED = readProfileWindowMode() === "window";

// Terminal renderer: which xterm rasterizer new panes ask for, and which live panes swap to
// when it changes. Default WebGL (VS Code's default) — one GPU draw per viewport instead of
// per-glyph CPU blits. Canvas stays selectable because WebGL costs one live GPU context per
// pane and WebKit caps how many exist at once; a fleet of panes past that cap starts losing
// contexts. This records INTENT only: a pane that can't get WebGL falls back on its own and
// the preference is left alone. Same persisted-pref pattern as the toggles above.
const TERMINAL_RENDERER_KEY = "conduit.terminalRenderer";
function readTerminalRenderer(): TerminalRenderer {
  try {
    return localStorage.getItem(TERMINAL_RENDERER_KEY) === "canvas" ? "canvas" : "webgl";
  } catch {
    return "webgl";
  }
}
function writeTerminalRenderer(v: TerminalRenderer): void {
  try {
    localStorage.setItem(TERMINAL_RENDERER_KEY, v);
  } catch {
    /* quota — non-fatal */
  }
}

// Settings -> Terminal "Short prompt in shells". Default on: absent reads as true, so the
// switch exists for people who want the system's long prompt back. Rust reads it when a
// shell spawns (`set_shell_short_prompt`), so a change applies to shells opened afterwards.
const SHELL_SHORT_PROMPT_KEY = "conduit.shellShortPrompt";
function readShellShortPrompt(): boolean {
  try {
    return localStorage.getItem(SHELL_SHORT_PROMPT_KEY) !== "0";
  } catch {
    return true;
  }
}
function writeShellShortPrompt(v: boolean): void {
  try {
    localStorage.setItem(SHELL_SHORT_PROMPT_KEY, v ? "1" : "0");
  } catch {
    /* quota — non-fatal */
  }
}

// Canvas view: card positions / pan / zoom, now ONE global board rather than per project
// (see CenterMode above). Same persisted-pref pattern as the toggles above. A corrupt or
// hand-edited value falls back to an empty canvas rather than throwing on load. Membership
// here is curated, not derived, so an empty canvas does not repopulate itself — the fallback
// is a real loss of the user's arrangement, just a smaller one than a load failure.
//
// OLD per-project key, kept read-only: readCanvas() below folds it into the new global key
// exactly once (migrateNotes), and the key itself is never deleted afterward, so a user who
// hits a bad migration still has the original per-project data sitting untouched.
const CANVASES_KEY = "conduit.canvases";
function readCanvases(): Record<string, CanvasState> {
  try {
    const raw = localStorage.getItem(CANVASES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, CanvasState>;
  } catch {
    return {};
  }
}

const CANVAS_KEY = "conduit.canvas";
const CANVAS_BAK_KEY = "conduit.canvas.bak";

// Set by readCanvas() when the value under CANVAS_KEY was present but failed to parse.
// Curated membership (Task 6) removed the auto-placer that used to make a corrupt canvas
// self-heal, so a parse failure is now a real, unrecoverable loss of the user's arrangement
// — and without this flag, the very next writeCanvas() (e.g. the first pan after opening the
// board) would silently overwrite that unreadable-but-still-PRESENT string with a fresh
// empty canvas, destroying even the chance of hand recovery or a future migration. The flag
// is consumed (and cleared) by the first writeCanvas() call after the failed read, so the
// backup is taken exactly once per failure rather than on every subsequent write.
let lastReadFailed = false;

function writeCanvas(v: CanvasState): void {
  if (lastReadFailed) {
    lastReadFailed = false;
    // Deliberately its OWN try/catch, isolated from the real write below. This is the
    // data-preservation path -- a backup mechanism that can suppress the write it exists to
    // protect (e.g. a quota error thrown while writing the .bak copy) would be worse than no
    // backup at all. Isolating it means a failure here is silently skipped -- the corrupt
    // value is left exactly where it was, still recoverable by hand -- while the caller's
    // actual write always gets a chance to run.
    try {
      const raw = localStorage.getItem(CANVAS_KEY);
      if (raw) localStorage.setItem(CANVAS_BAK_KEY, raw);
    } catch {
      /* backup is best-effort; see comment above */
    }
  }
  try {
    localStorage.setItem(CANVAS_KEY, JSON.stringify(v));
  } catch {
    /* quota or private mode — the board is a convenience, not data to lose sleep over */
  }
}

function readCanvas(): CanvasState {
  try {
    const raw = localStorage.getItem(CANVAS_KEY);
    if (raw) {
      // Valid JSON is not necessarily the right SHAPE: `canvasFromStored` (canvas.ts) reads
      // every field by type, so a wrong-typed `pan`, `zoom`, `notes` or `sections` cannot
      // reach the canvas page, and drops a node that is not whole (one written before the
      // board went global carries no project). A value that is not an object at all
      // (`null`, `5`, `[]`) is unreadable: thrown to the catch below, which keeps the raw
      // string for a backup instead of letting the next write replace it.
      const canvas = canvasFromStored(JSON.parse(raw));
      if (!canvas) throw new Error("stored canvas is not an object");
      return canvas;
    }
    // First run after the board went global. Notes cross; node placements do not, because
    // they were auto-generated. The OLD key is deliberately left in place rather than
    // deleted, so nothing here is unrecoverable.
    const migrated = migrateNotes(readCanvases());
    writeCanvas(migrated);
    return migrated;
  } catch {
    lastReadFailed = true;
    return emptyCanvas();
  }
}

// Session persistence (tmux): run each session inside a tmux session so the agent keeps
// working after Conduit quits, and the next launch ATTACHES to it instead of replaying a
// transcript. Default ON, and a no-op on a machine without tmux (the toggle renders
// disabled — `tmux_available` is what it asks). Composes with restore-on-open above:
// that one decides WHETHER to open a session eagerly, this one decides whether opening it
// is an attach or a cold spawn.
//
// Turning it off never kills anything already running; it only stops new spawns from
// using tmux. Same persisted-pref pattern as everything else here.
// Rich session view: render the agent's conversation as UI instead of reading it out of the
// terminal. Off by default -- it is an alternative way to look at a session, not a
// replacement for the terminal, and defaulting it on would hide the thing people came for.
// Markdown opens as a formatted preview (the source is one click away). On by default:
// a README or a plan an agent wrote is read far more often than it is edited.
const MD_PREVIEW_KEY = "conduit.mdPreviewDefault";
function readMdPreviewDefault(): boolean {
  try {
    return localStorage.getItem(MD_PREVIEW_KEY) !== "0";
  } catch {
    return true;
  }
}
const RICH_VIEW_KEY = "conduit.richSessionView";
function readRichView(): boolean {
  try {
    return localStorage.getItem(RICH_VIEW_KEY) === "1";
  } catch {
    return false;
  }
}
function writeRichView(v: boolean): void {
  try {
    localStorage.setItem(RICH_VIEW_KEY, v ? "1" : "0");
  } catch {
    /* quota - non-fatal */
  }
}

const PERSIST_SESSIONS_KEY = "conduit.persistSessions";
function readPersistSessions(): boolean {
  try {
    return localStorage.getItem(PERSIST_SESSIONS_KEY) !== "0"; // default on (absent => true)
  } catch {
    return true;
  }
}
function writePersistSessions(v: boolean): void {
  try {
    localStorage.setItem(PERSIST_SESSIONS_KEY, v ? "1" : "0");
  } catch {
    /* quota — non-fatal */
  }
}

// Sidebar / right-panel collapse state (native menu: View > Toggle Sidebar / Toggle
// Right Panel). Small persisted UI prefs, same pattern as telemetryOptOut above.
// Default: both expanded (false).
const SIDEBAR_COLLAPSED_KEY = "conduit.sidebarCollapsed";
const RIGHT_COLLAPSED_KEY = "conduit.rightCollapsed";
function readSidebarCollapsed(): boolean {
  try { return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1"; } catch { return false; }
}
function writeSidebarCollapsed(v: boolean): void {
  try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, v ? "1" : "0"); } catch { /* quota — non-fatal */ }
}
function readRightCollapsed(): boolean {
  try { return localStorage.getItem(RIGHT_COLLAPSED_KEY) === "1"; } catch { return false; }
}
function writeRightCollapsed(v: boolean): void {
  try { localStorage.setItem(RIGHT_COLLAPSED_KEY, v ? "1" : "0"); } catch { /* quota — non-fatal */ }
}

// "tmux isn't installed, so sessions won't survive a quit" — shown once, dismissible
// forever. Same shape as the collapse prefs above.
const TMUX_NOTICE_KEY = "conduit.tmuxNoticeDismissed";
function readTmuxNoticeDismissed(): boolean {
  try { return localStorage.getItem(TMUX_NOTICE_KEY) === "1"; } catch { return false; }
}

// Editor UX prefs (native View menu). Same localStorage pattern as the collapse flags;
// fontZoom follows the width prefs' validate-else-default idiom (never clamp a bad read).
const WORD_WRAP_KEY = "conduit.wordWrap";
const TRIM_ON_SAVE_KEY = "conduit.trimOnSave";
const FONT_ZOOM_KEY = "conduit.fontZoom";
export const FONT_ZOOM_MIN = -4;
export const FONT_ZOOM_MAX = 8;
function readWordWrap(): boolean {
  try { return localStorage.getItem(WORD_WRAP_KEY) === "1"; } catch { return false; }
}
function writeWordWrap(v: boolean): void {
  try { localStorage.setItem(WORD_WRAP_KEY, v ? "1" : "0"); } catch { /* quota — non-fatal */ }
}
function readTrimOnSave(): boolean {
  try { return localStorage.getItem(TRIM_ON_SAVE_KEY) === "1"; } catch { return false; }
}
function writeTrimOnSave(v: boolean): void {
  try { localStorage.setItem(TRIM_ON_SAVE_KEY, v ? "1" : "0"); } catch { /* quota — non-fatal */ }
}
const AUTO_SAVE_KEY = "conduit.autoSave";
function readAutoSave(): AutoSaveMode {
  try { return parseAutoSaveMode(localStorage.getItem(AUTO_SAVE_KEY)); } catch { return "off"; }
}
function writeAutoSave(v: AutoSaveMode): void {
  try { localStorage.setItem(AUTO_SAVE_KEY, v); } catch { /* quota — non-fatal */ }
}
const FORMAT_CONFIG_KEY = "conduit.formatConfig";
const FORMAT_ON_SAVE_KEY = "conduit.formatOnSave";
function readFormatConfig(): PrettierOptions {
  try {
    const raw = localStorage.getItem(FORMAT_CONFIG_KEY);
    if (raw) {
      return likeDefaults(DEFAULT_FORMAT_CONFIG, JSON.parse(raw), {
        trailingComma: ["none", "es5", "all"],
        endOfLine: ["lf", "crlf", "cr", "auto"],
      });
    }
  } catch {
    /* fall through to defaults */
  }
  return { ...DEFAULT_FORMAT_CONFIG };
}
function writeFormatConfig(v: PrettierOptions): void {
  try {
    localStorage.setItem(FORMAT_CONFIG_KEY, JSON.stringify(v));
  } catch {
    /* quota — non-fatal */
  }
}
function readFormatOnSave(): boolean {
  try {
    return localStorage.getItem(FORMAT_ON_SAVE_KEY) === "1";
  } catch {
    return false;
  }
}
function writeFormatOnSave(v: boolean): void {
  try {
    localStorage.setItem(FORMAT_ON_SAVE_KEY, v ? "1" : "0");
  } catch {
    /* quota — non-fatal */
  }
}
function readFontZoom(): number {
  try {
    const v = Number(localStorage.getItem(FONT_ZOOM_KEY));
    return Number.isInteger(v) && v >= FONT_ZOOM_MIN && v <= FONT_ZOOM_MAX ? v : 0;
  } catch {
    return 0;
  }
}
function writeFontZoom(v: number): void {
  try { localStorage.setItem(FONT_ZOOM_KEY, String(v)); } catch { /* quota — non-fatal */ }
}

// ---- helpers ----
function uid(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return "g-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
}

function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x));
}

function defaultLayout(project: Project): ProjectLayout {
  const gid = uid();
  const first = project.sessions?.[0];
  const tabs: WsTab[] = first ? [{ kind: "session", ref: first.id }] : [];
  return {
    groups: [{ id: gid, tabs, activeRef: tabs[0]?.ref ?? null }],
    activeGroupId: gid,
    weights: [1],
  };
}

/** `repairLayout` (layout.ts) with a fresh group id supplied. Kept as a wrapper so the
 *  repair itself stays pure and testable -- it is the function that decides whether a
 *  borrowed cross-project tab survives, and it runs on EVERY layout write. */
function validateLayout(
  layout: ProjectLayout,
  project: Project | undefined,
  all: Project[],
): ProjectLayout {
  return repairLayout(layout, project?.id ?? null, all, uid());
}

/**
 * Repair EVERY layout after a session or project disappears.
 *
 * Before cross-project panes, a session could only be referenced by its own project's
 * layout, so removing it needed one repair. A borrowed session lives in someone else's
 * panes, so a targeted repair would leave a tab pointing at a session that no longer
 * exists. Only changed layouts are persisted -- this runs on every removal.
 *
 * In window mode a project this window doesn't MOUNT is skipped entirely — `layouts`
 * still carries a (stale, boot-time-or-last-sync) copy of it (see `mergeSlices`'
 * `mountedIds` in storeSync.ts), and repairing + persisting that copy here would
 * overwrite the OWNING window's current layout with this window's outdated one. This
 * window has no business writing a layout for a project it never renders. In switch
 * mode `mountedInWindow` always returns true, so nothing here changes.
 */
function revalidateAllLayouts(
  layouts: Record<string, ProjectLayout>,
  maximized: Record<string, string>,
  projects: Project[],
  windowProfileId: string | null,
  knownProfileIds: ReadonlySet<string>,
): { layouts: Record<string, ProjectLayout>; maximized: Record<string, string> } {
  const nextLayouts = { ...layouts };
  const nextMax = { ...maximized };
  for (const p of projects) {
    if (!mountedInWindow(p, WINDOWED, windowProfileId, knownProfileIds)) continue;
    const cur = layouts[p.id];
    if (!cur) continue;
    const next = validateLayout(cur, p, projects);
    if (sameLayout(cur, next)) continue;
    persistLayout(p.id, next);
    nextLayouts[p.id] = next;
    // Same maximize hygiene as applyLayout: a pruned or deactivated maximized group must
    // drop the flag, or the next ⇧⌘M is a silent no-op on a stale id.
    const maxId = maximized[p.id];
    if (maxId && (next.activeGroupId !== maxId || !next.groups.some((g) => g.id === maxId))) {
      delete nextMax[p.id];
    }
  }
  return { layouts: nextLayouts, maximized: nextMax };
}

/** Cheap structural equality, only enough to skip a no-op persist. */
function sameLayout(a: ProjectLayout, b: ProjectLayout): boolean {
  return (
    a.activeGroupId === b.activeGroupId &&
    a.groups.length === b.groups.length &&
    a.groups.every(
      (g, i) =>
        g.id === b.groups[i].id &&
        g.activeRef === b.groups[i].activeRef &&
        g.tabs.length === b.groups[i].tabs.length &&
        g.tabs.every((t, j) => t.ref === b.groups[i].tabs[j].ref),
    ) &&
    // The arrangement too: a repair that only collapsed a split changes no group.
    JSON.stringify(a.grid ?? null) === JSON.stringify(b.grid ?? null)
  );
}

// ---- layout reducers (mutate a cloned layout in place) ----
function rOpenTab(l: ProjectLayout, tab: WsTab): ProjectLayout {
  for (const g of l.groups) {
    if (g.tabs.some((t) => t.ref === tab.ref)) {
      g.activeRef = tab.ref;
      l.activeGroupId = g.id;
      return l;
    }
  }
  const g = l.groups.find((x) => x.id === l.activeGroupId) ?? l.groups[0];
  if (g) {
    g.tabs.push(tab);
    g.activeRef = tab.ref;
    l.activeGroupId = g.id;
  } else {
    const ng: EditorGroup = { id: uid(), tabs: [tab], activeRef: tab.ref };
    l.groups.push(ng);
    l.weights.push(1);
    l.activeGroupId = ng.id;
  }
  return l;
}

function rOpenToSide(l: ProjectLayout, tab: WsTab): ProjectLayout {
  for (const g of l.groups) {
    g.tabs = g.tabs.filter((t) => t.ref !== tab.ref);
    if (g.activeRef === tab.ref) g.activeRef = g.tabs[g.tabs.length - 1]?.ref ?? null;
  }
  const ng: EditorGroup = { id: uid(), tabs: [tab], activeRef: tab.ref };
  l.groups.push(ng);
  const avg = l.weights.length ? l.weights.reduce((a, b) => a + b, 0) / l.weights.length : 1;
  l.weights.push(avg);
  l.activeGroupId = ng.id;
  return l;
}

// ---- selectors ----
export function activeGroup(layout: ProjectLayout | undefined): EditorGroup | null {
  if (!layout) return null;
  return layout.groups.find((g) => g.id === layout.activeGroupId) ?? layout.groups[0] ?? null;
}

export function activeSessionIdOf(layout: ProjectLayout | undefined): string | null {
  const g = activeGroup(layout);
  if (!g || !g.activeRef) return null;
  const tab = g.tabs.find((t) => t.ref === g.activeRef);
  return tab?.kind === "session" ? tab.ref : null;
}

/**
 * "Which session is the person LOOKING AT", or null: `sessionInFront` (src/inFront.ts) over
 * the current route and that route's project's layout, with window focus passed as `true`
 * (every caller that cares about focus checks it itself: `document.hasFocus()`, a focus
 * event). Null under the canvas, the board, the Continuity view, a room, Now/Work/Docs and
 * home. Use it for: the question/permission hand-off, the hold dock's filter, done-seen,
 * suppressing a needs-you badge or OS notification, the focus-return clear, and the
 * sidebar's highlighted row.
 *
 * NOT for "which session would an action apply to" (a new session's `--effort`, the usage
 * bar's "selected" layout, the sidebar's ambient agent): that is `selectedSessionId`.
 *
 * Reads the router, so as a store selector it re-runs on the mirror write every route
 * change that can move the answer makes.
 */
export function globalSelectedSessionId(state: {
  layouts: Record<string, ProjectLayout>;
}): string | null {
  return inFrontIn(state, true);
}

/**
 * "Which session is SELECTED", or null: the active session tab of the last project (the
 * mirrored `selectedProjectId`), whatever page or mode is showing -- it stays set on the
 * canvas, the board, the Continuity view, a room and Now/Work/Docs. Use it for things that
 * act on or describe the current session without the person looking at its terminal
 * (applying a new session's `--effort`, the usage bar's "selected" layout, the sidebar's
 * ambient agent).
 *
 * NOT for "is the person looking at it" (hand-offs, done-seen, notification suppression,
 * the highlighted row): that is `globalSelectedSessionId`.
 */
export function selectedSessionId(state: {
  selectedProjectId: string | null;
  layouts: Record<string, ProjectLayout>;
}): string | null {
  if (!state.selectedProjectId) return null;
  return activeSessionIdOf(state.layouts[state.selectedProjectId]);
}

/** `sessionInFront` for the current route against the store's layouts. */
export function inFrontIn(
  state: { layouts: Record<string, ProjectLayout> },
  windowFocused: boolean,
): string | null {
  const route = router.current();
  const layout = route.name === "project" ? state.layouts[route.projectId] : undefined;
  return sessionInFront(route, layout, windowFocused);
}

/** The account key a session resolves to (session → project default → global default →
 *  env default), mirroring the Rust resolver. Used by the usage bar's "selected" layout. */
/** Turns this window has seen end, per room. Runtime only; see `openRootChat`. */
const roomTurnsEnded = new Map<string, number>();

export function resolvedAccountKey(
  defaultAccounts: DefaultAccounts,
  project: Project,
  session: Session,
): string {
  const id =
    session.accountId ??
    project.defaultAccounts?.[session.agent] ??
    defaultAccounts[session.agent] ??
    null;
  return accountKey(id);
}

// ---- whitespace-on-save ----
/** Apply "Clean Whitespace on Save" as ONE undoable model edit, just before the
 *  write, so the post-cleanup version id becomes the saved baseline (saveFile's
 *  setSaved captures it after the write). Cast precedent: CodeEditorPane's onReload —
 *  RegistryModel deliberately hides edit APIs. Markdown keeps trailing spaces (hard
 *  line breaks) but still gains the final newline. */
function applyWhitespaceCleanup(m: Monaco.editor.ITextModel): void {
  const lines = m.getLinesContent();
  const { trims, appendFinalNewline } = cleanupEdits(lines, {
    trimTrailing: m.getLanguageId() !== "markdown",
  });
  const edits: Monaco.editor.IIdentifiedSingleEditOperation[] = trims.map((t) => ({
    range: {
      startLineNumber: t.lineNumber,
      startColumn: t.fromColumn,
      endLineNumber: t.lineNumber,
      endColumn: t.endColumn,
    },
    text: "",
  }));
  if (appendFinalNewline) {
    const line = lines.length;
    const col = (lines[line - 1]?.length ?? 0) + 1;
    edits.push({
      range: { startLineNumber: line, startColumn: col, endLineNumber: line, endColumn: col },
      text: m.getEOL(),
    });
  }
  if (edits.length) m.pushEditOperations([], edits, () => null);
}

// ---- format document ----
type FormatOutcome =
  | { kind: "applied"; note: string }
  | { kind: "unchanged" }
  | { kind: "buffer-changed" }
  | { kind: "error"; message: string };

/** Format one editable model in place (undo-preserving). Prefers the project's own
 *  formatter via the Rust shell-out; only when Rust reports "prettier not found" does it
 *  fall back to bundled prettier-standalone with project-.prettierrc-over-global options.
 *  Assumes the model is present and NOT read-only (callers guard that). Never writes disk. */
async function formatBuffer(
  path: string,
  dir: string,
  model: Monaco.editor.ITextModel,
  globalCfg: PrettierOptions,
): Promise<FormatOutcome> {
  const content = model.getValue();
  let formatted: string;
  let note: string;
  try {
    const r = await invoke<{ formatted: string; formatter: string }>("format_content", {
      dir,
      path,
      content,
    });
    formatted = r.formatted;
    note = r.formatter; // "prettier" | "rustfmt" | "gofmt"
  } catch (e) {
    const msg = String(e);
    // Only the missing-prettier case falls back to the bundled renderer formatter.
    // rustfmt/gofmt-not-found and real syntax errors surface as-is.
    // Prefix contract with format.rs PRETTIER_NOT_FOUND — keep in sync.
    if (!msg.startsWith("prettier not found")) return { kind: "error", message: msg };
    try {
      const project = await invoke<Partial<PrettierOptions> | null>("resolve_prettier_options", {
        path,
      });
      formatted = await formatWithFallback(path, content, mergeFormatOptions(project, globalCfg));
      note = project ? "bundled prettier (project config)" : "bundled prettier (global rules)";
    } catch (fe) {
      return { kind: "error", message: String(fe) };
    }
  }
  // The buffer may have moved while the formatter ran; applying a stale result would
  // silently revert those keystrokes.
  if (model.getValue() !== content) return { kind: "buffer-changed" };
  if (formatted === content) return { kind: "unchanged" };
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text: formatted }], () => null);
  return { kind: "applied", note };
}

// ---- debounced persistence ----
const writeTimers: Record<string, ReturnType<typeof setTimeout>> = {};
function persistLayout(projectId: string, layout: ProjectLayout) {
  if (writeTimers[projectId]) clearTimeout(writeTimers[projectId]);
  writeTimers[projectId] = setTimeout(() => {
    void invoke("set_project_layout", { projectId, layout }).catch(() => {});
  }, 400);
}

interface AppState {
  projects: Project[];
  /** The project on screen, or under a cover (canvas, room, Now/Work/Docs) the last one
   *  shown. Mirror of the route: written only by the route mirror (bottom of this file);
   *  change it by navigating (`selectProject`, `selectSession`, ...). */
  selectedProjectId: string | null;
  layouts: Record<string, ProjectLayout>;
  live: Record<string, LiveState>;

  menu: ContextMenuState | null;
  editingSessionId: string | null;
  editingProjectId: string | null;
  homeDir: string | null;
  topTab: TopTab | PluginTabId;
  bottomTab: BottomTab | PluginTabId;
  themePref: ThemePref;
  activeThemeId: AnyThemeId;

  claudeStatus: ClaudeStatus | null;
  /** Claude usage per account (env default + every registered Claude account). */
  claudeUsage: ClaudeAccountUsage[];
  /** Routing tables for the open project (defaults + global + project overlays), or null
   *  before the first load. See routing.ts / routing.rs. */
  /** Persisted. Whether the rich session view is offered at all. Per-session visibility is
   *  `richViewOpen` -- this is the master switch that makes the toggle exist. */
  richSessionView: boolean;
  setRichSessionView: (v: boolean) => void;
  /** Persisted. Markdown files open in Preview rather than Source. */
  mdPreviewDefault: boolean;
  setMdPreviewDefault: (v: boolean) => void;
  /** Which sessions currently SHOW the rich view. Not persisted: it is a way of looking at
   *  a session right now, and coming back to a terminal you cannot see would be a bad
   *  surprise after a restart. */
  richViewOpen: Record<string, boolean>;
  toggleRichView: (sessionId: string) => void;
  /** Parsed transcript items per session, newest last. Absent = never loaded. */
  transcripts: Record<string, TranscriptItem[]>;
  loadTranscript: (sessionId: string) => Promise<void>;
  routes: RoutesView | null;
  /** Task kinds and their copy, supplied by Rust so the labels live in one language. */
  taskKinds: TaskKindInfo[];
  /** Load both, for a project (or global-only when projectId is omitted). */
  loadRouting: (projectId?: string | null) => Promise<void>;
  /** Pin or clear one task kind's chain. `chain: null` CLEARS the override so the scope
   *  inherits again -- which is NOT the same as pinning an empty chain. */
  setAgentRoute: (
    projectId: string | null,
    task: TaskKind,
    chain: Chain | null,
  ) => Promise<void>;
  /** Per-account Command Code usage. Empty when Command Code is not set up at all —
   *  the usage bar then simply has no Command Code rows, rather than showing zeros. */
  commandCodeUsage: CommandCodeAccountUsage[];
  codexUsage: CodexUsage | null;
  /** Per-account "plan usage connected" flags, keyed by accountKey. */
  planConnected: Record<string, boolean>;
  /** agy usage per account, keyed by accountKey (accountId ?? "default"). */
  agyUsageByAccount: Record<string, AgyUsage>;
  agyUsageTracking: boolean;
  /** Usage-bar view preferences (layout, window filters, sort, low threshold). */
  usagePrefs: UsagePrefs;
  setUsagePrefs: (patch: Partial<UsagePrefs>) => void;

  // ---- unified session directory (observed effective dir per session) ----
  /** Session id → CONFIRMED effective working directory: the worktree once it exists
   *  on disk, or the project root. A worktree session PENDING first confirmation has
   *  no entry (consumers fall back to project.path via effectiveDirOf). Runtime-only —
   *  rebuilt by useSessionDirs; never persisted. */
  sessionDirs: Record<string, string>;
  setSessionDir: (sessionId: string, dir: string) => void;
  clearSessionDir: (sessionId: string) => void;
  pruneSessionDirs: (liveIds: Set<string>) => void;
  /** Last cwd an agent hook reported per session (raw, unresolved). Runtime only. */
  observedCwd: Record<string, string>;
  noteSessionCwd: (sessionId: string, cwd: string) => void;
  /** Today's resolution (worktree or project root); companion shells read ONLY this. */
  shellBaseDirs: Record<string, string>;
  setShellBaseDir: (sessionId: string, dir: string) => void;

  // ---- project colours ----
  /** Persisted (per-machine). When true (default), a project without a chosen colour
   *  derives one from its id; when false, only chosen colours render. */
  /** Whether the agents engine may run (Settings, General). See AGENTS_ENABLED_KEY. */
  agentsEnabled: boolean;
  setAgentsEnabled: (v: boolean) => void;
  autoProjectColors: boolean;
  setAutoProjectColors: (v: boolean) => void;
  /** May a language server start by itself? Per machine (`conduit.languageServers`). */
  lspPref: LspPref;
  setLspPref: (v: LspPref) => void;
  /** The person's yes or no per project (`conduit.lspProjects`). */
  lspChoices: Record<string, LspChoice>;
  setLspChoice: (projectId: string, choice: LspChoice) => void;
  /** Set (string) or clear (null) a project's chosen accent colour. */
  setProjectColor: (projectId: string, color: string | null) => Promise<void>;

  // ---- profiles: named sidebar workspaces (visibility filter, never isolation) ----
  profiles: Profile[];
  /** Active profile id; null = the implicit Default profile. Persisted in state.json. */
  activeProfileId: string | null;
  /** Create a profile and switch to it. */
  addProfile: (name: string) => Promise<void>;
  /** The person's own "Move to project" (Rust `move_session_to_project`, the `session_move`
   *  tool's rules). Resolves to Rust's refusal, or null when it moved. */
  moveSessionToProject: (sessionId: string, toProjectId: string) => Promise<string | null>;
  /** Rename a profile. Resolves to why it was not renamed, or null. */
  renameProfile: (id: string, name: string) => Promise<string | null>;
  /** Delete a profile. Its projects and rooms fall back to Default (Rust `remove_profile`). */
  removeProfile: (id: string) => Promise<boolean>;
  /** Switch profiles (null = Default), repairing selection so the workspace never
   *  shows a project the sidebar hides. */
  setActiveProfile: (id: string | null) => Promise<void>;

  // ---- multi-window profiles: this window's identity + the pref that enables it ----
  /** This OS window's own profile identity, from the Rust `window_profile` command.
   *  Default (main, Default profile) until `load()` resolves it. In window mode this is
   *  what a secondary window stamps new items with and restores its own selection from —
   *  never `activeProfileId`, which in window mode is main's boot-time value and only
   *  main may change. */
  windowProfile: WindowProfile;
  /** Persisted (per-machine) preference. Behavior itself is boot-frozen — see the
   *  exported `WINDOWED` const — so this state exists only for the Settings checkbox. */
  profileWindowMode: "switch" | "window";
  setProfileWindowMode: (v: "switch" | "window") => void;

  // ---- root chat (HQ): read-only claude -p conversations above all projects ----
  rootChats: RootChat[];
  /** Non-null while the chat view overlays the (still-mounted) terminal workspace. Mirror
   *  of the `/rooms/:chatId` route: written only by the route mirror; open and close a room
   *  with `openRootChat` / `closeRootChat`, which navigate. */
  selectedRootChatId: string | null;
  /** Now / Work / Docs: a global view covering the workspace exactly as a root chat does
   *  (CSS only; every terminal stays mounted). Mirror of the `/now`, `/work`, `/docs`
   *  routes, so mutually exclusive with `selectedRootChatId` and `canvasOpen`. Written only
   *  by the route mirror. */
  globalView: GlobalView | null;
  openGlobalView: (view: GlobalView) => void;
  /** Show a project's Lead (its chat on the agents engine). Selects the project too, so
   *  the workspace behind the cover is the one the Lead talks about. */
  openLead: (projectId: string) => void;
  /** Which palette overlay is open. Lives here so the sidebar's "Find or jump" can open it. */
  palette: PaletteKind | null;
  setPalette: (palette: PaletteKind | null) => void;
  /** Chat id → rendered items. History replaces; live stream appends. Runtime-only —
   *  the transcript on disk is the source of truth, never persisted here. */
  rootChatItems: Record<string, ChatItem[]>;
  rootChatRunning: Record<string, boolean>;
  /** Rooms whose last turn ended (a reply, or a failure) while another page was in front.
   *  Runtime only, per window; cleared when the room is shown. */
  rootChatUnread: Record<string, true>;
  /** Persisted. Spawn cwd for root chats; empty = home directory. */
  workspaceRoot: string;
  loadRootChats: () => Promise<void>;
  /** A new room. `agent` ("claude" | "antigravity") is fixed for the room's life. */
  addRootChat: (agent?: string) => Promise<void>;
  /** Model / effort / deep research / MCP servers, checked by Rust as a phone's are.
   *  Resolves to the refusal's words, or null when it was stored. */
  setRootChatSettings: (
    id: string,
    patch: { model?: string; effort?: string; research?: boolean; mcps?: string[] },
  ) => Promise<string | null>;
  /** Which projects the room is about; null = every project. */
  setRootChatScope: (id: string, scope: ChatScope | null) => Promise<boolean>;
  renameRootChat: (id: string, name: string) => Promise<void>;
  removeRootChat: (id: string) => Promise<void>;
  openRootChat: (id: string) => Promise<void>;
  closeRootChat: () => void;
  /** Leave the page showing when it is not a project's panes (see the action). */
  leavePage: () => void;
  sendRootChat: (id: string, text: string) => Promise<void>;
  stopRootChat: (id: string) => Promise<void>;
  setWorkspaceRoot: (v: string) => void;
  /** Inline sidebar rename, mirroring editingSessionId / editingProjectId. */
  editingRootChatId: string | null;
  startRootChatRename: (id: string) => void;
  cancelRootChatRename: () => void;
  rootChatItemArrived: (chatId: string, item: ChatItem) => void;
  /** A turn ended. `done` is what Rust sent with it (see `doneNotice`). */
  rootChatDone: (chatId: string, done?: TurnDone) => void;
  rootChatFailed: (chatId: string, message: string) => void;

  /** Work root chat proposed, waiting on your approval. Runtime-only; Rust owns it. */
  pendingDecisions: PendingDecision[];
  /** `accept` mirrors the live `pending-decision` listener's own per-window guard
   *  (App.tsx's `inThisWindow`) — omit only for a caller that wants every card
   *  regardless of window (there is none today; App.tsx's mount-time catch-up always
   *  passes one). Without it, this catch-up fetch showed every OTHER window's cards too,
   *  since (unlike the live event) it never went through that guard. */
  loadPendingDecisions: (accept?: (projectId: string) => boolean) => Promise<void>;
  decisionArrived: (d: PendingDecision) => void;
  approveDecision: (id: string, agent: string, model?: string) => Promise<void>;
  denyDecision: (id: string) => Promise<void>;
  /** Routing tables for the projects that have a card open, keyed by project id.
   *  Deliberately NOT the shared `routes` slot: root chat is global, so a card's project
   *  is usually not the one the new-session dialog or the routing panel last loaded, and
   *  a project-level override must still apply to its own card. */
  decisionRoutes: RoutesByProject;
  loadDecisionRouting: (projectId: string) => Promise<void>;

  // ---- panel collapse + Settings dialog (native menu-driven, App-level) ----
  /** Persisted. When true (default), opening/switching to a project eagerly spawns and
   *  resumes all its sessions instead of waiting for a click. */
  restoreSessionsOnOpen: boolean;
  setRestoreSessionsOnOpen: (v: boolean) => void;
  /** Persisted (Settings → Sessions). When sessions start and stop on their own. */
  sessionLifecycle: SessionLifecyclePrefs;
  setSessionLifecycle: (patch: Partial<SessionLifecyclePrefs>) => void;
  /** Sessions that came back from the last run and resume only when you ask (click,
   *  key, or opening them). Runtime only; computed once at launch. */
  parkedSessions: Record<string, true>;
  /** Sessions the launch rule starts by itself (their agent was mid-task at exit). */
  launchResume: Record<string, true>;
  /** Private sessions whose start waits for the person's yes, oldest first (`cloudConsent.ts`). */
  cloudConsentAsks: { projectId: string; sessionId: string }[];
  /** Session ids that existed at launch. Anything else was created this run. */
  launchSessionIds: Record<string, true>;
  unparkSession: (sessionId: string) => void;
  /** Flip a session's "keep running" pin (`Session.keepRunning`, persisted in the Rust
   *  store): exempt from the idle auto-stop, for work the process tree cannot reveal (an
   *  agent waiting on a remote job). */
  toggleKeepRunning: (sessionId: string) => void;
  /** Flip auto-approve in the Rust store (agy only) and mirror the value it returns. */
  toggleAutoApprove: (sessionId: string) => void;
  /** Persisted. When true (default), Claude sessions announce Conduit as their IDE:
   *  diff review lands in a Monaco overlay, editor selections reach the session. */
  announceAsIde: boolean;
  setAnnounceAsIde: (v: boolean) => void;
  /** Runtime-only: parked openDiff reviews from IDE-connected sessions (FIFO per
   *  session, rendered by DiffReviewOverlay). Never persisted — a diff request dies
   *  with the claude that asked it. */
  pendingDiffs: PendingDiff[];
  ideDiffArrived: (d: PendingDiff) => void;
  ideDiffResolved: (sessionId: string, diffId: string) => void;
  ideDiffsClosed: (sessionId: string, tabName: string | null) => void;
  /** Runtime-only: reviews the user chose to answer in the TERMINAL (`diffKey`). They
   *  stay parked -- replying TAB_CLOSED would ACCEPT the edit (measured in the 2.1.312
   *  binary) -- and claude's own close_tab drops them once the terminal prompt is
   *  answered. Hidden only. */
  hiddenDiffs: Record<string, true>;
  setDiffHidden: (key: string, hidden: boolean) => void;
  /** Persisted per machine: which checkers feed the IDE diagnostics. */
  ideDiagnostics: IdeDiagnosticsPrefs;
  setIdeDiagnostics: (v: IdeDiagnosticsPrefs) => void;
  /** Runtime-only: the session whose last turn is open in TurnReviewOverlay. */
  turnReviewSessionId: string | null;
  setTurnReview: (sessionId: string | null) => void;
  /** Persisted. Whether a launch reopens the project you were last on ("last", the
   *  default) or opens nothing ("none"). Neither one reopens the topmost project as
   *  such — see `initialRoute` (startup.ts). */
  openBehavior: OpenBehavior;
  setOpenBehavior: (v: OpenBehavior) => void;
  /** Persisted. Which xterm rasterizer panes ask for; live panes swap on change. Intent
   *  only — a pane that can't hold a WebGL context degrades without rewriting this. */
  terminalRenderer: TerminalRenderer;
  setTerminalRenderer: (v: TerminalRenderer) => void;
  shellShortPrompt: boolean;
  setShellShortPrompt: (v: boolean) => void;
  /** Persisted. When true (default), sessions run inside tmux and survive quitting the
   *  app — the next launch attaches to the live agent rather than resuming a transcript.
   *  Ignored on a machine without tmux; see `tmuxAvailable`. */
  persistSessions: boolean;
  setPersistSessions: (v: boolean) => void;
  /** Whether this machine has tmux at all, resolved once at boot from the Rust side.
   *  `null` = not yet probed, which the Settings toggle renders as neither on nor
   *  disabled rather than flashing a false "unavailable". */
  tmuxAvailable: boolean | null;
  /** Whether this PLATFORM can persist sessions at all — false on Windows, where tmux does
   *  not exist and no install would change that. Distinct from `tmuxAvailable`, which is a
   *  fixable gap: only one of the two earns an install hint, and telling a Windows user to
   *  install tmux with their package manager is advice that cannot be taken. */
  tmuxSupported: boolean | null;
  /** How to install tmux on this host, when tmux is missing and there is a sensible
   *  suggestion. Resolved by the backend — the right command depends on the platform and
   *  on what is already installed. */
  tmuxInstall: TmuxInstallHint | null;
  /** Persisted. The tmux notice has been dismissed; nothing nags again. */
  tmuxNoticeDismissed: boolean;
  dismissTmuxNotice: () => void;
  probeTmux: () => Promise<void>;
  /** Per-session context-window fill, read from each session's Claude transcript. Absent
   *  = nothing to draw (no transcript, no assistant turn yet, or a non-Claude agent).
   *
   *  Deliberately NOT persisted: the source is a file on disk that outlives the app, so a
   *  fresh read at startup is both cheaper and more truthful than a cached number. */
  sessionContext: Record<string, ContextUsage>;
  refreshSessionContext: (sessionId: string) => Promise<void>;
  /** Persisted. When true, the sidebar (and its resizer) is hidden. */
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  /** Persisted. When true, the right panel is hidden. While its page is mounted the column
   *  stays mounted under CSS (`PageRightColumn`): it holds the companion shells. */
  rightCollapsed: boolean;
  toggleRight: () => void;
  /** Non-persisted ephemeral UI: Settings dialog, hosted at the App root so it still
   *  opens when the sidebar is collapsed. */
  showSettings: boolean;
  setShowSettings: (v: boolean) => void;
  settingsTab: AnySettingsTab;
  setSettingsTab: (t: AnySettingsTab) => void;
  /** New Project / Clone Repository dialog — in the store (not App state) because the
   *  native menu, the command palette and the dialog itself all reach for it. */
  newProjectDialog: "create" | "clone" | null;
  setNewProjectDialog: (v: "create" | "clone" | null) => void;

  // ---- Auto-update ----
  updateInfo: UpdateInfo | null;
  updatePhase: UpdatePhase;
  updateProgress: number; // 0..1 while downloading
  updateError: string | null;
  /** What the last check in this run found (About says it; see `aboutUpdateStatus`). */
  lastUpdateCheck: LastUpdateCheck;
  /** Check for updates. `manual` = user-initiated (surface "up to date" and ignore skip). */
  checkForUpdates: (opts?: { manual?: boolean }) => Promise<void>;
  /** Download + install the pending update, then relaunch. */
  installUpdate: () => Promise<void>;
  /** "Later" — hide the notice and remember this version so we don't re-nag. */
  dismissUpdate: () => void;

  load: () => Promise<void>;
  /** Cross-window convergence: debounced off the `store-saved` broadcast (useStoreSync.ts).
   *  Refetches the read slices another window's write may have changed and merges them via
   *  `mergeSlices` (storeSync.ts) — never touches `windowProfile`, `selectedProjectId`, or
   *  any localStorage-backed pref. */
  mergeSyncedSlices: () => Promise<void>;
  agents: AgentInfo[] | null;
  defaultAgent: AgentId;
  /** ISO time the welcome was left (finished or skipped). Null = the welcome covers the app. */
  welcomedAt: string | null;
  /** True once the first-steps list on Now has been put away. */
  firstStepsHidden: boolean;
  /** Puts the welcome away for good, and brings the first-steps list out. */
  leaveWelcome: () => void;
  /** Settings -> General. Changes nothing that has been set up. */
  showWelcomeAgain: () => void;
  setFirstStepsHidden: (hidden: boolean) => void;
  /** True once `load` has read the projects. Until then a count of zero means "not known",
   *  and the first-steps list draws nothing rather than every step undone. */
  stateLoaded: boolean;
  /** A request for a dialog another component owns (the sidebar's add-project picker, a
   *  project's New Session dialog). Runtime only: the owner consumes it and clears it. */
  /** The project most recently on screen in this run, seeded at launch from the launch
   *  memory. Not a selection: Home reads it to offer the way back (`homeOffer.ts`). */
  lastProjectId: string | null;
  pendingCommand: AppCommand | null;
  sendCommand: (command: AppCommand) => void;
  clearCommand: () => void;
  setDefaultAgent: (id: AgentId) => void;
  /** Run an agent's official installer, then re-detect. Returns an error string or null. */
  installAgent: (id: AgentId) => Promise<string | null>;
  /** Anonymous-telemetry opt-out (true = do not send). Default false (on). */
  telemetryOptOut: boolean;
  setTelemetryOptOut: (v: boolean) => void;
  loadAgents: () => Promise<void>;

  // ---- Agent account registry (Feature 2 + multi-account) ----
  accounts: Account[];
  /** Per-agent global default account (agent -> account id). */
  defaultAccounts: DefaultAccounts;
  loadAccounts: () => Promise<void>;
  /** Ids of registered accounts whose folder is not on disk right now (Rust's
   *  `accounts_missing`). A session set to one runs on the normal login. */
  missingAccounts: string[];
  /** Read `missingAccounts` again, and warn once about each one that sessions use. Run at
   *  launch, when the window regains focus, and whenever the account list is loaded. */
  checkAccountFolders: () => Promise<void>;
  discoverAccounts: () => Promise<Account[]>;
  /** Returns an error string (duplicate / missing dir) or null on success. */
  addAccount: (label: string, configDir: string) => Promise<string | null>;
  removeAccount: (id: string) => Promise<void>;
  /** Set (id) or clear (null) the global default account for one agent. */
  setDefaultAccount: (agent: AgentId, id: string | null) => Promise<void>;
  /** Set (id) or clear (null) a project's default account for one agent. */
  setProjectDefaultAccount: (
    projectId: string,
    agent: AgentId,
    id: string | null,
  ) => Promise<void>;
  /** Overwrite which agents an account is signed in for. */
  setAccountAgents: (accountId: string, agents: AgentId[]) => Promise<void>;
  /** Pin (id) or clear (null) a single session's account. */
  setSessionAccount: (sessionId: string, id: string | null) => Promise<void>;
  /** Pin (or clear, with null) this session's model. Applies at the next spawn. */
  setSessionModel: (sessionId: string, model: string | null) => Promise<void>;
  /** Pin (or clear, with null) this session's reasoning effort. Applies at the next spawn. */
  setSessionEffort: (sessionId: string, effort: string | null) => Promise<void>;
  /** Change a RUNNING session's model without losing its conversation, by driving the
   *  agent's own in-session command. Falls back to "applies at next start" for agents that
   *  have none — reported in the result rather than silently restarting. */
  switchSessionModel: (
    sessionId: string,
    model: string,
    provider?: string | null,
    effort?: string | null,
  ) => Promise<ModelSwitch>;

  // ---- Trust boundaries (Feature 4) ----
  /** Master switch for the trust-boundary regime. When false the whole thing is inert. */
  privateMode: boolean;
  loadTrustSettings: () => Promise<void>;
  setPrivateMode: (on: boolean) => Promise<void>;
  /** Mark/adjust a session's trust (clearance / silo / local-only / channels / tier / seed). */
  setSessionTrust: (sessionId: string, trust: SessionTrust) => Promise<void>;
  /** Local, offline secret/PII scan of arbitrary text (assist for "mark sensitive"). */
  scanSensitivity: (text: string) => Promise<SensitivityHit[]>;

  // ---- OpenCode local provider ----
  opencode: OpenCodeSettings;
  /** Whether an endpoint API key is held (in backend memory) for this app run. */
  opencodeKeySet: boolean;
  loadOpenCodeSettings: () => Promise<void>;
  setOpenCodeSettings: (settings: OpenCodeSettings) => Promise<void>;
  /** Non-empty = hold/replace the key for this run; empty = clear it. Never persisted. */
  setOpenCodeKey: (key: string) => Promise<void>;
  detectLocalProviders: () => Promise<LocalProviderStatus[]>;
  /** Models the server at baseUrl offers; a string is the error message. */
  listLocalModels: (
    baseUrl: string,
    preset: string,
    /** Whose endpoint this is — decides which agent's key is attached. */
    agent?: AgentId,
  ) => Promise<LocalModel[] | string>;
  /** Live-test native tool calling on the served model; a string is the error message. */
  probeToolCall: (
    baseUrl: string,
    model: string,
    agent?: AgentId,
  ) => Promise<ToolProbeResult | string>;

  // ---- Per-agent endpoints ----
  /** Every agent's endpoint settings. Absent = that agent has none configured. */
  agentProviders: Partial<Record<AgentId, ProviderSettings>>;
  /** OpenRouter spend per agent routed at it. Empty when no agent is. */
  openrouterUsage: OpenRouterUsage[];
  loadOpenRouterUsage: () => Promise<void>;
  /** Last model catalogue fetched per agent endpoint. Shared so the endpoint editor's
   *  fetch also feeds the Model tab's "what am I actually running" card, instead of each
   *  asking the provider for the same 447 rows. */
  endpointModels: Partial<Record<AgentId, LocalModel[]>>;
  setEndpointModels: (agent: AgentId, models: LocalModel[]) => void;
  /** What the selected session's agent knows: memory, skills, MCP. Keyed by session. */
  agentProfiles: Record<string, AgentProfile>;
  loadAgentProfile: (sessionId: string) => Promise<void>;
  /** Rewrite one of the agent's memory documents. Returns an error string, or null. */
  writeAgentMemory: (sessionId: string, file: string, body: string) => Promise<string | null>;
  /** Rewrite one skill's SKILL.md. Returns an error string, or null. */
  writeAgentSkill: (sessionId: string, key: string, body: string) => Promise<string | null>;
  /** Which agents hold an endpoint API key this run. Membership only — never a key. */
  providerKeys: AgentId[];
  loadProviderSettings: () => Promise<void>;
  setProviderSettings: (agent: AgentId, settings: ProviderSettings) => Promise<void>;
  /** Non-empty = hold/replace this agent's key for this run; empty = clear. Never persisted. */
  setProviderKey: (agent: AgentId, key: string) => Promise<void>;

  /**
   * Every endpoint configured per agent, with the slug each one can be switched to LIVE.
   *
   * Separate from `agentProviders`, which holds only the ACTIVE endpoint — the one a new
   * session spawns on. The pool is what the agent's own `/model --provider` can reach
   * mid-conversation, and a pool of one is why switching provider used to need a restart.
   */
  endpointPools: Partial<Record<AgentId, EndpointView[]>>;
  loadEndpointPools: () => Promise<void>;
  setEndpointPool: (agent: AgentId, endpoints: ProviderSettings[]) => Promise<void>;
  /** Hold/replace (non-empty) or clear (empty) the key for ONE endpoint. Never persisted. */
  setEndpointKey: (agent: AgentId, baseUrl: string, key: string) => Promise<void>;

  // ---- MCP server registry ----
  mcpServers: McpServer[];
  mcpEnabled: Record<string, AgentId[]>;
  /** Transient per-cell status (key = `${serverName}:${agentId}`), not persisted. */
  mcpBusy: Record<string, "pending" | { error: string } | undefined>;
  /** Returns an error string (e.g. duplicate name) or null on success. */
  addMcpServer: (s: McpServer) => string | null;
  /** Removes from all enabled agents (best-effort) then drops from registry. */
  removeMcpServer: (name: string) => Promise<void>;
  /** Give a server a new address, taking it out of and putting it back into every agent
   *  it is on (an agent stores the address it was given). For a service whose
   *  pass-through address changed. */
  readdressMcpServer: (name: string, url: string) => Promise<void>;
  /** Invokes mcp_apply; sets pending/error per-cell, reverts on failure. */
  setMcpEnabled: (name: string, agent: AgentId, on: boolean) => Promise<void>;

  // Plugins
  plugins: PluginDescriptor[];
  refreshPlugins: () => Promise<PluginDescriptor[]>;
  enablePlugin: (id: string, grants: PluginPermission[], version: string) => Promise<void>;
  disablePlugin: (id: string) => Promise<void>;
  removePlugin: (id: string) => Promise<void>;
  /** Install a plugin from a public https git address; resolves to its id. It arrives off and
   *  unapproved. Rust's refusal is thrown as its own sentence. */
  installPluginFromGit: (url: string, ref?: string) => Promise<string>;
  /** Update a plugin installed from git. Stops it in this window first; it needs approval again. */
  updatePluginFromGit: (id: string) => Promise<void>;
  setAllPluginsEnabled: (enabled: boolean) => Promise<void>;
  /** This window's plugin boot verdict (safe mode, the plugin that crashed last start). */
  pluginBoot: BootState | null;
  setPluginBoot: (boot: BootState) => void;
  /** Approve an app plugin's files as shown (its `contentHash`), enable it and start it. */
  approveAppPlugin: (id: string) => Promise<void>;
  setPluginDev: (id: string, dev: boolean) => Promise<void>;

  addProject: (path: string) => Promise<void>;
  removeProject: (id: string) => Promise<void>;
  addSession: (projectId: string, opts?: { name?: string; useWorktree?: boolean; worktreeSlug?: string | null; prompt?: string | null; agent?: AgentId; role?: SessionRole; account?: string | null; mcpServers?: string[] | null; agentTeams?: boolean; model?: string | null; provider?: string | null; effort?: string | null; sensitive?: boolean; isolated?: boolean }) => Promise<void>;
  renameSession: (projectId: string, sessionId: string, name: string) => Promise<void>;
  /** Rename a project's display label only (not the directory on disk). */
  renameProject: (projectId: string, name: string) => Promise<void>;
  /** Move a project / session in the sidebar. `toIndex` is the insertion index in the
   *  list WITHOUT the moved item (sessions reorder within their own project only). */
  reorderProject: (projectId: string, toIndex: number) => Promise<void>;
  reorderSession: (projectId: string, sessionId: string, toIndex: number) => Promise<void>;
  removeSession: (projectId: string, sessionId: string) => Promise<void>;
  /** Kill a session's processes but keep the session, its history and its scrollback.
   *  Frees the agent's memory (~400 MB) plus its MCP servers' (~200 MB). */
  stopSession: (projectId: string, sessionId: string) => Promise<void>;
  /** Clear the stopped flag; TerminalView respawns and the agent resumes from there. */
  startSession: (projectId: string, sessionId: string) => Promise<void>;
  /** Stop then start, with the session's tab left in front. For applying a change the agent
   *  only reads at start (model, reasoning, account, conversation). */
  restartSession: (projectId: string, sessionId: string) => Promise<void>;
  /** Stop a session that is about to run again: focus stays where it is. `keepShells`: only
   *  its agent is replaced, and what the person runs in the shells beside it goes on. */
  stopInPlace: (projectId: string, sessionId: string, opts?: { keepShells?: boolean }) => Promise<void>;
  /** Stop every idle session in a project; resolves with how many were stopped. */
  stopIdleSessions: (projectId: string) => Promise<number>;
  /** An agent asked for this session to start (`session_start`, app_mcp.rs). Starts it
   *  wherever it lives, without moving the selection or focus. */
  requestSessionStart: (projectId: string, sessionId: string) => Promise<void>;
  /** Rust refused this session's start until the person says yes: mirror its `stopped` and
   *  ask (once per session in the queue). */
  holdForCloudConsent: (sessionId: string) => void;
  /** The person's yes: Rust keeps it, then the session starts where it sits. */
  allowCloudAndStart: (sessionId: string) => Promise<void>;
  /** "Not now": the session stays stopped and is asked about again when next started. */
  dismissCloudConsent: (sessionId: string) => void;
  /** An agent moved a session to another project (`session_move`). Rust already moved the
   *  record; this brings layouts and the board into line. */
  sessionMoved: (sessionId: string, toProjectId: string) => Promise<void>;

  /** A session created by the backend (Conductor fleet_spawn): merge it in + open it. */
  /** `focus`: bring the new tab to the front. True only for a session the person just
   *  asked for; see `addTabInBackground`. */
  mergeSpawnedSession: (
    projectId: string,
    session: Session,
    task?: string,
    focus?: boolean,
  ) => void;
  /** Pending first prompts for backend-spawned sessions, keyed by session id. */
  pendingPrompts: Record<string, string>;
  /** Read + clear a session's pending first prompt (consumed once, at PTY spawn). */
  takePendingPrompt: (sessionId: string) => string | undefined;
  /** Put a consumed first prompt back (a spawn that failed), unless a newer one exists. */
  restorePendingPrompt: (sessionId: string, prompt: string) => void;

  selectProject: (projectId: string) => void;
  selectSession: (projectId: string, sessionId: string) => void;
  /**
   * What a project page does with its route's session id: open or focus that session's tab
   * in `projectId`'s layout and clear its "needs you", WITHOUT navigating (the route is
   * already there) and WITHOUT starting or unparking it -- arriving at a URL is not an act
   * on a session; `selectSession` is. A session borrowed into the layout is focused where
   * it sits. Returns false, and does nothing, when the session is neither the project's own
   * nor in its layout (deleted, or never opened here).
   */
  focusSessionTab: (projectId: string, sessionId: string) => boolean;

  openTab: (projectId: string, tab: WsTab) => void;
  openToSide: (projectId: string, tab: WsTab) => void;
  closeTab: (projectId: string, groupId: string, ref: string) => void;
  setActiveTab: (projectId: string, groupId: string, ref: string) => void;
  setActiveGroup: (projectId: string, groupId: string) => void;
  moveTab: (
    projectId: string,
    fromGroupId: string,
    ref: string,
    toGroupId: string,
    toIndex: number,
  ) => void;
  splitTab: (projectId: string, ref: string, targetGroupId: string, side: Side) => void;
  /** Split the active pane's active tab off to one side (the split commands). Does nothing
   *  for a pane with a single tab: there would be nothing left to split from. */
  splitActiveTab: (projectId: string, side: Side) => void;
  /** Move focus to the pane on that side of the active one, if there is one. */
  focusPaneToward: (projectId: string, side: Side) => void;
  /** Every split with equal shares. */
  evenPanes: (projectId: string) => void;
  /** Undo a split: the pane's tabs join the pane beside it (left, above, right, below, in
   *  that order of preference). `groupId` defaults to the active pane. */
  joinPane: (projectId: string, groupId?: string) => void;
  /** Drop a session (possibly from ANOTHER project) onto a pane: into the group, or split
   *  beside it. The one entry point for the sidebar-to-pane drag. */
  dropSessionIntoPane: (
    hostProjectId: string,
    groupId: string,
    zone: DropZone,
    ownerProjectId: string,
    sessionId: string,
  ) => void;
  /** New shares for the children of the split at `path` (child indexes from the root). */
  setSplitWeights: (projectId: string, path: number[], weights: number[]) => void;
  /** Open a file tab. `preview: true` opens transiently: it replaces the active
   *  group's current preview tab; a later explicit open (or an edit) pins it.
   *  `reveal` is a one-shot scroll target (terminal path-click's :line:col).
   *  `beside` is the ref of the tab the open came from (a terminal's session id): a file
   *  not yet open goes in a column to its right (`openBeside`), not over it. */
  openFile: (
    projectId: string,
    path: string,
    opts?: { preview?: boolean; reveal?: { line: number; col?: number }; beside?: string },
  ) => void;
  /** Clear the preview flag on any tab holding `ref` (pin). */
  pinTab: (projectId: string, ref: string) => void;

  // ---- Tier-2 editor UX ----
  /** Recently closed file tabs (explicit closes only), most recent last. Session-only. */
  closedTabs: ClosedTab[];
  reopenClosedTab: () => void;
  saveAll: () => Promise<void>;
  /** ⌃Tab / ⌃⇧Tab within the active group (wrapping). */
  cycleTab: (delta: 1 | -1) => void;
  /** ⌘1..9 — 1-based tab index in the active group; 9 = last (browser convention). */
  activateTabAt: (index: number) => void;
  /** projectId -> maximized groupId. Ephemeral by design: validateLayout and the Rust
   *  ProjectLayout struct would both strip it from the persisted layout. */
  maximized: Record<string, string>;
  toggleMaximizeGroup: (projectId: string) => void;
  /** Persisted editor prefs (View menu). */
  wordWrap: boolean;
  toggleWordWrap: () => void;
  trimOnSave: boolean;
  toggleTrimOnSave: () => void;
  /** When the editor saves by itself (Settings → Formatting). Off by default. */
  autoSave: AutoSaveMode;
  setAutoSave: (mode: AutoSaveMode) => void;
  /** Global prettier config for the bundled fallback (Settings → Formatting). A project's
   *  own .prettierrc overrides these; see format/options.ts mergeFormatOptions. */
  formatConfig: PrettierOptions;
  setFormatConfig: (patch: Partial<PrettierOptions>) => void;
  /** Opt-in: run the document formatter on every save (off by default). */
  formatOnSave: boolean;
  toggleFormatOnSave: () => void;
  fontZoom: number;
  setFontZoom: (z: number) => void;
  /** Ask the file tree to expand to + scroll to a path (nonce forces re-trigger). */
  reveal: { path: string; nonce: number } | null;
  revealInTree: (path: string) => void;
  /** Consume the reveal request (FileTree calls this once handled) — without it a
   *  stale request would replay on every FileTree remount (refresh, git poll, …). */
  clearReveal: () => void;

  // ---- Tier-3 editor UX ----
  /** projectId -> MRU absolute file paths, most recent first (Quick Open's empty-
   *  query list). Session-only. */
  recentFiles: Record<string, string[]>;
  /** One-shot request that the pane showing `path` enter ("on") or flip ("toggle")
   *  its diff-with-HEAD view. Consumed by CodeEditorPane like pendingReveal. */
  pendingDiff: { path: string; nonce: number; mode: "on" | "toggle" } | null;
  requestDiff: (path: string, mode: "on" | "toggle") => void;
  clearPendingDiff: () => void;
  /** Format the active file tab through the project's formatter (Rust shell-out);
   *  applies the result as one undo-preserving edit. Errors surface as toasts. */
  formatActiveDocument: () => Promise<void>;
  /** Transient in-app messages (bottom-center). The FIRST-CLASS editor feedback channel;
   *  notify_user (OS banner) stays for background events only. */
  toasts: Toast[];
  pushToast: (body: string, kind?: ToastKind, action?: ToastAction) => void;
  dismissToast: (id: string) => void;
  /** Overwrite an open buffer with current disk content (undo-preserving), settle
   *  its dirty/conflict state. Used after an explicit discard-to-HEAD; no-op when
   *  the path has no live editable model. */
  reloadBufferFromDisk: (path: string) => Promise<void>;
  /** Hot exit: path -> backed-up content from the previous run, loaded once at
   *  startup and consumed (one-shot) as panes create models for those paths. */
  hotExit: Record<string, string>;
  consumeHotExit: (path: string) => string | undefined;
  /** Write the current dirty set to the hot-exit backup. True on success —
   *  the quit path quits silently only when this succeeds. */
  flushHotExit: () => Promise<boolean>;

  // ---- Phase 3: file-tree CRUD (all non-persisted) ----
  /** dirPath -> bump counter; a FileTree entry re-lists when its counter changes. */
  dirVersion: Record<string, number>;
  /** Increment the counter for one directory so only that folder re-lists. */
  bumpDir: (dirPath: string) => void;
  /** Rename/move on disk; blocks a dirty open buffer; reconciles a clean open tab. */
  /** Resolves true when the rename or move happened; a refusal is said in a toast. */
  renamePath: (projectId: string, from: string, to: string) => Promise<boolean>;
  /** Permanent delete on disk; blocks a dirty open buffer; closes a clean open tab. */
  deletePath: (projectId: string, path: string) => Promise<void>;

  // ---- editor buffer state (Monaco) — NON-PERSISTED ----
  /** absPath -> dirty; reactive mirror of registry.dirtyOf (delete key when false). */
  dirty: Record<string, boolean>;
  /** absPath -> external change (populated in Phase 2 by useFileWatch). */
  conflict: Record<string, { mtimeMs: number; size: number } | "deleted">;
  setDirty: (path: string, dirty: boolean) => void;
  clearConflict: (path: string) => void;
  setConflict: (path: string, c: { mtimeMs: number; size: number } | "deleted") => void;
  /** `auto`: the machine's save (autosave). It skips the whitespace cleanup and the
   *  formatter, which would move text under a person who is still typing, and it says
   *  nothing when the file changed on disk: the banner does. Every save is checked
   *  against the stat the buffer was read at; the banner's "Keep mine" moves that stat. */
  saveFile: (path: string, opts?: { auto?: boolean }) => Promise<void>;
  requestCloseTab: (projectId: string, groupId: string, ref: string) => Promise<void>;
  /** One-shot editor reveal target set by a terminal path Cmd+Click; consumed by CodeEditorPane. */
  pendingReveal: { path: string; line: number; col: number } | null;
  clearPendingReveal: () => void;

  setTopTab: (t: TopTab | PluginTabId) => void;
  /** Bumped each time Find in Files is asked for; the Search tab focuses its field on it. */
  searchFocus: number;
  /** Find in Files: open the right column on its Search tab and focus the field. */
  openSearch: () => void;
  setBottomTab: (t: BottomTab | PluginTabId) => void;
  // ---- products: sidebar groups of projects (stored in Rust; see store.rs) ----
  products: Product[];
  loadProducts: () => Promise<void>;
  /** Make a product, optionally with these projects under it. Resolves with it, or null. */
  addProduct: (name: string, projectIds?: string[]) => Promise<Product | null>;
  renameProduct: (id: string, name: string) => Promise<void>;
  setProductColor: (id: string, color: string | null) => Promise<void>;
  /** Removes the GROUP only; its projects become loose. */
  removeProduct: (id: string) => Promise<void>;
  setProjectProduct: (projectId: string, productId: string | null) => Promise<void>;
  /** Move projects as one block before/after `anchorId` (null = to the end), keeping the
   *  order they already have. How a product is dragged. */
  moveProjectsBlock: (ids: string[], anchorId: string | null, after: boolean) => Promise<void>;
  /** The "New product" / "Name and projects" dialog: `productId: null` makes a new one. */
  productDialog: { productId: string | null } | null;
  openProductDialog: (productId: string | null) => void;
  closeProductDialog: () => void;
  openMenu: (menu: ContextMenuState) => void;
  closeMenu: () => void;
  startRename: (sessionId: string) => void;
  cancelRename: () => void;
  startProjectRename: (projectId: string) => void;
  cancelProjectRename: () => void;
  setStatus: (id: string, status: SessionStatus) => void;
  /** Mark a `needsInput` session with what it is waiting for (statusRules `needsKind`). */
  setNeedsKind: (id: string, kind: import("./statusRules").NeedsKind) => void;
  /** The user has looked at a finished session: `done` becomes `idle` (statusRules
   *  `doneSeenIn`). Keeps `updatedAt`, so looking at a session never restarts the clock
   *  idle auto-stop counts from. */
  markSeen: (id: string) => void;
  /** Mark a `done` session's turn as having ended on an error (`StopFailure`). */
  setFailed: (id: string, kind: string) => void;
  /** Record that a session's agent exited (`sessionend`), or that one started again. */
  setEnded: (id: string, ended: boolean) => void;
  /** Apply the Rust stale-working sweep's verdict to the frontend's own `live` map. */
  markStale: (ids: string[]) => void;
  setActivity: (id: string, activity: string | undefined) => void;
  setPermissionMode: (id: string, permissionMode: string | undefined) => void;
  setCompacting: (id: string, compacting: boolean) => void;
  setThemePref: (pref: ThemePref) => void;
  applySystemDark: (dark: boolean) => void;

  refreshClaudeStatus: () => Promise<void>;
  refreshClaudeUsage: () => Promise<void>;
  refreshCommandCodeUsage: () => Promise<void>;
  refreshCodexUsage: () => Promise<void>;
  /** Connect plan usage for one account (null = env default). */
  connectPlanUsage: (accountId: string | null) => Promise<boolean>;
  /** One click: enable agy push-tracking + connect plan usage for every Claude account. */
  connectAllUsage: () => Promise<void>;
  setAgyUsage: (u: AgyUsage) => void;
  refreshAgyUsage: () => Promise<void>;
  refreshAgyUsageTracking: () => Promise<void>;
  setAgyUsageTracking: (enabled: boolean) => Promise<boolean>;

  // ---- Task board (Conductor board) ----
  /** Center pane mode per project ("terminals" | "board" | "continuity"); default (unset)
   *  is "terminals". Each entry mirrors the mode of the last `/project/:pid…` route for that
   *  project (so a project comes back in the mode it was left in); written only by the
   *  route mirror. Change it with `setCenterMode`, which navigates. */
  centerMode: Record<string, CenterMode>;
  /** Latest board snapshot per project, refreshed by useBoard. */
  boards: Record<string, BoardSnapshot>;
  /** Latest continuity view (presence + handoffs) per project, refreshed by useBoard. */
  continuity: Record<string, ContinuityView>;
  /** Latest continuity feed (decisions + messages) per project, refreshed by
   *  useContinuityFeed. Separate from `continuity` above: that one rides the board's
   *  1.5 s poll and its board_enabled gate; this one is gated only on continuity's
   *  database being reachable. */
  continuityFeed: Record<string, ContinuityFeed>;
  setCenterMode: (projectId: string, mode: CenterMode) => void;
  toggleCenterMode: (projectId: string, target?: "board" | "continuity") => void;
  /** View prefs (localStorage, per machine): Canvas and Task board default off, the
   *  Continuity view defaults on. A stored mode whose pref is off renders as terminals. */
  canvasEnabled: boolean;
  boardEnabled: boolean;
  continuityViewEnabled: boolean;
  /** Pending AskUserQuestion prompts held open by Rust (asks.rs), keyed by ask id. */
  asks: Record<string, PendingAsk>;
  /** Whether this window has focus; feeds the ask capture gate. */
  windowFocused: boolean;
  /** Ask ids already answered (by this window's card, or reported `answered` by Rust) whose
   *  card is still up for its short done hold. They no longer make an avatar "need" you. */
  answeredAsks: Record<string, true>;
  addAsk: (a: PendingAsk) => void;
  removeAsk: (id: string) => void;
  /** Pending phone-pairing prompts held by Rust (pairing.rs), keyed by request id. */
  pairRequests: Record<string, PairRequest>;
  addPairRequest: (r: PairRequest) => void;
  removePairRequest: (id: string) => void;
  markAskAnswered: (id: string) => void;
  /** Who resolved an ask whose card is still up for its short hold (`ask-resolved.by`), so
   *  the card can say "Answered on your phone" rather than its own "Sent to …". */
  askResolvedBy: Record<string, ResolvedBy>;
  noteAskResolved: (id: string, by: ResolvedBy) => void;
  /** Tool permissions held open by Rust (broker.rs), keyed by id. */
  permissions: Record<string, PendingPermission>;
  /** Who resolved a permission whose card is still up for its short hold. */
  permissionResolvedBy: Record<string, ResolvedBy>;
  addPermission: (p: PendingPermission) => void;
  /** Idempotent: `permission-resolved` and the card's own fallback both remove. */
  removePermission: (id: string) => void;
  notePermissionResolved: (id: string, by: ResolvedBy) => void;
  /** Conduit session ids the open Continuity view draws as nodes (a raw map, replaced
   *  only when the set changes). An ask whose session is NOT in here has no card in the
   *  graph, so the dock must show it even while the view is visible. */
  continuityRendered: Record<string, true>;
  setContinuityRendered: (ids: string[]) => void;
  setWindowFocused: (v: boolean) => void;
  setCanvasEnabled: (v: boolean) => void;
  setBoardEnabled: (v: boolean) => void;
  setContinuityViewEnabled: (v: boolean) => void;

  // ---- Canvas view (global board) ----
  /** The one global board. Cross-project, curated, per-machine. Persisted to localStorage
   *  rather than to the Rust-side ProjectLayout: this is a per-machine view preference
   *  (like sidebar collapse), and keeping it out of persisted project state means a canvas
   *  layout cannot corrupt a project. Migrating into ProjectLayout stays open — see the
   *  spec. */
  canvas: CanvasState;
  setGlobalCanvas: (next: CanvasState) => void;
  /** Whether the board is showing. Workspace-level, deliberately NOT per project — the
   *  board holds sessions from every project, so there is no project for it to belong to.
   *  Mirror of the `/canvas` route; written only by the route mirror. */
  canvasOpen: boolean;
  setCanvasOpen: (open: boolean) => void;
  setBoard: (projectId: string, snapshot: BoardSnapshot) => void;
  setContinuity: (projectId: string, view: ContinuityView) => void;
  setContinuityFeed: (projectId: string, feed: ContinuityFeed) => void;
}

/** Newest `list_plugins` read wins; every refresh resolves with it once it has landed. */
const refreshLatest = latestWins<PluginDescriptor[]>();

/** Stop a plugin through the host its runtime names. An id with no descriptor is stopped
 *  in both: each host treats an id it is not running as a no-op. */
async function stopPluginById(plugins: PluginDescriptor[], id: string): Promise<void> {
  const desc = plugins.find((p) => p.id === id);
  if (!desc || runtimeOf(desc) === "worker") pluginHost.stop(id);
  if (!desc || runtimeOf(desc) === "app") {
    await appPluginHost.stop(id);
    await killPluginProcesses(id);
  }
}

/** Disabling or removing a plugin ends its programs in EVERY window (a window's own stop
 *  kills only the processes that window started). Never throws. */
async function killPluginProcesses(id: string): Promise<void> {
  try {
    await invoke("plugin_kill_all", { id });
  } catch (e) {
    reportError("error", e, `plugin-kill-all:${id}`);
  }
}

/** Tell the other windows a plugin was turned on, off, approved or changed, so each one
 *  brings its own app plugins in step (`plugins-changed`, handled in plugins/index.ts).
 *  Sent after the change and this window's own start/stop. */
export const PLUGINS_CHANGED = "plugins-changed";
export function announcePluginsChanged(from: string): void {
  void emitTauriEvent(PLUGINS_CHANGED, { from }).catch(() => {});
}

export const useStore = create<AppState>((set, get) => {
  const _initMcp = readMcpState();

  // Apply a reducer to a project's layout, validate, persist (debounced), commit.
  const applyLayout = (projectId: string, fn: (l: ProjectLayout) => ProjectLayout) => {
    set((s) => {
      const cur = s.layouts[projectId];
      if (!cur) return {};
      const project = s.projects.find((p) => p.id === projectId);
      const next = validateLayout(fn(clone(cur)), project, s.projects);
      persistLayout(projectId, next);
      const patch: Partial<AppState> = { layouts: { ...s.layouts, [projectId]: next } };
      // Maximize follows the active group: any layout action that activates a
      // DIFFERENT group (open/select/split/reopen/…) — or prunes the maximized one —
      // restores the split view. Without this, the newly active pane would stay
      // hidden behind the `gi === maxIdx` visibility gate: an invisible active group.
      const maxId = s.maximized[projectId];
      if (maxId && (next.activeGroupId !== maxId || !next.groups.some((g) => g.id === maxId))) {
        const m = { ...s.maximized };
        delete m[projectId];
        patch.maximized = m;
      }
      return patch;
    });
    // The URL's session id follows the active tab of the project on screen, by REPLACE.
    // Safe because every action that navigates pushes BEFORE it calls this, and this runs
    // only after the layout is committed (see `followActiveTab`).
    const follow = followActiveTab(
      router.current(),
      projectId,
      activeSessionIdOf(get().layouts[projectId]),
    );
    if (follow) router.navigate(follow, { replace: true });
  };

  // ---- navigation: every change of page is a `router.navigate`; the five selection
  // fields are written only by the route mirror at the bottom of this file ----
  const modePrefs = () => ({
    boardEnabled: get().boardEnabled,
    continuityViewEnabled: get().continuityViewEnabled,
  });
  /** "Go to project P": in the mode P was left in, unless `mode` says otherwise. A panes
   *  route carries the layout's current active session, or `active` when the caller is
   *  about to change the layout: it names the tab that WILL be active (null for a file), so
   *  the push is a distinct history entry and the follow-up replace has nothing to fix.
   *  (Pushing the current session and letting the follower replace it would rewrite the
   *  PREVIOUS entry whenever the push was a no-op.) */
  const routeToProject = (
    projectId: string,
    mode?: ProjectMode,
    active?: string | null,
  ): Route => {
    const s = get();
    return projectRoute(projectId, {
      stored: s.centerMode[projectId],
      prefs: modePrefs(),
      activeSessionId: active !== undefined ? active : activeSessionIdOf(s.layouts[projectId]),
      mode,
    });
  };
  /** Leaving a room or Now/Work/Docs: back to the workspace route under it (the canvas, a
   *  project in its mode, or home), else the last project, else home. */
  const leaveCover = (): Route => {
    const s = get();
    const visible = new Set(visibleProjectIds(s));
    return coverExit(
      lastWorkspace,
      mirrorFieldsOf(s),
      existsIn(s),
      (pid) => activeSessionIdOf(s.layouts[pid]),
      (pid) => visible.has(pid),
    );
  };
  /** Leaving the canvas (closed, or its pref switched off): the last project, else home.
   *  There is no workspace "under" the canvas; it is one. */
  const canvasExit = (): Route => {
    const s = get();
    const pid = s.selectedProjectId;
    const last =
      pid && s.projects.some((p) => p.id === pid)
        ? {
            projectId: pid,
            stored: s.centerMode[pid],
            activeSessionId: activeSessionIdOf(s.layouts[pid]),
          }
        : null;
    return coverExitRoute(last, modePrefs());
  };
  const go = (route: Route, replace = false) => router.navigate(route, { replace });
  /** The panes route that shows `tab` once it is opened: a session tab is in the URL, a
   *  file tab is not. */
  const panesFor = (projectId: string, tab: WsTab): Route =>
    tab.kind === "session"
      ? { name: "project", projectId, mode: "panes", sessionId: tab.ref }
      : { name: "project", projectId, mode: "panes" };

  // Which profile a newly created project/root-chat gets stamped with. In switch mode
  // this is just the active profile; in window mode it MUST be this window's own pinned
  // identity, never `activeProfileId` — that field is global, only "main" may write it
  // (lib.rs), and a secondary window's copy of it is frozen at main's boot-time value.
  // Stamping with it there would silently mis-file a project under main's profile.
  const prefsOf = (): ViewPrefs => {
    const s = get();
    return {
      canvasEnabled: s.canvasEnabled,
      boardEnabled: s.boardEnabled,
      continuityViewEnabled: s.continuityViewEnabled,
    };
  };
  const stampProfileId = (): string | null =>
    WINDOWED ? get().windowProfile.profileId : get().activeProfileId;

  // Clear a session's "needs you" once you attend to it.
  const clearNeeds = (sessionId: string) => {
    set((s) => {
      const cur = s.live[sessionId];
      if (cur?.status === "needsInput") {
        return { live: { ...s.live, [sessionId]: { ...cur, status: "idle" } } };
      }
      return {};
    });
  };

  /** Can `projectId`'s layout show this session: its own, or already borrowed into it. */
  const showableIn = (projectId: string, sessionId: string): boolean => {
    const s = get();
    const project = s.projects.find((p) => p.id === projectId);
    if (!project) return false;
    if (project.sessions.some((x) => x.id === sessionId)) return true;
    return !!s.layouts[projectId]?.groups.some((g) =>
      g.tabs.some((t) => t.kind === "session" && t.ref === sessionId),
    );
  };
  /** A session that was just turned off gives up its group's focus to the nearest tab that
   *  is still on (`nearestOnRef`), in EVERY layout: a borrowed tab sits in another project's
   *  panes. The tab row leaves a stopped session out unless it is the active tab, so this is
   *  what makes the tab go. Layout only: it must not unpark or start what it lands on. */
  const refocusAwayFromStopped = () => {
    const { projects, layouts } = get();
    const isOff = stoppedTabs(projects);
    for (const [pid, l] of Object.entries(layouts)) {
      const moves = l.groups
        .map((g) => [g.id, nearestOnRef(g.tabs, g.activeRef, isOff)] as const)
        .filter((m): m is readonly [string, string] => m[1] !== null);
      if (!moves.length) continue;
      applyLayout(pid, (d) => {
        for (const [gid, ref] of moves) {
          const g = d.groups.find((x) => x.id === gid);
          if (g) g.activeRef = ref;
        }
        return d;
      });
    }
  };
  /** The file tabs of a project's layout that are on `path` or on a file under it. */
  const openFileTabsUnder = (projectId: string, path: string): string[] => {
    const refs = new Set<string>();
    for (const g of get().layouts[projectId]?.groups ?? []) {
      for (const t of g.tabs) if (t.kind === "file" && atOrUnder(path, t.ref)) refs.add(t.ref);
    }
    return [...refs];
  };
  /** Close one file's tab (in the first pane holding it) and let go of its buffer. */
  const closeFileTab = (projectId: string, ref: string) => {
    const g = get().layouts[projectId]?.groups.find((gr) =>
      gr.tabs.some((t) => t.kind === "file" && t.ref === ref),
    );
    if (!g) return;
    get().closeTab(projectId, g.id, ref);
    registry.release(ref);
    registry.disposeIfUnreferenced(ref);
  };
  /** Stop a session's processes and mark it stopped, leaving every pane's focus where it
   *  is. `stopSession` adds the refocus; `restartSession` must not. */
  const stopInPlace = async (projectId: string, sessionId: string, { keepShells = false } = {}) => {
    await invoke("stop_session", { sessionId, keepShells }).catch(() => {});
    feedSession("session.stop", { id: sessionId });
    set((s) => ({
      projects: s.projects.map((p) =>
        p.id === projectId
          ? {
              ...p,
              sessions: p.sessions.map((x) => (x.id === sessionId ? { ...x, stopped: true } : x)),
            }
          : p,
      ),
      // A stopped session has no agent, so no hook will ever clear a stale "running" —
      // the sidebar would keep showing a working spinner for a process that's gone.
      live: { ...s.live, [sessionId]: { ...EMPTY_LIVE } },
    }));
  };
  /** Open (or re-activate, in the first group holding it) a session's tab in `projectId`'s
   *  layout and clear its "needs you". Shared by `selectSession`, which adds start and
   *  unpark on top, and `focusSessionTab`, which must not. */
  const focusTabHere = (projectId: string, sessionId: string) => {
    applyLayout(projectId, (l) => rOpenTab(l, { kind: "session", ref: sessionId }));
    clearNeeds(sessionId);
  };
  /** `selectSession`'s explicit-act half: an opened session runs. Opening a hibernated
   *  session is what un-hibernates it — that's the promise the stop toast and the dimmed
   *  sidebar row both make ("reopen it to resume"). Without this, the tab would reopen
   *  onto a terminal whose PTY was killed and never respawn. */
  const startAndUnpark = (projectId: string, sessionId: string) => {
    const session = findSession(get().projects, sessionId)?.session;
    if (session?.stopped) void get().startSession(projectId, sessionId);
    get().unparkSession(sessionId);
  };

  return {
    projects: [],
    // route-mirror:begin  (initial value; afterwards only the route mirror writes it)
    selectedProjectId: null,
    // route-mirror:end
    layouts: {},
    live: {},
    dirVersion: {},
    pendingPrompts: {},
    dirty: {},
    conflict: {},
    pendingReveal: null,
    claudeStatus: null,
    claudeUsage: [],
    richSessionView: readRichView(),
    mdPreviewDefault: readMdPreviewDefault(),
    richViewOpen: {},
    transcripts: {},
    routes: null,
    taskKinds: [],
    commandCodeUsage: [],
    codexUsage: null,
    planConnected: readPlanConnected(),
    updateInfo: null,
    updatePhase: "idle",
    updateProgress: 0,
    updateError: null,
    lastUpdateCheck: { kind: "never" },
    agyUsageByAccount: {},
    agyUsageTracking: false,
    usagePrefs: readUsagePrefs(),
    sessionDirs: {},
    observedCwd: {},
    shellBaseDirs: {},
    profiles: [],
    activeProfileId: null,
    windowProfile: { label: "main", profileId: null, isMain: true },
    profileWindowMode: readProfileWindowMode(),
    rootChats: [],
    // route-mirror:begin  (initial values; afterwards only the route mirror writes them)
    selectedRootChatId: null,
    globalView: null,
    // route-mirror:end
    openGlobalView: (view) => go(routeOfGlobalView(view)),
    openLead: (projectId) => go({ name: "lead", projectId }),
    palette: null,
    setPalette: (palette) => set({ palette }),
    rootChatItems: {},
    rootChatRunning: {},
    rootChatUnread: {},
    workspaceRoot: readWorkspaceRoot(),
    editingRootChatId: null,
    pendingDecisions: [],
    decisionRoutes: {},
    restoreSessionsOnOpen: readRestoreSessionsOnOpen(),
    sessionLifecycle: readSessionLifecycle(),
    parkedSessions: {},
    launchResume: {},
    cloudConsentAsks: [],
    launchSessionIds: {},
    announceAsIde: readAnnounceAsIde(),
    hiddenDiffs: {},
    ideDiagnostics: readIdeDiagnostics(),
    turnReviewSessionId: null,
    pendingDiffs: [],
    openBehavior: readOpenBehavior(),
    terminalRenderer: readTerminalRenderer(),
    shellShortPrompt: readShellShortPrompt(),
    persistSessions: readPersistSessions(),
    tmuxAvailable: null,
    tmuxSupported: null,
    tmuxInstall: null,
    tmuxNoticeDismissed: readTmuxNoticeDismissed(),
    sessionContext: {},
    sidebarCollapsed: readSidebarCollapsed(),
    rightCollapsed: readRightCollapsed(),
    showSettings: false,
    settingsTab: FIRST_SETTINGS_TAB,
    newProjectDialog: null,
    menu: null,
    editingSessionId: null,
    editingProjectId: null,
    homeDir: null,
    agents: null,
    defaultAgent: readDefaultAgent(),
    accounts: [],
    missingAccounts: [],
    defaultAccounts: {},
    privateMode: false,
    opencode: {
      enabled: false,
      preset: "",
      baseUrl: "",
      model: "",
      contextLimit: null,
      outputLimit: null,
      pinLocal: false,
    },
    opencodeKeySet: false,
    agentProviders: {},
    providerKeys: [],
    endpointPools: {},
    openrouterUsage: [],
    endpointModels: {},
    agentProfiles: {},
    welcomedAt: _initWelcome.welcomedAt,
    firstStepsHidden: _initWelcome.firstStepsHidden,
    stateLoaded: false,
    lastProjectId: null,
    pendingCommand: null,
    sendCommand: (command) => set({ pendingCommand: command }),
    clearCommand: () => set({ pendingCommand: null }),
    telemetryOptOut: readTelemetryOptOut(),

    mcpServers: _initMcp.servers,
    mcpEnabled: _initMcp.enabled,
    mcpBusy: {},

    plugins: [],
    pluginBoot: null,

    topTab: "files",
    bottomTab: "terminals",
    themePref: readStoredPref(),
    activeThemeId: resolveActiveTheme(readStoredPref(), systemPrefersDark(), listExtensions("themes")).id,
    closedTabs: [],
    maximized: {},
    wordWrap: readWordWrap(),
    trimOnSave: readTrimOnSave(),
    autoSave: readAutoSave(),
    formatConfig: readFormatConfig(),
    formatOnSave: readFormatOnSave(),
    fontZoom: readFontZoom(),
    reveal: null,
    recentFiles: {},
    pendingDiff: null,
    hotExit: {},
    toasts: [],

    load: async () => {
      void get().loadProducts();
      const [
        projects,
        home,
        accounts,
        defaultAccounts,
        trust,
        opencode,
        hotExitEntries,
        profiles,
        activeProfileId,
        wp,
        rootChats,
      ] = await Promise.all([
        invoke<Project[]>("load_projects"),
        getHomeDir().catch(() => null),
        invoke<Account[]>("list_accounts").catch(() => [] as Account[]),
        invoke<DefaultAccounts>("get_default_accounts").catch(() => ({}) as DefaultAccounts),
        invoke<TrustSettings>("get_trust_settings").catch(
          () => ({ privateMode: false }) as TrustSettings,
        ),
        invoke<OpenCodeSettings>("get_opencode_settings").catch(() => get().opencode),
        invoke<HotExitEntry[]>("hotexit_load").catch(() => [] as HotExitEntry[]),
        invoke<Profile[]>("list_profiles").catch(() => [] as Profile[]),
        invoke<string | null>("get_active_profile").catch(() => null),
        invoke<WindowProfile>("window_profile").catch(
          (): WindowProfile => ({ label: "main", profileId: null, isMain: true }),
        ),
        // With the projects, not after them: a remembered room is a launch route too, and
        // it can only be resolved against the list of rooms.
        invoke<RootChat[]>("list_root_chats").catch(() => [] as RootChat[]),
      ]);
      const layouts: Record<string, ProjectLayout> = {};
      for (const p of projects) {
        layouts[p.id] = validateLayout(p.layout ?? defaultLayout(p), p, projects);
      }
      // Balance close/removeProject release: acquire a model ref for every restored file tab.
      for (const p of projects) {
        for (const g of layouts[p.id].groups) {
          for (const t of g.tabs) {
            if (t.kind === "file") registry.acquire(t.ref);
          }
        }
      }
      // Hot-exit backups from the previous run: stashed keyed by path, consumed
      // one-shot as panes create models. Never blocks load.
      const hotExit: Record<string, string> = {};
      for (const e of hotExitEntries) hotExit[e.path] = e.content;
      // Reopen in the profile you left: the launch route is resolved against the projects
      // (and rooms) the sidebar will actually show under the persisted active profile. A
      // remembered project the profile hides resolves to home (open nothing) — it must not
      // leak on screen.
      const knownProfiles = new Set(profiles.map((p) => p.id));
      const visibleIds = new Set(visibleIdsIn(projects, profiles, activeProfileId));
      const launchExists: Exists = {
        ...existsIn({
          projects,
          layouts,
          rootChats: rootChats.filter((c) => inProfile(c.profileId, activeProfileId, knownProfiles)),
          boardEnabled: get().boardEnabled,
          continuityViewEnabled: get().continuityViewEnabled,
          canvasEnabled: get().canvasEnabled,
          windowProfile: wp,
          agentsEnabled: get().agentsEnabled,
        }),
        project: (id) => visibleIds.has(id),
        // No plugin is loaded yet at launch, and only project routes are remembered.
        pluginPage: () => false,
      };
      // The launch rule, decided ONCE per app run (a later load must not re-park a session
      // the user has since opened). `working`: only agents that were mid-task when Conduit
      // closed come back by themselves; every other session is parked until you ask for it.
      const launchPatch: Partial<AppState> = {};
      if (!launchDecided) {
        launchDecided = true;
        const all = projects.flatMap((p) => p.sessions);
        const prefs = get().sessionLifecycle;
        const resume = launchResumeTargets(all, prefs);
        const launchResume: Record<string, true> = {};
        const parkedSessions: Record<string, true> = {};
        const launchSessionIds: Record<string, true> = {};
        for (const s of all) {
          launchSessionIds[s.id] = true;
          if (resume.has(s.id)) launchResume[s.id] = true;
          else if (prefs.launchRestore !== "project") parkedSessions[s.id] = true;
        }
        Object.assign(launchPatch, { launchResume, parkedSessions, launchSessionIds });
        void invoke("set_keep_agents_in_project", { enabled: prefs.keepAgentsInProject }).catch(
          () => {},
        );
        void invoke("set_shell_short_prompt", { enabled: readShellShortPrompt() }).catch(
          () => {},
        );
      }
      // The launch maps land in the same `set` as the projects, and the selection follows
      // in the same tick through the route mirror (synchronous). So no subscriber can see
      // a project selected while the launch maps are missing; the only in-between state
      // it can see is "projects and launch maps loaded, nothing selected yet".
      set({
        ...launchPatch,
        projects,
        stateLoaded: true,
        homeDir: home,
        layouts,
        accounts,
        defaultAccounts,
        privateMode: trust.privateMode,
        opencode,
        hotExit,
        profiles,
        activeProfileId,
        windowProfile: wp,
        rootChats,
      });
      if (!routeReady) {
        // A secondary window is permanently pinned to its own profile, not the global
        // active one (that field is main's boot-time value here — see `stampProfileId`) —
        // so it lands on the first project IN ITS OWN profile and ignores the last-route
        // memory and openBehavior entirely, both of which are main's concept of "where I
        // left off".
        let launch: Route;
        if (wp.isMain) {
          // Read before the launch route is applied: landing on home forgets the memory,
          // and Home is exactly where "open the project you were in" is offered.
          set({
            lastProjectId: projectOfSavedPath(
              savedRoutePath(readLastRoute(), readLastProject()),
              parseRoute,
            ),
          });
          launch = initialRoute(
            savedRoutePath(readLastRoute(), readLastProject()),
            get().openBehavior,
            launchExists,
            router.current(),
          );
        } else {
          const first = projects.find((p) => inProfile(p.profileId, wp.profileId, knownProfiles));
          launch = first ? routeToProject(first.id) : { name: "home" };
        }
        routeReady = true;
        go(launch, true);
      }
      // Navigating to the route already in the address bar is a no-op, so mirror it
      // explicitly; a later `load` (e.g. after removing an account) only re-resolves, so it
      // is a re-apply (the launch route itself is never a plugin page: see `launchExists`).
      applyRoute(true);
      // One-time move of this machine's legacy "keep running" pins into the store. Main
      // window only (one writer). The localStorage key is removed once every copy landed;
      // a failure keeps it, and the next launch tries again.
      if (wp.isMain) {
        const legacy = readKeepRunning();
        if (Object.keys(legacy).length) {
          const ids = legacyPinsToMigrate(legacy, projects.flatMap((p) => p.sessions));
          void Promise.all(
            ids.map((sessionId) => invoke("set_session_keep_running", { sessionId, keep: true })),
          )
            .then(() => {
              const moved = new Set(ids);
              set((s) => ({
                projects: s.projects.map((p) => ({
                  ...p,
                  sessions: p.sessions.map((x) =>
                    moved.has(x.id) ? { ...x, keepRunning: true } : x,
                  ),
                })),
              }));
              clearLegacyKeepRunning();
            })
            .catch(() => {});
        }
      }
    },

    mergeSyncedSlices: async () => {
      void get().loadProducts();
      const [projects, profiles, accounts, defaultAccounts] = await Promise.all([
        invoke<Project[]>("load_projects").catch(() => null),
        invoke<Profile[]>("list_profiles").catch(() => null),
        invoke<Account[]>("list_accounts").catch(() => null),
        invoke<DefaultAccounts>("get_default_accounts").catch(() => null),
      ]);
      const cur = get();
      const patch: Partial<AppState> = {};
      if (projects) {
        // Identity preservation (case b) only matters for a layout this window actually
        // renders. In switch mode every project is mounted everywhere, so this is every
        // fetched id — a no-op narrowing.
        const knownProfileIds = new Set((profiles ?? cur.profiles).map((p) => p.id));
        const mountedIds = new Set(
          projects
            .filter((p) => mountedInWindow(p, WINDOWED, cur.windowProfile.profileId, knownProfileIds))
            .map((p) => p.id),
        );
        const merged = mergeSlices(
          { projects: cur.projects, layouts: cur.layouts },
          projects,
          (p) => validateLayout(p.layout ?? defaultLayout(p), p, projects),
          mountedIds,
        );
        // A project removed in another window is dropped by mergeSlices (case c) without
        // ever going through removeProject's own cleanup — replay that cleanup here, against
        // the LOCAL layout (mergeSlices only returns survivors, so cur.layouts still holds
        // it): clear dirty (same "last reference" guard removeProject uses — leaving it true
        // with no tab left to clear it keeps pushing a stale set_dirty_count to Rust's
        // per-window DirtyGuard, so quit gets a phantom confirm forever), release the model
        // ref, and drop the project's maximized entry.
        for (const id of merged.removedProjectIds) {
          for (const g of cur.layouts[id]?.groups ?? []) {
            for (const t of g.tabs) {
              if (t.kind !== "file") continue;
              // Clear dirty only when this was the model's last reference — the same
              // absolute path can be open under another project, whose buffer (and its
              // unsaved edits) survives this release.
              if ((registry.model(t.ref)?.refCount ?? 1) <= 1) cur.setDirty(t.ref, false);
              registry.release(t.ref);
              registry.disposeIfUnreferenced(t.ref);
            }
          }
        }
        if (merged.removedProjectIds.length) {
          const maxima = { ...cur.maximized };
          for (const id of merged.removedProjectIds) delete maxima[id];
          patch.maximized = maxima;
        }
        // Balance close/removeProject release: acquire a model ref for every file tab a
        // NEWLY added project's layout carries. An existing MOUNTED project keeps its
        // local layout (mergeSlices never touches it for those), so its refs were
        // already acquired.
        for (const id of merged.addedProjectIds) {
          for (const g of merged.layouts[id]?.groups ?? []) {
            for (const t of g.tabs) {
              if (t.kind === "file") registry.acquire(t.ref);
            }
          }
        }
        // Same balance for an existing NON-MOUNTED project whose layout mergeSlices
        // swapped wholesale (case b' — this window doesn't render it, so it always
        // adopts the freshly fetched layout on every sync, not just when added/removed).
        // Without this, every such swap would leak the OLD layout's file-tab refs
        // (never released) while never acquiring the NEW layout's — this project isn't
        // mounted here, so nothing else in this window would ever balance them either.
        // A ref shared with a MOUNTED tab elsewhere in this window is untouched net: the
        // release only drops it to 0 (and disposes) when NOTHING else references it, and
        // the immediate re-acquire below only matters for a ref that genuinely still
        // appears in the new layout.
        const addedOrRemoved = new Set([...merged.addedProjectIds, ...merged.removedProjectIds]);
        for (const [id, next] of Object.entries(merged.layouts)) {
          if (addedOrRemoved.has(id)) continue;
          const prev = cur.layouts[id];
          if (!prev || prev === next) continue;
          for (const g of prev.groups) {
            for (const t of g.tabs) {
              if (t.kind !== "file") continue;
              // Guarded (unlike the removedProjectIds block above, which fires only on
              // an actual removal): this loop reruns on every debounced sync tick for
              // every non-mounted project whose layout changed, and `setDirty` has no
              // short-circuit of its own — an unconditional call here would `set()` the
              // store for a ref that is, overwhelmingly, already NOT dirty.
              if ((registry.model(t.ref)?.refCount ?? 1) <= 1 && cur.dirty[t.ref]) {
                cur.setDirty(t.ref, false);
              }
              registry.release(t.ref);
              registry.disposeIfUnreferenced(t.ref);
            }
          }
          for (const g of next.groups) {
            for (const t of g.tabs) {
              if (t.kind === "file") registry.acquire(t.ref);
            }
          }
        }
        patch.projects = merged.projects;
        patch.layouts = merged.layouts;
      }
      if (profiles) patch.profiles = profiles;
      if (accounts) patch.accounts = accounts;
      if (defaultAccounts) patch.defaultAccounts = defaultAccounts;
      set(patch);
      void get().loadRootChats();
    },

    // ---- project colours ----

    agentsEnabled: readAgentsEnabled(),
    setAgentsEnabled: (v) => {
      writeAgentsEnabled(v);
      // Leaving an agent's chat on screen with nothing behind it would be a dead view. A
      // project's Lead runs on the same engine, so its view goes too: back to the workspace
      // under it, as closing any cover does. Before the flag flips, so the route mirror
      // never resolves the dead page to home first. Replace: that page is gone.
      const here = router.current();
      if (!v && (here.name === "agent" || here.name === "lead")) go(leaveCover(), true);
      set({ agentsEnabled: v });
      // Off means off now: the engine is stopped, and with it every schedule.
      if (!v) void invoke("agents_stop").catch(() => {});
    },
    lspPref: parseLspPref(readLocal(LSP_PREF_KEY)),
    setLspPref: (v) => {
      writeLocal(LSP_PREF_KEY, v);
      set({ lspPref: v });
    },
    lspChoices: parseLspChoices(readLocal(LSP_CHOICES_KEY)),
    setLspChoice: (projectId, choice) =>
      set((s) => {
        // Read-modify-write: another window may have answered for another project.
        const next = { ...parseLspChoices(readLocal(LSP_CHOICES_KEY)), [projectId]: choice };
        writeLocal(LSP_CHOICES_KEY, JSON.stringify(next));
        return { lspChoices: { ...s.lspChoices, ...next } };
      }),
    autoProjectColors: readAutoProjectColors(),
    setAutoProjectColors: (v) => {
      writeAutoProjectColors(v);
      set({ autoProjectColors: v });
    },
    setProjectColor: async (projectId, color) => {
      await invoke("set_project_color", { id: projectId, color }).catch(() => {});
      set((s) => ({
        projects: s.projects.map((p) => (p.id === projectId ? { ...p, color } : p)),
      }));
    },

    // ---- profiles ----

    addProfile: async (name) => {
      const clean = name.trim();
      if (!clean) return;
      const profile = await invoke<Profile>("add_profile", { name: clean }).catch(() => null);
      if (!profile) return;
      set((s) => ({ profiles: [...s.profiles, profile] }));
      // In window mode, switching the global active profile would silently repoint
      // main's boot profile out from under it — a secondary window's identity is fixed
      // to the profile it was opened for, not to this. Just append; the new profile is
      // picked up the next time a window is opened for it.
      if (!WINDOWED) await get().setActiveProfile(profile.id);
    },

    moveSessionToProject: async (sessionId, toProjectId) => {
      try {
        await invoke("move_session_to_project", { sessionId, projectId: toProjectId });
      } catch (e) {
        return String(e);
      }
      // Rust also emits `session-moved`, which the main window answers the same way; this
      // call is what makes the move show at once in the window it was asked from.
      await get().sessionMoved(sessionId, toProjectId);
      return null;
    },

    renameProfile: async (id, name) => {
      const problem = profileNameProblem(name, get().profiles, id);
      if (problem) return problem;
      const clean = name.trim();
      const ok = await invoke<boolean>("rename_profile", { id, name: clean }).catch(() => false);
      if (!ok) return "The profile could not be renamed.";
      set((s) => ({ profiles: s.profiles.map((p) => (p.id === id ? { ...p, name: clean } : p)) }));
      return null;
    },

    removeProfile: async (id) => {
      const ok = await invoke<boolean>("remove_profile", { id }).catch(() => false);
      if (!ok) return false;
      // Rust has moved its projects and rooms to Default and cleared the active profile
      // if it was this one. Take all of that back rather than guessing it here. (A window
      // that was opened FOR this profile is destroyed by Rust before this line matters.)
      const wasActive = get().activeProfileId === id;
      set((s) => ({ profiles: s.profiles.filter((p) => p.id !== id) }));
      await Promise.all([get().mergeSyncedSlices(), get().loadRootChats()]);
      // Switch mode: this window was filtering by it. Default, with the usual selection
      // repair, so the page never stays on a project the sidebar no longer lists.
      if (wasActive) await get().setActiveProfile(null);
      return true;
    },

    setActiveProfile: async (id) => {
      const ok = await invoke<boolean>("set_active_profile", { id }).catch(() => false);
      if (!ok) return;
      // Selection repair: never leave the workspace on a project (or the chat layer on
      // a chat) the sidebar just hid. Terminals stay mounted either way — this only
      // moves focus. Under a cover (canvas, room, Now/Work/Docs) the "last project"
      // underneath is repaired by the route mirror itself, which re-runs on this change
      // and moves a kept project the profile hides to the first one it shows.
      set({ activeProfileId: id });
      const s = get();
      const known = new Set(s.profiles.map((p) => p.id));
      const visible = (pid: string | null) => {
        const p = pid ? s.projects.find((x) => x.id === pid) : undefined;
        return !!p && inProfile(p.profileId, id, known);
      };
      const firstVisible = s.projects.find((p) => inProfile(p.profileId, id, known))?.id ?? null;
      const here = router.current();
      if ((here.name === "project" && !visible(here.projectId)) || here.name === "home") {
        // Home included: a profile switch with nothing open lands on that profile's first
        // project, as it always has.
        go(firstVisible ? routeToProject(firstVisible) : { name: "home" }, true);
      } else if (here.name === "room") {
        const chat = s.rootChats.find((c) => c.id === here.chatId);
        if (chat && !inProfile(chat.profileId, id, known)) go(leaveCover(), true);
      } else if (here.name === "lead" && !visible(here.projectId)) {
        // A Lead is about one project: the profile now hides it.
        go(leaveCover(), true);
      }
    },

    setProfileWindowMode: (v) => {
      writeProfileWindowMode(v);
      set({ profileWindowMode: v });
    },

    setDefaultAgent: (id) => {
      localStorage.setItem(DEFAULT_AGENT_KEY, id);
      set({ defaultAgent: id });
    },

    installAgent: async (id) => {
      try {
        await invoke<string>("install_agent", { agent: id });
      } catch (e) {
        return String(e);
      }
      // Re-detect so a freshly-installed agent flips to "ready".
      await get().loadAgents();
      return null;
    },

    loadAccounts: async () => {
      const [accounts, defaultAccounts] = await Promise.all([
        invoke<Account[]>("list_accounts").catch(() => [] as Account[]),
        invoke<DefaultAccounts>("get_default_accounts").catch(() => ({}) as DefaultAccounts),
      ]);
      set({ accounts, defaultAccounts });
      void get().checkAccountFolders();
    },
    checkAccountFolders: async () => {
      const missing = await invoke<string[]>("accounts_missing").catch(() => null);
      // No answer is not "none missing": keep what was known.
      if (!missing) return;
      const st = get();
      const fresh = newlyMissing(
        missingInUse(st.missingAccounts, st.projects, st.defaultAccounts),
        missingInUse(missing, st.projects, st.defaultAccounts),
      );
      const same =
        missing.length === st.missingAccounts.length &&
        missing.every((id) => st.missingAccounts.includes(id));
      if (!same) set({ missingAccounts: missing });
      if (fresh.length > 0) {
        const labels = fresh.map((id) => st.accounts.find((a) => a.id === id)?.label ?? id);
        st.pushToast(missingNotice(labels), "error");
      }
    },
    discoverAccounts: async () => {
      try {
        return await invoke<Account[]>("discover_accounts");
      } catch {
        return [];
      }
    },
    addAccount: async (label, configDir) => {
      try {
        await invoke<Account>("add_account", { label, configDir });
      } catch (e) {
        return String(e);
      }
      await get().loadAccounts();
      return null;
    },
    // Removing an account, or choosing another default, moves every session that used it
    // to another account. Rust copies each Claude conversation to where its session now
    // runs and answers how many it copied; a failure is said, not swallowed.
    removeAccount: async (id) => {
      const carried = await invoke<number>("remove_account", { accountId: id }).catch(() => null);
      const note = carriedNotice(carried);
      if (note) get().pushToast(note.body, note.kind);
      await get().loadAccounts();
      // A removed account also detaches from any project defaults; refresh the tree.
      await get().load();
    },
    setDefaultAccount: async (agent, id) => {
      const carried = await invoke<number>("set_default_account", { agent, accountId: id }).catch(
        () => null,
      );
      const note = carriedNotice(carried);
      if (note) get().pushToast(note.body, note.kind);
      if (carried === null) return;
      set((s) => {
        const next = { ...s.defaultAccounts };
        if (id) next[agent] = id;
        else delete next[agent];
        return { defaultAccounts: next };
      });
    },
    setProjectDefaultAccount: async (projectId, agent, id) => {
      const carried = await invoke<number>("set_project_default_account", {
        projectId,
        agent,
        accountId: id,
      }).catch(() => null);
      const note = carriedNotice(carried);
      if (note) get().pushToast(note.body, note.kind);
      if (carried === null) return;
      set((s) => ({
        projects: s.projects.map((p) => {
          if (p.id !== projectId) return p;
          const next: DefaultAccounts = { ...(p.defaultAccounts ?? {}) };
          if (id) next[agent] = id;
          else delete next[agent];
          return { ...p, defaultAccounts: next };
        }),
      }));
    },
    setAccountAgents: async (accountId, agents) => {
      await invoke("set_account_agents", { accountId, agents }).catch(() => {});
      await get().loadAccounts();
    },
    setSessionAccount: async (sessionId, id) => {
      await invoke("set_session_account", { sessionId, accountId: id }).catch(() => {});
      set((s) => ({
        projects: s.projects.map((p) => ({
          ...p,
          sessions: p.sessions.map((sess) =>
            sess.id === sessionId ? { ...sess, accountId: id } : sess,
          ),
        })),
      }));
    },
    setSessionModel: async (sessionId, model) => {
      await invoke("set_session_model", { sessionId, model }).catch(() => {});
      set((s) => ({
        projects: s.projects.map((p) => ({
          ...p,
          sessions: p.sessions.map((sess) =>
            sess.id === sessionId ? { ...sess, model } : sess,
          ),
        })),
      }));
    },
    switchSessionModel: async (sessionId, model, provider, effort) => {
      try {
        const res = await invoke<ModelSwitch>("switch_session_model", {
          sessionId,
          model,
          provider: provider ?? null,
          effort: effort ?? null,
        });
        set((s) => ({
          projects: s.projects.map((p) => ({
            ...p,
            sessions: p.sessions.map((sess) =>
              sess.id === sessionId ? { ...sess, model: model || null } : sess,
            ),
          })),
        }));
        return res;
      } catch (e) {
        return { live: false, command: "", reason: String(e) };
      }
    },
    setSessionEffort: async (sessionId, effort) => {
      await invoke("set_session_effort", { sessionId, effort }).catch(() => {});
      set((s) => ({
        projects: s.projects.map((p) => ({
          ...p,
          sessions: p.sessions.map((sess) =>
            sess.id === sessionId ? { ...sess, effort } : sess,
          ),
        })),
      }));
    },

    // ---- Trust boundaries (Feature 4) ----
    loadTrustSettings: async () => {
      try {
        const t = await invoke<TrustSettings>("get_trust_settings");
        set({ privateMode: t.privateMode });
      } catch { /* keep current */ }
    },
    setPrivateMode: async (on) => {
      await invoke("set_trust_settings", { settings: { privateMode: on } }).catch(() => {});
      set({ privateMode: on });
    },
    setSessionTrust: async (sessionId, trust) => {
      // A failed write must not show as applied: "sensitive" that Rust never stored would
      // read as protected here while phones and other agents could still see the session.
      // Rust's refusals are sentences for a person (an isolated Conductor, isolation without
      // a worktree, a Conductor that must stay private): show them as written.
      const err = await invoke("set_session_trust", { sessionId, trust }).then(
        () => null,
        (e: unknown) => e,
      );
      if (err !== null) {
        reportError("error", err, "set_session_trust");
        get().pushToast(
          `${sayFailure("save that", err)} The session's marks are unchanged.`,
          "error",
        );
        return;
      }
      set((s) => ({
        projects: s.projects.map((p) => ({
          ...p,
          sessions: p.sessions.map((x) =>
            x.id === sessionId
              ? {
                  ...x,
                  clearance: trust.clearance,
                  silo: trust.silo,
                  localOnly: trust.localOnly,
                  channels: trust.channels,
                  modelTier: trust.modelTier ?? undefined,
                  isolated: trust.isolated ?? x.isolated,
                }
              : x,
          ),
        })),
      }));
    },
    scanSensitivity: async (text) => {
      try {
        return await invoke<SensitivityHit[]>("scan_sensitivity", { text });
      } catch {
        return [];
      }
    },

    // ---- OpenCode local provider ----
    loadOpenCodeSettings: async () => {
      try {
        const [opencode, opencodeKeySet] = await Promise.all([
          invoke<OpenCodeSettings>("get_opencode_settings"),
          invoke<boolean>("opencode_key_set"),
        ]);
        set({ opencode, opencodeKeySet });
      } catch { /* keep current */ }
    },
    setOpenCodeSettings: async (settings) => {
      await invoke("set_opencode_settings", { settings }).catch(() => {});
      set({ opencode: settings });
    },
    setOpenCodeKey: async (key) => {
      if (key.trim()) {
        await invoke("set_opencode_key", { key }).catch(() => {});
        set({ opencodeKeySet: true });
      } else {
        await invoke("clear_opencode_key").catch(() => {});
        set({ opencodeKeySet: false });
      }
    },

    setEndpointModels: (agent, models) =>
      set((st) => ({ endpointModels: { ...st.endpointModels, [agent]: models } })),
    loadAgentProfile: async (sessionId) => {
      try {
        const profile = await invoke<AgentProfile>("agent_profile", { sessionId });
        set((st) => ({ agentProfiles: { ...st.agentProfiles, [sessionId]: profile } }));
      } catch { /* keep the last good read */ }
    },
    writeAgentMemory: async (sessionId, file, body) => {
      try {
        await invoke("write_agent_memory", { sessionId, file, body });
        await get().loadAgentProfile(sessionId);
        return null;
      } catch (e) {
        return String(e);
      }
    },
    writeAgentSkill: async (sessionId, key, body) => {
      try {
        await invoke("write_agent_skill", { sessionId, key, body });
        await get().loadAgentProfile(sessionId);
        return null;
      } catch (e) {
        return String(e);
      }
    },
    loadOpenRouterUsage: async () => {
      try {
        set({ openrouterUsage: await invoke<OpenRouterUsage[]>("openrouter_usage") });
      } catch { /* keep the last good read rather than blanking the meter */ }
    },

    // ---- Per-agent endpoints ----
    loadProviderSettings: async () => {
      try {
        const [agentProviders, providerKeys] = await Promise.all([
          invoke<Partial<Record<AgentId, ProviderSettings>>>("get_all_provider_settings"),
          invoke<AgentId[]>("provider_keys_set"),
        ]);
        // OpenCode's own slice is the same row; keep the two in step so a panel reading
        // either one never shows a stale endpoint after the other wrote.
        const opencode = agentProviders.opencode;
        set({
          agentProviders,
          providerKeys,
          ...(opencode ? { opencode, opencodeKeySet: providerKeys.includes("opencode") } : {}),
        });
      } catch { /* keep current */ }
    },
    setProviderSettings: async (agent, settings) => {
      await invoke("set_provider_settings", { agent, settings }).catch(() => {});
      set((st) => ({
        agentProviders: { ...st.agentProviders, [agent]: settings },
        ...(agent === "opencode" ? { opencode: settings } : {}),
      }));
    },
    setProviderKey: async (agent, key) => {
      const held = key.trim().length > 0;
      await invoke(held ? "set_provider_key" : "clear_provider_key",
        held ? { agent, key } : { agent }).catch(() => {});
      set((st) => ({
        providerKeys: held
          ? Array.from(new Set([...st.providerKeys, agent]))
          : st.providerKeys.filter((a) => a !== agent),
        ...(agent === "opencode" ? { opencodeKeySet: held } : {}),
      }));
    },
    setEndpointKey: async (agent, baseUrl, key) => {
      const held = key.trim().length > 0;
      await invoke(held ? "set_endpoint_key" : "clear_endpoint_key", {
        agent,
        baseUrl,
        ...(held ? { key } : {}),
      }).catch(() => {});
      // Re-read rather than patching in place: `hasKey` is the server's answer, and the
      // active endpoint's key also feeds the agent-scoped `providerKeys` set.
      await get().loadEndpointPools();
      await get().loadProviderSettings();
    },
    loadEndpointPools: async () => {
      try {
        const pools = await invoke<Partial<Record<AgentId, EndpointView[]>>>("all_endpoint_pools");
        set({ endpointPools: pools ?? {} });
      } catch { /* keep current */ }
    },
    setEndpointPool: async (agent, endpoints) => {
      await invoke("set_endpoint_pool", { agent, endpoints }).catch(() => {});
      await get().loadEndpointPools();
    },
    detectLocalProviders: async () => {
      try {
        return await invoke<LocalProviderStatus[]>("detect_local_providers");
      } catch {
        return [];
      }
    },
    listLocalModels: async (baseUrl, preset, agent) => {
      try {
        return await invoke<LocalModel[]>("list_local_models", { baseUrl, preset, agent: agent ?? null });
      } catch (e) {
        return String(e);
      }
    },
    probeToolCall: async (baseUrl, model, agent) => {
      try {
        return await invoke<ToolProbeResult>("probe_tool_call", { baseUrl, model, agent: agent ?? null });
      } catch (e) {
        return String(e);
      }
    },
    leaveWelcome: () => {
      const at = new Date().toISOString();
      try {
        localStorage.setItem(WELCOMED_KEY, at);
      } catch {
        /* still left for this run */
      }
      // The first-steps choice is left alone. It used to be cleared here, so "Show it
      // again" brought the list back for someone who had put it away. On a first run the
      // flag is already unset, so there was never anything for the clear to do but that.
      set({ welcomedAt: at });
    },
    showWelcomeAgain: () => {
      try {
        localStorage.removeItem(WELCOMED_KEY);
      } catch {
        /* still shown for this run */
      }
      set({ welcomedAt: null });
    },
    setFirstStepsHidden: (hidden) => {
      try {
        if (hidden) localStorage.setItem(FIRST_STEPS_HIDDEN_KEY, "1");
        else localStorage.removeItem(FIRST_STEPS_HIDDEN_KEY);
      } catch {
        /* still applied for this run */
      }
      set({ firstStepsHidden: hidden });
    },
    setTelemetryOptOut: (v) => {
      localStorage.setItem(TELEMETRY_OPTOUT_KEY, v ? "1" : "0");
      set({ telemetryOptOut: v });
      // Off leaves nothing behind: the random id goes too, so a later opt-in is a new
      // stranger rather than the same one resuming.
      if (v) void invoke("telemetry_forget").catch(() => {});
    },

    // Detect installed agent binaries ONCE at startup and cache the result, so the
    // New Session dialog never pays the (slow, login-shell) PATH scan on open.
    loadAgents: async () => {
      try {
        set({ agents: await invoke<AgentInfo[]>("detect_agents") });
      } catch {
        set({ agents: [] });
      }
    },

    addMcpServer: (s) => {
      if (get().mcpServers.some((x) => x.name === s.name)) {
        return `"${s.name}" already exists`;
      }
      const mcpServers = [...get().mcpServers, s];
      persistMcp(mcpServers, get().mcpEnabled);
      set({ mcpServers });
      return null;
    },

    removeMcpServer: async (name) => {
      const enabled = [...(get().mcpEnabled[name] ?? [])];
      // best-effort: remove from every agent it was applied to
      await Promise.allSettled(enabled.map((a) => get().setMcpEnabled(name, a, false)));
      set((s) => {
        const mcpServers = s.mcpServers.filter((x) => x.name !== name);
        const mcpEnabled = { ...s.mcpEnabled };
        delete mcpEnabled[name];
        const mcpBusy = { ...s.mcpBusy };
        for (const k of Object.keys(mcpBusy)) {
          if (k.startsWith(name + ":")) delete mcpBusy[k];
        }
        persistMcp(mcpServers, mcpEnabled);
        return { mcpServers, mcpEnabled, mcpBusy };
      });
    },

    readdressMcpServer: async (name, url) => {
      const enabled = [...(get().mcpEnabled[name] ?? [])];
      // Off with the old address first: `remove` is by name, and `add` of a name an agent
      // already has is refused by some of their CLIs.
      for (const agent of enabled) await get().setMcpEnabled(name, agent, false);
      set((s) => {
        const mcpServers = s.mcpServers.map((x) => (x.name === name ? { ...x, url } : x));
        persistMcp(mcpServers, s.mcpEnabled);
        return { mcpServers };
      });
      for (const agent of enabled) await get().setMcpEnabled(name, agent, true);
    },

    setMcpEnabled: async (name, agent, on) => {
      const server = get().mcpServers.find((s) => s.name === name);
      if (!server) return;
      const key = `${name}:${agent}`;
      set((s) => ({ mcpBusy: { ...s.mcpBusy, [key]: "pending" } }));
      try {
        await invoke("mcp_apply", { agent, action: on ? "add" : "remove", server });
        set((s) => {
          const cur = new Set(s.mcpEnabled[name] ?? []);
          on ? cur.add(agent) : cur.delete(agent);
          const mcpEnabled = { ...s.mcpEnabled, [name]: [...cur] };
          persistMcp(s.mcpServers, mcpEnabled);
          return { mcpEnabled, mcpBusy: { ...s.mcpBusy, [key]: undefined } };
        });
      } catch (e) {
        set((s) => ({ mcpBusy: { ...s.mcpBusy, [key]: { error: String(e) } } }));
      }
    },

    refreshPlugins: () =>
      refreshLatest(() => invoke<PluginDescriptor[]>("list_plugins"), (plugins) => set({ plugins })),
    // Worker plugins only: an app plugin is enabled by `approveAppPlugin`.
    enablePlugin: async (id, grants, version) => {
      await invoke("set_plugin_grants", { id, permissions: grants, consentedVersion: version });
      await invoke("set_plugin_enabled", { id, enabled: true });
      const fresh = await get().refreshPlugins();
      const desc = fresh.find((p) => p.id === id);
      if (desc && runtimeOf(desc) === "worker") await pluginHost.start(desc);
      announcePluginsChanged(get().windowProfile.label);
    },
    // Queued with every other app-plugin start/stop (`exclusive`): a sync in flight must
    // not see the plugin stopped while its record still says on, and start it again.
    disablePlugin: async (id) => {
      await appPluginHost.exclusive(async () => {
        await stopPluginById(get().plugins, id);
        await invoke("set_plugin_enabled", { id, enabled: false });
        await get().refreshPlugins();
      });
      announcePluginsChanged(get().windowProfile.label);
    },
    removePlugin: async (id) => {
      await appPluginHost.exclusive(async () => {
        await stopPluginById(get().plugins, id);
        await invoke("remove_plugin", { id });
        await get().refreshPlugins();
      });
      announcePluginsChanged(get().windowProfile.label);
    },
    installPluginFromGit: async (url, ref) => {
      const gitRef = ref?.trim() ? ref.trim() : null;
      let id: string;
      try {
        id = await invoke<string>("plugin_install_git", { url: url.trim(), gitRef });
      } catch (e) {
        throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
      }
      await get().refreshPlugins();
      announcePluginsChanged(get().windowProfile.label);
      return id;
    },
    updatePluginFromGit: async (id) => {
      let failure: unknown = null;
      await appPluginHost.exclusive(async () => {
        // The new files replace the running ones: stop this window's copy first.
        await stopPluginById(get().plugins, id);
        try {
          await invoke("plugin_update_git", { id });
        } catch (e) {
          failure = e;
        }
        await get().refreshPlugins();
      });
      // A failed update put the old folder back: bring its (still approved) code back up here.
      if (failure !== null) await syncAppPlugins();
      announcePluginsChanged(get().windowProfile.label);
      if (failure !== null) {
        throw new Error(typeof failure === "string" ? failure : failure instanceof Error ? failure.message : String(failure));
      }
    },
    setPluginBoot: (boot) => set({ pluginBoot: boot }),
    approveAppPlugin: async (id) => {
      const before = get().plugins.find((p) => p.id === id);
      if (!before || runtimeOf(before) !== "app") throw new Error(`${id} is not an app plugin`);
      await appPluginHost.exclusive(async () => {
        await invoke("approve_app_plugin", { id, expectedHash: before.contentHash });
        const fresh = await get().refreshPlugins();
        const desc = fresh.find((p) => p.id === id);
        if (desc) {
          // A plugin already running (re-approved after an edit, or running in developer mode)
          // would keep its OLD code under the new approval: stop it, then load the new files.
          await appPluginHost.stop(id);
          await appPluginHost.start(desc, { marker: get().windowProfile.isMain });
        }
      });
      announcePluginsChanged(get().windowProfile.label);
    },
    setPluginDev: async (id, dev) => {
      await invoke("set_plugin_dev", { id, dev });
      await get().refreshPlugins();
      // Developer mode changes what may run with edited files: off stops such a plugin, on
      // starts it. Reconcile THIS window too; the announcement only reaches the others.
      await syncAppPlugins();
      announcePluginsChanged(get().windowProfile.label);
    },
    setAllPluginsEnabled: async (enabled) => {
      await appPluginHost.exclusive(async () => {
        if (!enabled) {
          pluginHost.stopAll();
          await appPluginHost.stopAll();
          for (const p of get().plugins) {
            if (p.manifest && runtimeOf(p) === "app") await killPluginProcesses(p.id);
          }
        }
        for (const p of get().plugins) {
          if (p.manifest && p.problems.length === 0) {
            await invoke("set_plugin_enabled", { id: p.id, enabled });
          }
        }
        await get().refreshPlugins();
      });
      // Turning everything on enables approved app plugins: start them here too.
      if (enabled) await syncAppPlugins();
      announcePluginsChanged(get().windowProfile.label);
    },

    addProject: async (path) => {
      const project = await invoke<Project>("add_project", {
        path,
        profileId: stampProfileId(),
      });
      set((s) => ({
        projects: [...s.projects, project],
        layouts: { ...s.layouts, [project.id]: defaultLayout(project) },
      }));
      go(routeToProject(project.id));
    },

    removeProject: async (id) => {
      const s = get();
      const layout = s.layouts[id];
      const fileTabs = layout
        ? layout.groups.flatMap((g) => g.tabs.filter((t) => t.kind === "file").map((t) => t.ref))
        : [];
      if (fileTabs.some((ref) => s.dirty[ref])) {
        const ok = await ask("This project has unsaved file changes. Remove it and discard them?", {
          title: "Conduit",
          kind: "warning",
        });
        if (!ok) return;
      }
      await invoke("remove_project", { id });
      // Showing the project being removed: move to the first project left, as before the
      // route existed. BEFORE the removal, so the route never names a gone project (the
      // mirror would otherwise resolve it to home first). Replace: that page is gone.
      // Under a cover, the "last project" is repaired by the route mirror.
      // A Lead of the project being removed is the same case: before routes it closed and
      // showed the first project left (`viewAfterProjectRemoved`).
      const here = router.current();
      if ((here.name === "project" || here.name === "lead") && here.projectId === id) {
        const next = get().projects.find((p) => p.id !== id);
        go(next ? routeToProject(next.id) : { name: "home" }, true);
      }
      for (const ref of fileTabs) {
        // Clear dirty only when this was the model's last reference — the same
        // absolute path can be open under another project, whose buffer (and its
        // unsaved edits) survives this release.
        if ((registry.model(ref)?.refCount ?? 1) <= 1) s.setDirty(ref, false);
        registry.release(ref);
        registry.disposeIfUnreferenced(ref);
      }
      set((st) => {
        const remaining = { ...st.layouts };
        delete remaining[id];
        const maxima = { ...st.maximized };
        delete maxima[id];
        const projects = st.projects.filter((p) => p.id !== id);
        // Other projects may have borrowed this one's sessions into their panes.
        const knownProfileIds = new Set(st.profiles.map((p) => p.id));
        const { layouts, maximized } = revalidateAllLayouts(
          remaining,
          maxima,
          projects,
          st.windowProfile.profileId,
          knownProfileIds,
        );
        return { projects, layouts, maximized };
      });
    },

    addSession: async (projectId, opts) => {
      const project = get().projects.find((p) => p.id === projectId);
      const name = opts?.name?.trim() || `Session ${(project?.sessions.length ?? 0) + 1}`;
      const useWorktree = opts?.useWorktree ?? false;
      // The person's own default (Settings -> Agents), not the built-in one: Cmd+T, the
      // palette and the canvas all arrive here with no agent named.
      const agent = opts?.agent ?? agentForNewSession(get().defaultAgent, get().agents);
      const role = opts?.role ?? "worker";
      // null = inherit every MCP server the agent would load anyway. NOT the same as a
      // list naming them all: that turns on strict mode, which also drops the repo's own
      // .mcp.json. See Session.mcp_servers in store.rs.
      const mcpServers = opts?.mcpServers ?? null;
      // `model` is the concrete id a route picked. Both ride the CREATE call rather than a
      // follow-up so the session is never persisted, however briefly, without them.
      const model = opts?.model ?? null;
      // `worktreeSlug` only means something with `useWorktree`; Rust ignores it otherwise.
      const worktreeSlug = opts?.worktreeSlug ?? null;
      // `provider` names the endpoint the new session runs on. It rides the CREATE call for
      // the same reason `model` does: set afterwards, the terminal has already spawned.
      const provider = opts?.provider ?? null;
      // Rides the CREATE call like `model`: the first spawn reads it. Rust keeps it only
      // for a Claude session.
      const agentTeams = opts?.agentTeams === true;
      const session = await invoke<Session | null>("add_session", { projectId, name, useWorktree, worktreeSlug, agent, role, mcpServers, agentTeams, model, provider });
      if (!session) return;
      // Pin an explicitly-chosen account (blank = inherit the project/global default).
      if (opts?.account) {
        session.accountId = opts.account;
        await invoke("set_session_account", { sessionId: session.id, accountId: opts.account }).catch(
          () => {},
        );
      }
      // Effort and "sensitive" are stored here, BEFORE the session reaches the project list:
      // its terminal spawns once it is listed, and a spawn reads both once (effort becomes a
      // flag; a private session is denied services and hidden from phones from its first line).
      const effort = opts?.effort?.trim() || null;
      if (effort) {
        const ok = await invoke("set_session_effort", { sessionId: session.id, effort }).then(
          () => true,
          () => false,
        );
        if (ok) session.effort = effort;
      }
      if (opts?.sensitive || opts?.isolated) {
        const trust = {
          ...(opts?.sensitive
            ? sensitiveTrust(session.effort ?? null)
            : {
                clearance: "public" as Clearance,
                silo: false,
                localOnly: false,
                channels: [],
                modelTier: null,
                effort: session.effort ?? null,
              }),
          isolated: opts?.isolated ? true : null,
        };
        const ok = await invoke("set_session_trust", { sessionId: session.id, trust }).then(
          () => true,
          () => false,
        );
        if (ok) {
          Object.assign(session, {
            clearance: trust.clearance,
            silo: trust.silo,
            localOnly: trust.localOnly,
            isolated: !!opts?.isolated,
          });
        } else {
          // Never start a session the person asked to be private or isolated as an ordinary one.
          await invoke("remove_session", { projectId, sessionId: session.id }).catch(() => {});
          get().pushToast(
            opts?.isolated
              ? "The session could not be isolated, so it was not started."
              : "The session could not be marked sensitive, so it was not started.",
            "error",
          );
          return;
        }
      }
      set((s) => ({
        projects: s.projects.map((p) =>
          p.id === projectId ? { ...p, sessions: [...p.sessions, session] } : p,
        ),
        // Same `set()` that adds the session, so the Terminal's first `takePendingPrompt`
        // can never run before the prompt is there. Consumed once; never persisted.
        pendingPrompts: opts?.prompt
          ? { ...s.pendingPrompts, [session.id]: opts.prompt }
          : s.pendingPrompts,
      }));
      feedSession("session.start", { id: session.id, title: session.name });
      // Push first, naming the tab about to open, then open it (see `routeToProject`).
      go(routeToProject(projectId, undefined, session.id));
      applyLayout(projectId, (l) => rOpenTab(l, { kind: "session", ref: session.id }));
    },

    mergeSpawnedSession: (projectId, session, task, focus = false) => {
      set((s) => ({
        projects: s.projects.map((p) =>
          p.id === projectId && !p.sessions.some((x) => x.id === session.id)
            ? { ...p, sessions: [...p.sessions, session] }
            : p,
        ),
        pendingPrompts: task
          ? { ...s.pendingPrompts, [session.id]: task }
          : s.pendingPrompts,
      }));
      // Only a session the person just asked for (an approved card) comes to the front.
      // One an orchestrator or a phone started gets its tab without taking the pane from
      // whatever the person is reading or typing into; `useSessionStarter` starts it with
      // no terminal mounted, so the brief is not waiting on the tab being shown.
      const tab: WsTab = { kind: "session", ref: session.id };
      applyLayout(projectId, (l) =>
        focus || l.groups.length === 0 ? rOpenTab(l, tab) : addTabInBackground(l, tab),
      );
    },

    restorePendingPrompt: (sessionId, prompt) => {
      set((s) =>
        s.pendingPrompts[sessionId] !== undefined
          ? s
          : { pendingPrompts: { ...s.pendingPrompts, [sessionId]: prompt } },
      );
    },

    takePendingPrompt: (sessionId) => {
      const v = get().pendingPrompts[sessionId];
      if (v !== undefined) {
        set((s) => {
          const m = { ...s.pendingPrompts };
          delete m[sessionId];
          return { pendingPrompts: m };
        });
      }
      return v;
    },

    renameSession: async (projectId, sessionId, name) => {
      const clean = name.trim();
      if (!clean) {
        set({ editingSessionId: null });
        return;
      }
      await invoke("rename_session", { projectId, sessionId, name: clean });
      set((s) => ({
        editingSessionId: null,
        projects: s.projects.map((p) =>
          p.id === projectId
            ? {
                ...p,
                sessions: p.sessions.map((x) =>
                  x.id === sessionId ? { ...x, name: clean } : x,
                ),
              }
            : p,
        ),
      }));
      feedSession("session.rename", { id: sessionId, title: clean });
    },

    renameProject: async (projectId, name) => {
      const clean = name.trim();
      if (!clean) {
        set({ editingProjectId: null });
        return;
      }
      await invoke("rename_project", { projectId, name: clean });
      set((s) => ({
        editingProjectId: null,
        projects: s.projects.map((p) =>
          p.id === projectId ? { ...p, name: clean } : p,
        ),
      }));
    },

    reorderProject: async (projectId, toIndex) => {
      // Mirror optimistically (the move is local-first UX), then persist; a persist
      // failure only costs the order on next launch, never the projects themselves.
      set((s) => {
        const from = s.projects.findIndex((p) => p.id === projectId);
        if (from < 0) return {};
        const projects = [...s.projects];
        const [moved] = projects.splice(from, 1);
        projects.splice(Math.min(toIndex, projects.length), 0, moved);
        return { projects };
      });
      await invoke("reorder_project", { projectId, toIndex }).catch(() => {});
    },

    reorderSession: async (projectId, sessionId, toIndex) => {
      set((s) => ({
        projects: s.projects.map((p) => {
          if (p.id !== projectId) return p;
          const from = p.sessions.findIndex((x) => x.id === sessionId);
          if (from < 0) return p;
          const sessions = [...p.sessions];
          const [moved] = sessions.splice(from, 1);
          sessions.splice(Math.min(toIndex, sessions.length), 0, moved);
          return { ...p, sessions };
        }),
      }));
      await invoke("reorder_session", { projectId, sessionId, toIndex }).catch(() => {});
    },

    // ---- Session hibernate (stop without delete) ----
    // The stopped flag lives in the Rust store, but each of these mirrors it into local
    // state immediately: TerminalView reacts to the prop, and waiting for a projects
    // reload would leave the terminal running against a killed PTY in between.

    stopSession: async (projectId, sessionId) => {
      await stopInPlace(projectId, sessionId);
      refocusAwayFromStopped();
    },

    stopInPlace,

    restartSession: async (projectId, sessionId) => {
      // Stop WITHOUT the refocus: this session is about to run again, and moving the pane
      // to the next tab first left the person looking at another session after changing
      // this one's model or reasoning. The active tab is always drawn, stopped or not.
      await stopInPlace(projectId, sessionId);
      await get().startSession(projectId, sessionId);
    },

    startSession: async (projectId, sessionId) => {
      await invoke("start_session", { sessionId }).catch(() => {});
      feedSession("session.start", { id: sessionId });
      set((s) => ({
        projects: s.projects.map((p) =>
          p.id === projectId
            ? {
                ...p,
                sessions: p.sessions.map((x) =>
                  x.id === sessionId ? { ...x, stopped: false } : x,
                ),
              }
            : p,
        ),
      }));
    },

    requestSessionStart: async (projectId, sessionId) => {
      // `launchResume` is the flag `useSessionStarter` (App) reads for a session in ANY
      // project, selected or not: it starts the session with no terminal mounted, where
      // it sits; nothing is selected or navigated.
      set((s) => ({ launchResume: { ...s.launchResume, [sessionId]: true } }));
      get().unparkSession(sessionId);
      await get().startSession(projectId, sessionId);
    },

    holdForCloudConsent: (sessionId) => {
      const project = get().projects.find((p) => p.sessions.some((x) => x.id === sessionId));
      if (!project) return;
      set((s) => ({
        projects: s.projects.map((p) =>
          p.id === project.id
            ? {
                ...p,
                sessions: p.sessions.map((x) =>
                  x.id === sessionId ? { ...x, stopped: true } : x,
                ),
              }
            : p,
        ),
        cloudConsentAsks: s.cloudConsentAsks.some((a) => a.sessionId === sessionId)
          ? s.cloudConsentAsks
          : [...s.cloudConsentAsks, { projectId: project.id, sessionId }],
      }));
    },

    allowCloudAndStart: async (sessionId) => {
      const ask = get().cloudConsentAsks.find((a) => a.sessionId === sessionId);
      await invoke("session_allow_cloud", { sessionId });
      set((s) => ({
        cloudConsentAsks: s.cloudConsentAsks.filter((a) => a.sessionId !== sessionId),
        projects: s.projects.map((p) => ({
          ...p,
          sessions: p.sessions.map((x) => (x.id === sessionId ? { ...x, cloudConsent: true } : x)),
        })),
      }));
      if (ask) await get().requestSessionStart(ask.projectId, sessionId);
    },

    dismissCloudConsent: (sessionId) => {
      set((s) => ({
        cloudConsentAsks: s.cloudConsentAsks.filter((a) => a.sessionId !== sessionId),
      }));
    },

    sessionMoved: async (sessionId, toProjectId) => {
      // The record moved in Rust; take that first, so layouts are checked against the
      // projects as they now are.
      await get().mergeSyncedSlices();
      set((st) => {
        const knownProfileIds = new Set(st.profiles.map((p) => p.id));
        // The old project's tab for this session now names a session it no longer has:
        // repair prunes it, rather than leaving a pane with nothing in it.
        const { layouts, maximized } = revalidateAllLayouts(
          st.layouts,
          st.maximized,
          st.projects,
          st.windowProfile.profileId,
          knownProfileIds,
        );
        const nodes = moveCanvasNodes(st.canvas.nodes, sessionId, toProjectId);
        if (nodes === st.canvas.nodes) return { layouts, maximized };
        const canvas = { ...st.canvas, nodes };
        writeCanvas(canvas);
        return { layouts, maximized, canvas };
      });
    },

    stopIdleSessions: async (projectId) => {
      const stopped = await invoke<string[]>("stop_idle_sessions", { projectId }).catch(
        () => [] as string[],
      );
      if (!stopped.length) return 0;
      const done = new Set(stopped);
      stopped.forEach((id) => feedSession("session.stop", { id }));
      set((s) => {
        const live = { ...s.live };
        for (const id of stopped) live[id] = { ...EMPTY_LIVE };
        return {
          projects: s.projects.map((p) =>
            p.id === projectId
              ? {
                  ...p,
                  sessions: p.sessions.map((x) => (done.has(x.id) ? { ...x, stopped: true } : x)),
                }
              : p,
          ),
          live,
        };
      });
      refocusAwayFromStopped();
      return stopped.length;
    },

    removeSession: async (projectId, sessionId) => {
      await invoke("remove_session", { projectId, sessionId });
      feedSession("session.stop", { id: sessionId });
      set((s) => {
        const live = { ...s.live };
        delete live[sessionId];
        const sessionContext = { ...s.sessionContext };
        delete sessionContext[sessionId];
        const projects = s.projects.map((p) =>
          p.id === projectId
            ? { ...p, sessions: p.sessions.filter((x) => x.id !== sessionId) }
            : p,
        );
        // Every layout, not just this project's: a removed session may have been borrowed
        // into ANOTHER project's panes, and that tab would otherwise point at nothing.
        const knownProfileIds = new Set(s.profiles.map((p) => p.id));
        const { layouts, maximized } = revalidateAllLayouts(
          s.layouts,
          s.maximized,
          projects,
          s.windowProfile.profileId,
          knownProfileIds,
        );
        return { projects, live, sessionContext, layouts, maximized };
      });
    },

    selectProject: (projectId) => go(routeToProject(projectId)),

    // ---- root chat (HQ) ----

    loadRootChats: async () => {
      const chats = await invoke<RootChat[]>("list_root_chats").catch(() => [] as RootChat[]);
      set({ rootChats: chats });
    },

    addRootChat: async (agent) => {
      const chat = await invoke<RootChat>("add_root_chat", {
        profileId: stampProfileId(),
        agent: agent ?? null,
      }).catch(() => null);
      if (!chat) return;
      set((st) => ({
        rootChats: [...st.rootChats, chat],
        rootChatItems: { ...st.rootChatItems, [chat.id]: [] },
      }));
      go({ name: "room", chatId: chat.id });
    },

    setRootChatSettings: async (id, patch) => {
      try {
        // Rust answers with the stored chat, so what shows is what the next turn runs on.
        const chat = await invoke<RootChat>("set_root_chat_settings", {
          chatId: id,
          model: patch.model ?? null,
          effort: patch.effort ?? null,
          research: patch.research ?? null,
          mcps: patch.mcps ?? null,
        });
        set((st) => ({ rootChats: st.rootChats.map((c) => (c.id === id ? chat : c)) }));
        return null;
      } catch (e) {
        return String(e);
      }
    },

    setRootChatScope: async (id, scope) => {
      const ok = await invoke<boolean>("set_root_chat_scope", { chatId: id, scope }).catch(
        () => false,
      );
      if (ok) {
        set((st) => ({
          rootChats: st.rootChats.map((c) => (c.id === id ? { ...c, scope } : c)),
        }));
      }
      return ok;
    },

    renameRootChat: async (id, name) => {
      const clean = name.trim();
      set({ editingRootChatId: null });
      if (!clean) return;
      set((st) => ({
        rootChats: st.rootChats.map((c) => (c.id === id ? { ...c, title: clean } : c)),
      }));
      await invoke("rename_root_chat", { id, name: clean }).catch(() => {});
    },

    startRootChatRename: (id) => set({ editingRootChatId: id }),
    cancelRootChatRename: () => set({ editingRootChatId: null }),

    removeRootChat: async (id) => {
      // In the room being removed: back to the last project (else home), BEFORE the room
      // goes, so the route never names a gone room. Replace: that page is gone.
      const here = router.current();
      if (here.name === "room" && here.chatId === id) go(leaveCover(), true);
      set((st) => {
        const { [id]: _items, ...rootChatItems } = st.rootChatItems;
        const { [id]: _run, ...rootChatRunning } = st.rootChatRunning;
        return {
          rootChats: st.rootChats.filter((c) => c.id !== id),
          rootChatItems,
          rootChatRunning,
          rootChatUnread: clearUnread(st.rootChatUnread, id),
        };
      });
      roomDrafts.forget(id);
      await invoke("remove_root_chat", { id }).catch(() => {});
    },

    openRootChat: async (id) => {
      go({ name: "room", chatId: id });
      const items = await invoke<ChatItem[]>("root_chat_history", { chatId: id }).catch(
        () => [] as ChatItem[],
      );
      // This window marks a room running only when IT sent the turn. One opened or
      // reloaded mid-turn (a second window, the phone's turn) asks Rust, or the lines
      // arrive with no pulse and no Stop. Only ever raised here: the `done` event lowers it.
      // `ended` counts the turns this window has seen end in the room: an answer of
      // "running" that a turn's end overtook must not raise the mark again for good.
      const endedBefore = roomTurnsEnded.get(id) ?? 0;
      const answered = await invoke<boolean>("root_chat_running", { chatId: id }).catch(() => false);
      const running = answered && (roomTurnsEnded.get(id) ?? 0) === endedBefore;
      // History replaces (the transcript is the source of truth), except that a running
      // turn's streamed lines are not dropped for a transcript that is behind them: see
      // `historyOnOpen`.
      set((st) => {
        const isRunning = running || !!st.rootChatRunning[id];
        return {
          rootChatItems: {
            ...st.rootChatItems,
            [id]: historyOnOpen(st.rootChatItems[id], items, isRunning) as ChatItem[],
          },
          ...(running && !st.rootChatRunning[id]
            ? { rootChatRunning: { ...st.rootChatRunning, [id]: true } }
            : {}),
        };
      });
    },

    // Leaves a room, a Now/Work/Docs view, an agent's chat, a Lead or a plugin's page for
    // the workspace under it (else home), as clearing both cover fields did before routes.
    // It never closed the canvas, and still does not.
    // "Close what is on screen" for a page that is not a project's panes (Cmd+W there):
    // a cover goes back to the workspace under it, the canvas to the last project, a
    // board or Continuity view to its project's panes. Home and panes: nothing to leave.
    leavePage: () => {
      const here = router.current();
      const kind = pageKindOf(here);
      if (kind === "cover" || kind === "lead") go(leaveCover());
      else if (kind === "canvas") go(canvasExit());
      else if (here.name === "project" && kind === "projectView")
        go(routeToProject(here.projectId, "panes"));
    },

    closeRootChat: () => {
      const here = router.current().name;
      if (
        here === "room" || here === "now" || here === "work" || here === "docs" ||
        here === "agent" || here === "lead" || here === "plugin"
      )
        go(leaveCover());
    },

    sendRootChat: async (id, text) => {
      if (get().rootChatRunning[id]) return;
      set((st) => ({
        rootChatItems: {
          ...st.rootChatItems,
          [id]: appendItem(st.rootChatItems[id], { kind: "bubble", role: "user", text }),
        },
        rootChatRunning: { ...st.rootChatRunning, [id]: true },
      }));
      try {
        await invoke("root_chat_send", {
          chatId: id,
          text,
          workspaceRoot: get().workspaceRoot || null,
        });
      } catch (e) {
        get().rootChatFailed(id, String(e));
        return;
      }
      // First-message auto-title, same titler the terminal sessions use.
      const chat = get().rootChats.find((c) => c.id === id);
      if (chat && chat.title === "New Chat") {
        const name = await invoke<string>("suggest_session_name", { prompt: text }).catch(
          () => "",
        );
        if (name) void get().renameRootChat(id, name);
      }
    },

    stopRootChat: async (id) => {
      await invoke("root_chat_stop", { chatId: id }).catch(() => {});
    },

    setWorkspaceRoot: (v) => {
      try {
        localStorage.setItem(WORKSPACE_ROOT_KEY, v);
      } catch {
        /* quota — non-fatal */
      }
      set({ workspaceRoot: v });
    },

    rootChatItemArrived: (chatId, item) =>
      set((st) => ({
        rootChatItems: {
          ...st.rootChatItems,
          [chatId]: appendItem(st.rootChatItems[chatId], item),
        },
      })),

    rootChatDone: (chatId, done) =>
      set((st) => {
        roomTurnsEnded.set(chatId, (roomTurnsEnded.get(chatId) ?? 0) + 1);
        const notice = doneNotice(st.rootChatItems[chatId], done ?? {});
        return {
        rootChatItems: notice
          ? {
              ...st.rootChatItems,
              [chatId]: appendItem(st.rootChatItems[chatId], {
                kind: "event",
                event: "generic",
                label: notice,
              }),
            }
          : st.rootChatItems,
        rootChatRunning: { ...st.rootChatRunning, [chatId]: false },
        // A reply that landed while the person was elsewhere is marked on its row. Only
        // for a room this window lists (another profile's turn is not this window's news).
        rootChatUnread:
          st.rootChats.some((c) => c.id === chatId) && leavesUnread(st.selectedRootChatId, chatId)
            ? markUnread(st.rootChatUnread, chatId)
            : st.rootChatUnread,
        };
      }),

    rootChatFailed: (chatId, message) =>
      set((st) => {
        roomTurnsEnded.set(chatId, (roomTurnsEnded.get(chatId) ?? 0) + 1);
        return {
        rootChatItems: {
          ...st.rootChatItems,
          [chatId]: appendItem(st.rootChatItems[chatId], {
            kind: "event",
            event: "generic",
            label: `error: ${message}`,
          }),
        },
        rootChatRunning: { ...st.rootChatRunning, [chatId]: false },
        rootChatUnread:
          st.rootChats.some((c) => c.id === chatId) && leavesUnread(st.selectedRootChatId, chatId)
            ? markUnread(st.rootChatUnread, chatId)
            : st.rootChatUnread,
      };
      }),

    loadPendingDecisions: async (accept) => {
      const fetched = await invoke<PendingDecision[]>("list_pending_decisions").catch(
        () => [] as PendingDecision[],
      );
      const list = accept ? fetched.filter((d) => accept(d.projectId)) : fetched;
      set({ pendingDecisions: list });
      for (const p of projectsNeedingRoutes(list, get().decisionRoutes)) {
        void get().loadDecisionRouting(p);
      }
    },

    decisionArrived: (d) => {
      set((st) => ({ pendingDecisions: addDecision(st.pendingDecisions, d) }));
      // Fetch this card's OWN project's chains. Cheap and idempotent: one call per
      // project that has a card, not one per card.
      if (!(d.projectId in get().decisionRoutes)) void get().loadDecisionRouting(d.projectId);
    },

    loadDecisionRouting: async (projectId) => {
      try {
        const routes = await invoke<RoutesView>("agent_routes", { projectId });
        set((st) => ({ decisionRoutes: { ...st.decisionRoutes, [projectId]: routes } }));
      } catch {
        /* fail-open: the card keeps saying it is still resolving rather than claiming
           there is no agent for this work. */
      }
    },

    approveDecision: async (id, agent, model) => {
      // Optimistic: the card goes as soon as you answer. A failure re-adds it below.
      const before = get().pendingDecisions.find((x) => x.id === id);
      set((st) => ({ pendingDecisions: removeDecision(st.pendingDecisions, id) }));
      try {
        await invoke("approve_root_proposal", { id, agent, model: model ?? null });
        // Go to the work. Without this the approved project is usually not the selected
        // one, so nothing spawns and "Start it" reads as inert — see `approvalFocus`.
        // The session's own tab is opened by `mergeSpawnedSession` off the `fleet-spawn`
        // event; opening it here would race `repairLayout`, which prunes a tab whose
        // session is not in the store yet.
        if (before) {
          const now = get();
          const listed = now.projects.some(
            (p) =>
              p.id === before.projectId &&
              inProfile(
                p.profileId,
                WINDOWED ? now.windowProfile.profileId : now.activeProfileId,
                new Set(now.profiles.map((x) => x.id)),
              ),
          );
          const focus = approvalFocus(before, listed);
          if (focus.navigate) go(routeToProject(focus.projectId));
          get().pushToast(focus.toast);
        }
      } catch (e) {
        // A proposal Rust refuses for good (expired, or answered elsewhere) does not come
        // back: its button could only fail again. See `approveFailure`.
        const failure = approveFailure(String(e));
        if (before && !failure.gone) {
          set((st) => ({ pendingDecisions: addDecision(st.pendingDecisions, before) }));
        }
        reportError("error", e, "approve-proposal");
        // A refusal for good has its own sentence; any other cause goes through the plain wording.
        get().pushToast(failure.gone ? failure.toast : sayFailure("start that work", e), "error");
      }
    },

    denyDecision: async (id) => {
      set((st) => ({ pendingDecisions: removeDecision(st.pendingDecisions, id) }));
      await invoke("deny_root_proposal", { id, reason: null }).catch(() => {});
    },

    // Every workspace-focus action below navigates to a project's panes route. A room,
    // the canvas and Now/Work/Docs are routes of their own, so landing on a project route
    // is what drops them (the route mirror clears their fields); none of these actions
    // writes a selection field itself. Each one pushes BEFORE it changes the layout, so
    // `applyLayout`'s follow-the-active-tab replace lands on the new history entry.
    selectSession: (projectId, sessionId) => {
      // If this session is already borrowed into the layout on screen, focus it THERE
      // rather than jumping to its own project. Switching would tear down the side-by-side
      // view the user built, to show them the session they can already see.
      const host = get().selectedProjectId;
      if (host && host !== projectId) {
        const hosted = get().layouts[host];
        const g = hosted?.groups.find((x) => x.tabs.some((t) => t.ref === sessionId));
        if (g) {
          // The HOST project's panes, not the session's own project: only the cover is
          // dropped. (If a later navigation finds the route already here, it is a no-op.)
          go({ name: "project", projectId: host, mode: "panes", sessionId });
          // rOpenTab activates the first group holding the tab, which is `g`.
          focusTabHere(host, sessionId);
          get().unparkSession(sessionId);
          return;
        }
      }
      go({ name: "project", projectId, mode: "panes", sessionId });
      focusTabHere(projectId, sessionId);
      startAndUnpark(projectId, sessionId);
    },

    focusSessionTab: (projectId, sessionId) => {
      if (!showableIn(projectId, sessionId)) return false;
      focusTabHere(projectId, sessionId);
      return true;
    },

    openTab: (projectId, tab) => {
      go(panesFor(projectId, tab));
      if (tab.kind === "session") get().unparkSession(tab.ref);
      applyLayout(projectId, (l) => rOpenTab(l, tab));
    },
    openToSide: (projectId, tab) => {
      go(panesFor(projectId, tab));
      applyLayout(projectId, (l) => rOpenToSide(l, tab));
      if (tab.kind === "session") {
        clearNeeds(tab.ref);
        // Same rule as selectSession: opening a stopped session resumes it.
        const session = findSession(get().projects, tab.ref)?.session;
        if (session?.stopped) void get().startSession(projectId, tab.ref);
        get().unparkSession(tab.ref);
      }
    },
    openFile: (projectId, path, opts) => {
      go({ name: "project", projectId, mode: "panes" });
      const l = get().layouts[projectId];
      // Only a genuinely new tab bumps the ref (rOpenTab just re-activates an existing one).
      const already = !!l && l.groups.some((g) => g.tabs.some((t) => t.ref === path));
      const preview = !!opts?.preview && !already;
      // A preview open replaces the active group's current preview tab in place.
      let replaced: string | null = null;
      if (preview && l) {
        const g = activeGroup(l);
        replaced = g?.tabs.find((t) => t.preview && t.ref !== path)?.ref ?? null;
      }
      applyLayout(projectId, (l2) => {
        if (!opts?.preview) {
          // An explicit open of an existing preview tab pins it.
          for (const g of l2.groups) {
            const t = g.tabs.find((x) => x.ref === path && x.preview);
            if (t) delete t.preview;
          }
        }
        const tab: WsTab = preview
          ? { kind: "file", ref: path, preview: true }
          : { kind: "file", ref: path };
        if (replaced) {
          const g = l2.groups.find((x) => x.id === l2.activeGroupId) ?? l2.groups[0];
          const i = g ? g.tabs.findIndex((t) => t.ref === replaced) : -1;
          if (g && i !== -1) {
            g.tabs.splice(i, 1, tab);
            g.activeRef = path;
            l2.activeGroupId = g.id;
            return l2;
          }
        }
        return opts?.beside ? openBeside(l2, tab, opts.beside, uid()) : rOpenTab(l2, tab);
      });
      if (!already) registry.acquire(path);
      if (replaced) {
        // Same release pair as requestCloseTab. A preview tab pins on its first edit,
        // so the replaced buffer is never dirty.
        registry.release(replaced);
        registry.disposeIfUnreferenced(replaced);
      }
      // One-shot reveal target: CodeEditorPane scrolls to it once the model is set.
      if (opts?.reveal)
        set({ pendingReveal: { path, line: opts.reveal.line, col: opts.reveal.col ?? 1 } });
      // Quick Open's MRU: most recent first, deduped, capped.
      set((s) => {
        const prev = s.recentFiles[projectId] ?? [];
        const next = [path, ...prev.filter((p) => p !== path)].slice(0, 30);
        return { recentFiles: { ...s.recentFiles, [projectId]: next } };
      });
    },

    pinTab: (projectId, ref) =>
      applyLayout(projectId, (l) => {
        for (const g of l.groups) {
          const t = g.tabs.find((x) => x.ref === ref);
          if (t) delete t.preview;
        }
        return l;
      }),

    bumpDir: (dirPath) =>
      set((s) => ({
        dirVersion: { ...s.dirVersion, [dirPath]: (s.dirVersion[dirPath] ?? 0) + 1 },
      })),

    renamePath: async (projectId, from, to) => {
      // Block: an unsaved buffer of this file, or of ANY file under this folder, must be
      // saved or discarded first. Only the path itself used to be asked, so renaming a
      // folder went ahead and left its edited files' tabs pointing at paths that were gone.
      const unsaved = Object.keys(get().dirty).filter((p) => atOrUnder(from, p));
      // A move (drag onto another folder) keeps the name; a rename keeps the folder.
      const moving = parentDir(from) !== parentDir(to);
      if (unsaved.length) {
        // In the window, not a system notification: that is posted outside the app and is
        // dropped unseen when notifications are off, so the click looked dead.
        get().pushToast(
          unsaved.includes(from)
            ? `Save or discard your changes to ${baseName(from)} before ${moving ? "moving" : "renaming"} it.`
            : `Save or discard changes to the ${unsaved.length === 1 ? "open file" : `${unsaved.length} open files`} in this folder before ${moving ? "moving" : "renaming"} it.`,
          "error",
        );
        return false;
      }
      try {
        await invoke("rename_path", { from, to });
      } catch (e) {
        reportError("error", e, "file-rename");
        get().pushToast(
          couldNot(
            moving ? `move "${baseName(from)}" there` : `rename "${baseName(from)}" to "${baseName(to)}"`,
            e,
          ),
          "error",
        );
        return false;
      }
      // Every (clean) open tab on `from`, or on a file under it: close the old one, release
      // its model, open it where it is now.
      for (const ref of openFileTabsUnder(projectId, from)) {
        closeFileTab(projectId, ref);
        const moved = movedPath(from, to, ref);
        if (moved) get().openFile(projectId, moved);
      }
      // Re-list only the affected folder(s).
      get().bumpDir(parentDir(from));
      const toParent = parentDir(to);
      if (toParent !== parentDir(from)) get().bumpDir(toParent);
      return true;
    },

    deletePath: async (projectId, path) => {
      // Block as in renamePath: deleting a folder used to take its unsaved files with it.
      const unsaved = Object.keys(get().dirty).filter((p) => atOrUnder(path, p));
      if (unsaved.length) {
        get().pushToast(
          unsaved.includes(path)
            ? `Save or discard your changes to ${baseName(path)} before deleting it.`
            : `Save or discard changes to the ${unsaved.length === 1 ? "open file" : `${unsaved.length} open files`} in this folder before deleting it.`,
          "error",
        );
        return;
      }
      try {
        await invoke("delete_path", { path });
      } catch (e) {
        reportError("error", e, "file-delete");
        get().pushToast(couldNot(`delete "${baseName(path)}"`, e), "error");
        // What is on disk may be part of it (a folder delete that stopped halfway).
        get().bumpDir(parentDir(path));
        return;
      }
      // Close every clean open tab for what was deleted + release its model.
      for (const ref of openFileTabsUnder(projectId, path)) closeFileTab(projectId, ref);
      get().bumpDir(parentDir(path));
    },

    setDirty: (path, dirty) => {
      set((s) => {
        const next = { ...s.dirty };
        if (dirty) next[path] = true;
        else delete next[path];
        return { dirty: next };
      });
      // Editing pins a preview tab (VS Code semantics) — this also guarantees a
      // preview tab replaced by openFile is never dirty.
      if (dirty) {
        const s = get();
        for (const p of s.projects) {
          const hasPreview = s.layouts[p.id]?.groups.some((g) =>
            g.tabs.some((t) => t.ref === path && t.preview),
          );
          if (hasPreview) s.pinTab(p.id, path);
        }
      }
      // Rust consults this count on quit/window-close (DirtyGuard) so clean quits
      // stay instant while dirty ones round-trip for a confirm.
      void invoke("set_dirty_count", { count: Object.keys(get().dirty).length }).catch(() => {});
    },

    clearConflict: (path) =>
      set((s) => {
        if (!(path in s.conflict)) return {};
        const next = { ...s.conflict };
        delete next[path];
        return { conflict: next };
      }),

    setConflict: (path, c) =>
      set((s) => ({ conflict: { ...s.conflict, [path]: c } })),

    clearPendingReveal: () => set((s) => (s.pendingReveal ? { pendingReveal: null } : {})),

    saveFile: async (path, opts) => {
      const entry = registry.model(path);
      // Hard guard: no model, read-only buffer, or unrevealed => never write.
      // The saving.has guard also makes the window re-entrancy-safe: a second ⌘S
      // while a write is in flight must not run (its finally would tear down the
      // first save's suppression window — the shared Set doesn't nest).
      if (!entry || entry.readOnly || !entry.model || registry.saving.has(path)) return;
      // Enter the saving window BEFORE any cleanup edit: it silences both the file
      // watcher and the pane's dirty dispatch for these transitional events — the
      // store is settled explicitly in the finally below.
      registry.saving.add(path);
      // EVERYTHING after this line is inside one try/finally. The cleanup and the
      // formatter run before the write, and one that threw used to leave the path in
      // `saving` for good: every later save of that file then returned at the guard above
      // without a word, and the buffer could never be written again.
      try {
        if (get().trimOnSave && !opts?.auto) {
          applyWhitespaceCleanup(entry.model as unknown as Monaco.editor.ITextModel);
        }
        // Format-on-save (opt-in, off by default). Runs INSIDE the saving window so its
        // model edit is covered by the same watcher/dirty suppression. Skips instantly for
        // non-formattable files. Must NOT block the save: on error we toast and write the
        // un-formatted buffer. `writtenVersion` below is snapshotted AFTER this edit.
        if (get().formatOnSave && !opts?.auto && !entry.readOnly && hasFormatter(path)) {
          const dir = path.slice(0, Math.max(0, path.lastIndexOf("/"))) || "/";
          try {
            const outcome = await formatBuffer(
              path,
              dir,
              entry.model as unknown as Monaco.editor.ITextModel,
              get().formatConfig,
            );
            if (outcome.kind === "error") {
              get().pushToast(`Format on save skipped: ${outcome.message}`, "error");
            }
          } catch (e) {
            reportError("error", e, "format-on-save");
            get().pushToast(`Format on save skipped. ${sayFailure("run the formatter", e)}`, "error");
          }
        }
        // The tab may have been closed (model disposed → entries.delete) while the async
        // formatter ran; touching the model then throws 'Model is disposed!'.
        const live = registry.model(path)?.model;
        if (!live) return;
        const value = live.getValue();
        // The version whose content is being written — snapshotted NEXT TO getValue().
        // setSaved must record this, not the post-write current id: a keystroke landing
        // during the awaited write would otherwise be absorbed into the saved point and
        // the buffer would read clean while differing from disk.
        const writtenVersion = live.getAlternativeVersionId();
        // The stat this buffer was read at goes with the write: Rust refuses when the
        // file on disk is no longer that one (an agent, a formatter or a checkout wrote
        // it between two polls of the watcher). Read AFTER the formatter's await.
        const expected = registry.baseline(path) ?? null;
        const stat = await invoke<FileStat>("write_file", { path, content: value, expected });
        registry.setSaved(path, { mtimeMs: stat.mtimeMs, size: stat.size }, writtenVersion);
        get().clearConflict(path);
        // A hand edit changes what the diagnostics checkers would say; re-check.
        void invoke("ide_file_saved", { path }).catch(() => {});
      } catch (e) {
        const refusal = saveRefusal(e);
        if (refusal) {
          // Not a failure: the file changed under the buffer. Raise the same banner the
          // watcher would have on its next poll, and leave the file alone.
          if (refusal === "missing") {
            get().setConflict(path, "deleted");
          } else {
            const now = await invoke<FileStat>("stat_file", { path }).catch(() => null);
            if (now?.exists) get().setConflict(path, { mtimeMs: now.mtimeMs, size: now.size });
          }
          if (!opts?.auto) {
            get().pushToast(
              refusal === "missing"
                ? `${baseName(path)} was deleted on disk. Not saved.`
                : `${baseName(path)} changed on disk. Not saved: choose in the banner.`,
              "error",
            );
          }
          return;
        }
        // In the window, in plain words; the raw reason goes to the local log.
        reportError("error", e, "file-save");
        get().pushToast(couldNot(`save ${baseName(path)}`, e), "error");
      } finally {
        registry.saving.delete(path);
        // Settle the store on BOTH outcomes: success leaves it clean unless a
        // keystroke landed mid-write; a failed write after suppressed trim edits
        // must re-arm the dirty dot / Save All / quit guard. A closed tab has no entry
        // and reads clean.
        get().setDirty(path, registry.dirtyOf(path));
      }
    },

    requestCloseTab: async (projectId, groupId, ref) => {
      const s = get();
      const group = s.layouts[projectId]?.groups.find((g) => g.id === groupId);
      const tab = group?.tabs.find((t) => t.ref === ref);
      const isFile = tab?.kind === "file";
      // Guard/clear dirty only when this tab is the model's LAST reference (the same
      // absolute path can be open under another project): otherwise nothing is
      // discarded — the buffer lives on elsewhere — and force-clearing store.dirty
      // would strand it clean while the surviving tab still holds unsaved edits.
      const lastRef = isFile && (registry.model(ref)?.refCount ?? 1) <= 1;
      if (isFile && lastRef && s.dirty[ref]) {
        const ok = await ask(`Discard unsaved changes to ${baseName(ref)}?`, {
          title: "Conduit",
          kind: "warning",
        });
        if (!ok) return;
      }
      // Closing a session tab now STOPS the session. Closing the tab was already the
      // gesture people reached for to free memory, and it previously did nothing to the
      // process — a session stayed resident until it was deleted. The session itself
      // survives here: it stays in the sidebar and reopening it resumes the conversation.
      // Confirm only when the agent is mid-task, since a stop is recoverable and a confirm
      // on every close would be noise.
      if (tab?.kind === "session") {
        const session = findSession(s.projects, ref)?.session;
        if (session && !session.stopped) {
          if (s.live[ref]?.status === "running") {
            const ok = await ask(
              `"${session.name}" is still working. Stop it?\n\nIts conversation is kept — reopening the session resumes it.`,
              { title: "Conduit", kind: "warning" },
            );
            if (!ok) return;
          }
          await s.stopSession(projectId, ref);
          s.pushToast(`Stopped "${session.name}" — reopen it to resume.`);
        }
      }
      // Record explicit file closes for ⌘⇧T (rename/delete closes bypass this path —
      // their old ref is gone from disk and shouldn't be restorable).
      if (isFile && group) {
        const index = group.tabs.findIndex((t) => t.ref === ref);
        set((st) => ({
          closedTabs: [...st.closedTabs, { projectId, groupId, index, ref }].slice(-20),
        }));
      }
      s.closeTab(projectId, groupId, ref);
      if (isFile) {
        if (lastRef) s.setDirty(ref, false);
        registry.release(ref);
        registry.disposeIfUnreferenced(ref);
      }
    },

    reopenClosedTab: () => {
      const stack = [...get().closedTabs];
      while (stack.length) {
        const c = stack.pop()!;
        if (!get().projects.some((p) => p.id === c.projectId)) continue;
        set({ closedTabs: stack });
        go(routeToProject(c.projectId, undefined, null));
        const l = get().layouts[c.projectId];
        const already = !!l && l.groups.some((g) => g.tabs.some((t) => t.ref === c.ref));
        applyLayout(c.projectId, (l2) =>
          reduceReopenTabAt(l2, c.groupId, c.index, { kind: "file", ref: c.ref }),
        );
        if (!already) registry.acquire(c.ref);
        return;
      }
      set({ closedTabs: [] });
    },

    saveAll: async () => {
      const s = get();
      await Promise.all(Object.keys(s.dirty).map((p) => s.saveFile(p)));
    },

    // Both tab switches act on the tabs in front, so only on a panes page
    // (`shortcutScope.ts`). Under a room or Now, `selectedProjectId` is the LAST project:
    // switching its tab there cleared a needs-you mark and unparked a session unseen.
    cycleTab: (delta) => {
      const s = get();
      if (shortcutAction(pageKindOf(router.current()), "cycle-tab").do !== "run") return;
      if (!s.selectedProjectId) return;
      const g = activeGroup(s.layouts[s.selectedProjectId]);
      if (!g) return;
      // Along the tabs the row draws: a stopped session's hidden tab is not a stop.
      const ref = cycleShownRef(g.tabs, g.activeRef, delta, stoppedTabs(s.projects));
      if (ref) s.setActiveTab(s.selectedProjectId, g.id, ref);
    },

    activateTabAt: (index) => {
      const s = get();
      if (shortcutAction(pageKindOf(router.current()), "tab-digit").do !== "run") return;
      if (!s.selectedProjectId) return;
      const g = activeGroup(s.layouts[s.selectedProjectId]);
      if (!g) return;
      // The Nth tab ON THE ROW (9 = the last), not the Nth in the layout.
      const ref = shownTabAt(g.tabs, g.activeRef, index, stoppedTabs(s.projects));
      if (ref) s.setActiveTab(s.selectedProjectId, g.id, ref);
    },

    toggleMaximizeGroup: (projectId) =>
      set((s) => {
        const next = { ...s.maximized };
        const l = s.layouts[projectId];
        const g = activeGroup(l);
        if (next[projectId] || !l || !g || l.groups.length < 2) {
          delete next[projectId];
        } else {
          next[projectId] = g.id;
        }
        return { maximized: next };
      }),

    toggleWordWrap: () =>
      set((s) => {
        const next = !s.wordWrap;
        writeWordWrap(next);
        return { wordWrap: next };
      }),

    setAutoSave: (mode) => {
      writeAutoSave(mode);
      set({ autoSave: mode });
    },

    toggleTrimOnSave: () =>
      set((s) => {
        const next = !s.trimOnSave;
        writeTrimOnSave(next);
        return { trimOnSave: next };
      }),

    setFormatConfig: (patch) =>
      set((s) => {
        const next = { ...s.formatConfig, ...patch };
        writeFormatConfig(next);
        return { formatConfig: next };
      }),
    toggleFormatOnSave: () =>
      set((s) => {
        const next = !s.formatOnSave;
        writeFormatOnSave(next);
        return { formatOnSave: next };
      }),

    setFontZoom: (z) => {
      const v = Math.max(FONT_ZOOM_MIN, Math.min(FONT_ZOOM_MAX, Math.round(z)));
      writeFontZoom(v);
      set({ fontZoom: v });
    },

    revealInTree: (path) =>
      set((s) => {
        if (s.rightCollapsed) writeRightCollapsed(false);
        return {
          rightCollapsed: false,
          topTab: "files" as TopTab,
          reveal: { path, nonce: (s.reveal?.nonce ?? 0) + 1 },
        };
      }),

    clearReveal: () => set({ reveal: null }),

    requestDiff: (path, mode) =>
      set((s) => ({
        pendingDiff: { path, nonce: (s.pendingDiff?.nonce ?? 0) + 1, mode },
      })),
    clearPendingDiff: () => set((s) => (s.pendingDiff ? { pendingDiff: null } : {})),

    pushToast: (body, kind = "info", action) =>
      set((s) => ({
        toasts: [
          ...s.toasts,
          { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, body, kind, ...(action ? { action } : {}) },
        ].slice(-4), // cap the stack
      })),
    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

    formatActiveDocument: async () => {
      const s = get();
      const pid = s.selectedProjectId;
      const project = s.projects.find((p) => p.id === pid);
      const g = pid ? activeGroup(s.layouts[pid]) : null;
      const tab = g?.tabs.find((t) => t.ref === g.activeRef);
      if (!project || !tab || tab.kind !== "file") return;
      const path = tab.ref;
      const entry = registry.model(path);
      // Format READS the saving window but never adds to it — adding would make a concurrent ⌘S silently drop its save. A Format racing a save just yields a harmless "buffer changed" toast.
      if (!entry?.model || registry.saving.has(path)) return;
      if (entry.readOnly) {
        get().pushToast("Can't format: file is read-only (too large / binary).", "error");
        return;
      }
      const model = entry.model as unknown as Monaco.editor.ITextModel;
      let outcome: Awaited<ReturnType<typeof formatBuffer>>;
      try {
        outcome = await formatBuffer(path, project.path, model, get().formatConfig);
      } catch (e) {
        reportError("error", e, "format");
        get().pushToast(sayFailure("format this file", e), "error");
        return;
      }
      switch (outcome.kind) {
        case "applied":
          get().pushToast(`Formatted with ${outcome.note}.`);
          break;
        case "unchanged":
          get().pushToast("Already formatted.");
          break;
        case "buffer-changed":
          get().pushToast("Buffer changed while formatting — try again.");
          break;
        case "error":
          get().pushToast(`Format failed: ${outcome.message}`, "error");
          break;
      }
    },

    reloadBufferFromDisk: async (path) => {
      const entry = registry.model(path);
      if (!entry?.model || entry.readOnly || registry.saving.has(path)) return;
      const fc = await invoke<FileContent>("read_file", { path });
      // Same post-await re-check + reconciliation window as CodeEditorPane.onReload:
      // an own save that started mid-read owns the buffer, and the pane's contentSub
      // must not dispatch for this transitional edit.
      if (registry.saving.has(path)) return;
      if (fc.error !== null || fc.binary || fc.readOnly) return;
      const m = entry.model as unknown as Monaco.editor.ITextModel;
      registry.saving.add(path);
      try {
        m.pushEditOperations([], [{ range: m.getFullModelRange(), text: fc.content }], () => null);
        registry.setSaved(path, { mtimeMs: fc.mtimeMs, size: fc.size });
      } finally {
        registry.saving.delete(path);
      }
      get().setDirty(path, registry.dirtyOf(path));
      get().clearConflict(path);
    },

    consumeHotExit: (path) => {
      const content = get().hotExit[path];
      if (content === undefined) return undefined;
      set((s) => {
        const hotExit = { ...s.hotExit };
        delete hotExit[path];
        return { hotExit };
      });
      return content;
    },

    flushHotExit: async () => {
      const entries: HotExitEntry[] = [];
      const covered = new Set<string>();
      for (const path of Object.keys(get().dirty)) {
        const entry = registry.model(path);
        if (!entry?.model || entry.readOnly) continue;
        covered.add(path);
        entries.push({ path, content: entry.model.getValue(), mtimeMs: Date.now() });
      }
      // Backups not yet consumed (their tab exists but was never revealed, so no
      // model was created) MUST ride along — models are lazy, and dropping these
      // here would destroy the only copy of the previous run's edits. A backup
      // whose tab no longer exists anywhere is dropped: nothing will ever consume it.
      const openRefs = new Set<string>();
      for (const layout of Object.values(get().layouts)) {
        for (const g of layout.groups) {
          for (const t of g.tabs) if (t.kind === "file") openRefs.add(t.ref);
        }
      }
      for (const [path, content] of Object.entries(get().hotExit)) {
        if (!covered.has(path) && openRefs.has(path)) {
          entries.push({ path, content, mtimeMs: Date.now() });
        }
      }
      try {
        await invoke("hotexit_save", { entries });
        return true;
      } catch {
        return false;
      }
    },

    closeTab: (projectId, groupId, ref) =>
      applyLayout(projectId, (l) => {
        const g = l.groups.find((x) => x.id === groupId);
        if (g) {
          g.tabs = g.tabs.filter((t) => t.ref !== ref);
          if (g.activeRef === ref) g.activeRef = g.tabs[g.tabs.length - 1]?.ref ?? null;
        }
        return l;
      }),

    setActiveTab: (projectId, groupId, ref) => {
      let isSession = false;
      applyLayout(projectId, (l) => {
        const g = l.groups.find((x) => x.id === groupId);
        const tab = g?.tabs.find((t) => t.ref === ref);
        if (g && tab) {
          g.activeRef = ref;
          l.activeGroupId = groupId;
          isSession = tab.kind === "session";
        }
        return l;
      });
      if (isSession) {
        clearNeeds(ref);
        get().unparkSession(ref);
      }
    },

    setActiveGroup: (projectId, groupId) =>
      applyLayout(projectId, (l) => {
        l.activeGroupId = groupId;
        return l;
      }),

    moveTab: (projectId, fromGroupId, ref, toGroupId, toIndex) =>
      applyLayout(projectId, (l) => {
        const next = reduceMoveTab(l, fromGroupId, ref, toGroupId, toIndex);
        // Dragging a tab is a deliberate placement — it pins a preview tab (VS Code
        // semantics), which also keeps the one-preview-per-group invariant: without
        // this, a dragged-in preview could be silently replaced by the next
        // single-click open in its new group.
        for (const g of next.groups) {
          const t = g.tabs.find((x) => x.ref === ref);
          if (t) delete t.preview;
        }
        return next;
      }),

    splitTab: (projectId, ref, targetGroupId, side) =>
      applyLayout(projectId, (l) => {
        const next = reduceSplitTab(l, ref, targetGroupId, side, uid());
        for (const g of next.groups) {
          const t = g.tabs.find((x) => x.ref === ref);
          if (t) delete t.preview; // splitting out is a deliberate placement too
        }
        return next;
      }),

    dropSessionIntoPane: (hostProjectId, groupId, zone, ownerProjectId, sessionId) => {
      // `projectId` set only for a genuinely foreign session, so a same-project drop still
      // writes the plain, absent-is-local tab shape every existing layout uses.
      const tab: WsTab = {
        kind: "session",
        ref: sessionId,
        ...(ownerProjectId === hostProjectId ? {} : { projectId: ownerProjectId }),
      };
      go(routeToProject(hostProjectId, "panes", sessionId));
      applyLayout(hostProjectId, (l) => {
        const group = l.groups.find((g) => g.id === groupId);
        // Land it in the target group first either way: splitting reads the tab out of a
        // group, so an external drop has to exist somewhere before it can be split off.
        const placed = insertTabAt(l, groupId, group?.tabs.length ?? 0, tab);
        if (zone === "center") return placed;
        return reduceSplitTab(placed, sessionId, groupId, zone, uid());
      });
      clearNeeds(sessionId);
    },

    setSplitWeights: (projectId, path, weights) =>
      applyLayout(projectId, (l) => {
        const tree = treeOf(l);
        return tree ? withTree(l, setWeightsAt(tree, path, weights)) : l;
      }),

    splitActiveTab: (projectId, side) => {
      const g = activeGroup(get().layouts[projectId]);
      if (!g || !g.activeRef || g.tabs.length < 2) return;
      get().splitTab(projectId, g.activeRef, g.id, side);
    },

    focusPaneToward: (projectId, side) => {
      const l = get().layouts[projectId];
      const g = activeGroup(l);
      if (!l || !g) return;
      const to = neighbour(rects(treeOf(l)), g.id, side);
      if (to) get().setActiveGroup(projectId, to);
    },

    joinPane: (projectId, groupId) => {
      const l = get().layouts[projectId];
      const from = groupId ?? activeGroup(l)?.id;
      if (!l || !from) return;
      const rs = rects(treeOf(l));
      const into = (["left", "top", "right", "bottom"] as Side[])
        .map((side) => neighbour(rs, from, side))
        .find((id) => !!id);
      if (into) applyLayout(projectId, (cur) => joinGroup(cur, from, into));
    },

    evenPanes: (projectId) =>
      applyLayout(projectId, (l) => {
        const tree = treeOf(l);
        return tree ? withTree(l, evened(tree)) : l;
      }),

    setTopTab: (t) => set({ topTab: t }),
    searchFocus: 0,
    openSearch: () =>
      set((s) => {
        if (s.rightCollapsed) writeRightCollapsed(false);
        return { rightCollapsed: false, topTab: "search" as TopTab, searchFocus: s.searchFocus + 1 };
      }),
    setBottomTab: (t) => set({ bottomTab: t }),

    setRestoreSessionsOnOpen: (v) => {
      writeRestoreSessionsOnOpen(v);
      set({ restoreSessionsOnOpen: v });
    },

    setSessionLifecycle: (patch) => {
      const next = { ...get().sessionLifecycle, ...patch };
      writeSessionLifecycle(next);
      set({ sessionLifecycle: next });
      if (patch.keepAgentsInProject !== undefined) {
        void invoke("set_keep_agents_in_project", { enabled: next.keepAgentsInProject }).catch(
          () => {},
        );
      }
    },

    toggleKeepRunning: (sessionId) => {
      const cur = get().projects.flatMap((p) => p.sessions).find((x) => x.id === sessionId);
      if (!cur) return;
      const keep = !cur.keepRunning;
      set((s) => ({
        projects: s.projects.map((p) => ({
          ...p,
          sessions: p.sessions.map((x) => (x.id === sessionId ? { ...x, keepRunning: keep } : x)),
        })),
      }));
      void invoke("set_session_keep_running", { sessionId, keep }).catch(() => {});
    },

    toggleAutoApprove: (sessionId) => {
      void invoke<boolean | null>("toggle_session_auto_approve", { sessionId })
        .then((on) => {
          if (on === null || on === undefined) return;
          set((s) => ({
            projects: s.projects.map((p) => ({
              ...p,
              sessions: p.sessions.map((x) => (x.id === sessionId ? { ...x, autoApprove: on } : x)),
            })),
          }));
        })
        .catch(() => {});
    },

    unparkSession: (sessionId) => {
      if (!get().parkedSessions[sessionId]) return;
      set((s) => {
        const parkedSessions = { ...s.parkedSessions };
        delete parkedSessions[sessionId];
        return { parkedSessions };
      });
    },

    setAnnounceAsIde: (v) => {
      writeAnnounceAsIde(v);
      set({ announceAsIde: v });
    },

    // Every queue change prunes `hiddenDiffs` and the reviews' edited drafts to what is
    // still queued: diff ids restart at d0 per IDE connection, so a stale key would hide a
    // reconnected session's first new review, or hand it the old review's edits.
    ideDiffArrived: (d) =>
      set((s) => diffQueueState(s.hiddenDiffs, pushDiff(s.pendingDiffs, d), diffDrafts)),
    ideDiffResolved: (sessionId, diffId) =>
      set((s) =>
        diffQueueState(s.hiddenDiffs, popDiff(s.pendingDiffs, sessionId, diffId), diffDrafts),
      ),
    ideDiffsClosed: (sessionId, tabName) =>
      set((s) =>
        diffQueueState(s.hiddenDiffs, closeDiffs(s.pendingDiffs, sessionId, tabName), diffDrafts),
      ),
    setDiffHidden: (key, hidden) =>
      set((s) => {
        const hiddenDiffs = { ...s.hiddenDiffs };
        if (hidden) hiddenDiffs[key] = true;
        else delete hiddenDiffs[key];
        return { hiddenDiffs };
      }),
    setIdeDiagnostics: (v) => {
      writeIdeDiagnostics(v);
      set({ ideDiagnostics: v });
      void invoke("ide_set_diagnostics_prefs", v).catch(() => {});
    },
    setTurnReview: (sessionId) => set({ turnReviewSessionId: sessionId }),

    setOpenBehavior: (v) => {
      writeOpenBehavior(v);
      set({ openBehavior: v });
    },

    setTerminalRenderer: (v) => {
      writeTerminalRenderer(v);
      set({ terminalRenderer: v });
    },

    setShellShortPrompt: (v) => {
      writeShellShortPrompt(v);
      set({ shellShortPrompt: v });
      void invoke("set_shell_short_prompt", { enabled: v }).catch(() => {});
    },

    setPersistSessions: (v) => {
      writePersistSessions(v);
      set({ persistSessions: v });
      // The Rust side decides per spawn, so it needs the value rather than reading
      // localStorage. Fire-and-forget: a failure here leaves the backend on its previous
      // setting, which is a stale preference and not a broken session.
      void invoke("set_session_persistence", { enabled: v }).catch(() => {});
    },

    refreshSessionContext: async (sessionId) => {
      let usage: ContextUsage | null = null;
      try {
        usage = await invoke<ContextUsage | null>("session_context", { sessionId });
      } catch {
        usage = null;
      }
      set((s) => {
        const cur = s.sessionContext[sessionId];
        if (!usage) {
          if (!cur) return {};
          const next = { ...s.sessionContext };
          delete next[sessionId];
          return { sessionContext: next };
        }
        if (cur && cur.used === usage.used && cur.window === usage.window && cur.observedAt === usage.observedAt) return {};
        return { sessionContext: { ...s.sessionContext, [sessionId]: usage } };
      });
    },

    dismissTmuxNotice: () => {
      try {
        localStorage.setItem(TMUX_NOTICE_KEY, "1");
      } catch {
        /* quota — non-fatal */
      }
      set({ tmuxNoticeDismissed: true });
    },

    probeTmux: async () => {
      try {
        const info = await invoke<{
          supported: boolean;
          available: boolean;
          path: string | null;
          install: TmuxInstallHint | null;
        }>("tmux_available");
        set({
          tmuxAvailable: info.available,
          // `?? true` keeps an older backend (which has no `supported` field) reading as
          // the Unix it must have been, rather than silently claiming Windows.
          tmuxSupported: info.supported ?? true,
          tmuxInstall: info.install ?? null,
        });
        // Push the persisted preference down at boot. Without this the backend would
        // start on its own default and disagree with the toggle the user is looking at.
        void invoke("set_session_persistence", {
          enabled: info.available && get().persistSessions,
        }).catch(() => {});
      } catch {
        // A failed probe says nothing about the platform, so `tmuxSupported` stays as it
        // was rather than claiming an unsupported OS and hiding the install hint.
        set({ tmuxAvailable: false });
      }
    },

    toggleSidebar: () =>
      set((s) => {
        const next = !s.sidebarCollapsed;
        writeSidebarCollapsed(next);
        return { sidebarCollapsed: next };
      }),
    toggleRight: () =>
      set((s) => {
        const next = !s.rightCollapsed;
        writeRightCollapsed(next);
        return { rightCollapsed: next };
      }),
    setShowSettings: (v) => set({ showSettings: v }),
    setNewProjectDialog: (v) => set({ newProjectDialog: v }),
    setSettingsTab: (t) => set({ settingsTab: t }),

    products: [],
    loadProducts: async () => {
      const products = await invoke<Product[]>("list_products").catch(() => null);
      if (products) set({ products });
    },
    addProduct: async (name, projectIds = []) => {
      const clean = name.trim();
      if (!clean) return null;
      const product = await invoke<Product>("add_product", {
        name: clean,
        profileId: stampProfileId(),
      }).catch(() => null);
      if (!product) return null;
      set((s) => ({ products: [...s.products, product] }));
      for (const id of projectIds) await get().setProjectProduct(id, product.id);
      return product;
    },
    renameProduct: async (id, name) => {
      const clean = name.trim();
      if (!clean) return;
      const ok = await invoke<boolean>("rename_product", { id, name: clean }).catch(() => false);
      if (ok) {
        set((s) => ({ products: s.products.map((g) => (g.id === id ? { ...g, name: clean } : g)) }));
      }
    },
    setProductColor: async (id, color) => {
      const ok = await invoke<boolean>("set_product_color", { id, color }).catch(() => false);
      if (ok) {
        set((s) => ({ products: s.products.map((g) => (g.id === id ? { ...g, color } : g)) }));
      }
    },
    removeProduct: async (id) => {
      const ok = await invoke<boolean>("remove_product", { id }).catch(() => false);
      if (!ok) return;
      set((s) => ({
        products: s.products.filter((g) => g.id !== id),
        projects: s.projects.map((p) => (p.productId === id ? { ...p, productId: null } : p)),
      }));
    },
    setProjectProduct: async (projectId, productId) => {
      const ok = await invoke<boolean>("set_project_product", { projectId, productId }).catch(
        () => false,
      );
      if (ok) {
        set((s) => ({
          projects: s.projects.map((p) => (p.id === projectId ? { ...p, productId } : p)),
        }));
      }
    },
    moveProjectsBlock: async (ids, anchorId, after) => {
      // Mirrored first, like reorderProject: the move is local-first, and a persist
      // failure costs only the order on next launch. Same rules as the Rust side.
      set((s) => {
        if (anchorId !== null && (ids.includes(anchorId) || !s.projects.some((p) => p.id === anchorId))) {
          return {};
        }
        const block = s.projects.filter((p) => ids.includes(p.id));
        if (block.length === 0) return {};
        const rest = s.projects.filter((p) => !ids.includes(p.id));
        const at =
          anchorId === null
            ? rest.length
            : rest.findIndex((p) => p.id === anchorId) + (after ? 1 : 0);
        rest.splice(at, 0, ...block);
        return { projects: rest };
      });
      await invoke("move_projects_block", { ids, anchor: anchorId, after }).catch(() => {});
    },
    productDialog: null,
    openProductDialog: (productId) => set({ productDialog: { productId }, menu: null }),
    closeProductDialog: () => set({ productDialog: null }),
    openMenu: (menu) => set({ menu }),
    closeMenu: () => set({ menu: null }),
    startRename: (sessionId) => set({ editingSessionId: sessionId, menu: null }),
    cancelRename: () => set({ editingSessionId: null }),
    startProjectRename: (projectId) => set({ editingProjectId: projectId, menu: null }),
    cancelProjectRename: () => set({ editingProjectId: null }),

    setStatus: (id, status) =>
      set((s) => {
        const cur = s.live[id];
        const now = Date.now();
        return {
          live: {
            ...s.live,
            // The kind belongs to ONE block: any new status ends it. So does a failure:
            // it describes the turn that ended, and the next status is a new fact.
            [id]: {
              ...(cur ?? EMPTY_LIVE),
              status,
              updatedAt: now,
              since: cur?.status === status && cur.since !== undefined ? cur.since : now,
              needsKind: undefined,
              failed: undefined,
              ended: undefined,
            },
          },
        };
      }),
    setEnded: (id, ended) =>
      set((s) => {
        const cur = s.live[id];
        if (!cur || !!cur.ended === ended) return {};
        return { live: { ...s.live, [id]: { ...cur, ended: ended || undefined } } };
      }),
    setFailed: (id, kind) =>
      set((s) => {
        const cur = s.live[id];
        if (cur?.status !== "done" || cur.failed === kind) return {};
        return { live: { ...s.live, [id]: { ...cur, failed: kind } } };
      }),
    setNeedsKind: (id, kind) =>
      set((s) => {
        const cur = s.live[id];
        if (cur?.status !== "needsInput" || cur.needsKind === kind) return {};
        return { live: { ...s.live, [id]: { ...cur, needsKind: kind } } };
      }),
    markSeen: (id) =>
      set((s) => {
        const cur = s.live[id];
        // Guarded: a new turn may have started between the timer being set and firing.
        if (cur?.status !== "done") return {};
        return { live: { ...s.live, [id]: { ...cur, status: "idle" } } };
      }),
    markStale: (ids) =>
      set((s) => {
        // The Rust watchdog swept these; mirror its answer so the sidebar and `fleet_list`
        // agree. Guarded on `running` because an event may have arrived in the gap between
        // the sweep and this broadcast, and that event is newer than the sweep's evidence.
        const live = { ...s.live };
        let changed = false;
        for (const id of ids) {
          const cur = live[id];
          if (cur?.status !== "running") continue;
          live[id] = { ...cur, status: "idle", activity: undefined, updatedAt: Date.now() };
          changed = true;
        }
        return changed ? { live } : {};
      }),
    setActivity: (id, activity) =>
      set((s) => ({
        live: { ...s.live, [id]: { ...(s.live[id] ?? EMPTY_LIVE), activity } },
      })),
    setPermissionMode: (id, permissionMode) =>
      set((s) => ({
        live: { ...s.live, [id]: { ...(s.live[id] ?? EMPTY_LIVE), permissionMode } },
      })),
    setCompacting: (id, compacting) =>
      set((s) => ({
        live: { ...s.live, [id]: { ...(s.live[id] ?? EMPTY_LIVE), compacting } },
      })),

    setThemePref: (pref) => {
      writeStoredPref(pref);
      const { id, theme } = resolveActiveTheme(pref, systemPrefersDark(), listExtensions("themes"));
      applyTheme(theme);
      set({ themePref: pref, activeThemeId: id });
    },

    refreshClaudeStatus: async () => {
      try {
        const s = await invoke<ClaudeStatus>("fetch_claude_status");
        set({ claudeStatus: s });
      } catch { /* fail-open: keep last-known */ }
    },

    refreshClaudeUsage: async () => {
      try {
        const u = await invoke<ClaudeAccountUsage[]>("fetch_claude_usage");
        set({ claudeUsage: u });
      } catch { /* fail-open: keep last-known */ }
    },

    setMdPreviewDefault: (v) => {
      try {
        localStorage.setItem(MD_PREVIEW_KEY, v ? "1" : "0");
      } catch {
        /* quota - non-fatal */
      }
      set({ mdPreviewDefault: v });
    },

    setRichSessionView: (v) => {
      writeRichView(v);
      // Turning the feature off closes every open pane too, so the terminals are visible
      // again immediately rather than after a click per session.
      set(v ? { richSessionView: true } : { richSessionView: false, richViewOpen: {} });
    },

    toggleRichView: (sessionId) =>
      set((s) => ({
        richViewOpen: { ...s.richViewOpen, [sessionId]: !s.richViewOpen[sessionId] },
      })),

    loadTranscript: async (sessionId) => {
      try {
        const items = await invoke<TranscriptItem[]>("session_transcript", { sessionId });
        set((s) => ({ transcripts: { ...s.transcripts, [sessionId]: items } }));
      } catch { /* fail-open: keep last-known */ }
    },

    loadRouting: async (projectId) => {
      try {
        const [routes, taskKinds] = await Promise.all([
          invoke<RoutesView>("agent_routes", { projectId: projectId ?? null }),
          invoke<TaskKindInfo[]>("task_kinds"),
        ]);
        set({ routes, taskKinds });
      } catch { /* fail-open: the dialog falls back to picking an agent by hand */ }
    },

    setAgentRoute: async (projectId, task, chain) => {
      try {
        const routes = await invoke<RoutesView>("set_agent_route", {
          projectId,
          task,
          chain,
        });
        set({ routes });
        // A card keeps its own project's table (`decisionRoutes`), fetched once. A route
        // saved here, global or for any project, can change what those tables resolve to,
        // so each loaded one is read again: a card that said "no agent available" follows
        // the fix without a restart.
        for (const p of Object.keys(get().decisionRoutes)) void get().loadDecisionRouting(p);
      } catch (e) {
        // Keep the last-known table, and say so: the row would otherwise snap back with
        // no word on why.
        get().pushToast(`Could not save that route: ${String(e)}`, "error");
      }
    },

    refreshCommandCodeUsage: async () => {
      try {
        const u = await invoke<CommandCodeAccountUsage[]>("fetch_command_code_usage");
        set({ commandCodeUsage: u });
      } catch { /* fail-open: keep last-known */ }
    },

    refreshCodexUsage: async () => {
      try {
        const usage = await invoke<CodexUsage | null>("fetch_codex_usage");
        set({ codexUsage: usage });
      } catch { /* fail-open: a missing local snapshot leaves quota unknown */ }
    },

    checkForUpdates: async (opts) => {
      // Don't interfere with an install already in progress.
      if (get().updatePhase === "downloading") return;
      const manual = opts?.manual ?? false;
      // Only show the transient "checking" state when there's no live banner to
      // disturb — otherwise a background poll would flicker an "available" notice.
      const showChecking =
        manual || get().updatePhase === "idle" || get().updatePhase === "error";
      if (showChecking) set({ updatePhase: "checking", updateError: null });
      try {
        const update = await check();
        if (!update) {
          void pendingUpdate?.close();
          pendingUpdate = null;
          set({
            updateInfo: null,
            updatePhase: "idle",
            lastUpdateCheck: { kind: "current", at: Date.now() },
          });
          return;
        }
        // Respect a prior "Later" unless this is a manual check.
        const skipped = localStorage.getItem(SKIPPED_VERSION_KEY);
        const shouldNotify = manual
          ? true
          : await invoke<boolean>("update_should_notify", {
              remoteVersion: update.version,
              skippedVersion: skipped,
            });
        // Release any previously-held handle (Update is a Rust-side Resource).
        if (pendingUpdate && pendingUpdate !== update) void pendingUpdate.close();
        pendingUpdate = null;
        if (!shouldNotify) {
          void update.close();
          // A newer version exists and stays quiet because of an earlier "Later" (or
          // because it is not newer than the skipped one): About must not call that
          // "up to date".
          set({
            updateInfo: null,
            updatePhase: "idle",
            lastUpdateCheck: { kind: "postponed", version: update.version, at: Date.now() },
          });
          return;
        }
        pendingUpdate = update;
        set({
          updateInfo: {
            version: update.version,
            currentVersion: update.currentVersion,
            notes: update.body ?? "",
            date: update.date ?? undefined,
          },
          updatePhase: "available",
        });
      } catch (e) {
        // Fail open. A background check that errors leaves any existing pending
        // update untouched and stays quiet; only a manual check surfaces the error.
        // Either way the failure is recorded, so About can say the check failed instead
        // of resting on "up to date".
        const reason = updateErrorText(e, navigator.userAgent);
        const lastUpdateCheck: LastUpdateCheck = { kind: "failed", reason, at: Date.now() };
        if (manual) {
          // The `error` phase is for a failed INSTALL (the notice offers Retry). A failed
          // check goes back to where it was: an update still in hand stays installable,
          // and with none About words the failure from `lastUpdateCheck`.
          set({
            updatePhase: get().updateInfo && pendingUpdate ? "available" : "idle",
            updateError: null,
            lastUpdateCheck,
          });
        } else if (get().updatePhase === "checking") {
          set({ updatePhase: "idle", lastUpdateCheck });
        } else {
          set({ lastUpdateCheck });
        }
      }
    },

    installUpdate: async () => {
      if (!pendingUpdate) return;
      set({ updatePhase: "downloading", updateProgress: 0, updateError: null });
      try {
        let downloaded = 0;
        let total = 0;
        // Download, THEN end the sessions, THEN install. On Windows `install()` runs the
        // installer and exits the app on the spot (`std::process::exit`), so no quit path
        // ever runs and nothing would tree-kill the agents and their MCP servers.
        // `prepare_for_update` does it first. Ending sessions before the download would cost
        // them if the download failed, which is why this is not `downloadAndInstall`.
        await pendingUpdate.download((ev) => {
          switch (ev.event) {
            case "Started":
              total = ev.data.contentLength ?? 0;
              break;
            case "Progress":
              downloaded += ev.data.chunkLength;
              set({ updateProgress: total > 0 ? downloaded / total : 0 });
              break;
            case "Finished":
              set({ updateProgress: 1 });
              break;
          }
        });
        await invoke("prepare_for_update").catch(() => {});
        await pendingUpdate.install();
        // Installed to disk; restart into the new version (on Windows the installer has
        // already closed the app by now). The notice copy warns before the user clicks.
        await relaunch();
      } catch (e) {
        // The same wording as a failed check (`updateErrorText`), not the raw error.
        set({ updatePhase: "error", updateError: updateErrorText(e, navigator.userAgent) });
      }
    },

    dismissUpdate: () => {
      const v = get().updateInfo?.version;
      if (v) localStorage.setItem(SKIPPED_VERSION_KEY, v);
      void pendingUpdate?.close();
      pendingUpdate = null;
      set({
        updateInfo: null,
        updatePhase: "idle",
        // "Later" is not "up to date": About keeps saying the version is there.
        ...(v ? { lastUpdateCheck: { kind: "postponed" as const, version: v, at: Date.now() } } : {}),
      });
    },

    connectPlanUsage: async (accountId) => {
      const key = accountKey(accountId);
      try {
        const ok = await invoke<boolean>("connect_claude_plan_usage", { accountId });
        const next = { ...get().planConnected, [key]: ok };
        writePlanConnected(next);
        set({ planConnected: next });
        if (ok) await get().refreshClaudeUsage();
        return ok;
      } catch {
        // An invoke-level failure is transient plumbing, not "no credentials" -- keep the
        // previous connected state so one blip can't flip a working account to
        // disconnected (persisted false blocks rehydrate on the next launch).
        return false;
      }
    },

    connectAllUsage: async () => {
      // Enable agy push-tracking (installs the status-line helper for agy sessions) so agy
      // accounts populate once a session runs.
      if (!get().agyUsageTracking) await get().setAgyUsageTracking(true);
      // Make sure the Claude account list is populated before we iterate it (it may be empty
      // if the poll hasn't run yet), then connect every account's plan usage.
      await get().refreshClaudeUsage();
      for (const t of get().claudeUsage) {
        // eslint-disable-next-line no-await-in-loop
        await get().connectPlanUsage(t.accountId);
      }
    },

    // agy usage arrives pushed from Rust (the status-line helper POSTs on each agy state
    // change); this setter is called by App's "agyusage" event listener. Keyed by account.
    setAgyUsage: (u) =>
      set((s) => ({
        agyUsageByAccount: { ...s.agyUsageByAccount, [accountKey(u.accountId)]: u },
      })),

    setSessionDir: (sessionId, dir) =>
      set((s) =>
        s.sessionDirs[sessionId] === dir
          ? s
          : { sessionDirs: { ...s.sessionDirs, [sessionId]: dir } },
      ),

    noteSessionCwd: (sessionId, cwd) =>
      set((s) =>
        s.observedCwd[sessionId] === cwd
          ? s
          : { observedCwd: { ...s.observedCwd, [sessionId]: cwd } },
      ),

    setShellBaseDir: (sessionId, dir) =>
      set((s) =>
        s.shellBaseDirs[sessionId] === dir
          ? s
          : { shellBaseDirs: { ...s.shellBaseDirs, [sessionId]: dir } },
      ),

    clearSessionDir: (sessionId) =>
      set((s) => {
        if (!(sessionId in s.sessionDirs)) return s;
        const next = { ...s.sessionDirs };
        delete next[sessionId];
        return { sessionDirs: next };
      }),

    pruneSessionDirs: (liveIds) =>
      set((s) => {
        const prune = (m: Record<string, string>) => {
          const stale = Object.keys(m).filter((id) => !liveIds.has(id));
          if (!stale.length) return m;
          const next = { ...m };
          for (const id of stale) delete next[id];
          return next;
        };
        const sessionDirs = prune(s.sessionDirs);
        const observedCwd = prune(s.observedCwd);
        const shellBaseDirs = prune(s.shellBaseDirs);
        if (
          sessionDirs === s.sessionDirs &&
          observedCwd === s.observedCwd &&
          shellBaseDirs === s.shellBaseDirs
        )
          return s;
        return { sessionDirs, observedCwd, shellBaseDirs };
      }),

    refreshAgyUsage: async () => {
      try {
        const list = await invoke<AgyUsage[]>("fetch_agy_usage");
        const next: Record<string, AgyUsage> = {};
        for (const u of list) next[accountKey(u.accountId)] = u;
        set({ agyUsageByAccount: next });
      } catch { /* fail-open: keep last-known */ }
    },

    setUsagePrefs: (patch) =>
      set((s) => {
        const next = {
          ...s.usagePrefs,
          ...patch,
          windows: { ...s.usagePrefs.windows, ...(patch.windows ?? {}) },
        };
        writeUsagePrefs(next);
        return { usagePrefs: next };
      }),

    refreshAgyUsageTracking: async () => {
      try {
        const on = await invoke<boolean>("agy_usage_tracking_enabled");
        set({ agyUsageTracking: on });
      } catch { /* leave as-is */ }
    },

    setAgyUsageTracking: async (enabled) => {
      try {
        await invoke<boolean>("set_agy_usage_tracking", { enabled });
        set({ agyUsageTracking: enabled });
        return true;
      } catch {
        // Refresh from disk so the toggle reflects reality (e.g. a foreign statusLine
        // blocked the write).
        await get().refreshAgyUsageTracking();
        return false;
      }
    },

    applySystemDark: (dark) => {
      if (get().themePref !== "auto") return;
      const id = resolveThemeId("auto", dark);
      applyTheme(id);
      set({ activeThemeId: id });
    },

    // ---- Task board (Conductor board) ----
    // route-mirror:begin  (initial value; afterwards only the route mirror writes it)
    centerMode: {},
    // route-mirror:end
    canvasEnabled: readViewPref(CANVAS_ENABLED_KEY, false),
    boardEnabled: readViewPref(BOARD_ENABLED_KEY, false),
    continuityViewEnabled: readViewPref(CONTINUITY_VIEW_ENABLED_KEY, true),
    asks: {},
    windowFocused: typeof document !== "undefined" ? document.hasFocus() : true,
    answeredAsks: {},
    addAsk: (a) => set((s) => ({ asks: { ...s.asks, [a.id]: a } })),
    pairRequests: {},
    addPairRequest: (r) => set((s) => ({ pairRequests: { ...s.pairRequests, [r.id]: r } })),
    removePairRequest: (id) =>
      set((s) => {
        if (!(id in s.pairRequests)) return s; // idempotent: pair-resolved can arrive twice
        const next = { ...s.pairRequests };
        delete next[id];
        return { pairRequests: next };
      }),
    removeAsk: (id) =>
      set((s) => {
        if (!(id in s.asks) && !(id in s.answeredAsks)) return s;
        const next = { ...s.asks };
        delete next[id];
        const answered = { ...s.answeredAsks };
        delete answered[id];
        const by = { ...s.askResolvedBy };
        delete by[id];
        return { asks: next, answeredAsks: answered, askResolvedBy: by };
      }),
    markAskAnswered: (id) =>
      set((s) => (s.answeredAsks[id] || !(id in s.asks) ? s : { answeredAsks: { ...s.answeredAsks, [id]: true } })),
    askResolvedBy: {},
    noteAskResolved: (id, by) =>
      set((s) => (!(id in s.asks) || s.askResolvedBy[id] === by ? s : { askResolvedBy: { ...s.askResolvedBy, [id]: by } })),
    permissions: {},
    permissionResolvedBy: {},
    addPermission: (p) => set((s) => (p.id in s.permissions ? s : { permissions: { ...s.permissions, [p.id]: p } })),
    removePermission: (id) =>
      set((s) => {
        if (!(id in s.permissions) && !(id in s.permissionResolvedBy)) return s;
        const next = { ...s.permissions };
        delete next[id];
        const by = { ...s.permissionResolvedBy };
        delete by[id];
        return { permissions: next, permissionResolvedBy: by };
      }),
    notePermissionResolved: (id, by) =>
      set((s) =>
        !(id in s.permissions) || s.permissionResolvedBy[id] === by
          ? s
          : { permissionResolvedBy: { ...s.permissionResolvedBy, [id]: by } },
      ),
    setWindowFocused: (v) => set({ windowFocused: v }),
    continuityRendered: {},
    setContinuityRendered: (ids) =>
      set((s) => {
        const cur = Object.keys(s.continuityRendered);
        if (cur.length === ids.length && ids.every((id) => s.continuityRendered[id])) return s;
        const next: Record<string, true> = {};
        for (const id of ids) next[id] = true;
        return { continuityRendered: next };
      }),
    canvas: readCanvas(),
    // route-mirror:begin  (initial value; afterwards only the route mirror writes it)
    canvasOpen: false,
    // route-mirror:end
    boards: {},
    continuity: {},
    continuityFeed: {},
    // A project's mode is part of its route, so this navigates to it. Exclusion is the
    // route's: the canvas, a room and Now/Work/Docs are other routes, so any project mode
    // leaves them. (`terminals` keeps the URL's current session; going to it from panes
    // is a no-op.)
    setCenterMode: (projectId, mode) => {
      const next = resolveCenterMode(mode, prefsOf());
      go(routeToProject(projectId, projectModeOf(next)));
    },

    // The canvas is one global board; a secondary window mounts only its own profile's
    // projects (see mountedInWindow in CanvasPage.tsx), so opening it
    // there would show a board that can place nothing from another profile. This is the
    // ONE choke point every entry point routes through (the header toggle, ⇧⌘C in
    // App.tsx, the command palette) — gating only the button would leave the keyboard
    // shortcut and palette able to open a canvas with its own close button hidden.
    // Also refuses while the Canvas pref is off, and opening it drops the selected
    // project's overlay to terminals (three-way exclusion).
    setCanvasOpen: (open) => {
      const ok = open && canOpenCanvas(prefsOf(), WINDOWED && !get().windowProfile.isMain);
      if (ok) go({ name: "canvas" });
      // Closing (or a refused open) leaves the canvas for the last project; when the
      // canvas is not showing there is nothing to close.
      else if (router.current().name === "canvas") go(canvasExit());
    },
    setCanvasEnabled: (v) => {
      writeViewPref(CANVAS_ENABLED_KEY, v);
      // Switched off while showing: back to the last project, not home (which is where the
      // route mirror's re-resolve would otherwise send a canvas route that stopped existing).
      if (!v && router.current().name === "canvas") go(canvasExit(), true);
      set({ canvasEnabled: v });
    },
    setBoardEnabled: (v) => {
      writeViewPref(BOARD_ENABLED_KEY, v);
      set({ boardEnabled: v });
    },
    setContinuityViewEnabled: (v) => {
      writeViewPref(CONTINUITY_VIEW_ENABLED_KEY, v);
      set({ continuityViewEnabled: v });
    },
    setGlobalCanvas: (next) =>
      set(() => {
        writeCanvas(next);
        return { canvas: next };
      }),
    toggleCenterMode: (projectId, target = "board") => {
      // "Current" is what is on SCREEN. From a page that is not this project's (its Lead,
      // a palette row under a room) the stored mode may already be `target`, and toggling
      // that would open the panes when the person asked for the board.
      const here = router.current();
      const cur =
        here.name === "project" && here.projectId === projectId
          ? centerModeOf(here.mode)
          : "terminals";
      get().setCenterMode(projectId, toggledMode(cur, target, prefsOf()));
    },
    setBoard: (projectId, snapshot) =>
      set((s) => ({ boards: { ...s.boards, [projectId]: snapshot } })),
    setContinuity: (projectId, view) =>
      set((s) => ({ continuity: { ...s.continuity, [projectId]: view } })),
    setContinuityFeed: (projectId, feed) =>
      set((s) => ({ continuityFeed: { ...s.continuityFeed, [projectId]: feed } })),
  };
});

// ---- the route mirror ----
//
// The route (src/router/) is the truth for which page is showing. The five selection
// fields -- `selectedProjectId`, `selectedRootChatId`, `globalView`, `canvasOpen`,
// `centerMode` -- are its mirror, kept because ~170 places read them, and written ONLY
// here (plus their initial values). Actions navigate; they never set these fields.
// `src/store.routeSeam.test.ts` fails on any other write. Every decision lives in the
// pure `src/routeMirror.ts`; this wiring stays thin because vitest cannot import it.
//
// Registered at module load, before any action can run, and notified SYNCHRONOUSLY by
// `router.navigate`: an action that navigates and then reads `get().selectedProjectId`
// (or runs `applyLayout` assuming the project is selected) already sees the new value.

/** What exists, as the router's `resolveRoute` asks it. A session "exists" in a project
 *  it belongs to, or in a project whose layout holds it as a borrowed tab (the URL follows
 *  the active tab, and a borrowed session can be the active tab). */
function existsIn(
  s: Pick<
    AppState,
    | "projects"
    | "layouts"
    | "rootChats"
    | "boardEnabled"
    | "continuityViewEnabled"
    | "canvasEnabled"
    | "windowProfile"
    | "agentsEnabled"
  >,
): Exists {
  return {
    project: (id) => s.projects.some((p) => p.id === id),
    session: (pid, sid) => {
      const p = s.projects.find((x) => x.id === pid);
      if (!p) return false;
      if (p.sessions.some((x) => x.id === sid)) return true;
      const borrowed = s.layouts[pid]?.groups.some((g) =>
        g.tabs.some((t) => t.kind === "session" && t.ref === sid),
      );
      return !!borrowed && findSession(s.projects, sid) !== null;
    },
    room: (id) => s.rootChats.some((c) => c.id === id),
    boardEnabled: s.boardEnabled,
    continuityEnabled: s.continuityViewEnabled,
    canvasEnabled: canOpenCanvas(
      {
        canvasEnabled: s.canvasEnabled,
        boardEnabled: s.boardEnabled,
        continuityViewEnabled: s.continuityViewEnabled,
      },
      WINDOWED && !s.windowProfile.isMain,
    ),
    agentsEnabled: s.agentsEnabled,
    pluginPage: (pluginId, viewId) =>
      listExtensions("pages").some((e) => e.pluginId === pluginId && e.viewId === viewId),
  };
}

/** The ONE definition of "a project this window shows": the projects whose profile is
 *  `filterProfileId`. Used by the launch route (main, under the persisted active profile),
 *  the mirror's kept-project repair and `coverExit` (both via `visibleProjectIds`). */
function visibleIdsIn(
  projects: Project[],
  profiles: Profile[],
  filterProfileId: string | null,
): string[] {
  const known = new Set(profiles.map((p) => p.id));
  return projects.filter((p) => inProfile(p.profileId, filterProfileId, known)).map((p) => p.id);
}

/** The projects the sidebar shows (same filter as `useVisibleProjects`): what a kept "last
 *  project" under a cover, or the workspace a cover returns to, may be. */
function visibleProjectIds(s: AppState): string[] {
  return visibleIdsIn(
    s.projects,
    s.profiles,
    WINDOWED ? s.windowProfile.profileId : s.activeProfileId,
  );
}

// route-mirror:begin  (the ONE writer of the five selection fields)
/** The five fields as they stand, as a `Mirror` (a read, kept in here so no object literal
 *  naming them exists outside the mirror). */
function mirrorFieldsOf(s: AppState): Mirror {
  return {
    selectedProjectId: s.selectedProjectId,
    selectedRootChatId: s.selectedRootChatId,
    globalView: s.globalView,
    canvasOpen: s.canvasOpen,
    centerMode: s.centerMode,
  };
}

/**
 * Re-resolve the current route against the store and mirror it.
 *
 * A route that no longer resolves to itself (its project, session or room was removed, or
 * its view switched off) is replaced by what it resolves to, and the replace re-enters
 * here. Otherwise the five fields are set from `mirrorOf`, and only when they changed.
 *
 * A project route's session id is NOT applied here: arriving at `/project/p/s/x` from
 * history (back/forward) selects p in the mode the route names, and opening and focusing
 * x's tab from the URL is the page's job (the next routing task), not the mirror's.
 *
 * `reapply` is true when the store changed under a route that was already applied (not a
 * navigation). A plugin page the person is ON is then left alone: the registry is not
 * watched, so a plugin that unloaded leaves its route standing and `PluginPage` says so,
 * rather than an unrelated store change (a project added, a pref flipped) sending the
 * person home at some later moment. A NAVIGATION to an unregistered page still goes home.
 */
function applyRoute(reapply = false): void {
  const s = useStore.getState();
  const route = router.current();
  const e = existsForApply(route, existsIn(s), reapply);
  // Before `load` has chosen the launch route nothing is resolved: no project is loaded
  // yet, so every project route would read as gone (see `routeReady`).
  const resolved = routeReady ? resolveRoute(route, e) : route;
  if (!sameRoute(resolved, route)) {
    router.navigate(resolved, { replace: true });
    return;
  }
  if (isWorkspaceRoute(route)) lastWorkspace = route;
  const prev = mirrorFieldsOf(s);
  const next = mirrorOf(route, prev, visibleProjectIds(s));
  if (!sameMirror(prev, next)) useStore.setState(next);
}

router.subscribe(() => {
  applyRoute();
  // The project last on screen, for Home's "Open <project>" (not a mirror field).
  const shown = router.current();
  if (shown.name === "project" && useStore.getState().lastProjectId !== shown.projectId)
    useStore.setState({ lastProjectId: shown.projectId });
  // Remember where we are for the next launch. Main window only: a secondary window
  // restores from its own pinned profile and never reads this memory, and letting it
  // write would clobber main's memory with whatever the secondary happened to show.
  // Only a project route is remembered; home forgets; a cover leaves the memory alone.
  const s = useStore.getState();
  if (routeReady && s.windowProfile.isMain) {
    const w = lastRouteWrite(router.current());
    if (w !== undefined) writeLastRoute(w);
  }
});

// A route can stop existing without a navigation: a project, session or room removed, a
// view pref switched off, a profile switch hiding the kept "last project".
useStore.subscribe((s, prev) => {
  if (!routeReady) return;
  // A profile change can hide the project a cover would return to: forget it, so it cannot
  // resurface later (the canvas and home belong to no project and are kept).
  if (
    (s.activeProfileId !== prev.activeProfileId ||
      s.windowProfile !== prev.windowProfile ||
      s.profiles !== prev.profiles ||
      s.projects !== prev.projects) &&
    lastWorkspace?.name === "project" &&
    !visibleProjectIds(s).includes(lastWorkspace.projectId)
  )
    lastWorkspace = null;
  if (
    s.projects !== prev.projects ||
    s.rootChats !== prev.rootChats ||
    s.profiles !== prev.profiles ||
    s.activeProfileId !== prev.activeProfileId ||
    s.windowProfile !== prev.windowProfile ||
    s.boardEnabled !== prev.boardEnabled ||
    s.continuityViewEnabled !== prev.continuityViewEnabled ||
    s.canvasEnabled !== prev.canvasEnabled ||
    s.agentsEnabled !== prev.agentsEnabled
  )
    applyRoute(true);
});
// route-mirror:end

// Back and forward skip history entries whose route no longer resolves to itself, so one
// press lands on a page that exists instead of on one the mirror would immediately rewrite.
// Same `existsIn` as `applyRoute`, plus profile visibility: a project this profile hides is
// not a place to go back to.
router.setAlive((r) => {
  if (!routeReady) return true;
  const s = useStore.getState();
  if (resolveRoute(r, existsIn(s)) !== r) return false;
  return (r.name !== "project" && r.name !== "lead") || visibleProjectIds(s).includes(r.projectId);
});

// The rich session view's unsent drafts live outside the component (it unmounts with its
// page); a removed session's draft goes with it.
useStore.subscribe((s, prev) => {
  if (s.projects !== prev.projects)
    chatDrafts.prune(s.projects.flatMap((p) => p.sessions.map((x) => x.id)));
});

// A room's unsent text (`roomDrafts`) is forgotten by `removeRootChat`; it is not pruned
// against `rootChats`, which is filtered by profile. Showing a room (a click, back/forward, a launch into it) clears its unread mark.
useStore.subscribe((s, prev) => {
  if (
    s.selectedRootChatId &&
    (s.selectedRootChatId !== prev.selectedRootChatId || s.rootChatUnread !== prev.rootChatUnread) &&
    s.rootChatUnread[s.selectedRootChatId]
  )
    useStore.setState({ rootChatUnread: clearUnread(s.rootChatUnread, s.selectedRootChatId) });
});

// A stored plugin theme cannot apply at boot (no plugin is loaded yet), so it shows the
// default until its plugin registers it, and falls back when the plugin is turned off. The
// stored pref is never rewritten here. A registration that changes nothing on screen (another
// plugin's theme) is skipped, so it does not recolour every terminal.
subscribeExtensions("themes", () => {
  const pref = useStore.getState().themePref;
  if (!isPluginThemeId(pref)) return;
  const { id, theme } = resolveActiveTheme(pref, systemPrefersDark(), listExtensions("themes"));
  if (themeSignature(theme) === currentThemeSignature()) return;
  applyTheme(theme);
  useStore.setState({ activeThemeId: id });
});

// ---- selectors / helpers ----
export function liveState(live: Record<string, LiveState>, id: string): LiveState {
  return live[id] ?? EMPTY_LIVE;
}

/** Which tabs' sessions are turned off, for the tab row's rules (`sessionHeader.ts`). */
function stoppedTabs(projects: Project[]): IsOff {
  return offTabs((id) => !!findSession(projects, id)?.session.stopped);
}

export function findSession(
  projects: Project[],
  id: string,
): { project: Project; session: Session } | null {
  for (const project of projects) {
    const session = project.sessions.find((s) => s.id === id);
    if (session) return { project, session };
  }
  return null;
}

export function workingDirOf(project: Project, session: Session): string {
  return session.worktreePath ?? project.path;
}

/** Observed effective working directory: the confirmed entry from `sessionDirs` when
 *  present, else the project root. Panels and the companion shell bind to THIS — never
 *  to `workingDirOf` — so a worktree only counts once it exists on disk. */
export function effectiveDirOf(
  project: Project,
  session: Session,
  sessionDirs: Record<string, string>,
): string {
  return sessionDirs[session.id] ?? project.path;
}

/** Replace the home-directory prefix with `~` for display. */
export function prettyPath(path: string, home: string | null): string {
  if (!home) return path;
  const h = home.replace(/\/+$/, "");
  if (path === h) return "~";
  if (path.startsWith(h + "/")) return "~" + path.slice(h.length);
  return path;
}

/** Last path component of a path. Splits on both `/` and `\` so Windows-native
 *  paths (which the Rust side emits via `Path::join`, e.g. worktree paths) resolve
 *  correctly — otherwise the whole backslash path is returned as one segment. */
export function baseName(path: string): string {
  const parts = path.replace(/[/\\]+$/, "").split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

/** Parent directory of an absolute path (no trailing separator). Handles both `/`
 *  and `\` separators. POSIX root stays "/". */
export function parentDir(path: string): string {
  const p = path.replace(/[/\\]+$/, "");
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  if (i < 0) return p;
  return i === 0 ? "/" : p.slice(0, i);
}

/** Open a directory in VS Code (Rust handles the launch + fallbacks). */
export async function openInVscode(dir: string): Promise<void> {
  try {
    await invoke("open_in_vscode", { dir });
  } catch (e) {
    // Rust's refusal here is already a sentence for a person, with the fix for this system.
    useStore.getState().pushToast(rawText(e) || "VS Code could not be opened.", "error");
  }
}

/** True if `dir` is inside a git work tree (used to gate the worktree toggle). */
export async function isGitRepo(dir: string): Promise<boolean> {
  try {
    return (await invoke<string | null>("git_branch", { dir })) != null;
  } catch {
    return false;
  }
}

/** True if a worktree has uncommitted/untracked changes (so removal needs force).
 *  On error we assume dirty, matching the backend's safe "unknown → dirty" default —
 *  so the user gets the data-loss warning rather than a falsely reassuring one. */
export async function worktreeIsDirty(worktreePath: string): Promise<boolean> {
  try {
    return await invoke<boolean>("worktree_is_dirty", { worktreePath });
  } catch {
    return true;
  }
}

/** Remove a session's worktree via git. `force` discards a dirty tree. */
export async function worktreeRemove(
  repoPath: string,
  worktreePath: string,
  force: boolean,
): Promise<void> {
  await invoke("worktree_remove", { repoPath, worktreePath, force });
}

// Another window saved the board. Each window keeps it in memory and saves the whole of it,
// so a window that never heard of the other's cards erased them with its next pan. Only a
// readable value is adopted: a removed or unreadable key says nothing about what is on the
// board. The `storage` event fires in the OTHER windows only, never the one that wrote.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== CANVAS_KEY || e.newValue === null) return;
    let theirs: CanvasState;
    try {
      theirs = parseCanvas(e.newValue);
    } catch {
      return;
    }
    useStore.setState((st) => ({ canvas: adoptBoard(st.canvas, theirs) }));
  });
}
