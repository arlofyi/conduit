import { ISOLATION_CAVEAT, isolationNotice, isolationOffer } from "../isolation";
import { shareMenuLabel, shareNotice, shareTiming } from "../shareInProject";
import { accountOptionLabel } from "../accountHealth";
import { useEffect, useMemo, useRef, useState } from "react";
import { NewSessionDialog } from "./NewSessionDialog";
import { open } from "@tauri-apps/plugin-dialog";
import { confirmDialog } from "../confirmDialog";
import { openProfileWindow, tellError } from "../tell";
import { worktreeLeft } from "../plainError";
import { moveRefusal, moveTargets } from "../sessionMove";
import { menuItemsFor } from "../extensions/select";
import { PluginMenuItems } from "../plugins/app/menuItems";
import { invoke } from "@tauri-apps/api/core";
import {
  useStore,
  liveState,
  findSession,
  effectiveDirOf,
  openInVscode,
  worktreeIsDirty,
  worktreeRemove,
  globalSelectedSessionId,
  selectedSessionId,
  resolvedAccountKey,
  WINDOWED,
  type Project,
  type Product,
  type Session,
} from "../store";
import type { RootChat as RootChatMeta } from "../rootChat";
import { inProfile, profileNameProblem, profileRemovalPrompt } from "../profiles";
import { useVisibleProjects } from "../hooks/useVisibleProjects";
import {
  arrangeSidebar,
  productsToShow,
  openReposStart,
  parseQuietOpen,
  QUIET_OPEN_KEY,
  quietSessionIds,
  STATUS_LABEL,
  type ProjectStatus,
  type ProductEntry,
} from "../sidebarArrange";
import { ProductDialog } from "./ProductDialog";
import {
  AgentsSection,
  ConnectDialog,
  ServicesSection,
  useAgentsProblem,
  useHireAgent,
  useLeadsAvailable,
  useMyOpenTasks,
} from "../agents/index";
import { leadIsOpen, offersConductor, projectNameClick } from "../leadClick";
import { heldSessions, needsYouCount } from "../nowList";
import { hiddenIds, workCountTitle } from "../workSessions";
import { isMacPlatform } from "../keyboardGuards";
import {
  FolderIcon,
  FolderPlusIcon,
  PlusIcon,
  EllipsisIcon,
  HashIcon,
  StackIcon,
  NowIcon,
  BoardIcon,
  FileIcon,
  CircleFilledIcon,
  ChevronRightIcon,
  GitBranchIcon,
} from "./Icons";
import { AgentGlyph, glyphStateFor } from "./AgentGlyph";
import { PROJECT_PALETTE, resolveProjectColor, SESSION_DRAG_MIME } from "../layout";
import { Dropdown } from "./Dropdown";
import { ThemeSwitcher } from "./ThemeSwitcher";
import { ClaudeStatusPill } from "./ClaudeStatusPill";
import { UsagePanel } from "./UsagePanel";
import { usePoint } from "../extensions/usePoint";
import { sidebarItemSelected } from "../extensions/select";
import { PluginSlot } from "../plugins/app/PluginSlot";
import { reportPluginError } from "../plugins/app/host";
import { useRoute } from "../router/useRoute";
import { ClaudeStatusWarning } from "./ClaudeStatusWarning";
import { needsLabel, type NeedsKind } from "../statusRules";
import { trustChipOf } from "../trustChip";

// Collapsed projects persist as a list of project ids in localStorage — a pure
// sidebar UI preference, mirroring conduit.sidebarWidth / conduit.topH (no backend
// state.json schema change). Default for any project not listed is expanded.
const COLLAPSED_KEY = "conduit.collapsedProjects";

function loadCollapsed(): Set<string> {
  try {
    const arr = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function persistCollapsed(projectId: string, collapsed: boolean): void {
  const ids = loadCollapsed();
  if (collapsed) ids.add(projectId);
  else ids.delete(projectId);
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...ids]));
  } catch {
    /* quota — non-fatal */
  }
}

// ---- Sidebar drag-reorder ----
// The active drag payload lives here (module scope) because dataTransfer contents are
// unreadable during dragover — only on drop — and the indicator needs it on hover.
type SidebarDrag =
  | { kind: "project"; projectId: string }
  | { kind: "product"; productId: string }
  | { kind: "session"; projectId: string; sessionId: string };
let sidebarDrag: SidebarDrag | null = null;

/** Every project under a product, in the stored order. ALL of them, not only the ones this
 *  window shows: a product is dragged whole. */
function membersOf(productId: string): string[] {
  return useStore
    .getState()
    .projects.filter((p) => p.productId === productId)
    .map((p) => p.id);
}

/** Where on a product's head a dragged project is: the top or bottom quarter places it
 *  beside the product, the middle puts it in. */
function dropZone(e: React.DragEvent<HTMLDivElement>): "before" | "into" | "after" {
  const r = e.currentTarget.getBoundingClientRect();
  const t = (e.clientY - r.top) / Math.max(r.height, 1);
  return t < 0.25 ? "before" : t > 0.75 ? "after" : "into";
}

/** A per-product sidebar flag (open/closed, its quiet fold). Storage may be missing or
 *  throw; the default then stands and nothing is remembered. */
function readFlag(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : raw === "1";
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    /* not remembered */
  }
}

/** Insertion index (in the post-removal list) for dropping before/after `targetIdx`. */
function dropIndex(fromIdx: number, targetIdx: number, after: boolean): number {
  const to = after ? targetIdx + 1 : targetIdx;
  return fromIdx < to ? to - 1 : to;
}

/** "before" (top half) or "after" (bottom half) from the pointer position over a row. */
function dropHalf(e: React.DragEvent<HTMLDivElement>): "before" | "after" {
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientY < r.top + r.height / 2 ? "before" : "after";
}

/**
 * Delete a session, with the confirms that make it safe: a louder one while the agent is
 * mid-task, and a separate question about its git worktree.
 *
 * Exported so the canvas can offer the same action rather than growing a second, thinner
 * delete path — the confirms ARE the feature here, and two copies would drift.
 */
export async function deleteSession(
  projects: Project[],
  projectId: string,
  sessionId: string,
  removeSession: (p: string, s: string) => Promise<void>,
) {
  // Resolve synchronously before any await: session path/branch are immutable for a
  // given id, so the projects snapshot can't go stale across the awaits below.
  const found = findSession(projects, sessionId);
  const session = found?.session;
  if (!session) return;
  // Warn louder when the agent is mid-task (deleting hard-kills it; history is still kept).
  const running = useStore.getState().live[sessionId]?.status === "running";
  const prompt = running
    ? `Session "${session.name}" is still working. Delete and stop it?\n\nIts conversation history is kept.`
    : `Delete session "${session.name}"?`;
  if (!(await confirmDialog(prompt))) return;

  if (session.useWorktree && session.worktreePath) {
    // Kill the live processes BEFORE asking anything about the worktree. The agent writes
    // files right up until it dies, so a dirty check taken while it runs — or taken before
    // a confirm the human sits on for a few seconds — is a reading of a directory that no
    // longer exists by the time git looks at it. A stale "clean" means `git worktree
    // remove` runs without --force, refuses ("contains modified or untracked files"), and
    // the session disappears while its worktree stays on disk.
    await invoke("pty_kill", { sessionId }).catch(() => {});
    await invoke("pty_kill_shells", { sessionId }).catch(() => {});
    const dirty = await worktreeIsDirty(session.worktreePath);
    const msg = dirty
      ? `Also remove its git worktree (${session.branch})?\n\nIt has uncommitted changes that will be permanently lost.`
      : `Also remove its git worktree (${session.branch})?\n\nThe branch is kept; only the working copy is removed.`;
    if (await confirmDialog(msg)) {
      try {
        await worktreeRemove(found.project.path, session.worktreePath, dirty);
      } catch (e) {
        console.error("Worktree removal failed:", e);
        // The session is removed below either way, so say where its folder still is: it is
        // the person's own path, and the only way they will find what was left behind.
        tellError(worktreeLeft(session.worktreePath, e), e, "worktree-remove");
      }
    }
  }
  await removeSession(projectId, sessionId);
}

