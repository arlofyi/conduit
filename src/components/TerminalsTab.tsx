import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { useStore, type Project, type Session } from "../store";
import { allShells, firstShellId, shellsOf, type Shell } from "../shells";
import {
  closeNeedsConfirm,
  driftTarget,
  isExpanded,
  lastSegment,
  shellRowKey,
  shellsToRemount,
} from "../shellRows";
import { useShells } from "../hooks/useShells";
import { forget } from "../sessionRuntime";
import { TerminalView } from "./Terminal";
import { ChevronRightIcon, CloseIcon } from "./Icons";

/**
 * Per-window, per-run state that must outlive one page visit. The tab unmounts with its
 * page (routing), but a shell's process does not, so what this window knows about a shell
 * stays here, not in component state:
 * - `expanded`: explicit expand/collapse choices (absent = the default, first row open).
 * - `overrides`: "New shell there" directories, fixed for the shell's life. Losing one on a
 *   page change would hand the row the base directory, and the mount would then kill and
 *   respawn the shell there (`terminalMount`'s `respawn-shell`).
 * - `createdHere`: shells THIS window created this run (see `closeNeedsConfirm`).
 */
const kept = {
  expanded: {} as Record<string, boolean>,
  overrides: {} as Record<string, string>,
  createdHere: new Set<string>(),
};

export interface TerminalsTabHandle {
  /** Add a shell to `sessionId`, expand it and focus it. */
  addShell(sessionId: string): void;
}

/**
 * The bottom panel's Terminals tab: the shells of this page's sessions, as an accordion.
 *
 * One instance per page visit (RightColumn under `PageRightColumn`). It renders rows only
 * for `scope` (the page project's sessions and those borrowed into its layout), in
 * `allShells`' stable id order, and mounts a row's TerminalView the first time that row is
 * shown during the visit, then keeps it until the page unmounts. Inside a visit nothing
 * about which session is active, which rows are expanded, what they are called or where the
 * sidebar puts a session may change that order or unmount a mounted row: a TerminalView that
 * moves detaches and re-attaches (its scrollback position and selection are lost). Leaving
 * the page unmounts them all, which only DETACHES: the shells keep running in Rust and the
 * next visit re-attaches. The only kill here is a shell the person closed. The visual order
 * (the session's own list order) is CSS `order`.
 *
 * Mounted by RightColumn unconditionally; `tabActive` hides the whole area with CSS.
 */
