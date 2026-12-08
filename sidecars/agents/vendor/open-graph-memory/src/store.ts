// The ledger in SQLite, for a host that needs memory to survive a restart:
// the sources, the claims that cite them, and the vectors of everything
// embedded. One file, opened with Node's own node:sqlite, so still no
// dependencies.
//
// Append-only is enforced by the database, not by the caller behaving: a
// trigger refuses every UPDATE and DELETE on `claim` and on `source`.
// Vectors are a cache, keyed by the embedding model and the text, and can be
// deleted at any time.
//
// A `scope` is whose memory a row belongs to (one agent, one user). Scopes
// share a file and never see each other's rows.

import { DatabaseSync } from "node:sqlite"
import type { Claim } from "./ledger.ts"

/** A piece of evidence: one message, one paragraph of a document, one record. */
export interface Source {
  /** Unique within its scope. Use the host's own id for it, so a citation leads back. */
  id: string
  /** What it was said or written as part of: a conversation, a document, a report. Sources of one session are read together. */
  session: string
  /** Named with whoever said or wrote it, "Ana: I moved to Lisbon", because the extractor reads nothing else. */
  text: string
  /** When it was said or written, ISO 8601. */
  at: string
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS source (
    scope    TEXT NOT NULL,
    id       TEXT NOT NULL,
    session  TEXT NOT NULL,
    text     TEXT NOT NULL,
    at       TEXT NOT NULL,
    -- The order sources arrived in, which within a session is the order they were said.
    seq      INTEGER PRIMARY KEY AUTOINCREMENT,
    UNIQUE (scope, id)
  );

  CREATE TABLE IF NOT EXISTS claim (
    scope        TEXT NOT NULL,
    id           TEXT NOT NULL,
    kind         TEXT NOT NULL,
    subject      TEXT NOT NULL,
    predicate    TEXT NOT NULL,
    object       TEXT,
    qualifiers   TEXT NOT NULL,
    text         TEXT NOT NULL,
    valid_from   TEXT,
    valid_to     TEXT,
    recorded_at  TEXT NOT NULL,
    -- A JSON list of source ids, never empty.
    sources      TEXT NOT NULL CHECK (json_array_length(sources) > 0),
    confidence   REAL NOT NULL,
    actor        TEXT NOT NULL,
    extractor    TEXT NOT NULL,
    retracts     TEXT,
    seq          INTEGER PRIMARY KEY AUTOINCREMENT,
    UNIQUE (scope, id)
  );

  CREATE TRIGGER IF NOT EXISTS claim_is_never_edited BEFORE UPDATE ON claim
    BEGIN SELECT RAISE(ABORT, 'the ledger is append-only: a correction is a new claim'); END;
  CREATE TRIGGER IF NOT EXISTS claim_is_never_deleted BEFORE DELETE ON claim
    BEGIN SELECT RAISE(ABORT, 'the ledger is append-only: retract the claim instead'); END;
  CREATE TRIGGER IF NOT EXISTS source_is_never_edited BEFORE UPDATE ON source
    BEGIN SELECT RAISE(ABORT, 'a source is immutable'); END;
  CREATE TRIGGER IF NOT EXISTS source_is_never_deleted BEFORE DELETE ON source
    BEGIN SELECT RAISE(ABORT, 'a source is immutable'); END;

  CREATE TABLE IF NOT EXISTS vector (
    model  TEXT NOT NULL,
    hash   TEXT NOT NULL,
    vec    BLOB NOT NULL,
    PRIMARY KEY (model, hash)
  );
`

interface ClaimRow {
  id: string; kind: Claim["kind"]; subject: string; predicate: string; object: string | null; qualifiers: string; text: string
  valid_from: string | null; valid_to: string | null; recorded_at: string; sources: string; confidence: number
  actor: Claim["actor"]; extractor: string; retracts: string | null
}

function toClaim(r: ClaimRow): Claim {
  return {
    id: r.id, kind: r.kind, subject: r.subject, predicate: r.predicate, object: r.object,
    qualifiers: JSON.parse(r.qualifiers) as Record<string, string>, text: r.text,
    validFrom: r.valid_from, validTo: r.valid_to, recordedAt: r.recorded_at,
    sources: JSON.parse(r.sources) as string[], confidence: r.confidence, actor: r.actor, extractor: r.extractor,
    ...(r.retracts ? { retracts: r.retracts } : {}),
  }
}

export class Store {
  readonly db: DatabaseSync

  /** `path` is a file, made if it is not there, or ":memory:" for a store that lasts as long as the process. */
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec("PRAGMA journal_mode = WAL")
    this.db.exec(SCHEMA)
  }

  /** Stores the sources that are not already there, and returns those, in the order given. */
  addSources(scope: string, sources: Source[]): Source[] {
    const insert = this.db.prepare("INSERT OR IGNORE INTO source (scope, id, session, text, at) VALUES (?, ?, ?, ?, ?)")
    return this.atomically(() => sources.filter((s) => insert.run(scope, s.id, s.session, s.text, s.at).changes > 0))
  }

  sources(scope: string): Source[] {
    const rows = this.db.prepare("SELECT id, session, text, at FROM source WHERE scope = ? ORDER BY seq").all(scope) as unknown as Source[]
    // node:sqlite hands back rows with no prototype. A host gets plain objects.
    return rows.map((row) => ({ ...row }))
  }

  /** Appends claims, all or none. A claim with no source is refused, as in the in-memory ledger. */
  append(scope: string, claims: Claim[]): void {
    const insert = this.db.prepare(
      `INSERT INTO claim (scope, id, kind, subject, predicate, object, qualifiers, text, valid_from, valid_to, recorded_at, sources, confidence, actor, extractor, retracts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    this.atomically(() => {
      for (const c of claims) {
        if (!c.sources.length) throw new Error(`claim ${c.id} has no source`) // no source, no claim
        insert.run(scope, c.id, c.kind, c.subject, c.predicate, c.object, JSON.stringify(c.qualifiers), c.text, c.validFrom, c.validTo, c.recordedAt, JSON.stringify(c.sources), c.confidence, c.actor, c.extractor, c.retracts ?? null)
      }
    })
  }

  /** Every claim of a scope, of every kind, in the order it was appended. */
  claims(scope: string): Claim[] {
    return (this.db.prepare("SELECT * FROM claim WHERE scope = ? ORDER BY seq").all(scope) as unknown as ClaimRow[]).map(toClaim)
  }

  vector(model: string, hash: string): Float32Array | undefined {
    const row = this.db.prepare("SELECT vec FROM vector WHERE model = ? AND hash = ?").get(model, hash) as { vec: Uint8Array } | undefined
    // The bytes may sit at any offset of a shared buffer, so copy exactly this vector's.
    return row && new Float32Array(row.vec.buffer.slice(row.vec.byteOffset, row.vec.byteOffset + row.vec.byteLength))
  }

  saveVector(model: string, hash: string, vec: Float32Array): void {
    this.db.prepare("INSERT OR REPLACE INTO vector (model, hash, vec) VALUES (?, ?, ?)").run(model, hash, new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength))
  }

  close(): void {
    this.db.close()
  }

  private atomically<T>(work: () => T): T {
    this.db.exec("BEGIN")
    try {
      const out = work()
      this.db.exec("COMMIT")
      return out
    } catch (e) {
      this.db.exec("ROLLBACK")
      throw e
    }
  }
}