export function Sidebar() {
  const rootChats = useStore((s) => s.rootChats);
  const addRootChat = useStore((s) => s.addRootChat);
  const addProject = useStore((s) => s.addProject);
  const setShowSettings = useStore((s) => s.setShowSettings);
  const profiles = useStore((s) => s.profiles);
  const activeProfileId = useStore((s) => s.activeProfileId);
  const windowProfile = useStore((s) => s.windowProfile);
  // In window mode this sidebar is permanently pinned to ITS OWN window's profile, never
  // the global `activeProfileId` — that field is main's boot-time value and only main
  // may change it (see stampProfileId in store.ts). In switch mode it's the usual active
  // profile. The filter applies HERE (and to selection repair in the store) only. The
  // workspace keeps the full projects array — hidden projects' terminals stay mounted.
  const filterProfileId = WINDOWED ? windowProfile.profileId : activeProfileId;
  const knownProfileIds = useMemo(() => new Set(profiles.map((p) => p.id)), [profiles]);
  const visibleProjects = useVisibleProjects();
  const live = useStore((s) => s.live);
  const selectedProjectId = useStore((s) => s.selectedProjectId);
  // A view over the user's own order: nothing here reorders what is stored.
  const allProjects = useStore((s) => s.projects);
  const products = useStore((s) => s.products);
  const shownProducts = useMemo(
    () =>
      productsToShow(products, allProjects, visibleProjects, (profileId) =>
        inProfile(profileId, filterProfileId, knownProfileIds),
      ),
    [products, allProjects, visibleProjects, filterProfileId, knownProfileIds],
  );
  const { entries, quiet } = useMemo(
    () => arrangeSidebar(visibleProjects, live, selectedProjectId, shownProducts),
    [visibleProjects, live, selectedProjectId, shownProducts],
  );
  const hireAgent = useHireAgent();
  // No engine (not in this build, or it did not start): both "+" are off and say why.
  // Their dialogs would otherwise take a name and a brief before saying it cannot work.
  const agentsProblem = useAgentsProblem();
  const agentsEnabled = useStore((s) => s.agentsEnabled);
  const [connecting, setConnecting] = useState(false);
  const openProductDialog = useStore((s) => s.openProductDialog);
  // The Projects "+" asks which: a project or a product.
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!addMenu) return;
    const close = () => setAddMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("click", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [addMenu]);
  // The same count the Now page's "Needs you" section draws as cards: a session at
  // `needsInput`, or one holding a question or permission (`nowList.needsYouCount`).
  const asks = useStore((s) => s.asks);
  const permissions = useStore((s) => s.permissions);
  const needYou = useMemo(
    () => needsYouCount(visibleProjects, live, heldSessions(Object.values(asks), Object.values(permissions))),
    [visibleProjects, live, asks, permissions],
  );
  // The open tasks that are with you, as the Work page counts them. Empty with agents off.
  const hiddenProjectIds = useMemo(() => hiddenIds(allProjects, visibleProjects), [allProjects, visibleProjects]);
  const withMe = useMyOpenTasks(hiddenProjectIds).length;
  const globalView = useStore((s) => s.globalView);
  const pluginRows = usePoint("sidebarItems");
  const pluginStatus = usePoint("statusItems");
  const route = useRoute();
  const openGlobalView = useStore((s) => s.openGlobalView);
  const setPalette = useStore((s) => s.setPalette);
  const openStart = useMemo(() => openReposStart(entries), [entries]);
  const [quietOpen, setQuietOpen] = useState(readQuietOpen);
  const toggleQuiet = () =>
    setQuietOpen((open) => {
      writeQuietOpen(!open);
      return !open;
    });
  const visibleChats = useMemo(
    () => rootChats.filter((c) => inProfile(c.profileId, filterProfileId, knownProfileIds)),
    [rootChats, filterProfileId, knownProfileIds],
  );
  // The SELECTED session's agent (not the one in front), so the ambient status keeps its
  // agent on the canvas and the board instead of falling back to Claude.
  const selectedAgent = useStore((s) => {
    const id = selectedSessionId(s);
    if (!id) return "claude" as const;
    return findSession(s.projects, id)?.session.agent ?? "claude";
  });
  const showClaudeAmbient = selectedAgent === "claude";

  async function pickProject() {
    const dir = await open({
      directory: true,
      multiple: false,
      title: "Add Project",
    });
    if (typeof dir === "string") await addProject(dir);
  }

  // The first-steps list on Now asks for the picker by name; it is owned here.
  const addProjectAsked = useStore((s) => s.pendingCommand?.kind === "add-project");
  const clearCommand = useStore((s) => s.clearCommand);
  useEffect(() => {
    if (!addProjectAsked) return;
    clearCommand();
    void pickProject();
    // pickProject is recreated each render and reads only stable store actions.
  }, [addProjectAsked, clearCommand]);

  return (
    <div className="sidebar">
      <div className="drag-region" data-tauri-drag-region />
      {showClaudeAmbient && <ClaudeStatusWarning />}
      <div className="sidebar-scroll">
        <button className="sidebar-find" onClick={() => setPalette("commands")}>
          <span>Find or jump</span>
          <kbd>{FIND_SHORTCUT}</kbd>
        </button>
        <div className="nav-rows">
          <NavRow
            label="Now"
            icon={<NowIcon size={13} />}
            selected={globalView === "now"}
            onSelect={() => openGlobalView("now")}
            trailing={
              needYou > 0 && (
                <span
                  className="nav-count needs"
                  title={`${needYou} ${needYou === 1 ? "session needs" : "sessions need"} you`}
                >
                  {needYou}
                </span>
              )
            }
          />
          <NavRow
            label="Work"
            icon={<BoardIcon size={13} />}
            selected={globalView === "work"}
            onSelect={() => openGlobalView("work")}
            trailing={
              withMe > 0 && (
                <span className="nav-count" title={workCountTitle(withMe)}>
                  {withMe}
                </span>
              )
            }
          />
          <NavRow
            label="Docs"
            icon={<FileIcon size={13} />}
            selected={globalView === "docs"}
            onSelect={() => openGlobalView("docs")}
          />
          {pluginRows.map((entry) => (
            <NavRow
              key={entry.id}
              label={entry.label}
              icon={
                entry.icon ? (
                  <PluginSlot pluginId={entry.pluginId} what={"sidebar-icon:" + entry.id}>
                    {entry.icon}
                  </PluginSlot>
                ) : (
                  <FileIcon size={13} />
                )
              }
              selected={sidebarItemSelected(entry, route)}
              onSelect={() => {
                try {
                  entry.onSelect();
                } catch (e) {
                  reportPluginError(entry.pluginId, "sidebar:" + entry.id, e);
                }
              }}
            />
          ))}
        </div>
        <SectionLabel addTitle="New room" onAdd={() => void addRootChat()}>
          Rooms
        </SectionLabel>
        <div className="hq-list">
          {visibleChats.map((c) => (
            <RootChatRow key={c.id} chat={c} />
          ))}
        </div>
        {/* Hired agents: their own chats, with schedules (src/agents, Rooms' screens on
            Rooms' engine). Both sections go when agents are switched off (Settings,
            General): nothing here then asks for the engine, so nothing starts it. */}
        {agentsEnabled && (
          <>
        <SectionLabel addTitle="Hire an agent" onAdd={hireAgent} offBecause={agentsProblem}>
          Agents
        </SectionLabel>
        <AgentsSection />
        {/* Services you connected (Sentry, Linear, ...): each is a chat, as an agent is.
            The same services are switched on for coding agents under Settings, MCP
            servers; servers you add by hand live only there. */}
        <SectionLabel addTitle="Connect a service" onAdd={() => setConnecting(true)} offBecause={agentsProblem}>
          Services
        </SectionLabel>
        <ServicesSection />
          </>
        )}
        <SectionLabel
          addTitle="Add a project or a product"
          onAdd={(e) => {
            // Our own click must not reach the window listener that closes this menu.
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            setAddMenu({ x: r.left, y: r.bottom + 2 });
          }}
        >
          Projects
        </SectionLabel>
        {/* Keyed by project id, so a row that moves into or out of Quiet keeps its own
            state (an open rename, its collapse) instead of being rebuilt. */}
        {entries.map((e, i) =>
          e.kind === "product" ? (
            <ProductBlock key={e.product.id} entry={e} />
          ) : (
            // A line between the products and the loose repos.
            <div key={e.project.id} className={i === openStart ? "open-repos-start" : undefined}>
              <ProjectBlock project={e.project} status={e.status} />
            </div>
          ),
        )}
        {quiet.length > 0 && (
          <div className={`quiet-fold ${entries.length === 0 ? "alone" : ""}`}>
            <button
              className="quiet-toggle"
              aria-expanded={quietOpen}
              title="Projects with nothing running"
              onClick={toggleQuiet}
            >
              <span>Quiet</span>
              <span className="quiet-count">{quiet.length}</span>
              <ChevronRightIcon
                size={12}
                className={`project-chevron ${quietOpen ? "expanded" : ""}`}
              />
            </button>
            {quietOpen &&
              quiet.map((p) => <ProjectBlock key={p.id} project={p} status="idle" />)}
          </div>
        )}
      </div>
      <UsagePanel />
      {pluginStatus.length > 0 && (
        <div className="plugin-status tw:flex tw:flex-wrap tw:gap-2 tw:px-3 tw:py-1">
          {pluginStatus.map((entry) => (
            <PluginSlot key={entry.id} pluginId={entry.pluginId} what={"status:" + entry.id}>
              <entry.component />
            </PluginSlot>
          ))}
        </div>
      )}
      <div className="add-bar">
        <button onClick={pickProject}>
          <FolderPlusIcon size={12} />
          <span>Add Project</span>
        </button>
        {showClaudeAmbient && <ClaudeStatusPill />}
        <button className="settings-btn" title="Settings" onClick={() => setShowSettings(true)}>⚙</button>
        <ThemeSwitcher />
      </div>
      <ProfileBar />
      <SessionContextMenu />
      <ProductDialog />
      <ConnectDialog
        open={connecting}
        onClose={() => setConnecting(false)}
        onConnected={(service) => {
          setConnecting(false);
          openGlobalView(`agent:${service.id}`);
        }}
      />
      {addMenu && (
        <div
          className="context-menu"
          style={{ left: addMenu.x, top: addMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              setAddMenu(null);
              void pickProject();
            }}
          >
            Add project
          </button>
          <button
            onClick={() => {
              setAddMenu(null);
              openProductDialog(null);
            }}
          >
            New product
          </button>
        </div>
      )}
    </div>
  );
}

