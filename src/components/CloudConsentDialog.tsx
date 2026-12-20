import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { agentMeta } from "../agents";
import { consentQuestion, yesCounts, type StartReason } from "../cloudConsent";
import { tellCouldNot } from "../tell";

/**
 * Asks before a private session starts on an agent that sends its work to a cloud model or
 * keeps its own memory (memory stage 3, `cloudConsent.ts`). One question at a time: the
 * oldest in `cloudConsentAsks`. A cover (`dialog-overlay`), so the page's keys stand down.
 */
export function CloudConsentDialog() {
  const ask = useStore((s) => s.cloudConsentAsks[0]);
  const session = useStore((s) =>
    ask
      ? s.projects.find((p) => p.id === ask.projectId)?.sessions.find((x) => x.id === ask.sessionId)
      : undefined,
  );
  const allow = useStore((s) => s.allowCloudAndStart);
  const dismiss = useStore((s) => s.dismissCloudConsent);
  const [reasons, setReasons] = useState<StartReason[] | null>(null);
  const [busy, setBusy] = useState(false);
  // When the question was drawn: a key press right after it is not a yes (`yesCounts`).
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const id = ask?.sessionId;

  useEffect(() => {
    setOpenedAt(reasons === null ? null : Date.now());
  }, [reasons]);

  useEffect(() => {
    setReasons(null);
    if (!id) return;
    let live = true;
    invoke<StartReason[]>("session_start_reasons", { sessionId: id })
      .then((r) => live && setReasons(r))
      .catch(() => live && setReasons(["cloudModel"]));
    return () => {
      live = false;
    };
  }, [id]);

  if (!ask) return null;
  if (!session) {
    // The session went away while it waited: nothing to ask.
    dismiss(ask.sessionId);
    return null;
  }
  if (reasons === null) return null;
  const q = consentQuestion(session.name, agentMeta(session.agent ?? "claude").label, reasons);
  const later = () => dismiss(ask.sessionId);
  const yes = (e: React.MouseEvent) => {
    // `detail` is 0 for a click made with Enter or Space.
    if (!yesCounts(openedAt, Date.now(), e.detail === 0)) return;
    setBusy(true);
    allow(ask.sessionId)
      .catch((e) => tellCouldNot("start this session", e))
      .finally(() => setBusy(false));
  };
  return (
    <div className="dialog-overlay" onClick={busy ? undefined : later}>
      <div
        className="dialog cloud-consent-dialog"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-title">{q.title}</div>
        <div className="dialog-note">{q.body}</div>
        <div className="dialog-actions">
          {/* The default is the safe answer: a stray Enter or Space says Not now. */}
          <button onClick={later} disabled={busy} autoFocus>
            {q.later}
          </button>
          <button className="primary" onClick={yes} disabled={busy}>
            {q.allow}
          </button>
        </div>
      </div>
    </div>
  );
}
