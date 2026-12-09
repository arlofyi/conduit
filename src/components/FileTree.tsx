import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { useStore, activeGroup, baseName, parentDir } from "../store";
import { FolderIcon, FileIcon, ChevronRightIcon } from "./Icons";
import { usePoint } from "../extensions/usePoint";
import { menuItemsFor } from "../extensions/select";
import { PluginMenuItems } from "../plugins/app/menuItems";
import { desktopOs, revealLabel } from "../platform";
// Separator-aware, so a path made here string-compares equal to the ones the tree lists
// (Windows lists backslashes; a "/"-joined twin keyed a second tab for the same file).
import { atOrUnder, canMoveInto, isUnder, joinPath } from "../paths";
import { revealPath, tellCouldNot } from "../tell";

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

type Pending = { parentDir: string; kind: "file" | "dir" } | null;
type Menu = { x: number; y: number; entry: DirEntry | null } | null;


// Shared context threaded down the recursive tree (avoids prop drilling churn).
interface TreeCtx {
  activePath?: string;
  expanded: Set<string>;
  toggle: (path: string) => void;
  onOpen: (path: string) => void;
  /** Double-click: open pinned (pins an existing preview tab). */
  onOpenPermanent: (path: string) => void;
  onContext: (e: MouseEvent, entry: DirEntry | null) => void;
  pending: Pending;
  renaming: string | null;
  commitCreate: (name: string) => Promise<boolean>;
  cancelCreate: () => void;
  commitRename: (from: string, name: string) => Promise<boolean>;
  cancelRename: () => void;
  dropTarget: string | null;
  onRowDragStart: (e: DragEvent, path: string) => void;
  onRowDragEnd: () => void;
  onRowDragOver: (e: DragEvent, targetDir: string) => void;
  onRowDrop: (e: DragEvent, targetDir: string) => void;
}