const FIND_SHORTCUT = isMacPlatform(
  typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent,
)
  ? "\u2318K"
  : "Ctrl K";

/** The Quiet fold's open state: a sidebar preference, like the collapsed-projects list.
 *  Storage can be missing or throw (private window, blocked site data); the fold then
 *  starts closed and simply does not remember. */
function readQuietOpen(): boolean {
  try {
    return parseQuietOpen(localStorage.getItem(QUIET_OPEN_KEY));
  } catch {
    return false;
  }
}

function writeQuietOpen(open: boolean): void {
  try {
    localStorage.setItem(QUIET_OPEN_KEY, open ? "1" : "0");
  } catch {
    /* not remembered */
  }
}

/** One of the global rows at the top of the sidebar (Now, Work, Docs). */
function NavRow({
  label,
  icon,
  selected,
  onSelect,
  trailing,
}: {
  label: string;
  icon: React.ReactNode;
  selected: boolean;
  onSelect: () => void;
  trailing?: React.ReactNode;
}) {
  return (
    <button className={`nav-row ${selected ? "selected" : ""}`} onClick={onSelect}>
      <span className="nav-icon">{icon}</span>
      <span className="name">{label}</span>
      {trailing}
    </button>
  );
}

/** A section heading with the "+" that makes what the section holds. */
function SectionLabel({
  children,
  addTitle,
  onAdd,
  offBecause,
}: {
  children: React.ReactNode;
  addTitle: string;
  onAdd: (e: React.MouseEvent<HTMLButtonElement>) => void;
  /** Set when the "+" cannot work right now: it is drawn off and its tooltip is this. */
  offBecause?: string | null;
}) {
  const off = !!offBecause;
  return (
    <div className="section-label">
      <span>{children}</span>
      {/* aria-disabled, not disabled: WebKit shows no tooltip on a disabled button, and
          the tooltip is where the reason is. */}
      <button
        className="section-add"
        title={off ? `${addTitle}: not available. ${offBecause}` : addTitle}
        aria-label={addTitle}
        aria-disabled={off || undefined}
        onClick={(e) => {
          if (!off) onAdd(e);
        }}
      >
        <PlusIcon size={12} />
      </button>
    </div>
  );
}

/** The profile selector row (below the settings row): a dropdown over the known
 *  profiles plus the implicit Default, and a `+` that flips to an inline name input —
 *  window.prompt is unreliable in WKWebView, and the inline input matches the rename
 *  idiom used everywhere else in this sidebar. */
function ProfileBar() {
  const profiles = useStore((s) => s.profiles);
  const activeProfileId = useStore((s) => s.activeProfileId);
  const windowProfile = useStore((s) => s.windowProfile);
  const setActiveProfile = useStore((s) => s.setActiveProfile);
  const addProfile = useStore((s) => s.addProfile);
  const renameProfile = useStore((s) => s.renameProfile);
  const removeProfile = useStore((s) => s.removeProfile);
  const pushToast = useStore((s) => s.pushToast);
  // "new" and "rename" both swap the dropdown for one text field.
  const [editing, setEditing] = useState<null | "new" | "rename">(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const done = useRef(false);
  const barRef = useRef<HTMLDivElement>(null);

  // In window mode the dropdown reflects THIS window's own pinned profile, never the
  // (main-only) `activeProfileId` -- a secondary window's `activeProfileId` is just
  // main's boot-time value and never changes. In switch mode there is no window
  // identity to speak of, so it falls back to the plain active-profile selector, same as
  // before this feature existed.
  const selected = WINDOWED ? windowProfile.profileId : activeProfileId;
  // A dangling id (its profile was removed under us) renders as Default.
  const current = profiles.find((p) => p.id === selected) ?? null;
  const value = current ? current.id : "";

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!barRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const commit = (name: string) => {
    if (done.current) return;
    done.current = true;
    const mode = editing;
    setEditing(null);
    if (!name.trim()) return;
    if (mode === "new") {
      const problem = profileNameProblem(name, profiles, null);
      if (problem) return pushToast(problem, "error");
      void addProfile(name);
    } else if (mode === "rename" && current && name.trim() !== current.name) {
      void renameProfile(current.id, name).then((problem) => {
        if (problem) pushToast(problem, "error");
      });
    }
  };

  const remove = async () => {
    setMenuOpen(false);
    if (!current) return;
    const st = useStore.getState();
    const known = new Set(st.profiles.map((p) => p.id));
    const projects = st.projects.filter((p) => inProfile(p.profileId, current.id, known)).length;
    const rooms = st.rootChats.filter((c) => inProfile(c.profileId, current.id, known)).length;
    // Where this is being asked from decides what happens to THIS window (Rust
    // `remove_profile`): a window opened for the profile is closed, the main one stays.
    const here = !WINDOWED ? "switch" : windowProfile.isMain ? "main" : "own";
    if (!(await confirmDialog(profileRemovalPrompt(current.name, projects, rooms, here)))) return;
    if (!(await removeProfile(current.id))) pushToast("The profile could not be deleted.", "error");
  };

  return (
    <div className="profile-bar" ref={barRef}>
      {editing ? (
        <input
          className="profile-new-input"
          placeholder="Profile name"
          defaultValue={editing === "rename" ? (current?.name ?? "") : ""}
          aria-label={editing === "rename" ? "Rename profile" : "New profile name"}
          autoFocus
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") commit(e.currentTarget.value);
            else if (e.key === "Escape") {
              e.preventDefault();
              done.current = true;
              setEditing(null);
            }
          }}
          onBlur={(e) => commit(e.currentTarget.value)}
        />
      ) : (
        <Dropdown
          up
          value={value}
          title="Profile — filters which projects and chats the sidebar shows"
          options={[
            { value: "", label: "Default" },
            ...profiles.map((p) => ({ value: p.id, label: p.name })),
          ]}
          onChange={(v) => {
            const target = v || null;
            if (!WINDOWED) {
              void setActiveProfile(target);
              return;
            }
            if (target === windowProfile.profileId) return; // already this window
            openProfileWindow(target);
          }}
        />
      )}
      {/* Rename and delete act on the profile this window shows. Default is built in:
          it is where a deleted profile's projects go, so it has neither. */}
      {!editing && (
        <button
          className="profile-add-btn"
          title={current ? `Rename or delete "${current.name}"` : "Default is built in: it cannot be renamed or deleted"}
          aria-label="Profile actions"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          disabled={!current}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <EllipsisIcon size={12} />
        </button>
      )}
      {menuOpen && current && (
        <div className="context-menu profile-menu" role="menu">
          <button
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              done.current = false;
              setEditing("rename");
            }}
          >
            Rename
          </button>
          <button role="menuitem" className="danger" onClick={() => void remove()}>
            Delete profile
          </button>
        </div>
      )}
      <button
        className="profile-add-btn"
        title={editing ? "Cancel" : "New profile"}
        onClick={() => {
          setMenuOpen(false);
          // Cancel must not be read as "commit" by the field's blur.
          done.current = !!editing;
          setEditing((v) => (v ? null : "new"));
        }}
      >
        <PlusIcon size={12} />
      </button>
    </div>
  );
}

/** Shared by a project's menu and a product's: the curated palette as swatches. The
 *  chosen one is ringed; clicking it again goes back to the automatic colour. */
function ColorSwatches({
  chosen,
  onPick,
}: {
  chosen: string | null | undefined;
  onPick: (color: string | null) => void;
}) {
  return (
    <>
      <div className="context-menu-heading">Color</div>
      <div className="context-swatches">
        {PROJECT_PALETTE.map((c) => {
          const on = chosen === c.value;
          return (
            <button
              key={c.value}
              className={`context-swatch ${on ? "sel" : ""}`}
              style={{ background: c.value }}
              title={on ? `${c.label} (click for automatic)` : c.label}
              aria-label={c.label}
              aria-pressed={on}
              onClick={() => onPick(on ? null : c.value)}
            />
          );
        })}
      </div>
    </>
  );
}

/**
 * A product: a group of projects under one name. Its row carries the most pressing status
 * among its projects; beneath it are the ones with something going on, and the rest wait
 * behind one line.
 *
 * It holds ProjectBlocks, which hold no terminals (those live in the pages), so a
 * project moving in or out of a product rebuilds sidebar rows and nothing else.
 */
