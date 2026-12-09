import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { BoardCard as Card, BoardSnapshot, CardHandoff, Presence } from "../store";
import {
  boardErrorText,
  canResolveGate,
  cardText,
  claimView,
  editConflicts,
  editPatch,
  editProblem,
  parseLabels,
  releaseNeedsConfirm,
  stageLabel,
  whoLabel,
  type CardText,
} from "../board";
import { confirmDialog } from "../confirmDialog";
import { renderMarkdown } from "../markdown";
import { handleRichClick, projectBases } from "../richContent";
import { GateAction } from "./GateAction";

type Busy = "save" | "delete" | "release" | "workflow" | null;
const FIELD_WORD = { title: "title", body: "description", labels: "labels" } as const;

/** One card, workable by a person: title, Markdown description and labels (edit), the claim
 *  (who holds it, release), the staged workflow (start, the gate answer), delete. Comments
 *  and the incoming handoff are read-only: Rust has no command for a person's comment, and
 *  Conduit never writes continuity (the agent's own tools accept a handoff).
 *
 *  Nothing here is optimistic. Every action awaits the command, then `reload`, and what is
 *  drawn afterwards is the board Rust returned. A failure is shown in this panel and the
 *  draft is kept. `gone` = the card left the board while this panel was open: the text
 *  stays readable (and copyable) and every action is off. */
