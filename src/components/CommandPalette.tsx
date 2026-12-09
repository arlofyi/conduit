import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { type Command, rankCommands } from "../commands";
import { activeGroup, findSession, liveState, useStore } from "../store";
import { paletteSettingsRows } from "../settingsNav";
import { list as listExtensions } from "../extensions/registry";
import { commandFailedLine, runCommand } from "../plugins/app/runCommand";
import { reportError } from "../reportError";
import { router } from "../router/history";
import { pageKindOf } from "../shortcutScope";

const RESULT_LIMIT = 60;
/** Past conversations are a slower, wider search — fewer rows, and only once typing settles. */
const TRANSCRIPT_LIMIT = 8;
const TRANSCRIPT_DEBOUNCE_MS = 220;
/** Below this a query matches half the corpus and the rows are noise. */
const TRANSCRIPT_MIN_QUERY = 3;
/** The one section that keeps its heading even under an active query. */
const TRANSCRIPT_SECTION = "Past conversations";

/** Mirrors Rust `transcript_index::TranscriptHit`. */
interface TranscriptHit {
  sessionId: string;
  title: string;
  snippet: string;
  cwd: string;
  updatedAt: number;
}

/**
 * Every action the palette offers, in the order it shows them when nothing is typed.
 *
 * Built fresh on open rather than memoized across the app's life: the interesting half of
 * this list is sessions and projects, which change constantly, and a palette that offers to
 * switch to a session you closed is worse than one that takes a millisecond to assemble.
 */
