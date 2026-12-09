import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { sameBoard, type FleetRecord } from "../fleetBoard";

/** The board is in memory in Rust and only grows when an agent reports, so a slow poll is
 *  enough; a result is read minutes after it is written, not milliseconds. */
const POLL_MS = 4000;

/**
 * What a project's sessions reported to each other this run (`fleet_board`). Polled while
 * the right column is mounted and the window is visible, because the first read is what
 * decides whether the Activity tab's Fleet segment exists at all. A failed read keeps the
 * last list: an empty one would make the segment vanish under the reader.
 */
export function useFleetBoard(projectId: string | null): FleetRecord[] {
  const [state, setState] = useState<{ projectId: string | null; records: FleetRecord[] }>({
    projectId,
    records: [],
  });
  useEffect(() => {
    if (!projectId) return;
    let active = true;
    const read = async () => {
      const records = await invoke<FleetRecord[]>("fleet_board", { projectId }).catch(() => null);
      if (!active || !Array.isArray(records)) return;
      setState((cur) =>
        cur.projectId === projectId && sameBoard(cur.records, records) ? cur : { projectId, records },
      );
    };
    void read();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, POLL_MS);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [projectId]);
  // Another project's list is never shown for this one, even for a frame.
  return state.projectId === projectId ? state.records : [];
}