export function FileTree({
  projectId,
  rootDir,
}: {
  projectId: string;
  rootDir: string;
}) {
  const openFile = useStore((s) => s.openFile);
  const bumpDir = useStore((s) => s.bumpDir);
  const renamePath = useStore((s) => s.renamePath);
  const deletePath = useStore((s) => s.deletePath);
  const activePath = useStore((s) =>
    activeGroup(s.layouts[projectId])?.activeRef ?? undefined,
  );
  const rootVersion = useStore((s) => s.dirVersion[rootDir] ?? 0);
  const reveal = useStore((s) => s.reveal);

  const [entries, setEntries] = useState<DirEntry[] | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<Menu>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  // Drag source is a ref (no re-render needed to read it); drop target is state
  // (drives the `.drop-target` highlight on the hovered row).
  const dragPathRef = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  // Show "Loading…" only when the root itself changes — NOT on a dirVersion bump.
  useEffect(() => {
    setEntries(null);
  }, [rootDir]);

  // (Re)list the root on mount, rootDir change, and targeted bumpDir(rootDir).
  useEffect(() => {
    let alive = true;
    void invoke<DirEntry[]>("list_dir", { dir: rootDir })
      .then((e) => alive && setEntries(e))
      .catch(() => alive && setEntries([]));
    return () => {
      alive = false;
    };
  }, [rootDir, rootVersion]);

  // Close the context menu on any outside interaction (mirrors SessionContextMenu).
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  // "Reveal in tree" (store.revealInTree): expand every ancestor, then poll briefly
  // for the row to mount — each newly-expanded ancestor loads its children via an
  // async list_dir, so the target row appears only after that chain resolves.
  // block:"center" keeps the row clear of the sticky branch bar above the tree.
  useEffect(() => {
    if (!reveal) return;
    const { path } = reveal;
    // Consume the request once handled — a lingering one would replay on every
    // FileTree remount (Files/Changes toggle, Refresh, the 2.5s git poll), hijacking
    // the user's expansion state and scroll position forever.
    const done = () => useStore.getState().clearReveal();
    if (!isUnder(rootDir, path)) {
      done(); // outside this tree's root (worktree case) — nothing to reveal
      return;
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      let dir = parentDir(path);
      while (dir.length > rootDir.length) {
        next.add(dir);
        dir = parentDir(dir);
      }
      return next;
    });
    let tries = 0;
    const timer = window.setInterval(() => {
      const el = document.querySelector(`[data-path="${CSS.escape(path)}"]`);
      if (el) {
        el.scrollIntoView({ block: "center" });
        done();
        window.clearInterval(timer);
      } else if (++tries > 40) {
        done(); // give up after ~2s (e.g. file inside .git)
        window.clearInterval(timer);
      }
    }, 50);
    return () => window.clearInterval(timer);
  }, [reveal, rootDir]);

  const startCreate = (parent: string, kind: "file" | "dir") => {
    setMenu(null);
    setRenaming(null);
    // Ensure the target folder is expanded so its inline row is visible.
    if (parent !== rootDir) setExpanded((prev) => new Set(prev).add(parent));
    setPending({ parentDir: parent, kind });
  };

  // Both commits answer whether the inline row is finished. A refusal (the name is taken,
  // the folder cannot be written) answers false and leaves the row open with the typed
  // name in it, so the person changes it instead of starting again. The row used to be
  // closed BEFORE the call, and the reason went to a system notification.
  const commitCreate = async (raw: string): Promise<boolean> => {
    const p = pending;
    if (!p) return true;
    const name = raw.trim();
    if (!name) {
      setPending(null);
      return true;
    }
    const path = joinPath(p.parentDir, name);
    try {
      await invoke(p.kind === "file" ? "create_file" : "create_dir", { path });
    } catch (e) {
      tellCouldNot(`create ${p.kind === "file" ? "the file" : "the folder"} "${name}"`, e, "file-create");
      return false;
    }
    setPending(null);
    bumpDir(p.parentDir);
    if (p.kind === "file") openFile(projectId, path);
    return true;
  };

  const commitRename = async (from: string, raw: string): Promise<boolean> => {
    const name = raw.trim();
    if (!name || name === baseName(from)) {
      setRenaming(null);
      return true;
    }
    const ok = await renamePath(projectId, from, joinPath(parentDir(from), name));
    if (ok) setRenaming(null);
    return ok;
  };

  const onDelete = async (entry: DirEntry) => {
    setMenu(null);
    // Unsaved text in this file, or in any open file under this folder: store.deletePath
    // refuses and says why. Asked BEFORE the "permanently?" question, which would otherwise
    // be answered for nothing.
    if (Object.keys(useStore.getState().dirty).some((p) => atOrUnder(entry.path, p))) {
      await deletePath(projectId, entry.path);
      return;
    }
    const kind = entry.isDir ? "folder" : "file";
    const ok = await ask(
      `Delete ${kind} "${entry.name}" permanently? This cannot be undone.`,
      { title: "Delete", kind: "warning" },
    );
    if (!ok) return;
    await deletePath(projectId, entry.path);
  };

  const onContext = (e: MouseEvent, entry: DirEntry | null) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, entry });
  };

  // A drop into `targetDir` is refused when it would be a no-op (already there),
  // drop a folder onto itself, or drop a folder into its own descendant.
  const isValidDropTarget = canMoveInto;

  const onRowDragStart = (e: DragEvent, path: string) => {
    dragPathRef.current = path;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", path);
  };

  const onRowDragEnd = () => {
    dragPathRef.current = null;
    setDropTarget(null);
  };

  // Shared by every row AND the root container (called with targetDir = rootDir).
  // Always stops propagation so a row "owns" its hover position — an invalid row
  // must not fall through to the root's own (possibly valid) target.
  const onRowDragOver = (e: DragEvent, targetDir: string) => {
    e.stopPropagation();
    if (!isValidDropTarget(dragPathRef.current, targetDir)) return;
    e.preventDefault();
    setDropTarget(targetDir);
  };

  const onRowDrop = (e: DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    const dragPath = dragPathRef.current;
    dragPathRef.current = null;
    setDropTarget(null);
    if (!isValidDropTarget(dragPath, targetDir)) return;
    void renamePath(projectId, dragPath as string, joinPath(targetDir, baseName(dragPath as string)));
  };

  const ctx: TreeCtx = {
    activePath,
    expanded,
    toggle,
    // Single click opens a PREVIEW tab (italic, replaced by the next preview open);
    // double click / editing pins it.
    onOpen: (p) => openFile(projectId, p, { preview: true }),
    onOpenPermanent: (p) => openFile(projectId, p),
    onContext,
    pending,
    renaming,
    commitCreate,
    cancelCreate: () => setPending(null),
    commitRename,
    cancelRename: () => setRenaming(null),
    dropTarget,
    onRowDragStart,
    onRowDragEnd,
    onRowDragOver,
    onRowDrop,
  };

  return (
    <div
      className="file-tree"
      onContextMenu={(e) => onContext(e, null)}
      onDragOver={(e) => onRowDragOver(e, rootDir)}
      onDrop={(e) => onRowDrop(e, rootDir)}
    >
      {entries === null ? (
        <p className="placeholder">Loading…</p>
      ) : entries.length === 0 && pending?.parentDir !== rootDir ? (
        <p className="placeholder">Empty directory.</p>
      ) : (
        <>
          {pending?.parentDir === rootDir && (
            <InlineRow
              depth={0}
              kind={pending.kind}
              onCommit={commitCreate}
              onCancel={() => setPending(null)}
            />
          )}
          {entries.map((e) => (
            <TreeEntry key={e.path} entry={e} depth={0} ctx={ctx} />
          ))}
        </>
      )}
      {menu && (
        <FileTreeMenu
          menu={menu}
          projectId={projectId}
          rootDir={rootDir}
          onClose={() => setMenu(null)}
          onNewFile={(parent) => startCreate(parent, "file")}
          onNewFolder={(parent) => startCreate(parent, "dir")}
          onRename={(entry) => {
            setMenu(null);
            setPending(null);
            setRenaming(entry.path);
          }}
          onDelete={onDelete}
          onRevealFinder={(path) => {
            setMenu(null);
            revealPath(path);
          }}
        />
      )}
    </div>
  );
}

