import { invoke } from "@tauri-apps/api/core";
import { tellCouldNot } from "../tell";
import { ask } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import { joinPath } from "../paths";

export interface Change {
  status: string;
  path: string;
  added: number;
  removed: number;
}

export function ChangesView({
  changes,
  loading,
  projectId,
  dir,
  onDiscarded,
}: {
  changes: Change[];
  /** No read for `dir` has landed yet. "No changes" would be a claim nobody has checked. */
  loading?: boolean;
  projectId: string;
  /** Directory the change paths are relative to (project root or worktree). */
  dir: string;
  onDiscarded: () => void;
}) {
  const openFile = useStore((s) => s.openFile);
  const requestDiff = useStore((s) => s.requestDiff);
  const bumpDir = useStore((s) => s.bumpDir);

  const absOf = (rel: string) => joinPath(dir, rel);

  // Click a row -> open the file as a preview tab with the diff view armed.
  const openDiff = (c: Change) => {
    const abs = absOf(c.path);
    openFile(projectId, abs, { preview: true });
    requestDiff(abs, "on");
  };

  // Hover ↺ -> confirm-guarded discard to HEAD (delete, for untracked files).
  const discard = async (c: Change) => {
    const abs = absOf(c.path);
    const dirtyToo = !!useStore.getState().dirty[abs];
    const ok = await ask(
      `Discard changes to ${c.path}?` +
        (dirtyToo ? "\n\nUnsaved editor changes to this file will also be lost." : ""),
      { title: "Discard Changes", kind: "warning", okLabel: "Discard", cancelLabel: "Cancel" },
    );
    if (!ok) return;
    try {
      await invoke<string>("git_discard_file", { dir, path: c.path });
    } catch (e) {
      tellCouldNot(`discard the changes to ${c.path}`, e, "git-discard");
      return;
    }
    // A dirty open buffer is reloaded immediately — the user just chose to discard,
    // so surfacing the watcher's "changed on disk" banner would be noise. Clean
    // buffers converge through the watcher's silent reload on its own.
    if (dirtyToo) await useStore.getState().reloadBufferFromDisk(abs);
    // The git poll and useFileWatch reconcile the list and any open buffer; the
    // tree needs an explicit nudge for deleted untracked files.
    bumpDir(abs.slice(0, Math.max(abs.lastIndexOf("/"), abs.lastIndexOf("\\"))));
    onDiscarded();
  };

  if (loading) return <p className="placeholder">Reading changes…</p>;
  if (changes.length === 0)
    return <p className="placeholder">No changes against HEAD.</p>;
  return (
    <div className="panel-scroll">
      {changes.map((c) => (
        <div
          className="mono-row clickable"
          key={c.path}
          onClick={() => openDiff(c)}
          title="Open diff with HEAD"
        >
          <span className="st">{c.status}</span>
          <span className="path">{c.path}</span>
          <span className="spacer" />
          {c.added > 0 && <span className="add">+{c.added}</span>}
          {c.removed > 0 && <span className="rem">-{c.removed}</span>}
          <button
            className="row-action"
            title="Discard changes (restore from HEAD)"
            onClick={(e) => {
              e.stopPropagation();
              void discard(c);
            }}
          >
            ↺
          </button>
        </div>
      ))}
    </div>
  );
}
