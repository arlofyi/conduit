import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "../confirmDialog";
import { explain } from "../tell";
import { ago } from "./agentAccess";

interface PrivateSessionRow {
  sessionId: string;
  name: string;
  project: string;
  count: number;
}

interface PrivateRecordRow {
  id: string;
  kind: string;
  type: string;
  body: string;
  at: number;
  promoted: boolean;
  text: string | null;
}

type Target = "project" | "profile" | "global";

const TARGET_WORDS: Record<Target, string> = {
  project: "its project",
  profile: "the project's profile",
  global: "your notes",
};

/**
 * What private sessions recorded, kept in their sealed compartments. Nothing here leaves a
 * compartment unless the person promotes it, with the text they approve (memory spec D8):
 * the box holds the record's text to redact before promoting.
 */
export function PrivateMemory() {
  const [sessions, setSessions] = useState<PrivateSessionRow[]>([]);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    invoke<PrivateSessionRow[]>("memory_private_sessions")
      .then(setSessions)
      .catch(() => setSessions([]));
  }, []);

  if (sessions.length === 0) return null;
  return (
    <div className="docs-changes-group">
      <div className="docs-settings-label">Private sessions</div>
      <p className="docs-changes-hint">
        What sensitive and local-only sessions recorded stays with them. Promote a record by hand, with the words you
        choose, to share it.
      </p>
      {sessions.map((s) => (
        <div className="docs-change" key={s.sessionId}>
          <button className="docs-change-line" aria-expanded={open === s.sessionId} onClick={() => setOpen(open === s.sessionId ? null : s.sessionId)}>
            <span className="docs-change-who">{s.name}</span> in {s.project}
            <span className="docs-change-meta">{s.count === 1 ? "1 record" : `${s.count} records`}</span>
          </button>
          {open === s.sessionId && <PrivateRecords session={s} />}
        </div>
      ))}
    </div>
  );
}

function PrivateRecords({ session }: { session: PrivateSessionRow }) {
  const [records, setRecords] = useState<PrivateRecordRow[] | null>(null);
  const load = () =>
    invoke<PrivateRecordRow[]>("memory_private_records", { sessionId: session.sessionId })
      .then(setRecords)
      .catch(() => setRecords([]));
  useEffect(() => {
    void load();
  }, [session.sessionId]);

  if (records === null) return <p className="docs-change-note">Reading…</p>;
  const now = Date.now();
  return (
    <div className="docs-private-records">
      {records.map((r) => (
        <PrivateRecord key={r.id} session={session} record={r} now={now} onDone={() => void load()} />
      ))}
    </div>
  );
}

function PrivateRecord({
  session,
  record,
  now,
  onDone,
}: {
  session: PrivateSessionRow;
  record: PrivateRecordRow;
  now: number;
  onDone: () => void;
}) {
  const [text, setText] = useState(record.body);
  const [target, setTarget] = useState<Target>("project");
  const [note, setNote] = useState<string | null>(null);

  const promote = async () => {
    const where = TARGET_WORDS[target];
    const readers =
      target === "global"
        ? "every project you let read your notes"
        : target === "profile"
          ? "every session of the projects in that profile"
          : `every session in ${session.project}`;
    if (!(await confirmDialog(`Promote this to ${where}? It will be readable by ${readers}.`))) return;
    try {
      await invoke("memory_promote_private", {
        sessionId: session.sessionId,
        recordId: record.id,
        body: text,
        target,
      });
      setNote(`Promoted to ${where}.`);
      onDone();
    } catch (e) {
      setNote(explain("promote that record", e, "memory-promote"));
    }
  };

  return (
    <div className="docs-private-record">
      <div className="docs-change-meta">
        {record.type} · {ago(record.at, now)}
        {record.promoted ? " · promoted" : ""}
      </div>
      {record.text !== null && <pre className="docs-change-diff">{record.text}</pre>}
      <textarea className="docs-private-text" value={text} onChange={(e) => setText(e.target.value)} rows={3} />
      <div className="docs-change-actions">
        <select value={target} onChange={(e) => setTarget(e.target.value as Target)} aria-label="Where to promote it">
          {(Object.keys(TARGET_WORDS) as Target[]).map((t) => (
            <option key={t} value={t}>
              {TARGET_WORDS[t]}
            </option>
          ))}
        </select>
        <button className="docs-btn" disabled={text.trim() === ""} onClick={() => void promote()}>
          Promote
        </button>
      </div>
      {note && <p className="docs-change-note">{note}</p>}
    </div>
  );
}