export function BoardCardDetail({
  card, projectId, sessions, handoff, presence, gone, reload, onClose, onDirty,
}: {
  card: Card;
  projectId: string;
  sessions: { id: string; name: string }[];
  handoff: CardHandoff | null;
  presence: Presence | null;
  gone: boolean;
  reload: () => Promise<BoardSnapshot | null>;
  onClose: () => void;
  /** Told whenever the panel holds unsaved text, so the board can ask before dropping it. */
  onDirty: (dirty: boolean) => void;
}) {
  const [base, setBase] = useState<CardText | null>(null);
  const [draft, setDraft] = useState<CardText>(() => cardText(card));
  const [labelsText, setLabelsText] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string[] | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const editing = base !== null;
  const nameOf = (id: string) => whoLabel(id, sessions);
  const patch = base ? editPatch(base, draft) : null;
  const dirty = patch !== null;

  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  // The lease line counts down; a minute's resolution is all it shows.
  useEffect(() => {
    if (!card.claim) return;
    const t = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(t);
  }, [card.claim]);

  const html = useMemo(() => (card.body.trim() ? renderMarkdown(card.body) : ""), [card.body]);

  const startEdit = () => {
    const t = cardText(card);
    setBase(t);
    setDraft(t);
    setLabelsText(t.labels.join(", "));
    setError(null);
    setConflict(null);
  };
  const stopEdit = () => {
    setBase(null);
    setError(null);
    setConflict(null);
  };

  const save = async (overwrite: boolean) => {
    if (!base || busy) return;
    const problem = editProblem(draft);
    if (problem) return setError(problem);
    if (!patch) return stopEdit();
    const clash = editConflicts(base, cardText(card), patch);
    if (clash.length && !overwrite) {
      setError(null);
      return setConflict(clash.map((f) => FIELD_WORD[f]));
    }
    setBusy("save");
    setError(null);
    try {
      await invoke("board_edit_card", {
        projectId, id: card.id, title: patch.title, body: patch.body, labels: patch.labels,
      });
      await reload();
      stopEdit();
    } catch (e) {
      setError(`Not saved. ${boardErrorText(e, nameOf)}`);
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (busy) return;
    const extra = card.workflow ? " Its work-item folder under .conduit/work-items stays." : "";
    const held = card.claim ? ` ${nameOf(card.claim.by)} holds it.` : "";
    const ok = await confirmDialog(
      `Delete the card "${card.title}"?${held} Its file is removed from .conduit/board and Conduit cannot bring it back.${extra}`,
    );
    if (!ok) return;
    setBusy("delete");
    setError(null);
    try {
      await invoke("board_delete_card", { projectId, id: card.id });
      const snap = await reload();
      // Rust answers ok even when the file could not be removed, so the board is asked.
      if (snap && snap.cards.some((c) => c.id === card.id)) {
        setError("Not deleted. The card's file could not be removed.");
      } else if (snap) {
        onDirty(false);
        onClose();
      } else {
        setError("The card was sent for deletion, but the board could not be read back to confirm it.");
      }
    } catch (e) {
      setError(`Not deleted. ${boardErrorText(e, nameOf)}`);
    } finally {
      setBusy(null);
    }
  };

  const claim = card.claim;
  const claimInfo = claim ? claimView(claim, presence, now) : null;

  const release = async () => {
    if (busy || !claim || !claimInfo) return;
    const who = nameOf(claim.by);
    if (releaseNeedsConfirm(claimInfo)) {
      const ok = await confirmDialog(
        `Release ${who === "you" ? "your" : `${who}'s`} claim on "${card.title}"? Any session may then claim it, and ${who === "you" ? "you" : who} can no longer advance its stage without claiming it again.`,
      );
      if (!ok) return;
    }
    setBusy("release");
    setError(null);
    try {
      await invoke("board_release_card", { projectId, id: card.id });
      const snap = await reload();
      const after = snap?.cards.find((c) => c.id === card.id);
      if (after?.claim && after.claim.by === claim.by && after.claim.at === claim.at) {
        setError("Not released. The claim's file could not be removed.");
      }
    } catch (e) {
      setError(`Not released. ${boardErrorText(e, nameOf)}`);
    } finally {
      setBusy(null);
    }
  };

  const startWorkflow = async () => {
    if (busy) return;
    setBusy("workflow");
    setError(null);
    try {
      await invoke("board_start_workflow", { projectId, id: card.id });
      await reload();
    } catch (e) {
      setError(`Workflow not started. ${boardErrorText(e, nameOf)}`);
    } finally {
      setBusy(null);
    }
  };

  const wf = card.workflow;
  const off = gone || busy !== null;

  return (
    <div className="board-detail" data-card-id={card.id}>
      <div className="board-detail-head">
        {editing ? (
          <input
            className="board-detail-input board-detail-title-input"
            aria-label="Card title"
            value={draft.title}
            disabled={busy !== null}
            autoFocus
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") void save(false);
            }}
          />
        ) : (
          <span className="board-detail-title">{card.title}</span>
        )}
        {!editing && (
          <button type="button" className="board-btn" disabled={off} onClick={startEdit}>Edit</button>
        )}
        <button type="button" className="board-detail-close" onClick={onClose} title="Close" aria-label="Close">✕</button>
      </div>

      {gone && (
        <div className="board-notice" role="status">
          This card was deleted elsewhere. {editing ? "Your text is still here to copy." : "This is the last copy the board had."}
        </div>
      )}

      {wf && <div className="board-detail-stage">{stageLabel(wf.stage)}</div>}
      {wf?.stage === "blocked" && (
        <div className="board-notice" role="status">
          Blocked{wf.blockedQuestion ? `: ${wf.blockedQuestion}` : ". The agent working it will say what it needs."}
        </div>
      )}
      {wf && canResolveGate(wf.stage) && !gone && (
        <div className="board-detail-gate">
          <div className="board-detail-caption">
            {wf.stage === "verification"
              ? "The work is done and waits for you to accept it or send it back to implementation."
              : "The requirements are drafted and wait for you to approve them or ask for changes."}
          </div>
          <GateAction projectId={projectId} cardId={card.id} stage={wf.stage} />
        </div>
      )}

      {claim && claimInfo && (
        <div className="board-detail-claim">
          <div className="board-detail-row">
            <span className="label">Claimed</span>
            <span className={`board-presence ${presence?.status ?? "gone"}`} />
            <span className="board-detail-claim-who">{nameOf(claim.by)}</span>
            <button type="button" className="board-btn" disabled={off} onClick={() => void release()}>
              {busy === "release" ? "Releasing…" : "Release claim"}
            </button>
          </div>
          <div className="board-detail-caption">
            {claimInfo.line}. Since {new Date(claim.at).toLocaleString()}. While a session holds a card no other
            session may claim it, and only the holder may advance its stage.
          </div>
        </div>
      )}

      {editing ? (
        <>
          <label className="board-detail-section" htmlFor="board-detail-body">Description (Markdown)</label>
          <textarea
            id="board-detail-body"
            className="board-detail-input board-detail-textarea"
            value={draft.body}
            disabled={busy !== null}
            rows={10}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void save(false);
            }}
          />
          <label className="board-detail-section" htmlFor="board-detail-labels">Labels (separated by commas)</label>
          <input
            id="board-detail-labels"
            className="board-detail-input"
            value={labelsText}
            disabled={busy !== null}
            onChange={(e) => {
              setLabelsText(e.target.value);
              setDraft({ ...draft, labels: parseLabels(e.target.value) });
            }}
          />
          {conflict && (
            <div className="board-notice warn" role="alert">
              The {conflict.join(" and ")} changed on the board while you were editing. Saving puts your text over that change.
              <div className="board-detail-actions">
                <button type="button" className="board-btn danger" disabled={off} onClick={() => void save(true)}>Save mine over it</button>
                <button type="button" className="board-btn" disabled={busy !== null} onClick={() => setConflict(null)}>Keep editing</button>
              </div>
            </div>
          )}
          {error && <div className="board-notice error" role="alert">{error}</div>}
          {!conflict && (
            <div className="board-detail-actions">
              <button type="button" className="board-btn primary" disabled={off || !dirty} onClick={() => void save(false)}>
                {busy === "save" ? "Saving…" : "Save"}
              </button>
              <button type="button" className="board-btn" disabled={busy !== null} onClick={stopEdit}>
                {dirty ? "Discard changes" : "Cancel"}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          {html ? (
            <div
              className="board-detail-md md-preview-body"
              onClick={(e) => handleRichClick(e, { projectId, bases: projectBases(projectId) })}
              onAuxClick={(e) => handleRichClick(e, { projectId, bases: projectBases(projectId) })}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <div className="board-detail-empty">No description. Edit the card to add one.</div>
          )}
          {error && <div className="board-notice error" role="alert">{error}</div>}
        </>
      )}

      {!editing && card.labels.length > 0 && (
        <div className="board-detail-labels">
          {card.labels.map((l) => <span key={l} className="board-label">{l}</span>)}
        </div>
      )}

      {handoff && (
        <div className="board-detail-handoff">
          <div className="board-detail-section">
            Incoming handoff{handoff.fromLabel ? ` · from ${handoff.fromLabel}` : ""}
          </div>
          <div className="board-detail-context">{handoff.context}</div>
          {handoff.suggestedNextActions && (
            <>
              <div className="board-detail-section">Suggested next</div>
              <div className="board-detail-context">{handoff.suggestedNextActions}</div>
            </>
          )}
          {handoff.state && (
            <>
              <div className="board-detail-section">State</div>
              <pre className="board-detail-pre">{handoff.state}</pre>
            </>
          )}
          <div className="board-detail-hint">
            Assign this card to a session; it accepts the handoff with its own tools.
          </div>
        </div>
      )}

      <div className="board-detail-section">Workflow</div>
      {wf ? (
        <div className="board-detail-history">
          {wf.history.length === 0 && <div className="board-detail-caption">No stage changes recorded.</div>}
          {wf.history.map((h, i) => (
            <div key={i} className="board-detail-comment">
              <b>{nameOf(h.by)}</b> {stageLabel(h.from)} to {stageLabel(h.to)}
              {h.note ? `: ${h.note}` : ""}
              <span className="board-detail-when">{new Date(h.at).toLocaleString()}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="board-detail-workflow">
          <div className="board-detail-caption">
            This card has no workflow: it is a plain card anyone moves between columns. A staged workflow takes it
            through discovery, requirements, your approval, UX, architecture, a plan, implementation and your
            acceptance, with an agent claiming each stage. There is one kind, and it cannot be taken off a card
            once started.
          </div>
          <button type="button" className="board-btn" disabled={off || editing} onClick={() => void startWorkflow()}>
            {busy === "workflow" ? "Starting…" : "Start staged workflow"}
          </button>
        </div>
      )}

      <div className="board-detail-section">Comments</div>
      {card.comments.length === 0 ? (
        <div className="board-detail-caption">None yet. Sessions comment on a card with their task tools.</div>
      ) : (
        <div className="board-detail-comments">
          {card.comments.map((c, i) => (
            <div key={i} className="board-detail-comment">
              <b>{nameOf(c.by)}</b> {c.text}
              <span className="board-detail-when">{new Date(c.at).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}

      <div className="board-detail-foot">
        <span className="board-detail-caption">
          Added by {nameOf(card.createdBy)} on {new Date(card.createdAt).toLocaleDateString()}
        </span>
        <button type="button" className="board-btn danger" disabled={off} onClick={() => void remove()}>
          {busy === "delete" ? "Deleting…" : "Delete card"}
        </button>
      </div>
    </div>
  );
}
