import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { explain } from "../tell";
import { formatBytes } from "../conversationRepair";
import { ago } from "./agentAccess";
import { groupChanges, toolWords, type ChangeRow, type ChangeTexts } from "./changes";
import { useDocsStore } from "./docsStore";
import { lineDiff } from "./lineDiff";
import { PrivateMemory } from "./PrivateMemory";
import { ProposalsGroup, RecentRecords, RecordForm } from "./MemoryProposals";

interface ScopeUsage {
  scope: string;
  bytes: number;
}

/** A scope key in words, for the size line. */
function scopeWords(scope: string): string {
  if (scope === "global") return "your notes";
  if (scope === "private") return "private sessions";
  const [kind] = scope.split(":");
  return kind === "project" ? "a project" : kind === "session" ? "a session" : kind === "profile" ? "a profile" : scope;
}

/**
 * "What changed": every write an agent made to the vault, from the memory ledger, with
 * the diff, Keep, Undo and Open. Rows that replaced text no agent wrote come first, under
 * "Needs a look". Drawn in place of the notes (which stay mounted, hidden), never a modal.
 */
export function WhatChanged() {
  const rows = useDocsStore((s) => s.changes);
  const [usage, setUsage] = useState<ScopeUsage[]>([]);
  const groups = useMemo(() => groupChanges(rows), [rows]);
  const settled = rows.filter((r) => r.settled);

  useEffect(() => {
    void useDocsStore.getState().loadChanges();
    void invoke<ScopeUsage[]>("memory_usage")
      .then(setUsage)
      .catch(() => setUsage([]));
  }, []);
  useEffect(() => {
    useDocsStore.getState().markChangesSeen();
  }, [rows]);

  const now = Date.now();
  return (
    <section className="docs-changes" aria-label="What changed">
      <header className="docs-changes-head">
        <h2>What changed</h2>
        <button className="docs-btn" onClick={() => useDocsStore.getState().setWhatChanged(false)}>
          Back to notes
        </button>
      </header>
      <ProposalsGroup />
      {rows.length === 0 && <p className="docs-changes-empty">No agent has changed a note yet.</p>}
      {groups.needsLook.length > 0 && (
        <Group title="Needs a look" hint="An agent replaced text it did not write." rows={groups.needsLook} now={now} />
      )}
      {groups.routine.length > 0 && <Group title="Applied" rows={groups.routine} now={now} />}
      {settled.length > 0 && <Group title="Reviewed" rows={settled} now={now} />}
      <RecentRecords />
      <RecordForm />
      <PrivateMemory />
      {usage.length > 0 && (
        <footer className="docs-changes-foot">
          Memory on this computer: {usage.map((u) => `${scopeWords(u.scope)} ${formatBytes(u.bytes)}`).join(", ")}.
        </footer>
      )}
    </section>
  );
}

function Group({ title, hint, rows, now }: { title: string; hint?: string; rows: ChangeRow[]; now: number }) {
  return (
    <div className="docs-changes-group">
      <div className="docs-settings-label">{title}</div>
      {hint && <p className="docs-changes-hint">{hint}</p>}
      {rows.map((r) => (
        <Row key={r.id} row={r} now={now} />
      ))}
    </div>
  );
}

function Row({ row, now }: { row: ChangeRow; now: number }) {
  const [open, setOpen] = useState(false);
  const [texts, setTexts] = useState<ChangeTexts | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || texts) return;
    invoke<ChangeTexts>("memory_change_texts", { id: row.id })
      .then(setTexts)
      .catch(() => setTexts({ before: null, after: null }));
  }, [open, texts, row.id]);

  const act = (cmd: string, what: string) => {
    setBusy(true);
    setNote(null);
    invoke(cmd, { id: row.id })
      .then(() => useDocsStore.getState().loadChanges())
      .catch((e) => setNote(explain(what, e, "docs-changes")))
      .finally(() => setBusy(false));
  };

  return (
    <div className="docs-change">
      <button className="docs-change-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="docs-change-who">{row.who || "An agent"}</span> {toolWords(row.tool)}{" "}
        <span className="docs-change-path" title={row.path}>
          {row.path}
        </span>
        <span className="docs-change-meta">
          {ago(row.at, now)}
          {row.settled ? ` · ${row.settled}` : ""}
        </span>
      </button>
      {open && <Diff texts={texts} />}
      <div className="docs-change-actions">
        {!row.settled && (
          <>
            <button className="docs-btn" disabled={busy} onClick={() => act("memory_change_keep", "keep that change")}>
              Keep
            </button>
            <button
              className="docs-btn"
              disabled={busy}
              title="Put back the text from before this change, if the note still holds what it left"
              onClick={() => act("memory_change_undo", "undo that change")}
            >
              Undo
            </button>
          </>
        )}
        <button
          className="docs-btn"
          onClick={() => {
            const docs = useDocsStore.getState();
            docs.setWhatChanged(false);
            docs.open(row.path);
          }}
        >
          Open note
        </button>
      </div>
      {note && <p className="docs-change-note">{note}</p>}
    </div>
  );
}

function Diff({ texts }: { texts: ChangeTexts | null }) {
  if (!texts) return <p className="docs-change-note">Reading…</p>;
  if (texts.after === null) return <p className="docs-change-note">The text of this change was not kept.</p>;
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