function buildCommands(close: () => void): Command[] {
  const st = useStore.getState();
  const out: Command[] = [];
  const act = (id: string, label: string, run: () => void, rest: Partial<Command> = {}) =>
    out.push({ id, label, run: () => { close(); run(); }, ...rest });

  const project = st.projects.find((p) => p.id === st.selectedProjectId) ?? null;
  // Under a room, Now, Docs, an agent's chat or the canvas, `project` is the LAST project,
  // not one on screen (src/shortcutScope.ts). Its rows stay, because a palette is how you
  // get back to it, but each one that changes it says which project it means, and the rows
  // that act on the pane in front are offered only while panes are in front.
  const page = pageKindOf(router.current());
  const onProjectPage = page === "panes" || page === "projectView";
  const inProject = project && !onProjectPage ? ` in ${project.name}` : "";

  // --- Sessions in the open project. First, because switching is the common errand.
  if (project) {
    for (const s of project.sessions) {
      const live = liveState(st.live, s.id);
      const badge =
        live.status === "running"
          ? "running"
          : live.status === "needsInput"
            ? "needs input"
            : live.status === "done"
              ? "done"
              : undefined;
      act(
        `session:${s.id}`,
        s.name,
        () => st.selectSession(project.id, s.id),
        {
          section: onProjectPage ? "Go to session" : `Go to session in ${project.name}`,
          // The branch is searchable because "which session was on the auth branch" is a
          // real way people look for one; the status is a note because nobody hunts for a
          // session by typing "running".
          hint: s.branch ?? undefined,
          note: badge,
        },
      );
    }
  }

  // --- Projects, for jumping between them. Each also gets a "start a session there" row
  // right after it, so searching a project's name offers both errands; ties keep this
  // order, so the jump stays first. The open project has no jump row but keeps the other.
  for (const p of st.projects) {
    if (p.id !== st.selectedProjectId) {
      act(`project:${p.id}`, p.name, () => st.selectProject(p.id), {
        section: "Open project",
        hint: p.path,
      });
    }
    // `addSession` selects the project itself. It carries the same path hint as the jump
    // row on purpose: the matcher scores a row with a path differently from one without,
    // and without it this row outranked the project it belongs to.
    act(`project-new-session:${p.id}`, `${p.name} >> New Session`, () => void st.addSession(p.id), {
      section: "Open project",
      hint: p.path,
      searchOnly: true,
    });
  }

  // --- Work, the task tracker. Offered whatever page shows: both go to the Work page, which
  // says so itself when agents are switched off.
  act("go-work", "Go to Work", () => st.openGlobalView("work"), { section: "View", hint: "tasks" });
  act(
    "work-new-task",
    "Work: new task",
    () => {
      // The Work page opens its quick-add box when it sees this (components/WorkPanel.tsx).
      st.sendCommand({ kind: "new-task" });
      st.openGlobalView("work");
    },
    { section: "View", hint: "task" },
  );

  // --- Project lifecycle.
  act("new-project", "New project…", () => st.setNewProjectDialog("create"), {
    section: "Project",
  });
  act("clone-repo", "Clone repository…", () => st.setNewProjectDialog("clone"), {
    section: "Project",
    hint: "git clone",
  });

  // --- Session lifecycle.
  if (project) {
    act("new-session", `New session${inProject}`, () => void st.addSession(project.id), {
      section: "Session",
    });
    act(
      "new-session-worktree",
      `New session in a worktree${inProject}`,
      () => void st.addSession(project.id, { useWorktree: true }),
      { section: "Session" },
    );
  }

  // --- View.
  if (project) {
    const mode = st.centerMode[project.id] ?? "terminals";
    if (st.boardEnabled) {
      act(
        "view-board",
        onProjectPage && mode === "board" ? "Hide board" : `Show board${inProject}`,
        () =>
          st.setCenterMode(project.id, onProjectPage && mode === "board" ? "terminals" : "board"),
        { section: "View" },
      );
    }
    if (st.continuityViewEnabled) {
      act(
        "view-continuity",
        onProjectPage && mode === "continuity"
          ? "Hide Continuity view"
          : `Show Continuity view${inProject}`,
        () =>
          st.setCenterMode(
            project.id,
            onProjectPage && mode === "continuity" ? "terminals" : "continuity",
          ),
        { section: "View" },
      );
    }
  }
  // Pane rows act on the panes in front, so they exist only on a panes page.
  if (project && page === "panes") {
    act("view-maximize", "Toggle maximized pane", () => st.toggleMaximizeGroup(project.id), {
      section: "View",
    });
    // Panes. A split needs a second tab to split off, so it is offered only then.
    const g = activeGroup(st.layouts[project.id]);
    if (g && g.tabs.length > 1) {
      act("pane-split-right", "Split pane right", () => st.splitActiveTab(project.id, "right"), {
        section: "View",
      });
      act("pane-split-down", "Split pane down", () => st.splitActiveTab(project.id, "bottom"), {
        section: "View",
      });
    }
    if ((st.layouts[project.id]?.groups.length ?? 0) > 1) {
      act("pane-join", "Join pane with the one beside it", () => st.joinPane(project.id), {
        section: "View",
      });
      act("pane-even", "Even out all panes", () => st.evenPanes(project.id), { section: "View" });
    }
  }
  // The canvas is the one global surface (⇧⌘C) — not project-scoped like the task board
  // above, so this offers regardless of whether a project is selected.
  if (st.canvasEnabled) {
    act(
      "view-canvas",
      st.canvasOpen ? "Hide canvas" : "Show canvas",
      () => st.setCanvasOpen(!st.canvasOpen),
      { section: "View" },
    );
  }
  act("view-sidebar", st.sidebarCollapsed ? "Show sidebar" : "Hide sidebar", () => st.toggleSidebar(), {
    section: "View",
  });
  act("view-right", st.rightCollapsed ? "Show right panel" : "Hide right panel", () => st.toggleRight(), {
    section: "View",
  });
  act("view-zoom-in", "Zoom in", () => st.setFontZoom(st.fontZoom + 1), { section: "View" });
  act("view-zoom-out", "Zoom out", () => st.setFontZoom(st.fontZoom - 1), { section: "View" });
  act("view-zoom-reset", "Reset zoom", () => st.setFontZoom(0), { section: "View" });

  // --- Settings pages.
  for (const { tab, label } of paletteSettingsRows()) {
    act(
      `settings:${tab}`,
      label,
      () => {
        st.setSettingsTab(tab);
        st.setShowSettings(true);
      },
      { section: "Settings" },
    );
  }

  for (const page of listExtensions("settingsPages")) {
    const tab = `plugin:${page.id}` as const;
    act(
      `settings:${tab}`,
      `Settings: ${page.label.trim() || page.id}`,
      () => {
        st.setSettingsTab(tab);
        st.setShowSettings(true);
      },
      { section: "Settings" },
    );
  }

  // --- Contributions from the extension registry, after the built-ins.
  for (const e of listExtensions("commands")) {
    const { run, order: _order, hotkey: _hotkey, ...rest } = e;
    // A plugin's command may throw or reject: say so, instead of a palette that closed on nothing.
    const failed = (err: unknown) => {
      reportError("error", err, `plugin-command:${e.id}`);
      useStore.getState().pushToast(commandFailedLine(e.label, err), "error");
    };
    out.push({ ...rest, section: e.section ?? "Plugins", run: () => { close(); runCommand(run, failed); } });
  }

  return out;
}

