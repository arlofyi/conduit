import { explain, tellError } from "../tell";
import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "../confirmDialog";
import { ChevronRightIcon, FileIcon, FolderIcon } from "../components/Icons";
import { desktopOs, revealLabel } from "../platform";
import { useStore } from "../store";
import { useDocsStore } from "./docsStore";
import { DRAG_MIME, backlinks, buildTree, folderOf, renamedPath, type TreeNode } from "./vaultTree";


type Menu = { x: number; y: number; node: TreeNode | null } | null;

function fail(e: unknown): void {
  tellError(explain("finish that in your vault", e, "docs"));
}

/** The vault as a tree: open, create, rename in place, drag to move, delete to trash. */
export function VaultTree() {
  const index = useDocsStore((s) => s.index);
  const expanded = useDocsStore((s) => s.expanded);
  const openPath = useDocsStore((s) => s.openPath);
  const toggleFolder = useDocsStore((s) => s.toggleFolder);
  const open = useDocsStore((s) => s.open);
  const tree = useMemo(() => (index ? buildTree(index) : []), [index]);

  const [menu, setMenu] = useState<Menu>(null);
  const [renaming, setRenaming] = useState<{ path: string; value: string } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const move = async (from: string, to: string) => {
    if (from === to) return;
    const docs = useDocsStore.getState();
    // How many links point at what is moving, so the question can say.
    let pointing = 0;
    if (docs.index) {
      for (const n of docs.index.notes) {
        if (n.path === from || n.path.startsWith(`${from}/`)) pointing += backlinks(docs.index, n.path).length;
      }
      for (const f of docs.index.files) {
        if (f.path === from || f.path.startsWith(`${from}/`)) pointing += backlinks(docs.index, f.path).length;
      }
    }
    // The vault's own setting decides; with none, ask.
    const always = docs.settings?.alwaysUpdateLinks;
    const name = from.slice(from.lastIndexOf("/") + 1).replace(/\.md$/i, "");
    const updateLinks =
      pointing > 0 &&
      (always === true ||
        (always !== false &&
          (await confirmDialog(`Update ${pointing} ${pointing === 1 ? "link" : "links"} to “${name}”?`))));
    try {
      // Open notes are saved first: a rewrite must find the files as the editors left them.
      await docs.flushAll();
      docs.protect(from);
      const report = await invoke<{ links: number; notes: number; skipped: string[] }>("vault_rename", {
        from,
        to,
        updateLinks,
      });
      useDocsStore.getState().moved(from, to);
      if (report.links > 0) {
        useStore
          .getState()
          .pushToast(`Updated ${report.links} ${report.links === 1 ? "link" : "links"} in ${report.notes} ${report.notes === 1 ? "note" : "notes"}.`);
      }
      if (report.skipped.length > 0) {
        fail(`Not updated (changed while renaming): ${report.skipped.join(", ")}`);
      }
    } catch (e) {
      fail(e);
    } finally {
      docs.protect(null);
      void docs.refreshIndex();
    }
  };

  const commitRename = async (node: TreeNode, value: string) => {
    setRenaming(null);
    const to = renamedPath(node.path, node.kind, value);
    if (to !== null) await move(node.path, to);
  };

  const newNote = async (folder: string | null, canvas = false) => {
    try {
      const created = await invoke<string>("vault_create_note", {
        folder,
        canvas,
        activeNote: useDocsStore.getState().openPath,
      });
      open(created);
      setRenaming({ path: created, value: "Untitled" });
    } catch (e) {
      fail(e);
    }
  };

  const newFolder = async (parent: string) => {
    const taken = new Set((index?.folders ?? []).map((f) => f.toLowerCase()));
    let name = "New folder";
    for (let n = 1; taken.has(((parent === "" ? "" : `${parent}/`) + name).toLowerCase()); n++) name = `New folder ${n}`;
    const path = (parent === "" ? "" : `${parent}/`) + name;
    try {
      await invoke("vault_create_folder", { path });
      if (parent !== "" && !useDocsStore.getState().expanded[parent]) toggleFolder(parent);
      setRenaming({ path, value: name });
    } catch (e) {
      fail(e);
    }
  };

  const remove = async (node: TreeNode) => {
    if (!(await confirmDialog(`Move “${node.name}” to the vault's trash?`))) return;
    try {
      await invoke("vault_trash", { path: node.path });
    } catch (e) {
      fail(e);
    }
  };

  const reveal = async (path: string) => {
    try {
      const abs = await invoke<string>("vault_absolute_path", { path });
      await invoke("reveal_path", { path: abs });
    } catch (e) {
      fail(e);
    }
  };

  const onDrop = (e: DragEvent, folder: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
    const from = e.dataTransfer.getData(DRAG_MIME);
    if (!from) return;
    const name = from.slice(from.lastIndexOf("/") + 1);
    const to = (folder === "" ? "" : `${folder}/`) + name;
    if (folderOf(from) === folder || folder === from || folder.startsWith(`${from}/`)) return;
    void move(from, to);
  };

  const dragOver = (e: DragEvent, folder: string) => {
    if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    if (dropTarget !== folder) setDropTarget(folder);
  };

  const row = (node: TreeNode, depth: number) => {
    const isOpen = node.kind === "folder" && !!expanded[node.path];
    const isRenaming = renaming?.path === node.path;
    return (
      <div key={node.path}>
        <div
          className={`tree-row docs-tree-row${openPath === node.path ? " active" : ""}${
            dropTarget === node.path ? " drop-target" : ""
          }${node.downloaded ? "" : " docs-not-downloaded"}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          draggable={!isRenaming}
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_MIME, node.path);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragOver={node.kind === "folder" ? (e) => dragOver(e, node.path) : undefined}
          onDragLeave={node.kind === "folder" ? () => setDropTarget(null) : undefined}
          onDrop={node.kind === "folder" ? (e) => onDrop(e, node.path) : undefined}
          onClick={() => (node.kind === "folder" ? toggleFolder(node.path) : open(node.path))}
          onContextMenu={(e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            setMenu({ x: e.clientX, y: e.clientY, node });
          }}
          title={node.downloaded ? node.path : `${node.path} (in iCloud, not on this computer)`}
        >
          {node.kind === "folder" ? (
            <ChevronRightIcon className={`chev${isOpen ? " open" : ""}`} />
          ) : (
            <span className="chev-spacer" />
          )}
          {node.kind === "folder" ? <FolderIcon className="tree-ic" /> : <FileIcon className="tree-ic" />}
          {isRenaming ? (
            <RenameInput
              initial={renaming.value}
              onCommit={(v) => void commitRename(node, v)}
              onCancel={() => setRenaming(null)}
            />
          ) : (
            <span className="docs-tree-name">{node.name}</span>
          )}
          {!node.downloaded && <span className="docs-cloud" aria-label="In iCloud">☁</span>}
        </div>
        {isOpen && node.children.map((c) => row(c, depth + 1))}
      </div>
    );
  };

  const target = menu?.node ?? null;
  const targetFolder = target === null ? "" : target.kind === "folder" ? target.path : folderOf(target.path);

  return (
    <div
      className={`file-tree docs-tree${dropTarget === "" ? " drop-target" : ""}`}
      onDragOver={(e) => dragOver(e, "")}
      onDragLeave={() => setDropTarget(null)}
      onDrop={(e) => onDrop(e, "")}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY, node: null });
      }}
    >
      {tree.map((n) => row(n, 0))}
      {index && tree.length === 0 && <p className="docs-empty">This vault is empty.</p>}

      {menu && (
        <div
          className="docs-menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.min(menu.y, window.innerHeight - 190) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button onClick={() => (setMenu(null), void newNote(targetFolder))}>New note</button>
          <button onClick={() => (setMenu(null), void newNote(targetFolder, true))}>New canvas</button>
          <button onClick={() => (setMenu(null), void newFolder(targetFolder))}>New folder</button>
          {target && (
            <>
              <div className="docs-menu-sep" />
              <button onClick={() => (setMenu(null), setRenaming({ path: target.path, value: target.name }))}>
                Rename
              </button>
              <button onClick={() => (setMenu(null), void reveal(target.path))}>
                {revealLabel(desktopOs(navigator.userAgent))}
              </button>
              <button className="danger" onClick={() => (setMenu(null), void remove(target))}>
                Delete
              </button>
            </>
          )}
        </div>
      )}

      <div className="docs-tree-foot" onContextMenu={(e) => e.stopPropagation()}>
        <button className="docs-btn" onClick={() => void newNote(null)}>
          + note
        </button>
        <button className="docs-btn" onClick={() => void newFolder("")}>
          + folder
        </button>
      </div>
    </div>
  );
}

function RenameInput({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string;
  onCommit(value: string): void;
  onCancel(): void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (commit: boolean, value: string) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(value);
    else onCancel();
  };
  return (
    <input
      ref={ref}
      className="docs-rename"
      defaultValue={initial}
      spellCheck={false}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(true, e.currentTarget.value);
        if (e.key === "Escape") finish(false, "");
      }}
      onBlur={(e) => finish(true, e.currentTarget.value)}
    />
  );
}
