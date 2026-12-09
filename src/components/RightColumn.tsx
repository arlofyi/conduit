import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SearchPanel } from "./SearchPanel";
import { invoke } from "@tauri-apps/api/core";
import {
  useStore,
  findSession,
  effectiveDirOf,
  activeSessionIdOf,
  activeGroup,
  type Project,
} from "../store";
import { workspaceSessionIds } from "../pageSessions";
import { GitGraph, type GraphCommit } from "./GitGraph";
import { FileTree } from "./FileTree";
import { ChangesView, type Change } from "./ChangesView";
import { SessionTab } from "./SessionTab";
import { ActivityTab } from "./ActivityTab";
import { useFleetBoard } from "../hooks/useFleetBoard";
import { TerminalsTab, type TerminalsTabHandle } from "./TerminalsTab";
import { ContinuityDetail, type ContinuityRow } from "./ContinuityPanels";
import { supersededMap } from "../continuityFeed";
import { useJobs } from "../hooks/useJobs";
import { jobsForProject, runningJobCount } from "../jobs";
import {
  BOTTOM_TABS,
  TOP_TABS,
  TOP_TAB_IDS,
  activitySegments,
  bottomTabIds,
  shouldFocusShell,
  type TopTab,
  type BottomTab,
  type PluginTabId,
} from "../rightTabs";
import { branchBarLabel } from "../sessionDirRule";
import { projectSubOf } from "../hooks/useSessionDirs";
import { useContinuityFeed } from "../hooks/useContinuityFeed";
import { usePoint } from "../extensions/usePoint";
import { dirsToRelist, realChanges } from "../gitChanges";
import { joinPath } from "../paths";
import { activeTabOr } from "../extensions/select";
import { PluginSlot } from "../plugins/app/PluginSlot";
import { PlusIcon, RefreshIcon } from "./Icons";

// How often to re-read git state so the panel reflects branch switches / commits
// made in the terminal. Fast local reads (rev-parse/status/log); the terminal and
// this panel are visible together, so we can't lean on window focus to refresh.
const GIT_POLL_MS = 2500;

