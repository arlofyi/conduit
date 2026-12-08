// The library: memory for one host, kept in one SQLite file, with the host's
// own model behind it. This is the API sketched in docs/CONCEPT.md §6, as far
// as it is built.
//
//   const memory = createGraphMemory({ path, chat, embed, model, embedModel })
//
//   await memory.ingest(scope, sources)        store sources, extract claims from them
//   await memory.evidence(scope, question)     the sources that answer it, with their claims
//   memory.timeline(scope, subject)            what was claimed about something, and when it stopped holding
//   memory.claims(scope, { asOf })             what is believed, now or as of an earlier moment
//   memory.sources(scope, ids)                 the words claims rest on
//   memory.assert(scope, claim)                a claim written by hand
//   memory.retract(scope, claimId, why)        a correction: a new claim, never an edit
//
// A `scope` is whose memory it is: one agent, one user. Reads return what is
// in the ledger and nothing else. The host decides what to do with it.
//
// The read paths are `dense` and `denseX` (src/retrieve.ts), which need no
// model call per search. R2-A, which plans each search with one, is not here
// yet: see bench/h2h/ogm-server.ts.

import { extractClaims } from "./extract.ts"
import { normEntity } from "./graph.ts"
import { Ledger, type ActorType, type Claim } from "./ledger.ts"
import { dot, normalise, sha1, type ChatFn, type EmbedFn } from "./llm.ts"
import { denseKey, denseXKey } from "./retrieve.ts"
import { Store, type Source } from "./store.ts"

export interface GraphMemoryOptions {
  /** The SQLite file, made if it is not there. ":memory:" keeps nothing. */
  path: string
  /** Reads a transcript and returns claims as JSON. Called once per session ingested, and never on a read. */
  chat: ChatFn
  /** Turns texts into vectors. Called on ingest, and once per question. */
  embed: EmbedFn
  /** Names the model behind `chat`. Recorded on every claim it extracts. */
  model: string
  /** Names the model behind `embed`. Vectors are kept under it, so changing the embedder never mixes two spaces. */
  embedModel: string
}

export interface EvidenceOptions {
  /** How many sources to return. Default 10. */
  limit?: number
  /** Answer from what was known at this moment (ISO 8601): later sources are not there and later retractions have not happened. */
  asOf?: string
  /** `denseX` ranks a source by its words and the claims that cite it. `dense` uses its words alone. Default denseX. */
  mode?: "dense" | "denseX"
}

/** One source that bears on a question, and the live claims that cite it. */
export interface Evidence {
  source: Source
  claims: Claim[]
  /** Cosine similarity to the question, for ordering. Not a probability. */
  score: number
}

/** One claim in a subject's history. `retractedAt` is set once it was taken back. */
export interface TimelineEntry {
  claim: Claim
  retractedAt: string | null
}

/** What a claim written by hand says. The rest of a Claim is filled in. */
export interface ManualClaim {
  subject: string
  predicate: string
  object: string | null
  text: string
  /** The sources it rests on. At least one: no source, no claim. */
  sources: string[]
  validFrom?: string | null
  validTo?: string | null
  qualifiers?: Record<string, string>
  actor?: ActorType
  /** When it was learned. Default now. */
  at?: string
}

export interface Retraction {
  /** Why, as a standalone sentence. It is the retraction's own text. */
  reason: string
  /** What the retraction rests on. Default: the sources of the claim it retracts. */
  sources?: string[]
  actor?: ActorType
  at?: string
}

export interface GraphMemory {
  /** Stores the sources that are new and extracts claims from them, a session at a time. Returns the claims added. Sources already stored are skipped, so it is safe to call again. */
  ingest(scope: string, sources: Source[]): Promise<Claim[]>
  evidence(scope: string, question: string, options?: EvidenceOptions): Promise<Evidence[]>
  /** Every claim ever asserted about a subject, retracted ones included, oldest first by when it was true. `predicate` narrows it. */
  timeline(scope: string, subject: string, predicate?: string): TimelineEntry[]
  /** The claims asserted and not retracted, now or as of a recorded time. */
  claims(scope: string, options?: { asOf?: string }): Claim[]
  /** The sources a scope holds, oldest first: all of them, or the ones with these ids. How a host shows what a claim rests on. */
  sources(scope: string, ids?: string[]): Source[]
  assert(scope: string, claim: ManualClaim): Claim
  retract(scope: string, claimId: string, why: Retraction): Claim
  close(): void
}

/** How many texts are sent to `embed` in one call. */
const EMBED_BATCH = 32