function ProductBlock({ entry }: { entry: ProductEntry<Project, Product> }) {
  const { product, status, repos, quietRepos } = entry;
  const openMenu = useStore((s) => s.openMenu);
  const openProductDialog = useStore((s) => s.openProductDialog);
  const moveProjectsBlock = useStore((s) => s.moveProjectsBlock);
  const setProjectProduct = useStore((s) => s.setProjectProduct);
  const autoProjectColors = useStore((s) => s.autoProjectColors);
  const accent = resolveProjectColor(product.id, product.color, autoProjectColors);
  const openKey = `conduit.product.${product.id}.open`;
  const quietKey = `conduit.product.${product.id}.quiet`;
  const [open, setOpen] = useState(() => readFlag(openKey, true));
  const [showQuiet, setShowQuiet] = useState(() => readFlag(quietKey, false));
  const [dragSelf, setDragSelf] = useState(false);
  const [drop, setDrop] = useState<null | "before" | "into" | "after">(null);

  const menuAt = (x: number, y: number) =>
    openMenu({ x, y, kind: "product", projectId: "", productId: product.id });

  /** What a drag over this product's head would do, or null if nothing. */
  const zoneFor = (e: React.DragEvent<HTMLDivElement>) => {
    const src = sidebarDrag;
    if (src?.kind === "project") return dropZone(e);
    // A product goes beside a product, never into one.
    if (src?.kind === "product" && src.productId !== product.id) return dropHalf(e);
    return null;
  };

  return (
    <div
      className={`product-block ${open ? "" : "collapsed"} ${dragSelf ? "dragging" : ""} ${
        drop ? `drop-${drop}` : ""
      }`}
    >
      <div
        className="project-head product-head"
        style={accent ? ({ ["--proj-accent" as string]: accent } as React.CSSProperties) : undefined}
        role="button"
        aria-expanded={open}
        title={open ? "Collapse product" : "Expand product"}
        draggable
        onDragStart={(e) => {
          sidebarDrag = { kind: "product", productId: product.id };
          e.dataTransfer.setData("text/plain", product.id);
          e.dataTransfer.effectAllowed = "move";
          setDragSelf(true);
        }}
        onDragEnd={() => {
          sidebarDrag = null;
          setDragSelf(false);
        }}
        onDragOver={(e) => {
          const zone = zoneFor(e);
          if (!zone) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          setDrop(zone);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
        }}
        onDrop={(e) => {
          const src = sidebarDrag;
          // Recomputed from the event, as in ProjectBlock: WebKit may have cleared `drop`.
          const zone = zoneFor(e);
          setDrop(null);
          if (!src || !zone) return;
          e.preventDefault();
          sidebarDrag = null;
          if (src.kind === "session") return;
          if (src.kind === "project" && zone === "into") {
            void setProjectProduct(src.projectId, product.id);
            return;
          }
          // Beside the product: before its first member or after its last. The dragged
          // rows themselves cannot be the anchor.
          const moving = src.kind === "project" ? [src.projectId] : membersOf(src.productId);
          const mine = membersOf(product.id).filter((id) => !moving.includes(id));
          const anchor = zone === "before" ? mine[0] : mine[mine.length - 1];
          // An empty product has no place in the list to be beside.
          if (anchor === undefined || moving.length === 0) return;
          void moveProjectsBlock(moving, anchor, zone === "after");
          // A project placed beside a product is not in it.
          if (src.kind === "project") {
            const was = useStore.getState().projects.find((p) => p.id === src.projectId)?.productId;
            if (was) void setProjectProduct(src.projectId, null);
          }
        }}
        onClick={() =>
          setOpen((v) => {
            writeFlag(openKey, !v);
            return !v;
          })
        }
        onDoubleClick={(e) => {
          e.stopPropagation();
          openProductDialog(product.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          menuAt(e.clientX, e.clientY);
        }}
      >
        <ChevronRightIcon size={12} className={`project-chevron ${open ? "expanded" : ""}`} />
        <StackIcon size={12} className="folder-icon" />
        <span className="name">{product.name}</span>
        {status !== "idle" && (
          <span className={`project-status ${status}`}>
            <span className={`project-status-dot ${status}`} />
            {STATUS_LABEL[status]}
          </span>
        )}
        <button
          className="menu-btn"
          title="Product actions"
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            menuAt(r.left, r.bottom + 2);
          }}
        >
          <EllipsisIcon size={14} />
        </button>
      </div>
      {open && (
        <div className="product-children">
          {repos.length + quietRepos.length === 0 && (
            <div className="product-empty">No projects yet</div>
          )}
          {repos.map((r) => (
            <ProjectBlock key={r.project.id} project={r.project} status={r.status} groupId={product.id} />
          ))}
          {quietRepos.length > 0 && (
            <button
              className="quiet-toggle product-quiet"
              aria-expanded={showQuiet}
              onClick={() =>
                setShowQuiet((v) => {
                  writeFlag(quietKey, !v);
                  return !v;
                })
              }
            >
              <span>
                {quietRepos.length === 1 ? "1 quiet repo" : `${quietRepos.length} quiet repos`}
              </span>
              <ChevronRightIcon
                size={12}
                className={`project-chevron ${showQuiet ? "expanded" : ""}`}
              />
            </button>
          )}
          {showQuiet &&
            quietRepos.map((p) => (
              <ProjectBlock key={p.id} project={p} status="idle" groupId={product.id} />
            ))}
        </div>
      )}
    </div>
  );
}

/** `groupId` is the product this row is DRAWN under (absent = a loose row). It is what a
 *  project dropped here joins: where a row is dropped is where it lives. */
