import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { explain, tellCouldNot } from "../tell";
import { ago } from "./agentAccess";
import { conflictsOf, proposalRows, scopeWords, type ChangeTexts, type ProposalRow } from "./changes";
import { useDocsStore } from "./docsStore";
import { lineDiff } from "./lineDiff";

interface RecentRow {
  scope: string;
  id: string;
  type: string;
  body: string;
  at: number;
  who: string;
}

const TYPES = ["decision", "fact", "question", "log", "preference", "ruling"];

function useProjectNames(): Record<string, string> {
  const projects = useStore((s) => s.projects);
  return useMemo(() => Object.fromEntries(projects.map((p) => [p.id, p.name])), [projects]);
}

/** Proposals waiting for the person: what each carries, with Accept and Reject. */
export function ProposalsGroup() {
  const proposals = useDocsStore((s) => s.proposals);
  const names = useProjectNames();
  const rows = useMemo(() => proposalRows(proposals, names), [proposals, names]);
  if (rows.length === 0) return null;
  const now = Date.now();
  return (
    <div className="docs-changes-group">
      <div className="docs-settings-label">Waits for a look</div>
      <p className="docs-changes-hint">Nothing here reaches the wider memory, or your notes, until you accept it.</p>
      {rows.map((r) => (
        <ProposalView key={`${r.scope}/${r.id}`} row={r} now={now} />
      ))}
    </div>
  );
}

function itemText(item: Record<string, unknown>): string {
  const t = typeof item.type === "string" ? item.type : "";
  const b = typeof item.body === "string" ? item.body : "";
  return t ? `${t}: ${b}` : b;
}

function ProposalView({ row, now }: { row: ProposalRow; now: number }) {
  const flagged = row.items.some((item) => conflictsOf(item).length > 0);
  const [open, setOpen] = useState(row.kind !== "statements" || flagged);
  // Decisions in force the person chose to replace with what is proposed (memory spec 6.10).
  const [replaces, setReplaces] = useState<string[]>([]);
  const [texts, setTexts] = useState<ChangeTexts | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hasDiff = row.kind === "note" || row.kind === "correction";

  useEffect(() => {
    if (!open || !hasDiff || texts) return;
    invoke<ChangeTexts>("memory_proposal_texts", { scope: row.scope, id: row.id, index: 0 })
      .then(setTexts)
      .catch(() => setTexts({ before: null, after: null }));
  }, [open, hasDiff, texts, row.scope, row.id]);

  const answer = (cmd: string, what: string) => {
    setBusy(true);
    setNote(null);
    invoke(cmd, cmd === "memory_proposal_accept" ? { scope: row.scope, id: row.id, replaces } : { scope: row.scope, id: row.id })
      .then(() => useDocsStore.getState().loadChanges())
      .catch((e) => setNote(explain(what, e, "memory-proposal")))
      .finally(() => setBusy(false));
  };

  return (
    <div className="docs-change">
      <button className="docs-change-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        {row.title}
        <span className="docs-change-meta">{ago(row.at, now)}</span>
      </button>
      {open && !hasDiff && (
        <ul className="docs-proposal-items">
          {row.items.map((item, i) => (
            <li key={i}>
              {itemText(item)}
              {item.kind === "document" && <DocumentText scope={row.scope} id={row.id} index={i} />}
              {conflictsOf(item).map((c) => (
                <label key={c.id} className="docs-proposal-conflict">
                  <input
                    type="checkbox"
                    checked={replaces.includes(c.id)}
                    onChange={(e) =>
                      setReplaces((r) => (e.target.checked ? [...r, c.id] : r.filter((x) => x !== c.id)))
                    }
                  />
                  May conflict with “{c.title}”, in force. Replaces it
                </label>
              ))}
            </li>
          ))}
        </ul>
      )}
      {open && hasDiff && <ProposalDiff texts={texts} />}
      <div className="docs-change-actions">
        <button className="docs-btn primary" disabled={busy} onClick={() => answer("memory_proposal_accept", "accept that")}>
          Accept
        </button>
        <button className="docs-btn" disabled={busy} onClick={() => answer("memory_proposal_reject", "reject that")}>
          Reject
        </button>
      </div>
      {note && <p className="docs-change-note">{note}</p>}
    </div>
  );
}

