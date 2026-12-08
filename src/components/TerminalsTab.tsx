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
import { TerminalView } from "./Terminal";
import { ChevronRightIcon, CloseIcon } from "./Icons";

export interface TerminalsTabHandle {
  /** Add a shell to `sessionId`, expand it and focus it. */
  addShell(sessionId: string): void;
}

/**
 * The bottom panel's Terminals tab: every shell of every session, as an accordion.
 *
 * KEEP-ALIVE. Every row of every session is rendered here for the whole run, in
 * `allShells`' stable id order, and hidden with CSS. Nothing about which session is
 * active, which rows are expanded, what the rows are called or where the sidebar puts a
 * session may change that order or unmount a row: a TerminalView that unmounts or moves
 * kills the shell under it. The ONLY unmount is a shell the person closed, or a deleted
 * session's shells. The visual order (the session's own list order) is CSS `order`.
 *
 * Mounted by RightColumn unconditionally; `tabActive` hides the whole area with CSS.
 */
export function TerminalsTab({
  projects,
  activeSessionId,
  tabActive,
  tabJustOpened,
  ref,
}: {
  projects: Project[];
  activeSessionId: string | null;
  tabActive: boolean;
  /** True on exactly the render where the person opened the Terminals tab. */
  tabJustOpened: boolean;
  ref?: Ref<TerminalsTabHandle>;
}) {
  const shells = useShells();
  const sessionDirs = useStore((s) => s.sessionDirs);
  const shellBaseDirs = useStore((s) => s.shellBaseDirs);

  /** Explicit expand/collapse choices; absent = the default (first row expanded). Runtime only. */
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  /** "New shell there" directories. Fixed for the shell's life, so Terminal.tsx never
   *  respawns it because the agent moved again. Runtime only. */
  const [overrides, setOverrides] = useState<Record<string, string>>({});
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
  const createdHere = useRef(new Set<string>());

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
  const sessionIds = useMemo(() => [...bySession.keys()], [bySession]);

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
              <TerminalView
                sessionId={shell.id}
                projectId={project.id}
                workingDirectory={dir}
                dirReady={
                  override !== undefined || !session.worktreePath || baseDir !== undefined
                }
                visible={tabActive && isActive && open}
                focusOnReveal={focusId === shell.id || tabFocusId === shell.id}
                shellOnly
              />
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