function ProjectBlock({
  project,
  status,
  groupId = null,
}: {
  project: Project;
  status: ProjectStatus;
  groupId?: string | null;
}) {
  const moveProjectsBlock = useStore((s) => s.moveProjectsBlock);
  const setProjectProduct = useStore((s) => s.setProjectProduct);
  const addSession = useStore((s) => s.addSession);
  const openMenu = useStore((s) => s.openMenu);
  const autoProjectColors = useStore((s) => s.autoProjectColors);
  const accentColor = resolveProjectColor(project.id, project.color, autoProjectColors);
  const reorderProject = useStore((s) => s.reorderProject);
  const startProjectRename = useStore((s) => s.startProjectRename);
  const editing = useStore((s) => s.editingProjectId === project.id);
  const [showNew, setShowNew] = useState(false);
  /** Set when the dialog was asked for with the Conductor option chosen (first steps). */
  const [newAsConductor, setNewAsConductor] = useState(false);
  // The first-steps list on Now asks for this project's dialog by name; it is owned here.
  const newSessionAsked = useStore((s) =>
    s.pendingCommand?.kind === "new-session" && s.pendingCommand.projectId === project.id
      ? s.pendingCommand
      : null,
  );
  const clearCommand = useStore((s) => s.clearCommand);
  useEffect(() => {
    if (!newSessionAsked) return;
    setNewAsConductor(newSessionAsked.conductor);
    setShowNew(true);
    clearCommand();
  }, [newSessionAsked, clearCommand]);
  const [collapsed, setCollapsed] = useState(() => loadCollapsed().has(project.id));
  // Sessions with nothing going on fold away, as quiet projects do one level up. The
  // selector answers a string so this re-renders when the set changes, not on every hook.
  const quietKey = useStore((s) =>
    quietSessionIds(project.sessions, s.live, globalSelectedSessionId(s)).join("\n"),
  );
  const quietIds = useMemo(() => new Set(quietKey ? quietKey.split("\n") : []), [quietKey]);
  const quietFlag = `conduit.project.${project.id}.quietSessions`;
  const [showQuiet, setShowQuiet] = useState(() => readFlag(quietFlag, false));
  const [dragSelf, setDragSelf] = useState(false);
  const [drop, setDrop] = useState<null | "before" | "after">(null);

  const openProjectMenu = (x: number, y: number) =>
    openMenu({ x, y, kind: "project", projectId: project.id });

  const toggleCollapsed = () =>
    setCollapsed((c) => {
      const next = !c;
      persistCollapsed(project.id, next);
      return next;
    });

  // The name opens the project's Lead where the agents engine answered; elsewhere it folds
  // the project, as it always did. The arrow folds either way (leadClick.ts).
  const leadsAvailable = useLeadsAvailable();
  const nameClick = projectNameClick(leadsAvailable);
  const openLead = useStore((s) => s.openLead);
  const leadOpen = useStore((s) => s.selectedRootChatId === null && leadIsOpen(s.globalView, project.id));

  return (
    <div
      className={`project-block ${groupId ? "nested" : ""} ${collapsed ? "collapsed" : ""} ${
        dragSelf ? "dragging" : ""
      } ${drop ? `drop-${drop}` : ""}`}
      onDragOver={(e) => {
        const drag = sidebarDrag;
        // A product may be dropped beside a LOOSE project, never among a product's own.
        const takes =
          (drag?.kind === "project" && drag.projectId !== project.id) ||
          (drag?.kind === "product" && !groupId);
        if (!takes) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDrop(dropHalf(e));
      }}
      onDragLeave={(e) => {
        // Ignore moves into our own children — only clear when truly leaving the block.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
      }}
      onDrop={(e) => {
        const src = sidebarDrag;
        // Recompute the half from the event: on WKWebView, dragleave's relatedTarget is
        // always null (WebKit bug 66547), so the `drop` indicator state may have been
        // spuriously cleared by a child-boundary crossing right before the drop.
        const pos = dropHalf(e);
        setDrop(null);
        if (src?.kind === "product" && !groupId) {
          e.preventDefault();
          sidebarDrag = null;
          const moving = membersOf(src.productId);
          if (moving.length > 0) void moveProjectsBlock(moving, project.id, pos === "after");
          return;
        }
        if (src?.kind !== "project" || src.projectId === project.id) return;
        e.preventDefault();
        sidebarDrag = null;
        const list = useStore.getState().projects;
        // It takes the product of the row it was dropped on (or none, on a loose row).
        const was = list.find((p) => p.id === src.projectId)?.productId ?? null;
        if (was !== groupId) void setProjectProduct(src.projectId, groupId);
        const fromIdx = list.findIndex((p) => p.id === src.projectId);
        const targetIdx = list.findIndex((p) => p.id === project.id);
        if (fromIdx < 0 || targetIdx < 0) return;
        void reorderProject(src.projectId, dropIndex(fromIdx, targetIdx, pos === "after"));
      }}
    >
      <div
        className={`project-head ${leadOpen ? "selected" : ""}`}
        // The project's accent, as a variable rather than a colour on the icon: the same
        // colour the tab badge and the pane edge use when panes hold more than one
        // project. Without this anchor in the sidebar, a coloured badge over there would
        // be a colour with no referent. Null (auto off, nothing chosen) leaves the var
        // unset so the icon falls back to its neutral CSS colour.
        style={
          accentColor
            ? ({ ["--proj-accent" as string]: accentColor } as React.CSSProperties)
            : undefined
        }
        role="button"
        aria-current={leadOpen ? "page" : undefined}
        title={nameClick === "lead" ? "Open this project's Lead" : collapsed ? "Expand project" : "Collapse project"}
        draggable={!editing}
        onDragStart={(e) => {
          sidebarDrag = { kind: "project", projectId: project.id };
          // Some engines (WebKit/Gecko) won't start a drag with an empty data store.
          e.dataTransfer.setData("text/plain", project.id);
          e.dataTransfer.effectAllowed = "move";
          setDragSelf(true);
        }}
        onDragEnd={() => {
          sidebarDrag = null;
          setDragSelf(false);
        }}
        onClick={() => {
          if (editing) return;
          if (nameClick === "lead") openLead(project.id);
          else toggleCollapsed();
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          startProjectRename(project.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openProjectMenu(e.clientX, e.clientY);
        }}
      >
        {/* Its own button, so folding never depends on what the name does. */}
        <button
          type="button"
          className="project-fold"
          aria-label={collapsed ? "Expand project" : "Collapse project"}
          aria-expanded={!collapsed}
          title={collapsed ? "Expand project" : "Collapse project"}
          onClick={(e) => {
            e.stopPropagation();
            toggleCollapsed();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <ChevronRightIcon
            size={12}
            className={`project-chevron ${collapsed ? "" : "expanded"}`}
          />
        </button>
        <FolderIcon size={11} className="folder-icon" />
        {editing ? (
          <ProjectRenameInput projectId={project.id} initial={project.name} />
        ) : (
          <span className="name">{project.name}</span>
        )}
        {/* What the project is doing, readable while collapsed. It is rolled up from the
            same `live` entries the session dots below read, so the two cannot disagree. */}
        {status !== "idle" && !editing && (
          <span className={`project-status ${status}`}>
            <span className={`project-status-dot ${status}`} />
            {STATUS_LABEL[status]}
          </span>
        )}
        <button
          className="menu-btn"
          title="Project actions"
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            openProjectMenu(r.left, r.bottom + 2);
          }}
        >
          <EllipsisIcon size={14} />
        </button>
      </div>
      <div className="session-list">
        {project.sessions
          .filter((s) => !quietIds.has(s.id))
          .map((s) => (
            <SessionRow key={s.id} project={project} session={s} collapsed={collapsed} />
          ))}
        {quietIds.size > 0 && (
          <div className={`session-row-slot ${collapsed ? "collapsed" : ""}`}>
            <button
              className={`quiet-toggle session-quiet ${collapsed ? "collapsed-hidden" : ""}`}
              aria-expanded={showQuiet}
              onClick={() =>
                setShowQuiet((v) => {
                  writeFlag(quietFlag, !v);
                  return !v;
                })
              }
            >
              <span>
                {quietIds.size === 1 ? "1 quiet session" : `${quietIds.size} quiet sessions`}
              </span>
              <ChevronRightIcon
                size={12}
                className={`project-chevron ${showQuiet ? "expanded" : ""}`}
              />
            </button>
          </div>
        )}
        {showQuiet &&
          project.sessions
            .filter((s) => quietIds.has(s.id))
            .map((s) => (
              <SessionRow key={s.id} project={project} session={s} collapsed={collapsed} />
            ))}
        <div className={`session-row-slot ${collapsed ? "collapsed" : ""}`}>
          <button
            className={`new-session ${collapsed ? "collapsed-hidden" : ""}`}
            onClick={() => {
              setNewAsConductor(false);
              setShowNew(true);
            }}
          >
            <PlusIcon size={12} />
            <span>New session</span>
          </button>
        </div>
      </div>
      {showNew && (
        <NewSessionDialog
          projectId={project.id}
          projectPath={project.path}
          hasConductor={project.sessions.some((s) => s.role === "conductor")}
          initialConductor={newAsConductor}
          offerConductor={offersConductor(leadsAvailable, newAsConductor)}
          onCancel={() => setShowNew(false)}
          onCreate={(opts) => {
            setShowNew(false);
            void addSession(project.id, opts);
          }}
        />
      )}
    </div>
  );
}

function SessionRow({
  project,
  session,
  collapsed,
}: {
  project: Project;
  session: Session;
  collapsed: boolean;
}) {
  const selected = useStore((s) => globalSelectedSessionId(s) === session.id);
  const status = useStore((s) => liveState(s.live, session.id).status);
  const activity = useStore((s) => liveState(s.live, session.id).activity);
  const compacting = useStore((s) => liveState(s.live, session.id).compacting);
  const needsKind = useStore((s) => liveState(s.live, session.id).needsKind);
  // A `live` entry exists only once the session has emitted a hook, so its presence IS
  // "this session has started this run" — see glyphStateFor.
  const loaded = useStore((s) => s.live[session.id] !== undefined);
  const diffWaiting = useStore((s) => s.pendingDiffs.some((d) => d.sessionId === session.id));
  const editing = useStore((s) => s.editingSessionId === session.id);
  const selectSession = useStore((s) => s.selectSession);
  const openMenu = useStore((s) => s.openMenu);
  const reorderSession = useStore((s) => s.reorderSession);
  const [dragSelf, setDragSelf] = useState(false);
  const [drop, setDrop] = useState<null | "before" | "after">(null);
  const accounts = useStore((s) => s.accounts);
  const defaultAccounts = useStore((s) => s.defaultAccounts);
  // Which registered account this session resolves to (null = the env default / unconfigured).
  // Only shown once the user actually has accounts, so single-account users see no clutter.
  const accountKeyNow = useMemo(
    () => (accounts.length === 0 ? "default" : resolvedAccountKey(defaultAccounts, project, session)),
    [accounts, defaultAccounts, project, session],
  );
  const accountLabel = useMemo(() => {
    if (accountKeyNow === "default") return null;
    return accounts.find((a) => a.id === accountKeyNow)?.label ?? null;
  }, [accounts, accountKeyNow]);
  // Its folder is not on disk: the session really runs on the normal login.
  const accountMissing = useStore((s) => s.missingAccounts.includes(accountKeyNow));

  // When the project is collapsed, keep "active work" in view: the selected session
  // and any row that shows a live status accessory (running / needs-you / compacting /
  // done). Idle, unselected rows fold away. Same predicate StatusAccessory renders on.
  const hasAccessory =
    status === "needsInput" ||
    compacting ||
    status === "running" ||
    status === "done" ||
    diffWaiting;
  const hidden = collapsed && !selected && !hasAccessory;

  return (
    // The collapse animates the WRAPPER's grid track rather than the row's max-height, so
    // the browser interpolates one grid value instead of relaying the row out on every
    // frame. The row keeps the opacity and the small lift, which are already compositor
    // work. See `.session-row-slot`.
    <div className={`session-row-slot ${hidden ? "collapsed" : ""}`}>
    <div
      className={`session-row ${selected ? "selected" : ""} ${hidden ? "collapsed-hidden" : ""} ${
        dragSelf ? "dragging" : ""
      } ${drop ? `drop-${drop}` : ""} ${session.stopped ? "stopped" : ""}`}
      draggable={!editing}
      onDragStart={(e) => {
        e.stopPropagation();
        sidebarDrag = { kind: "session", projectId: project.id, sessionId: session.id };
        e.dataTransfer.setData("text/plain", session.id);
        // A second, custom type so the WORKSPACE can recognise this drag. Only
        // `dataTransfer.types` is readable during dragover, so advertising the type is the
        // only way the pane overlay can know to appear before the drop happens. Carries the
        // owning project too: dropping into another project's panes borrows the session.
        e.dataTransfer.setData(
          SESSION_DRAG_MIME,
          JSON.stringify({ sessionId: session.id, projectId: project.id }),
        );
        e.dataTransfer.effectAllowed = "move";
        setDragSelf(true);
      }}
      onDragEnd={() => {
        sidebarDrag = null;
        setDragSelf(false);
      }}
      onDragOver={(e) => {
        // Sessions reorder within their own project only (a session's cwd/worktree/
        // transcript are rooted there); a foreign-project drag gets no drop target.
        if (
          sidebarDrag?.kind !== "session" ||
          sidebarDrag.projectId !== project.id ||
          sidebarDrag.sessionId === session.id
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        setDrop(dropHalf(e));
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
      }}
      onDrop={(e) => {
        const src = sidebarDrag;
        // From the event, not `drop` state — see the project-block onDrop note.
        const pos = dropHalf(e);
        setDrop(null);
        if (src?.kind !== "session" || src.projectId !== project.id) return;
        e.preventDefault();
        e.stopPropagation();
        sidebarDrag = null;
        const proj = useStore.getState().projects.find((p) => p.id === project.id);
        if (!proj) return;
        const fromIdx = proj.sessions.findIndex((s) => s.id === src.sessionId);
        const targetIdx = proj.sessions.findIndex((s) => s.id === session.id);
        if (fromIdx < 0 || targetIdx < 0 || fromIdx === targetIdx) return;
        void reorderSession(project.id, src.sessionId, dropIndex(fromIdx, targetIdx, pos === "after"));
      }}
      onClick={() => {
        if (!editing) selectSession(project.id, session.id);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openMenu({
          x: e.clientX,
          y: e.clientY,
          kind: "session",
          projectId: project.id,
          sessionId: session.id,
        });
      }}
    >
      <AgentGlyph
        id={session.agent}
        size={14}
        state={glyphStateFor(status, loaded, compacting)}
      />
      {session.role === "conductor" && (
        <span className="conductor-chip" title="Conductor — orchestrates this project">
          ◆
        </span>
      )}
      {editing ? (
        <RenameInput
          projectId={project.id}
          sessionId={session.id}
          initial={session.name}
        />
      ) : (
        <span className="name">{session.name}</span>
      )}
      {!editing && session.branch && (
        <span className="branch-chip" title={`Worktree: ${session.branch}`}>
          <GitBranchIcon size={11} />
        </span>
      )}
      {!editing && accountLabel && (
        <span
          className={accountMissing ? "account-chip missing" : "account-chip"}
          title={
            accountMissing
              ? `Account: ${accountLabel}. Its folder was not found, so this session runs on your normal login.`
              : `Account: ${accountLabel}`
          }
        >
          {accountLabel}
        </span>
      )}
      {!editing && session.channels?.includes("project") && (
        <span
          className="share-chip"
          title="Shares notes with this project's other sharing sessions (set from the session's menu)"
        >
          shared
        </span>
      )}
      {!editing && <TrustChip session={session} />}
      {!editing && session.agent === "antigravity" && session.autoApprove && (
        // The phone shows the same amber bolt. U+FE0E keeps it a text glyph so it takes the
        // colour instead of rendering as a fixed-colour emoji.
        <span
          className="trust-chip"
          style={{ color: "var(--amber)" }}
          role="img"
          aria-label="Auto-approve is on"
          title="Auto-approve is on: Conduit answers Allow to every request from this session"
        >
          {"⚡︎"}
        </span>
      )}
      {!editing && session.stopped ? (
        // A stopped session has no agent, so there is no live status to show — the chip
        // replaces the accessory rather than sitting next to a misleading idle dot.
        <span className="stopped-chip" title="Stopped — click to relaunch and resume">
          ⏻
        </span>
      ) : (
        <>
          {diffWaiting && (
            <span className="pill-diff" title="Claude is waiting for you to review a diff">
              diff
            </span>
          )}
          <StatusAccessory
            status={status}
            activity={activity}
            compacting={compacting}
            needsKind={needsKind}
          />
        </>
      )}
    </div>
    </div>
  );
}

/** One room (a root chat) row. Reuses the session-row look; no live PTY, so it shows two
 *  states: "a turn is streaming right now", and "a reply arrived while you were elsewhere"
 *  (`rootChatUnread`, cleared when the room is shown). */
function RootChatRow({ chat }: { chat: RootChatMeta }) {
  const selected = useStore((s) => s.selectedRootChatId === chat.id);
  const editing = useStore((s) => s.editingRootChatId === chat.id);
  const running = useStore((s) => !!s.rootChatRunning[chat.id]);
  const unread = useStore((s) => !!s.rootChatUnread[chat.id]);
  const openRootChat = useStore((s) => s.openRootChat);
  const openMenu = useStore((s) => s.openMenu);
  const startRootChatRename = useStore((s) => s.startRootChatRename);

  return (
    <div className="session-row-slot">
      <div
        className={`session-row root-chat-row ${selected ? "selected" : ""} ${unread ? "unread" : ""}`}
        title={unread ? "New reply" : running ? "Working" : undefined}
        onClick={() => {
          if (!editing) void openRootChat(chat.id);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          startRootChatRename(chat.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openMenu({
            x: e.clientX,
            y: e.clientY,
            kind: "rootchat",
            projectId: "",
            rootChatId: chat.id,
          });
        }}
      >
        <HashIcon
          size={13}
          className={`root-chat-glyph ${running ? "running" : ""}`}
        />
        {running && <CircleFilledIcon size={8} className="root-chat-running" />}
        {editing ? (
          <RootChatRenameInput chatId={chat.id} initial={chat.title} />
        ) : (
          <span className="name">{chat.title}</span>
        )}
        {unread && !running && <span className="root-chat-unread" aria-label="New reply" />}
      </div>
    </div>
  );
}

/** Inline editor for a room (root chat) title. Mirrors ProjectRenameInput. */
function RootChatRenameInput({ chatId, initial }: { chatId: string; initial: string }) {
  const renameRootChat = useStore((s) => s.renameRootChat);
  const cancelRootChatRename = useStore((s) => s.cancelRootChatRename);
  const done = useRef(false);

  const commit = (value: string) => {
    if (done.current) return;
    done.current = true;
    void renameRootChat(chatId, value);
  };

  return (
    <input
      className="session-rename-input"
      defaultValue={initial}
      autoFocus
      spellCheck={false}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit(e.currentTarget.value);
        else if (e.key === "Escape") {
          e.preventDefault();
          done.current = true;
          cancelRootChatRename();
        }
      }}
      onBlur={(e) => commit(e.currentTarget.value)}
    />
  );
}

function RenameInput({
  projectId,
  sessionId,
  initial,
}: {
  projectId: string;
  sessionId: string;
  initial: string;
}) {
  const renameSession = useStore((s) => s.renameSession);
  const cancelRename = useStore((s) => s.cancelRename);
  const done = useRef(false);

  const commit = (value: string) => {
    if (done.current) return;
    done.current = true;
    void renameSession(projectId, sessionId, value);
  };

  return (
    <input
      className="session-rename-input"
      defaultValue={initial}
      autoFocus
      spellCheck={false}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit(e.currentTarget.value);
        else if (e.key === "Escape") {
          e.preventDefault();
          done.current = true;
          cancelRename();
        }
      }}
      onBlur={(e) => commit(e.currentTarget.value)}
    />
  );
}