function TreeEntry({
  entry,
  depth,
  ctx,
}: {
  entry: DirEntry;
  depth: number;
  ctx: TreeCtx;
}) {
  const isOpen = ctx.expanded.has(entry.path);
  const dv = useStore((s) => s.dirVersion[entry.path] ?? 0);
  const [children, setChildren] = useState<DirEntry[] | null>(null);

  // Load / re-list children whenever this dir is expanded or its dirVersion bumps.
  useEffect(() => {
    if (!entry.isDir || !isOpen) return;
    let alive = true;
    void invoke<DirEntry[]>("list_dir", { dir: entry.path })
      .then((c) => alive && setChildren(c))
      .catch(() => alive && setChildren([]));
    return () => {
      alive = false;
    };
  }, [entry.isDir, entry.path, isOpen, dv]);

  const rowClick = () => {
    if (entry.isDir) ctx.toggle(entry.path);
    else ctx.onOpen(entry.path);
  };

  if (ctx.renaming === entry.path) {
    return (
      <InlineRow
        depth={depth}
        kind={entry.isDir ? "dir" : "file"}
        initial={entry.name}
        onCommit={(v) => ctx.commitRename(entry.path, v)}
        onCancel={ctx.cancelRename}
      />
    );
  }

  // Drop onto a folder lands inside it; drop onto a file lands beside it (its parent).
  const dropTargetDir = entry.isDir ? entry.path : parentDir(entry.path);

  return (
    <>
      <div
        className={`tree-row ${!entry.isDir && ctx.activePath === entry.path ? "active" : ""} ${
          entry.isDir && ctx.dropTarget === entry.path ? "drop-target" : ""
        }`}
        style={{ paddingLeft: 8 + depth * 13 }}
        data-path={entry.path}
        draggable
        onDragStart={(e) => ctx.onRowDragStart(e, entry.path)}
        onDragEnd={ctx.onRowDragEnd}
        onDragOver={(e) => ctx.onRowDragOver(e, dropTargetDir)}
        onDrop={(e) => ctx.onRowDrop(e, dropTargetDir)}
        onClick={rowClick}
        onDoubleClick={() => {
          if (!entry.isDir) ctx.onOpenPermanent(entry.path);
        }}
        onContextMenu={(e) => ctx.onContext(e, entry)}
        title={entry.name}
      >
        {entry.isDir ? (
          <ChevronRightIcon size={11} className={`chev ${isOpen ? "open" : ""}`} />
        ) : (
          <span className="chev-spacer" />
        )}
        {entry.isDir ? (
          <FolderIcon size={12} className="tree-ic folder" />
        ) : (
          <FileIcon size={12} className="tree-ic" />
        )}
        <span className="tree-label">{entry.name}</span>
      </div>
      {entry.isDir && isOpen && (
        <>
          {ctx.pending?.parentDir === entry.path && (
            <InlineRow
              depth={depth + 1}
              kind={ctx.pending.kind}
              onCommit={ctx.commitCreate}
              onCancel={ctx.cancelCreate}
            />
          )}
          {children?.map((c) => (
            <TreeEntry key={c.path} entry={c} depth={depth + 1} ctx={ctx} />
          ))}
        </>
      )}
    </>
  );
}