/** A proposed document's whole text, read on request before it is accepted. */
function DocumentText({ scope, id, index }: { scope: string; id: string; index: number }) {
  const [text, setText] = useState<string | null | undefined>(undefined);
  if (text === undefined)
    return (
      <button
        className="docs-btn"
        onClick={() =>
          invoke<ChangeTexts>("memory_proposal_texts", { scope, id, index })
            .then((t) => setText(t.after))
            .catch(() => setText(null))
        }
      >
        Read it
      </button>
    );
  return <pre className="docs-change-diff">{text ?? "The text of this document was not kept."}</pre>;
}

function ProposalDiff({ texts }: { texts: ChangeTexts | null }) {
  if (!texts) return <p className="docs-change-note">Reading…</p>;
  if (texts.after === null) return <p className="docs-change-note">The text was not kept.</p>;
  const lines = lineDiff(texts.before ?? "", texts.after).filter((l) => l.kind !== "same");
  if (lines.length === 0) return <p className="docs-change-note">No lines changed.</p>;
  return (
    <pre className="docs-change-diff">
      {lines.map((l, i) => (
        <div key={i} className={`docs-diff-${l.kind}`}>
          {l.kind === "added" ? "+ " : "- "}
          {l.text}
        </div>
      ))}
    </pre>
  );
}

/** Statements and documents recorded in the last 7 days, each of which can be withdrawn. */
export function RecentRecords() {
  const [rows, setRows] = useState<RecentRow[]>([]);
  const names = useProjectNames();
  const proposals = useDocsStore((s) => s.proposals);
  const load = () =>
    invoke<RecentRow[]>("memory_recent")
      .then(setRows)
      .catch(() => setRows([]));
  useEffect(() => {
    void load();
  }, [proposals]);
  if (rows.length === 0) return null;
  const now = Date.now();
  return (
    <div className="docs-changes-group">
      <div className="docs-settings-label">Recorded lately</div>
      {rows.map((r) => (
        <div className="docs-change" key={`${r.scope}/${r.id}`}>
          <div className="docs-change-line">
            <span className="docs-change-who">{r.who}</span> {r.type}: {r.body.split("\n")[0]}
            <span className="docs-change-meta">
              {scopeWords(r.scope, names)} · {ago(r.at, now)}
            </span>
          </div>
          <div className="docs-change-actions">
            <button
              className="docs-btn"
              title="Withdraw it. It stays in the record, marked as withdrawn."
              onClick={() =>
                invoke("memory_retract", { scope: r.scope, id: r.id })
                  .then(load)
                  .catch((e) => tellCouldNot("withdraw that", e))
              }
            >
              Withdraw
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** The person records a statement into a project of this profile, or their notes. */
export function RecordForm() {
  const projects = useStore((s) => s.projects);
  const [scope, setScope] = useState("global");
  const [type, setType] = useState("decision");
  const [body, setBody] = useState("");
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="docs-changes-group">
      <div className="docs-settings-label">Record</div>
      <div className="docs-change-actions">
        <select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Where">
          <option value="global">Your notes</option>
          {projects.map((p) => (
            <option key={p.id} value={`project:${p.id}`}>
              {p.name}
            </option>
          ))}
        </select>
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="What kind">
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </div>
      <textarea className="docs-private-text" rows={2} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="docs-change-actions">
        <button
          className="docs-btn"
          disabled={body.trim() === ""}
          onClick={() =>
            invoke("memory_record_person", { scope, statementType: type, body })
              .then(() => {
                setBody("");
                setNote("Recorded.");
              })
              .catch((e) => setNote(explain("record that", e, "memory-record")))
          }
        >
          Record
        </button>
      </div>
      {note && <p className="docs-change-note">{note}</p>}
    </div>
  );
}