/** Inline editor for a project's display label. Mirrors RenameInput; renames the sidebar
 *  label only, never the directory on disk. */
function ProjectRenameInput({
  projectId,
  initial,
}: {
  projectId: string;
  initial: string;
}) {
  const renameProject = useStore((s) => s.renameProject);
  const cancelProjectRename = useStore((s) => s.cancelProjectRename);
  const done = useRef(false);

  const commit = (value: string) => {
    if (done.current) return;
    done.current = true;
    void renameProject(projectId, value);
  };

  return (
    <input
      className="session-rename-input"
      defaultValue={initial}
      autoFocus
      spellCheck={false}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit(e.currentTarget.value);
        else if (e.key === "Escape") {
          e.preventDefault();
          done.current = true;
          cancelProjectRename();
        }
      }}
      onBlur={(e) => commit(e.currentTarget.value)}
    />
  );
}

/** Trust-boundary badge (Feature 4): a lock for a siloed session in either mode, or a small
 *  clearance tag while private mode is on (`trustChipOf`). */
function TrustChip({ session }: { session: Session }) {
  const privateMode = useStore((s) => s.privateMode);
  const kind = trustChipOf(session, privateMode);
  if (kind === "silo")
    return (
      <span
        className="trust-chip silo"
        title="Siloed — confidential; other agents cannot read this session and it is not streamed to a paired phone"
      >
        🔒
      </span>
    );
  if (kind === "conf")
    return (
      <span className="trust-chip conf" title="Confidential clearance">
        conf
      </span>
    );
  if (kind === "internal")
    return (
      <span className="trust-chip internal" title="Internal clearance">
        int
      </span>
    );
  return null;
}

function StatusAccessory({
  status,
  activity,
  compacting,
  needsKind,
}: {
  status: string;
  activity?: string;
  compacting?: boolean;
  needsKind?: NeedsKind;
}) {
  if (status === "needsInput") {
    const label = needsLabel(needsKind);
    return (
      <span className="pill-needs" title={label.title}>
        {label.text}
      </span>
    );
  }
  if (compacting) return <span className="pill-compacting">compacting</span>;
  if (status === "running")
    return activity ? (
      <span className="pill-activity" title={activity}>
        {activity}
      </span>
    ) : (
      <span className="dot running" />
    );
  if (status === "done")
    return <CircleFilledIcon size={11} className="dot done" />;
  return null;
}