function InlineRow({
  depth,
  kind,
  initial,
  onCommit,
  onCancel,
}: {
  depth: number;
  kind: "file" | "dir";
  initial?: string;
  /** Resolves false when the name was refused: the row then stays open for another try. */
  onCommit: (value: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  // Guards against Enter's commit being followed by blur's cancel.
  const done = useRef(false);
  const commit = (input: HTMLInputElement) => {
    if (done.current) return;
    done.current = true;
    void onCommit(input.value).then((finished) => {
      if (finished) return;
      // Refused: the reason is in a toast. Take the keyboard back, with the name selected.
      done.current = false;
      if (input.isConnected) {
        input.focus();
        input.select();
      }
    });
  };
  return (
    <div
      className="tree-row"
      style={{ paddingLeft: 8 + depth * 13 }}
      onClick={(e) => e.stopPropagation()}
    >
      <span className="chev-spacer" />
      {kind === "dir" ? (
        <FolderIcon size={12} className="tree-ic folder" />
      ) : (
        <FileIcon size={12} className="tree-ic" />
      )}
      <input
        className="session-rename-input"
        defaultValue={initial ?? ""}
        autoFocus
        spellCheck={false}
        placeholder={kind === "dir" ? "folder name" : "file name"}
        onClick={(e) => e.stopPropagation()}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            commit(e.currentTarget);
          } else if (e.key === "Escape") {
            e.preventDefault();
            done.current = true;
            onCancel();
          }
        }}
        onBlur={() => {
          if (done.current) return;
          done.current = true;
          onCancel();
        }}
      />
    </div>
  );
}

function FileTreeMenu({
  menu,
  projectId,
  rootDir,
  onNewFile,
  onNewFolder,
  onRename,
  onDelete,
  onRevealFinder,
  onClose,
}: {
  menu: NonNullable<Menu>;
  projectId: string;
  rootDir: string;
  onNewFile: (parent: string) => void;
  onNewFolder: (parent: string) => void;
  onRename: (entry: DirEntry) => void;
  onDelete: (entry: DirEntry) => void;
  onRevealFinder: (path: string) => void;
  onClose: () => void;
}) {
  const entry = menu.entry;
  const pluginMenuEntries = usePoint("contextMenuItems");
  const pluginTarget = entry
    ? ({ kind: "file", projectId, rootDir, path: entry.path, isDir: entry.isDir } as const)
    : null;
  // Folder -> create inside it; file -> create as sibling; empty area -> root.
  const parent = !entry ? rootDir : entry.isDir ? entry.path : parentDir(entry.path);
  // The file tree sits at the right edge, so a rightward/downward menu would spill
  // off-screen. Measure after mount and flip toward the cursor / clamp into view
  // before paint (useLayoutEffect runs before the browser paints, so no flash).
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 6;
    let left = menu.x;
    if (left + r.width > window.innerWidth - pad) left = menu.x - r.width;
    left = Math.max(pad, Math.min(left, window.innerWidth - r.width - pad));
    let top = menu.y;
    if (top + r.height > window.innerHeight - pad) top = menu.y - r.height;
    top = Math.max(pad, Math.min(top, window.innerHeight - r.height - pad));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [menu.x, menu.y]);
  return (
    <div
      ref={ref}
      className="context-menu"
      style={{ left: menu.x, top: menu.y }}
      onClick={(e) => e.stopPropagation()}
    >
      <button onClick={() => onNewFile(parent)}>New File</button>
      <button onClick={() => onNewFolder(parent)}>New Folder</button>
      <button onClick={() => onRevealFinder(entry?.path ?? rootDir)}>{revealLabel(desktopOs(navigator.userAgent))}</button>
      {entry && <button onClick={() => onRename(entry)}>Rename</button>}
      {pluginTarget && (
        <PluginMenuItems
          items={menuItemsFor(pluginMenuEntries, pluginTarget)}
          target={pluginTarget}
          close={() => onClose()}
        />
      )}
      {entry && (
        <button className="danger" onClick={() => onDelete(entry)}>
          Delete
        </button>
      )}
    </div>
  );
}