export function TerminalsTab({
  projects,
  scope,
  activeSessionId,
  tabActive,
  tabJustOpened,
  ref,
}: {
  projects: Project[];
  /** The sessions whose shells this page may show. */
  scope: ReadonlySet<string>;
  activeSessionId: string | null;
  tabActive: boolean;
  /** True on exactly the render where the person opened the Terminals tab. */
  tabJustOpened: boolean;
  ref?: Ref<TerminalsTabHandle>;
}) {
  const shells = useShells();
  const sessionDirs = useStore((s) => s.sessionDirs);
  const shellBaseDirs = useStore((s) => s.shellBaseDirs);

  /** Explicit expand/collapse choices; absent = the default (first row expanded). Runtime
   *  only, kept across page visits (`kept`). */
  const [expanded, setExpandedState] = useState<Record<string, boolean>>(() => kept.expanded);
  const setExpanded = (f: (e: Record<string, boolean>) => Record<string, boolean>) =>
    setExpandedState((e) => (kept.expanded = f(e)));
  /** "New shell there" directories. Fixed for the shell's life, so Terminal.tsx never
   *  respawns it because the agent moved again. Runtime only, kept across page visits. */
  const [overrides, setOverridesState] = useState<Record<string, string>>(() => kept.overrides);
  const setOverrides = (f: (o: Record<string, string>) => Record<string, string>) =>
    setOverridesState((o) => (kept.overrides = f(o)));
  /** Bumped when a shell is closed, so an id that comes back (`::term`) mounts fresh, and
   *  for every shell of a session started again after a stop. */
  const [gens, setGens] = useState<Record<string, number>>({});
  /** The row that should take focus as it is revealed on this render (expand / add). */
  const [focusId, setFocusId] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const closing = useRef(new Set<string>());
  /** Shells THIS window created during this run (+, "New shell there", the fresh first
   *  shell left after closing the last one). Only these may close without a prompt: any
   *  other shell may be alive in tmux from a previous run without being re-attached. */
  const createdHere = useRef(kept.createdHere);
  /** Shell ids whose TerminalView this visit has mounted (first shown, then kept). */
  const mounted = useRef(new Set<string>());

  // focusOnReveal is read by TerminalView's reveal effect, which (as a child effect) runs
  // before this one: clearing here means the flag covers exactly one render, so a later
  // session switch back to this row does not pull focus.
  useEffect(() => {
    if (focusId !== null) setFocusId(null);
  }, [focusId]);

  const bySession = useMemo(() => {
    const m = new Map<string, { session: Session; project: Project }>();
    for (const p of projects) for (const s of p.sessions) m.set(s.id, { session: s, project: p });
    return m;
  }, [projects]);
  // This page's sessions only. A session that leaves the scope mid-visit (a borrowed tab
  // closed) keeps its rows while one of its shells is mounted, so nothing mounted unmounts
  // before the page does.
  const mountedKey = [...mounted.current].join("\n");
  const sessionIds = useMemo(
    () =>
      [...bySession.keys()].filter(
        (id) =>
          scope.has(id) ||
          shellsOf(shells.map, id).some((sh) => mounted.current.has(sh.id)),
      ),
    // mountedKey stands for the ref's contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bySession, scope, shells.map, mountedKey],
  );

  // A session started again after a stop gets fresh shell rows. The stop retired every one
  // of its shells, and Terminal.tsx does not respawn a shell pane it has already spawned, so
  // the old rows would show a dead terminal. Remounting them (a new generation key) lets each
  // spawn or re-attach on its next reveal. Fires only on a stopped -> started TRANSITION
  // (`shellsToRemount`), never on first sight of a session and never for another session's
  // rows: a remount of a live shell throws away its terminal and scrollback.
  const prevStopped = useRef<Record<string, boolean> | null>(null);
  useEffect(() => {
    const next: Record<string, boolean> = {};
    for (const [id, { session }] of bySession) next[id] = session.stopped === true;
    const prev = prevStopped.current;
    prevStopped.current = next;
    if (prev === null) return;
    const ids = shellsToRemount(prev, next, shells.map);
    if (ids.length === 0) return;
    setGens((g) => {
      const out = { ...g };
      for (const id of ids) out[id] = (out[id] ?? 0) + 1;
      return out;
    });
  }, [bySession, shells.map]);
  // Stable DOM order: sorted by shell id, independent of everything on screen.
  const rows = useMemo(() => allShells(shells.map, sessionIds), [shells.map, sessionIds]);

  const activeList = activeSessionId ? shellsOf(shells.map, activeSessionId) : [];
  const expandedOf = (sessionId: string, shell: Shell) =>
    isExpanded(expanded, shell.id, shellsOf(shells.map, sessionId)[0]?.id === shell.id);
  // Opening the tab focuses the first expanded row of the active session, and only that one.
  const tabFocusId = tabJustOpened
    ? (activeList.find((s) => isExpanded(expanded, s.id, activeList[0]?.id === s.id))?.id ?? null)
    : null;

  const add = (sessionId: string, dir?: string) => {
    const shell = shells.add(sessionId);
    createdHere.current.add(shell.id);
    // Same event handler as the add, so the row mounts with its directory already set and
    // never spawns in the base dir first.
    if (dir !== undefined) setOverrides((o) => ({ ...o, [shell.id]: dir }));
    setExpanded((e) => ({ ...e, [shell.id]: true }));
    setFocusId(shell.id);
  };

  useImperativeHandle(ref, () => ({ addShell: (sessionId: string) => add(sessionId) }));

  const toggle = (sessionId: string, shell: Shell) => {
    const open = !expandedOf(sessionId, shell);
    setExpanded((e) => ({ ...e, [shell.id]: open }));
    if (open) setFocusId(shell.id);
  };

  const close = async (sessionId: string, shell: Shell) => {
    if (closing.current.has(shell.id)) return;
    closing.current.add(shell.id);
    try {
      // A failed check asks rather than closes silently.
      const running = await invoke<boolean>("pty_is_running", { sessionId: shell.id }).catch(
        () => true,
      );
      if (closeNeedsConfirm(createdHere.current.has(shell.id), running)) {
        const ok = await ask(`Close ${shell.name}? Anything running in it will stop.`, {
          title: "Close shell",
          kind: "warning",
          okLabel: "Close",
          cancelLabel: "Cancel",
        }).catch(() => false);
        if (!ok) return;
      }
      // Always kill: after a restart a shell can still live in tmux without being
      // re-attached yet, and closing must leave nothing behind. Awaited, so a re-created
      // `::term` can never re-attach to the PTY being torn down.
      await invoke("pty_kill", { sessionId: shell.id }).catch(() => {});
      // The process is gone: a re-created `::term` starts from "never spawned".
      forget(shell.id);
      mounted.current.delete(shell.id);
      const wasLast = shells.close(sessionId, shell.id);
      createdHere.current.delete(shell.id);
      // The fresh first shell left behind has never been spawned by anyone.
      if (wasLast) createdHere.current.add(firstShellId(sessionId));
      setGens((g) => ({ ...g, [shell.id]: (g[shell.id] ?? 0) + 1 }));
      setOverrides((o) => {
        if (!(shell.id in o)) return o;
        const next = { ...o };
        delete next[shell.id];
        return next;
      });
      setExpanded((e) => {
        const next = { ...e };
        delete next[shell.id];
        // The last shell gives way to a fresh first shell, left collapsed and unspawned
        // until the person expands it.
        if (wasLast) next[firstShellId(sessionId)] = false;
        return next;
      });
      setEditing((cur) => (cur === shell.id ? null : cur));
    } finally {
      closing.current.delete(shell.id);
    }
  };

  return (
    <div className={`terminals-tab ${tabActive ? "" : "is-hidden"}`}>
      {rows.map(({ sessionId, shell }) => {
        const owner = bySession.get(sessionId);
        if (!owner) return null; // unreachable: rows come from bySession's own ids
        const { session, project } = owner;
        const isActive = sessionId === activeSessionId;
        const open = expandedOf(sessionId, shell);
        const override = overrides[shell.id];
        const baseDir = shellBaseDirs[sessionId];
        const dir = override ?? baseDir ?? project.path;
        // Only a shell running in the session's base dir says the agent moved; a "New shell
        // there" shell never does.
        const drift =
          isActive && override === undefined
            ? driftTarget(sessionDirs[sessionId], baseDir, dir)
            : null;
        const order = shellsOf(shells.map, sessionId).findIndex((s) => s.id === shell.id);
        const visible = tabActive && isActive && open;
        // Mounted the first time it is shown during this visit, then kept.
        if (visible) mounted.current.add(shell.id);
        const mountTerm = mounted.current.has(shell.id);
        return (
          <div
            key={shellRowKey(shell.id, gens[shell.id])}
            className={`shell-row${isActive ? "" : " off"}${open ? " expanded" : ""}`}
            style={{ order }}
          >
            <div
              className="shell-head"
              onClick={(e) => {
                if (e.target === e.currentTarget) toggle(sessionId, shell);
              }}
            >
              <button
                className="shell-btn shell-chevron"
                title={open ? "Collapse" : "Expand"}
                aria-expanded={open}
                onClick={() => toggle(sessionId, shell)}
              >
                <ChevronRightIcon size={10} className={open ? "open" : undefined} />
              </button>
              {editing === shell.id ? (
                <RenameInput
                  initial={shell.name}
                  onDone={(name) => {
                    setEditing(null);
                    if (name !== null) shells.rename(sessionId, shell.id, name);
                  }}
                />
              ) : (
                <span
                  className="shell-name"
                  title="Double-click to rename"
                  onDoubleClick={() => setEditing(shell.id)}
                >
                  {shell.name}
                </span>
              )}
              <span className="shell-dir" title={dir}>
                {lastSegment(dir)}
              </span>
              {drift !== null && (
                <>
                  <span className="shell-drift" title={drift}>
                    agent moved to {lastSegment(drift)}
                  </span>
                  <button
                    className="shell-btn shell-there"
                    title={`Open a new shell in ${drift}`}
                    onClick={() => add(sessionId, drift)}
                  >
                    New shell there
                  </button>
                </>
              )}
              <button
                className="shell-btn shell-close"
                title={`Close ${shell.name}`}
                onClick={() => void close(sessionId, shell)}
              >
                <CloseIcon size={10} />
              </button>
            </div>
            <div className="shell-body">
              {mountTerm && (
                <TerminalView
                  sessionId={shell.id}
                  projectId={project.id}
                  workingDirectory={dir}
                  dirReady={
                    override !== undefined || !session.worktreePath || baseDir !== undefined
                  }
                  visible={visible}
                  focusOnReveal={focusId === shell.id || tabFocusId === shell.id}
                  shellOnly
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The one native control here: an inline text field. Enter or blur commits, Escape cancels. */
function RenameInput({
  initial,
  onDone,
}: {
  initial: string;
  onDone: (name: string | null) => void;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <input
      className="shell-name-input"
      value={value}
      autoFocus
      maxLength={40}
      spellCheck={false}
      aria-label="Shell name"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(value);
        else if (e.key === "Escape") finish(null);
      }}
      onBlur={() => finish(value)}
    />
  );
}