function SessionContextMenu() {
  const menu = useStore((s) => s.menu);
  const pluginMenuEntries = usePoint("contextMenuItems");
  const projects = useStore((s) => s.projects);
  const rootChats = useStore((s) => s.rootChats);
  const closeMenu = useStore((s) => s.closeMenu);
  const startRename = useStore((s) => s.startRename);
  const startProjectRename = useStore((s) => s.startProjectRename);
  const startRootChatRename = useStore((s) => s.startRootChatRename);
  const removeRootChat = useStore((s) => s.removeRootChat);
  const setCenterMode = useStore((s) => s.setCenterMode);
  const boardEnabled = useStore((s) => s.boardEnabled);
  const setProjectColor = useStore((s) => s.setProjectColor);
  const removeSession = useStore((s) => s.removeSession);
  const removeProject = useStore((s) => s.removeProject);
  const openToSide = useStore((s) => s.openToSide);
  // The project whose panes are on screen -- the HOST for a cross-project split.
  const selectedProjectId = useStore((s) => s.selectedProjectId);
  const setSessionTrust = useStore((s) => s.setSessionTrust);
  const accounts = useStore((s) => s.accounts);
  const setSessionAccount = useStore((s) => s.setSessionAccount);
  const missingAccounts = useStore((s) => s.missingAccounts);
  const stopSession = useStore((s) => s.stopSession);
  const toggleKeepRunning = useStore((s) => s.toggleKeepRunning);
  const toggleAutoApprove = useStore((s) => s.toggleAutoApprove);
  const startSession = useStore((s) => s.startSession);
  const stopIdleSessions = useStore((s) => s.stopIdleSessions);
  const pushToast = useStore((s) => s.pushToast);
  const live = useStore((s) => s.live);
  const [accountOpen, setAccountOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const moveSessionToProject = useStore((s) => s.moveSessionToProject);
  const shownProjects = useVisibleProjects();
  const products = useStore((s) => s.products);
  const setProductColor = useStore((s) => s.setProductColor);
  const removeProduct = useStore((s) => s.removeProduct);
  const openProductDialog = useStore((s) => s.openProductDialog);
  const setProjectProduct = useStore((s) => s.setProjectProduct);

  // Reset the inline account expander whenever the menu target changes.
  useEffect(() => {
    setAccountOpen(false);
    setMoveOpen(false);
  }, [menu?.sessionId]);

  useEffect(() => {
    if (!menu) return;
    const close = () => closeMenu();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };
    window.addEventListener("click", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu, closeMenu]);

  if (!menu) return null;

  if (menu.kind === "rootchat") {
    const chatId = menu.rootChatId;
    const chat = rootChats.find((c) => c.id === chatId);
    if (!chatId || !chat) return null;
    return (
      <div
        className="context-menu"
        style={{ left: menu.x, top: menu.y }}
        onClick={(e) => e.stopPropagation()}
      >
        <button onClick={() => startRootChatRename(chatId)}>Rename</button>
        <button
          className="danger"
          onClick={async () => {
            // Close first: the menu must not sit open behind the dialog, and everything
            // the answer needs is already captured.
            closeMenu();
            if (
              await confirmDialog(
                `Delete chat "${chat.title}"?\n\nIts conversation transcript stays on disk and remains searchable.`,
              )
            )
              void removeRootChat(chatId);
          }}
        >
          Delete Chat
        </button>
      </div>
    );
  }

  if (menu.kind === "product") {
    const productId = menu.productId;
    const product = products.find((g) => g.id === productId);
    if (!productId || !product) return null;
    return (
      <div
        className="context-menu project-menu"
        style={{ left: menu.x, top: menu.y }}
        onClick={(e) => e.stopPropagation()}
      >
        <ColorSwatches
          chosen={product.color}
          onPick={(color) => {
            void setProductColor(productId, color);
            closeMenu();
          }}
        />
        <button onClick={() => openProductDialog(productId)}>Name and projects</button>
        <div className="context-menu-sep" />
        <button
          className="danger"
          onClick={async () => {
            closeMenu();
            if (
              await confirmDialog(
                `Remove product "${product.name}"?\n\nOnly the group goes. Its projects and their sessions stay.`,
              )
            )
              void removeProduct(productId);
          }}
        >
          Remove product
        </button>
      </div>
    );
  }

  if (menu.kind === "project") {
    const project = projects.find((p) => p.id === menu.projectId);
    // A product id that names nothing is "no product": that is how the row is drawn.
    const inProduct = products.find((g) => g.id === project?.productId)?.id ?? null;
    return (
      <div
        className="context-menu project-menu"
        style={{ left: menu.x, top: menu.y }}
        onClick={(e) => e.stopPropagation()}
      >
        <ColorSwatches
          chosen={project?.color}
          onPick={(color) => {
            void setProjectColor(menu.projectId, color);
            closeMenu();
          }}
        />
        {/* The way to the project's own page. Where a Lead is available the name opens
            the Lead, and a project with no session row had no click that showed its panes. */}
        <button
          onClick={() => {
            useStore.getState().selectProject(menu.projectId);
            closeMenu();
          }}
          title="Show this project's panes"
        >
          Open project
        </button>
        <button onClick={() => startProjectRename(menu.projectId)}>Rename</button>
        {boardEnabled && (
          <button
            onClick={() => {
              // One navigation: the board route selects the project too. (Selecting it
              // first, then switching mode, made two history entries.)
              setCenterMode(menu.projectId, "board");
              closeMenu();
            }}
          >
            Open board
          </button>
        )}
        <button
          onClick={() => {
            void stopIdleSessions(menu.projectId).then((n) => {
              pushToast(
                n === 0
                  ? "No idle sessions to stop."
                  : `Stopped ${n} idle session${n === 1 ? "" : "s"}.`,
              );
            });
            closeMenu();
          }}
          title="Free memory: shut down every session here that isn't mid-task. Their conversations are kept."
        >
          Stop idle sessions
        </button>
        {products.length > 0 && (
          <>
            <div className="context-menu-sep" />
            <div className="context-menu-heading">Product</div>
            {products.map((g) => (
              <button
                key={g.id}
                className={inProduct === g.id ? "sel" : ""}
                onClick={() => {
                  void setProjectProduct(menu.projectId, g.id);
                  closeMenu();
                }}
              >
                {inProduct === g.id ? "✓ " : ""}
                {g.name}
              </button>
            ))}
            {inProduct && (
              <button
                onClick={() => {
                  void setProjectProduct(menu.projectId, null);
                  closeMenu();
                }}
              >
                No product
              </button>
            )}
          </>
        )}
        <PluginMenuItems
          items={menuItemsFor(pluginMenuEntries, { kind: "project", projectId: menu.projectId })}
          target={{ kind: "project", projectId: menu.projectId }}
          close={closeMenu}
        />
        <div className="context-menu-sep" />
        <button
          className="danger"
          onClick={async () => {
            const projectId = menu.projectId;
            closeMenu();
            if (
              project &&
              (await confirmDialog(
                `Remove project "${project.name}" from Conduit?\n\nThis closes its sessions. Your files are not deleted.`,
              ))
            )
              void removeProject(projectId);
          }}
        >
          Remove Project
        </button>
      </div>
    );
  }

  if (!menu.sessionId) return null;
  const sid = menu.sessionId;
  const menuSession = findSession(projects, sid)?.session;
  // Accounts eligible for this session's agent (empty = don't show the Account entry, so
  // single-account users' menu is unchanged).
  const eligibleAccounts = menuSession
    ? accounts.filter((a) => a.agents.includes(menuSession.agent))
    : [];
  const accountLabel = menuSession?.accountId
    ? accounts.find((a) => a.id === menuSession.accountId)?.label ?? null
    : null;
  const siloed = !!menuSession?.silo;
  const toggleSensitive = () => {
    if (menuSession) {
      void setSessionTrust(
        sid,
        siloed
          ? {
              clearance: "public",
              silo: false,
              localOnly: false,
              channels: [],
              modelTier: null,
              effort: null,
            }
          : {
              clearance: "confidential",
              silo: true,
              localOnly: true,
              channels: menuSession.channels ?? [],
              modelTier: menuSession.modelTier ?? null,
              effort: menuSession.effort ?? null,
            },
      );
    }
    closeMenu();
  };
  // SPEC-F: a custom/manual session is cut off from the board by default (no fleet MCP, no board access
  // at all) -- this is the one opt-in toggle that joins it to the project's mailbox, still
  // scoped to that one project. Full-overwrite semantics on set_session_trust mean every
  // other trust field must be resent unchanged, same as toggleSensitive above.
  // Isolated (memory addendum 1): the session reads nothing but its own work. Sent alone
  // (`isolated`), every other mark resent unchanged; Rust refuses a Conductor or a session
  // with no worktree, and the store shows its sentence.
  const offer = menuSession ? isolationOffer(menuSession) : { show: false };
  const toggleIsolated = () => {
    if (menuSession) {
      const on = !menuSession.isolated;
      const target = menuSession;
      void setSessionTrust(sid, {
        clearance: target.clearance ?? "public",
        silo: target.silo ?? false,
        localOnly: target.localOnly ?? false,
        channels: target.channels ?? [],
        modelTier: target.modelTier ?? null,
        effort: target.effort ?? null,
        isolated: on,
      }).then(() => {
        const st = useStore.getState();
        if (!!findSession(st.projects, sid)?.session.isolated === on) {
          st.pushToast(isolationNotice(target.name, on), "info");
        }
      });
    }
    closeMenu();
  };
  const sharedInProject = !!menuSession?.channels?.includes("project");
  const toggleShareInProject = () => {
    if (menuSession) {
      const channels = sharedInProject
        ? (menuSession.channels ?? []).filter((c) => c !== "project")
        : [...(menuSession.channels ?? []), "project"];
      void setSessionTrust(sid, {
        clearance: menuSession.clearance ?? "public",
        silo: menuSession.silo ?? false,
        localOnly: menuSession.localOnly ?? false,
        channels,
        modelTier: menuSession.modelTier ?? null,
        effort: menuSession.effort ?? null,
      });
      // Rust reads the switch at spawn, so say when it takes hold, and offer the restart
      // only where it costs nothing (between turns).
      const target = menuSession;
      const projectId = menu.projectId;
      void invoke<boolean>("pty_is_running", { sessionId: sid })
        .catch(() => false)
        .then((hasProcess) => {
          const st = useStore.getState();
          const timing = shareTiming({
            stopped: !!target.stopped,
            hasProcess,
            status: st.live[sid]?.status,
          });
          st.pushToast(
            shareNotice(target.name, !sharedInProject, timing),
            "info",
            timing === "offer-restart"
              ? { label: "Restart now", run: () => void useStore.getState().restartSession(projectId, sid) }
              : undefined,
          );
        });
    }
    closeMenu();
  };
  return (
    <div
      className="context-menu"
      style={{ left: menu.x, top: menu.y }}
      onClick={(e) => e.stopPropagation()}
    >
      <button onClick={() => startRename(sid)}>Rename</button>
      <button
        onClick={() => {
          openToSide(menu.projectId, { kind: "session", ref: sid });
          closeMenu();
        }}
      >
        Open to the Side
      </button>
      {/* Cross-project split. Only offered when the session is NOT in the project you are
          looking at -- otherwise it is the button above with extra words. `projectId` on
          the tab is what makes the pane borrow this session rather than move it: the
          session stays in its own project, its own sidebar row and its own layout. */}
      {selectedProjectId && selectedProjectId !== menu.projectId && (
        <button
          onClick={() => {
            openToSide(selectedProjectId, {
              kind: "session",
              ref: sid,
              projectId: menu.projectId,
            });
            closeMenu();
          }}
          title={`Show this session beside ${
            projects.find((p) => p.id === selectedProjectId)?.name ?? "the open project"
          }'s sessions`}
        >
          Open beside {projects.find((p) => p.id === selectedProjectId)?.name ?? "current project"}
        </button>
      )}
      <button
        onClick={async () => {
          if (!menuSession) return;
          const projectId = menu.projectId;
          closeMenu();
          if (menuSession.stopped) {
            void startSession(projectId, sid);
          } else {
            if (
              live[sid]?.status === "running" &&
              !(await confirmDialog(
                `"${menuSession.name}" is still working. Stop it?\n\nIts conversation is kept — starting it again resumes where it left off.`,
              ))
            ) {
              return;
            }
            void stopSession(projectId, sid);
          }
        }}
        title={
          menuSession?.stopped
            ? "Relaunch this session and resume its conversation"
            : "Shut down this session's agent and free its memory. Its conversation, history and scrollback are kept."
        }
      >
        {menuSession?.stopped ? "Start session" : "Stop session"}
      </button>
      {menuSession?.agent === "claude" && (
        <button
          onClick={() => {
            // Bring the session forward first: the review covers ITS terminal.
            const st = useStore.getState();
            st.selectSession(menu.projectId, menuSession.id);
            st.setTurnReview(menuSession.id);
            closeMenu();
          }}
          title="See every file this session changed since your last prompt"
        >
          Review last turn
        </button>
      )}
      {menuSession && (
        <button
          onClick={() => {
            toggleKeepRunning(menuSession.id);
            closeMenu();
          }}
          title="Never stop this session automatically after its agent finishes. Use it for an agent waiting on something Conduit cannot see, like a remote job."
        >
          {menuSession.keepRunning ? "✓ Keep running (no auto-stop)" : "Keep running (no auto-stop)"}
        </button>
      )}
      {menuSession?.agent === "antigravity" && (
        <button
          onClick={async () => {
            // Turning it ON hands every command and file edit a blanket yes, so it asks first;
            // turning it off only restores the prompts and needs no confirmation.
            closeMenu();
            if (
              !menuSession.autoApprove &&
              !(await confirmDialog(
                `Auto-approve every request from "${menuSession.name}"?\n\nConduit will answer Allow to each command and file edit this Antigravity session asks for, without showing you the request.`,
              ))
            ) {
              return;
            }
            toggleAutoApprove(menuSession.id);
          }}
          title="Conduit answers every permission request from this Antigravity session with Allow, commands and file edits included. Antigravity's own auto mode still asks, so Conduit answers for it."
        >
          {menuSession.autoApprove ? "✓ Auto-approve requests" : "Auto-approve requests"}
        </button>
      )}
      <button onClick={toggleSensitive} title="Silo this session: no other agent can read it">
        {siloed ? "Clear sensitive mark" : "Mark sensitive (silo)"}
      </button>
      {offer.show && (
        <button
          onClick={toggleIsolated}
          disabled={!!offer.disabled}
          title={offer.disabled ?? `Reads only its own work. ${ISOLATION_CAVEAT}`}
        >
          {menuSession?.isolated ? "✓ Isolated" : "Isolate (reads only its own work)"}
        </button>
      )}
      <button
        onClick={toggleShareInProject}
        title="Join this project's horizontal mailbox: post/read short data-only notes with other opted-in sessions via fleet_note/fleet_inbox"
      >
        {shareMenuLabel(sharedInProject)}
      </button>
      {eligibleAccounts.length > 0 && (
        <>
          <button
            onClick={() => setAccountOpen((v) => !v)}
            title="Run this session under a specific account (applies on next launch)"
          >
            Account{accountLabel ? `: ${accountLabel}` : ""} {accountOpen ? "▾" : "▸"}
          </button>
          {accountOpen && (
            <div className="context-submenu">
              <button
                className={!menuSession?.accountId ? "sel" : ""}
                onClick={() => {
                  void setSessionAccount(sid, null);
                  closeMenu();
                }}
              >
                {!menuSession?.accountId ? "✓ " : ""}Use project / global default
              </button>
              {eligibleAccounts.map((a) => (
                <button
                  key={a.id}
                  className={menuSession?.accountId === a.id ? "sel" : ""}
                  disabled={missingAccounts.includes(a.id) && menuSession?.accountId !== a.id}
                  title={missingAccounts.includes(a.id) ? `${a.configDir} was not found` : undefined}
                  onClick={() => {
                    void setSessionAccount(sid, a.id);
                    closeMenu();
                  }}
                >
                  {menuSession?.accountId === a.id ? "✓ " : ""}
                  {accountOptionLabel(a.label, missingAccounts.includes(a.id))}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {menuSession &&
        (() => {
          // Same rules as the agents' `session_move` tool; Rust decides again at the call.
          const why = moveRefusal(menuSession);
          const from = findSession(projects, sid)?.project;
          const targets = from ? moveTargets(shownProjects, from.id) : [];
          const off = why ?? (targets.length === 0 ? "There is no other project to move it to." : null);
          return (
            <>
              <button
                disabled={!!off}
                title={off ?? "Move this session, with its conversation, to another project"}
                onClick={() => setMoveOpen((v) => !v)}
              >
                Move to project {moveOpen ? "▾" : "▸"}
              </button>
              {moveOpen && !off && (
                <div className="context-submenu">
                  {targets.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => {
                        closeMenu();
                        void moveSessionToProject(sid, p.id).then((refused) =>
                          pushToast(
                            refused ?? `Moved ${menuSession.name} to ${p.name}. It is still stopped.`,
                            refused ? "error" : "info",
                          ),
                        );
                      }}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              )}
            </>
          );
        })()}
      <button
        onClick={() => {
          const found = findSession(projects, sid);
          if (found)
            void openInVscode(
              effectiveDirOf(found.project, found.session, useStore.getState().sessionDirs),
            );
          closeMenu();
        }}
      >
        Open in VS Code
      </button>
      <PluginMenuItems
        items={menuItemsFor(pluginMenuEntries, { kind: "session", projectId: menu.projectId, sessionId: sid })}
        target={{ kind: "session", projectId: menu.projectId, sessionId: sid }}
        close={closeMenu}
      />
      <button
        className="danger"
        onClick={() => {
          void deleteSession(projects, menu.projectId, sid, removeSession);
          closeMenu();
        }}
      >
        Delete
      </button>
    </div>
  );
}