export function createGraphMemory({ path, chat, embed, model, embedModel }: GraphMemoryOptions): GraphMemory {
  const store = new Store(path)

  /** Unit vectors for texts, from the store where it has them and from `embed` where it does not. */
  async function vectors(texts: string[]): Promise<Float32Array[]> {
    const known = new Map<string, Float32Array>()
    const missing: string[] = []
    for (const text of new Set(texts)) {
      const vec = store.vector(embedModel, sha1(text))
      if (vec) known.set(text, vec)
      else missing.push(text)
    }

    for (let i = 0; i < missing.length; i += EMBED_BATCH) {
      const batch = missing.slice(i, i + EMBED_BATCH)
      const made = await embed(batch)
      if (made.length !== batch.length) throw new Error(`embed returned ${made.length} vectors for ${batch.length} texts`)
      batch.forEach((text, n) => {
        const vec = normalise(Float32Array.from(made[n]!))
        store.saveVector(embedModel, sha1(text), vec)
        known.set(text, vec)
      })
    }
    return texts.map((text) => known.get(text)!)
  }

  /** A scope's sources as of a moment, each with the text it is ranked by and the live claims that cite it. */
  function keyed(scope: string, { asOf, mode = "denseX" }: EvidenceOptions): Array<{ source: Source; claims: Claim[]; key: string }> {
    const sources = store.sources(scope).filter((s) => !asOf || s.at <= asOf)
    const citing = new Map<string, Claim[]>()
    for (const c of Ledger.of(store.claims(scope)).live(asOf)) for (const id of c.sources) citing.set(id, [...(citing.get(id) ?? []), c])

    return sources.map((source, i) => {
      // The turn before it, when that is part of the same session.
      const before = sources[i - 1]
      const prev = before?.session === source.session ? before.text : undefined
      const claims = citing.get(source.id) ?? []
      const key = mode === "dense" ? denseKey(source.text, prev) : denseXKey(source.text, prev, claims.map((c) => c.text))
      return { source, claims, key }
    })
  }

  function newClaim(scope: string, claim: Omit<Claim, "id" | "confidence" | "extractor">): Claim {
    const known = new Set(store.sources(scope).map((s) => s.id))
    const unknown = claim.sources.filter((id) => !known.has(id))
    if (unknown.length) throw new Error(`no such source in "${scope}": ${unknown.join(", ")}`)

    const full: Claim = { ...claim, id: `m-${sha1(`${scope}|${claim.recordedAt}|${claim.kind}|${claim.text}|${claim.retracts ?? ""}`).slice(0, 16)}`, confidence: 1, extractor: "manual" }
    store.append(scope, [full])
    return full
  }

  return {
    async ingest(scope, sources) {
      const fresh = store.addSources(scope, sources)

      const sessions = new Map<string, Source[]>()
      for (const s of fresh) sessions.set(s.session, [...(sessions.get(s.session) ?? []), s])

      const added: Claim[] = []
      for (const [session, batch] of sessions) {
        const claims = await extractClaims(chat, {
          // A session can be ingested in more than one go, so the batch's own sources are part of the id.
          idPrefix: `c-${sha1(`${scope}|${session}|${batch.map((s) => s.id).join(",")}`).slice(0, 16)}`,
          at: new Date(batch.at(-1)!.at),
          sources: batch,
          model,
        })
        store.append(scope, claims)
        added.push(...claims)
      }

      // Embedded now, so the first question after an ingest does not wait for it.
      if (fresh.length) await vectors(keyed(scope, {}).map((entry) => entry.key))
      return added
    },

    async evidence(scope, question, options = {}) {
      const entries = keyed(scope, options)
      if (!entries.length) return []

      const [q, ...keys] = await vectors([question, ...entries.map((entry) => entry.key)])
      return entries
        .map(({ source, claims }, i) => ({ source, claims, score: dot(q!, keys[i]!) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, options.limit ?? 10)
    },

    timeline(scope, subject, predicate) {
      const ledger = Ledger.of(store.claims(scope))
      const retractedAt = ledger.retractions()
      const about = normEntity(subject)
      const when = (c: Claim) => c.validFrom ?? c.recordedAt

      return ledger.claims
        .filter((c) => c.kind === "assert" && normEntity(c.subject) === about && (!predicate || c.predicate === predicate))
        .sort((a, b) => when(a).localeCompare(when(b)) || a.recordedAt.localeCompare(b.recordedAt))
        .map((claim) => ({ claim, retractedAt: retractedAt.get(claim.id) ?? null }))
    },

    claims: (scope, options = {}) => Ledger.of(store.claims(scope)).live(options.asOf),

    sources(scope, ids) {
      const wanted = ids && new Set(ids)
      return store.sources(scope).filter((s) => !wanted || wanted.has(s.id))
    },

    assert(scope, { subject, predicate, object, text, sources, validFrom = null, validTo = null, qualifiers = {}, actor = "user", at = new Date().toISOString() }) {
      return newClaim(scope, { kind: "assert", subject, predicate, object, qualifiers, text, validFrom, validTo, recordedAt: at, sources, actor })
    },

    retract(scope, claimId, { reason, sources, actor = "user", at = new Date().toISOString() }) {
      const target = store.claims(scope).find((c) => c.id === claimId)
      if (!target || target.kind !== "assert") throw new Error(`no asserted claim ${claimId} in "${scope}"`)

      return newClaim(scope, {
        kind: "retract", retracts: target.id, subject: target.subject, predicate: target.predicate, object: target.object,
        qualifiers: {}, text: reason, validFrom: null, validTo: null, recordedAt: at, sources: sources ?? target.sources, actor,
      })
    },

    close: () => store.close(),
  }
}