/**
 * ⌘K Command Palette — fuzzy-filter the app's actions and run one.
 *
 * Opened from the native menu rather than a window keydown handler, because it has to work
 * while a terminal has focus and xterm eats key events before the webview sees them.
 */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Snapshot the actions once per open; see buildCommands.
  const commands = useMemo(() => buildCommands(onClose), [onClose]);
  const ranked = useMemo(
    () => rankCommands(query, commands, RESULT_LIMIT),
    [query, commands],
  );

  // Past conversations, searched on a debounce. These are APPENDED rather than re-ranked
  // with the commands: they were already matched against the same query on the backend, and
  // running them through the command matcher would score prose against a subsequence rule
  // built for short labels.
  const [hits, setHits] = useState<TranscriptHit[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (q.length < TRANSCRIPT_MIN_QUERY) {
      setHits([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      void invoke<TranscriptHit[]>("search_transcripts", { query: q, limit: TRANSCRIPT_LIMIT })
        .then((v) => {
          if (alive) setHits(v);
        })
        .catch(() => {});
    }, TRANSCRIPT_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query]);

  const results = useMemo(() => {
    if (hits.length === 0) return ranked;
    const st = useStore.getState();
    const rows: Command[] = hits.map((h) => {
      // A transcript outlives the session record: an old conversation may belong to a
      // session that was deleted, or to a project that is no longer open. Say so on the row
      // instead of offering a jump that would do nothing.
      const found = findSession(st.projects, h.sessionId);
      return {
        id: `transcript:${h.sessionId}`,
        label: h.title || h.sessionId.slice(0, 8),
        section: TRANSCRIPT_SECTION,
        note: found ? h.snippet : "session no longer exists",
        disabled: !found,
        run: () => {
          if (!found) return;
          onClose();
          st.selectSession(found.project.id, found.session.id);
        },
      };
    });
    return [...ranked, ...rows];
  }, [ranked, hits, onClose]);

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => setSel(0), [query]);

  // Keep the selected row in view as the arrow keys walk past the fold.
  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const runAt = (i: number) => {
    const c = results[i];
    if (c && !c.disabled) c.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      runAt(sel);
    }
  };

  let lastSection: string | undefined;

  return (
    <div className="dialog-overlay palette-overlay" onMouseDown={onClose}>
      <div className="palette palette-commands" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="Run a command…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="palette-list" ref={listRef}>
          {results.length === 0 && <div className="palette-empty">No matching command</div>}
          {results.map((c, i) => {
            // Section headings only make sense while the curated order survives; once a
            // query has re-ranked the list, a heading would label a row that no longer
            // belongs under it. Past conversations are the exception: they are appended as
            // a block rather than ranked in, so their heading always tells the truth (and
            // is what explains why prose is suddenly showing up under a command search).
            const showHeading =
                c.section !== lastSection && (!query.trim() || c.section === TRANSCRIPT_SECTION);
            const heading = showHeading ? c.section : undefined;
            lastSection = c.section;
            return (
              <div key={c.id}>
                {heading && <div className="palette-group">{heading}</div>}
                <div
                  data-i={i}
                  className={`palette-row ${i === sel ? "selected" : ""} ${
                    c.disabled ? "disabled" : ""
                  }`}
                  onMouseEnter={() => setSel(i)}
                  onClick={() => runAt(i)}
                >
                  <span className="palette-file">{rowLabel(c, !query.trim())}</span>
                  {c.hint && <span className="palette-cmd-meta">{c.hint}</span>}
                  {c.note && <span className="palette-cmd-note">{c.note}</span>}
                </div>
              </div>
            );
          })}
        </div>
        <div className="palette-foot" aria-hidden>
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>↵</kbd> run
          </span>
          <span>
            <kbd>esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}

/** Under its own heading a row need not repeat it: "Settings: General" reads "General".
 *  Once a query has re-ranked the list the headings are gone, and the full label is what
 *  says where the row belongs. Display only; search still runs over the full label. */
function rowLabel(c: Command, grouped: boolean): string {
  const prefix = `${c.section}: `;
  return grouped && c.section && c.label.startsWith(prefix) ? c.label.slice(prefix.length) : c.label;
}
