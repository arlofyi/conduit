import { describe, expect, it } from "vitest";
import { PURGE_REASONS, hitLine, purgeQuestion, type PersonHit } from "./memorySearch";

const hit = (over: Partial<PersonHit> = {}): PersonHit => ({
  scope: "session:s1",
  sealed: false,
  id: "r1",
  kind: "statement",
  type: "fact",
  title: "The deploy token is X",
  at: Date.UTC(2026, 11, 20),
  closed: false,
  ...over,
});

describe("finding and purging a record", () => {
  it("offers the four reason classes Rust takes", () => {
    expect(PURGE_REASONS.map((r) => r.value)).toEqual(["secret", "private", "wrong", "other"]);
  });

  it("lines name the scope, the date and whether it was replaced", () => {
    expect(hitLine(hit(), {})).toBe("Session · 2026-12-20 · fact: The deploy token is X");
    expect(hitLine(hit({ scope: "project:p1", closed: true }), { p1: "Conduit" })).toBe(
      "Project Conduit · 2026-12-20 · fact: The deploy token is X (replaced)",
    );
    expect(hitLine(hit({ sealed: true }), {})).toContain("Private session");
  });

  it("the question says it cannot be undone and what it does not reach", () => {
    const q = purgeQuestion(hit());
    expect(q.title).toBe("Purge this record for good?");
    expect(q.body).toContain("cannot be undone");
    expect(q.body).toContain("copies Conduit made");
    expect(q.body).toContain("git history");
    expect(q.body).toContain("where a hired agent kept its memory before");
    expect(q.offerMirror).toBe(true);
    expect(purgeQuestion(hit({ scope: "global" })).offerMirror).toBe(false);
  });
});