export function RightColumn({
  projects,
  projectId,
}: {
  projects: Project[];
  projectId: string | null;
}) {
  const storedTopTab = useStore((s) => s.topTab);
  const setTopTab = useStore((s) => s.setTopTab);
  const storedBottomTab = useStore((s) => s.bottomTab);
  const setBottomTab = useStore((s) => s.setBottomTab);
  const pluginTabs = usePoint("rightTabs");
  const topPluginTabs = useMemo(() => pluginTabs.filter((t) => t.zone === "top"), [pluginTabs]);
  const bottomPluginTabs = useMemo(() => pluginTabs.filter((t) => t.zone === "bottom"), [pluginTabs]);
  const topTab = activeTabOr(storedTopTab, TOP_TAB_IDS, topPluginTabs, "files");
  useEffect(() => {
    if (topTab !== storedTopTab) setTopTab(topTab as TopTab);
  }, [topTab, storedTopTab, setTopTab]);

  // Continuity's running memory. Availability is decided by the Rust probe: the tabs do not
  // exist until continuity's database is reachable AND has at least one session in it. The
  // poll runs whether or not a feed tab is open, because that first read is what decides
  // whether the tabs can be opened at all.
  useContinuityFeed(projectId, true);
  const feedAvailable =
    useStore((s) => (projectId ? s.continuityFeed[projectId]?.available : false)) ?? false;
  const feedDecisions =
    useStore((s) => (projectId ? s.continuityFeed[projectId]?.decisions : undefined)) ?? [];
  const superseded = useMemo(() => supersededMap(feedDecisions), [feedDecisions]);
  const [detail, setDetail] = useState<ContinuityRow | null>(null);

  // Jobs (`conduit run`). Like the feed tabs, this one does not exist until there is
  // something in it: most projects never start a job, and an always-empty tab is noise.
  const allJobs = useJobs();
  const jobs = useMemo(
    () => (projectId ? jobsForProject(allJobs, projectId, projects) : []),
    [allJobs, projectId, projects],
  );
  const sessionNames = useMemo(
    () => Object.fromEntries(projects.flatMap((p) => p.sessions.map((s) => [s.id, s.name]))),
    [projects],
  );
  // The Activity tab exists only while it has a segment (jobs, or an available feed). If it
  // vanishes while selected, fall back to Terminals rather than rendering a headless panel.
  // What this project's sessions reported to each other (briefs, results, notes).
  const fleet = useFleetBoard(projectId);
  const hasActivity = activitySegments(jobs.length, feedAvailable, fleet.length).length > 0;
  const bottomTab = activeTabOr(
    storedBottomTab,
    bottomTabIds(hasActivity),
    bottomPluginTabs,
    "terminals",
  );
  useEffect(() => {
    if (bottomTab !== storedBottomTab) setBottomTab(bottomTab as BottomTab);
  }, [bottomTab, storedBottomTab, setBottomTab]);
  const runningJobs = runningJobCount(jobs);

  // Focus the bottom shell only when the user deliberately opens the Terminal tab —
  // never when it's merely revealed by switching sessions (that focus belongs to the
  // agent terminal in the center), and never when Terminals is a FALLBACK (a plugin tab
  // whose plugin unloaded, or the Activity tab vanishing): focus must not move with no
  // user action. `prevBottomTab` lags one render behind, so this is true on exactly the
  // render where bottomTab flips to "terminals"; `clickedBottomTab` is the tab the last
  // click asked for, cleared once the tab it named has been reached.
  const prevBottomTab = useRef(bottomTab);
  const clickedBottomTab = useRef<string | null>(null);
  const focusShellOnReveal = shouldFocusShell(
    prevBottomTab.current,
    bottomTab,
    clickedBottomTab.current === bottomTab,
  );
  useEffect(() => {
    prevBottomTab.current = bottomTab;
    clickedBottomTab.current = null;
  }, [bottomTab]);
  const pickBottomTab = (t: BottomTab | PluginTabId) => {
    clickedBottomTab.current = t;
    setBottomTab(t);
  };

  const layout = useStore((s) => (projectId ? s.layouts[projectId] : undefined));
  const sessionDirs = useStore((s) => s.sessionDirs);
  const project = projectId ? projects.find((p) => p.id === projectId) ?? null : null;

  // The right column follows the active group's session *context*. If the active
  // tab is a file (or the group holds only files), fall back to the group's session,
  // then the project's first session — so Files/Git stay visible while viewing a file.
  const ag = activeGroup(layout);
  let activeSessionId = activeSessionIdOf(layout);
  if (!activeSessionId && ag) {
    activeSessionId = ag.tabs.find((t) => t.kind === "session")?.ref ?? null;
  }
  if (!activeSessionId && project) {
    activeSessionId = project.sessions[0]?.id ?? null;
  }
  const selected = activeSessionId ? findSession(projects, activeSessionId) : null;
  const workingDirectory = selected
    ? effectiveDirOf(selected.project, selected.session, sessionDirs)
    : project?.path ?? "";

  // The list is kept WITH the folder it was read in. After a switch to another session the
  // last folder's rows used to stay up until the new read landed (seconds in a slow
  // repository), and a click or a Discard on one then acted on the same relative path in
  // the NEW folder.
  const [changeRead, setChangeRead] = useState<{ dir: string; list: Change[] } | null>(null);
  const changesKnown = changeRead !== null && changeRead.dir === workingDirectory;
  const changes = useMemo(
    () => (changeRead !== null && changeRead.dir === workingDirectory ? changeRead.list : []),
    [changeRead, workingDirectory],
  );
  const bumpDir = useStore((s) => s.bumpDir);
  // The changed paths of the last read, per folder: what `dirsToRelist` compares against.
  const lastPaths = useRef<{ dir: string; paths: string[] } | null>(null);
  const [graph, setGraph] = useState<GraphCommit[]>([]);
  const [branch, setBranch] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  // Last branch we observed, so a checkout made in the terminal can be detected
  // and the file tree reloaded once — without remounting it on every poll tick.
  const lastBranch = useRef<string | null | undefined>(undefined);
  // The dir whose git reads are still in flight. One read is four `git` processes, and in a
  // large or cloud-synced repo that can take longer than GIT_POLL_MS (2.6 s measured on
  // Windows), so without this ticks stack up behind each other and spawn git forever.
  const gitInFlight = useRef<string | null>(null);
  const currentDir = useRef(workingDirectory);
  currentDir.current = workingDirectory;

  // Re-read git state (branch, changes, graph) WITHOUT remounting the file tree.
  // Safe to call on a timer — unlike `refresh`, it never bumps `refreshKey`, so
  // expanded folders survive. The file tree is reloaded only when the branch
  // actually changes (see below), since that's when the file set can differ.
  const refreshGit = useCallback(() => {
    if (!workingDirectory) {
      setChangeRead(null);
      setGraph([]);
      setBranch(null);
      lastBranch.current = undefined;
      return;
    }
    if (gitInFlight.current === workingDirectory) return;
    gitInFlight.current = workingDirectory;
    const dir = workingDirectory;
    // A read that lands after the panel moved to another dir must not paint the old repo.
    const stillCurrent = () => currentDir.current === dir;
    const reads = [
      invoke<Change[]>("git_changes", { dir })
        .then((c) => {
          if (!stillCurrent()) return;
          // Quoted names and `old -> new` become real paths (gitChanges.ts).
          const list = realChanges(c);
          setChangeRead({ dir, list });
          // A path that entered or left the list is a file an agent made, removed or
          // renamed: list those folders of the tree again. Folded-open folders stay open.
          const paths = list.map((x) => x.path);
          const prev = lastPaths.current?.dir === dir ? lastPaths.current.paths : null;
          lastPaths.current = { dir, paths };
          const dirs = dirsToRelist(prev, paths);
          if (dirs === "remount") setRefreshKey((k) => k + 1);
          else for (const d of dirs) bumpDir(d === "" ? dir : joinPath(dir, d));
        })
        .catch(() => stillCurrent() && setChangeRead({ dir, list: [] })),
      invoke<GraphCommit[]>("git_graph", { dir })
        .then((g) => stillCurrent() && setGraph(g))
        .catch(() => stillCurrent() && setGraph([])),
      invoke<string | null>("git_branch", { dir }).then((b) => {
        if (!stillCurrent()) return;
        // Branch changed underfoot (e.g. `git checkout` in the terminal): reload
        // the tree once so it reflects the new branch. Skip the first read
        // (undefined sentinel) and dir switches — those remount the tree anyway.
        if (lastBranch.current !== undefined && lastBranch.current !== b) {
          setRefreshKey((k) => k + 1);
        }
        lastBranch.current = b;
        setBranch(b);
      })
      .catch(() => stillCurrent() && setBranch(null)),
    ];
    void Promise.allSettled(reads).then(() => {
      if (gitInFlight.current === dir) gitInFlight.current = null;
    });
  }, [workingDirectory, bumpDir]);

  // Manual refresh button: full reload, including a file-tree remount.
  const refresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
    refreshGit();
  }, [refreshGit]);

  // Keep git state in sync with branch switches / commits made in the terminal.
  // The terminal and this panel are on screen at once, so focus-based refresh
  // never fires — we poll while the window is visible (mirrors useClaudeAmbient).
  useEffect(() => {
    lastBranch.current = undefined; // new working dir: don't treat first read as a switch
    setGraph([]); // the last folder's history is not this one's
    refreshGit();
    if (!workingDirectory) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer == null) timer = setInterval(refreshGit, GIT_POLL_MS);
    };
    const stop = () => {
      if (timer != null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        refreshGit();
        start();
      }
    };
    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [refreshGit, workingDirectory]);

  // vertical split (top panel height), persisted
  const [topH, setTopH] = useState<number>(() => {
    const saved = Number(localStorage.getItem("conduit.topH"));
    return saved >= 120 ? saved : 340;
  });
  const hRef = useRef(topH);
  const topRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const startVResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const top = topRef.current?.getBoundingClientRect().top ?? 0;
    setDragging(true);
    const onMove = (ev: MouseEvent) => {
      const h = Math.max(120, Math.min(window.innerHeight - 180, ev.clientY - top));
      hRef.current = h;
      setTopH(h);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setDragging(false);
      localStorage.setItem("conduit.topH", String(hRef.current));
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
  };

  const branchLabel = selected
    ? branchBarLabel(
        workingDirectory,
        selected.project.path,
        selected.session.worktreePath ?? null,
        selected.session.branch ?? null,
        branch,
        projectSubOf(selected.project.path),
      )
    : branch ?? "no branch";

  const terminalsRef = useRef<TerminalsTabHandle>(null);

  // The sessions whose shells this column may mount: this project's own and the ones
  // borrowed into its layout. One column per page visit (`PageRightColumn`), so another
  // project's shells are never mounted here; leaving the page detaches these.
  const pageSessions = useMemo(() => {
    const ids = new Set(project?.sessions.map((s) => s.id) ?? []);
    for (const id of workspaceSessionIds(layout)) ids.add(id);
    return ids;
  }, [project, layout]);

  return (
    <div className="right-col">
      {/* TOP PANEL */}
      <div className="panel top-panel" ref={topRef} style={{ height: topH }}>
        <div className="panel-tabs">
          {TOP_TABS.map((t) => (
            <PanelTab
              key={t.id}
              label={t.id === "changes" && changes.length ? `${t.label} ${changes.length}` : t.label}
              active={topTab === t.id}
              onClick={() => setTopTab(t.id)}
            />
          ))}
          {topPluginTabs.map((t) => (
            <PanelTab
              key={t.id}
              label={t.label}
              active={topTab === `plugin:${t.id}`}
              onClick={() => setTopTab(`plugin:${t.id}`)}
            />
          ))}
          <div className="tab-strip-fill" data-tauri-drag-region />
          <button className="panel-action" title="Refresh" onClick={refresh}>
            <RefreshIcon size={12} />
          </button>
        </div>
        <div className="panel-content">
          {!projectId ? (
            <p className="placeholder">No project selected.</p>
          ) : topTab === "files" ? (
            <>
              <div className="branch-bar">⎇ {branchLabel}</div>
              <FileTree
                key={`${workingDirectory}:${refreshKey}`}
                projectId={projectId}
                rootDir={workingDirectory}
              />
            </>
          ) : topTab === "changes" ? (
            <ChangesView
              changes={changes}
              loading={!changesKnown}
              projectId={projectId}
              dir={workingDirectory}
              onDiscarded={refreshGit}
            />
          ) : topTab === "search" ? (
            <SearchPanel key={projectId} projectId={projectId} dir={workingDirectory} />
          ) : topTab === "history" ? (
            <div className="git-host">
              <GitGraph commits={graph} />
            </div>
          ) : (
            topPluginTabs.map((t) =>
              topTab === `plugin:${t.id}` ? (
                <PluginSlot key={t.id} pluginId={t.pluginId} what={`right-tab:${t.id}`}>
                  <t.component projectId={projectId} sessionId={activeSessionId} dir={workingDirectory || null} />
                </PluginSlot>
              ) : null,
            )
          )}
        </div>
      </div>

      <div
        className={`v-resizer ${dragging ? "dragging" : ""}`}
        onMouseDown={startVResize}
      />

      {/* BOTTOM PANEL */}
      <div className="panel bottom-panel">
        <div className="panel-tabs">
          {BOTTOM_TABS.filter((t) => t.id !== "activity" || hasActivity).map((t) => (
            <PanelTab
              key={t.id}
              label={t.id === "activity" && runningJobs > 0 ? `${t.label} ${runningJobs}` : t.label}
              active={bottomTab === t.id}
              onClick={() => pickBottomTab(t.id)}
            />
          ))}
          {bottomPluginTabs.map((t) => (
            <PanelTab
              key={t.id}
              label={t.label}
              active={bottomTab === `plugin:${t.id}`}
              onClick={() => pickBottomTab(`plugin:${t.id}`)}
            />
          ))}
          <div className="tab-strip-fill" data-tauri-drag-region />
          {bottomTab === "terminals" && selected && (
            <button
              className="panel-action"
              title="New shell"
              onClick={() => terminalsRef.current?.addShell(selected.session.id)}
            >
              <PlusIcon size={12} />
            </button>
          )}
        </div>
        <div className="panel-content bottom-content">
          {/* This page's shells stay mounted while the page is: TerminalsTab is never
              conditionally rendered, and hides itself with CSS on the other tabs. */}
          <TerminalsTab
            ref={terminalsRef}
            projects={projects}
            scope={pageSessions}
            activeSessionId={selected ? selected.session.id : null}
            tabActive={bottomTab === "terminals"}
            tabJustOpened={focusShellOnReveal}
          />
          {bottomTab === "session" && (
            <div className="model-host">
              <SessionTab sessionId={activeSessionId} />
            </div>
          )}
          {bottomTab === "activity" && hasActivity && projectId && (
            <ActivityTab
              projectId={projectId}
              jobs={jobs}
              fleet={fleet}
              sessionNames={sessionNames}
              feedAvailable={feedAvailable}
              onOpenRow={setDetail}
            />
          )}
          {bottomTab === "terminals" && !selected && (
            <p className="placeholder" style={{ padding: 12 }}>
              No session selected.
            </p>
          )}
          {bottomPluginTabs.map((t) =>
            bottomTab === `plugin:${t.id}` && projectId ? (
              <PluginSlot key={t.id} pluginId={t.pluginId} what={`right-tab:${t.id}`}>
                <t.component projectId={projectId} sessionId={activeSessionId} dir={workingDirectory || null} />
              </PluginSlot>
            ) : null,
          )}
        </div>
      </div>

      {detail && (
        <ContinuityDetail
          row={detail}
          supersededBy={detail.kind === "decision" ? superseded[detail.value.id] : undefined}
          onClose={() => setDetail(null)}
        />
      )}
    </div>
  );
}

function PanelTab({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button className={`panel-tab ${active ? "active" : ""}`} onClick={onClick}>
      {label}
    </button>
  );
}
