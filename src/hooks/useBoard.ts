import { useEffect, useCallback, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../store";
import { boardErrorText } from "../board";
import type { BoardSnapshot, ContinuityView } from "../store";

const POLL_MS = 1500;

/** Loads a project's board and keeps it fresh via the `board-changed` event plus a light
 *  poll (re-fetch) for teammate/git edits. Only active while `enabled`.
 *
 *  `list_board` is also what switches the project's board flag ON in Rust (every session
 *  started in the project afterwards gets the `task_*` tools), so a caller that has just
 *  switched it off must pass `enabled: false` or the next poll switches it back.
 *
 *  `error` is the last `list_board` failure, cleared by the next read that works: without
 *  it a board that cannot be read sat on "Loading board" for good. */
export function useBoard(projectId: string | null, enabled: boolean) {
  const setBoard = useStore((s) => s.setBoard);
  const setContinuity = useStore((s) => s.setContinuity);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async (): Promise<BoardSnapshot | null> => {
    if (!projectId) return null;
    let read: BoardSnapshot | null = null;
    try {
      const snap = await invoke<BoardSnapshot>("list_board", { projectId });
      setBoard(projectId, snap);
      setError(null);
      read = snap;
    } catch (e) {
      console.error("[board] list_board failed", e);
      setError(boardErrorText(e));
    }
    try {
      const view = await invoke<ContinuityView>("list_continuity", { projectId });
      setContinuity(projectId, view);
    } catch (e) {
      console.error("[continuity] list_continuity failed", e);
    }
    return read;
  }, [projectId, setBoard, setContinuity]);

  useEffect(() => {
    if (!enabled || !projectId) return;
    let un: (() => void) | undefined;
    let cancelled = false;
    listen<{ projectId: string }>("board-changed", (ev) => {
      if (ev.payload.projectId === projectId) void reload();
    }).then((u) => { if (cancelled) u(); else un = u; });
    return () => { cancelled = true; if (un) un(); };
  }, [enabled, projectId, reload]);

  useEffect(() => {
    if (!enabled || !projectId) return;
    void reload();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [enabled, projectId, reload]);

  return { reload, error };
}
