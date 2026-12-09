import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Stage } from "../store";
import { boardErrorText } from "../board";

/** The person's answer at a stage gate. Drawn only for the two stages
 *  `board_resolve_gate` accepts (`canResolveGate` in board.ts). A refused answer is shown
 *  under the buttons; the card moves only when the board says it did. */
export function GateAction({ projectId, cardId, stage }: { projectId: string; cardId: string; stage: Stage }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approveLabel = stage === "verification" ? "Accept" : "Approve";
  const rejectLabel = stage === "verification" ? "Send back" : "Request changes";
  const resolve = async (approved: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await invoke("board_resolve_gate", { projectId, id: cardId, approved });
    } catch (e) {
      setError(`Not sent. ${boardErrorText(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div onClick={(e) => e.stopPropagation()}>
      <div className="board-gate-actions">
        <button type="button" disabled={busy} onClick={() => void resolve(true)}>{approveLabel}</button>
        <button type="button" disabled={busy} onClick={() => void resolve(false)}>{rejectLabel}</button>
      </div>
      {error && <div className="board-notice error" role="alert">{error}</div>}
    </div>
  );
}
