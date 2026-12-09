import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { boardErrorText } from "../board";

type Row = { id: string; name: string; boardEnabled?: boolean };

/** The projects whose sessions get the board's task tools, each with a way to stop it.
 *
 *  Two switches exist and they are different things. "Task board" above is this
 *  computer's: whether the board VIEW is offered. The flag listed here is the project's,
 *  kept by Rust (`Project.board_enabled`): opening a project's board sets it, and from then
 *  on every session started in that project gets the fleet server's `task_*` tools and,
 *  for Claude, the Continuity plugin. Hiding the view does not clear it, so it is listed
 *  here where it can be reached with the view off. The list is read from Rust on mount:
 *  the store's copy of a project is from launch and does not know about a board opened
 *  since. Draws nothing when no project has it on. */
export function BoardSessionAccess() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = () =>
    invoke<Row[]>("load_projects")
      .then((ps) => setRows(ps.filter((p) => p.boardEnabled)))
      .catch(() => setRows(null));

  useEffect(() => {
    void read();
  }, []);

  if (!rows || rows.length === 0) return null;

  const turnOff = async (p: Row) => {
    if (busy) return;
    setBusy(p.id);
    setError(null);
    try {
      await invoke("set_board_enabled", { projectId: p.id, enabled: false });
      await read();
    } catch (e) {
      setError(`${p.name} was not changed. ${boardErrorText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="tw:mt-1">
      <div>
        Sessions started in these projects get the board's task tools, and Claude sessions get Continuity
        coordination, whether or not the view is shown. A project joins this list when its board is opened.
        Turning one off applies to sessions started afterwards; opening its board turns it on again.
      </div>
      <ul className="tw:m-0 tw:mt-1.5 tw:flex tw:list-none tw:flex-col tw:gap-1 tw:p-0">
        {rows.map((p) => (
          <li key={p.id} className="tw:flex tw:items-center tw:gap-2">
            <span className="tw:min-w-0 tw:flex-1 tw:truncate tw:text-bright">{p.name}</span>
            <button type="button" className="board-btn" disabled={busy !== null} onClick={() => void turnOff(p)}>
              {busy === p.id ? "Turning off…" : "Turn off"}
            </button>
          </li>
        ))}
      </ul>
      {error && <div className="board-notice error" role="alert">{error}</div>}
    </div>
  );
}
