import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { PURGE_REASONS, hitLine, purgeQuestion, type PersonHit } from "../docs/memorySearch";
import { useStore } from "../store";
import { explain } from "../tell";
import { Button, Notice, SettingsSection } from "./ui";

/**
 * Find what Conduit remembers and purge a record for good (memory stage 4, design 6.4).
 * The search reads the active profile's scopes and global, private compartments included;
 * a purge takes every copy Conduit made and is asked about first, never a modal by surprise.
 */
export function MemorySearch() {
  const projects = useStore((s) => s.projects);
  const names = useMemo(() => Object.fromEntries(projects.map((p) => [p.id, p.name])), [projects]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<PersonHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<PersonHit | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const search = () => {
    setError(null);
    setDone(null);
    if (!query.trim()) return;
    invoke<PersonHit[]>("memory_search_person", { query })
      .then(setHits)
      .catch((e) => setError(explain("search memory", e, "memory-search")));
  };

  return (
    <SettingsSection
      title="Find and purge"
      description="Search what Conduit remembers for you. Purging removes a record and the copies Conduit made of it for good, for a secret or something private shared by mistake."
    >
      <div className="memory-search-row">
        <input
          className="memory-search-input"
          value={query}
          placeholder="Words to look for"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && search()}
        />
        <Button onClick={search}>Search</Button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {done && <Notice tone="info">{done}</Notice>}
      {hits !== null && hits.length === 0 && <p className="ui-section-desc">Nothing remembered matches.</p>}
      {hits?.map((h) => (
        <div key={`${h.scope}/${h.id}`} className="memory-search-hit">
          <span className="memory-search-line">{hitLine(h, names)}</span>
          <Button variant="danger" onClick={() => setAsking(h)}>
            Purge…
          </Button>
        </div>
      ))}
      {asking && (
        <PurgeDialog
          hit={asking}
          onClose={() => setAsking(null)}
          onDone={(n) => {
            setAsking(null);
            setHits((list) => list?.filter((x) => x.id !== asking.id) ?? null);
            setDone(n === 1 ? "Purged." : `Purged, with ${n - 1} copies.`);
          }}
        />
      )}
    </SettingsSection>
  );
}

function PurgeDialog({ hit, onClose, onDone }: { hit: PersonHit; onClose: () => void; onDone: (n: number) => void }) {
  const q = purgeQuestion(hit);
  const [reason, setReason] = useState<string | null>(null);
  const [mirror, setMirror] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const purge = () => {
    if (!reason) return;
    setBusy(true);
    invoke<number>("memory_purge", { scope: hit.scope, sealed: hit.sealed, id: hit.id, reason, deleteMirror: mirror })
      .then(onDone)
      .catch((e) => setError(explain("purge that", e, "memory-purge")))
      .finally(() => setBusy(false));
  };
  return (
    <div className="dialog-overlay" onClick={busy ? undefined : onClose}>
      <div className="dialog" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-title">{q.title}</div>
        <div className="dialog-note">“{hit.title}”</div>
        <div className="dialog-note">{q.body}</div>
        <fieldset className="memory-purge-reasons">
          <legend>Why it goes</legend>
          {PURGE_REASONS.map((r) => (
            <label key={r.value} className="dialog-toggle">
              <input type="radio" name="purge-reason" checked={reason === r.value} onChange={() => setReason(r.value)} />
              <span>{r.label}</span>
            </label>
          ))}
        </fieldset>
        {q.offerMirror && (
          <label className="dialog-toggle">
            <input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} />
            <span>Also delete Conduit&rsquo;s copy of this session&rsquo;s transcript</span>
          </label>
        )}
        {error && <div className="dialog-note">{error}</div>}
        <div className="dialog-actions">
          <button onClick={onClose} disabled={busy} autoFocus>
            Cancel
          </button>
          <button className="danger" onClick={purge} disabled={busy || !reason}>
            Purge for good
          </button>
        </div>
      </div>
    </div>
  );
}
