import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSqliteLedger } from "../ledger/sqliteLedger";
import { openMemoryDb } from "../store/db";
import { createProduct } from "../store/products";
import { getProject, syncProjects } from "../store/projects";
import { guardedAccess, type DeniedIn } from "./access";
import { createBriefs } from "./briefs";
import { NO_ACCESS, type LeadRuntime, type WakeRequest } from "./runtime";

function setup(pathOf: (name: string) => string = (name) => `/repos/${name}`) {
  const db = openMemoryDb();
  const repo = (id: string, name: string) => ({
    id,
    name,
    path: pathOf(name),
    color: "#c4906c",
    activity: { projectId: id, status: "idle" as const, sessions: [] },
    sessions: [],
  });
  syncProjects(db, [repo("p1", "arlo"), repo("p2", "lavvo")]);
  return { db, arlo: getProject(db, "p1")!, lavvo: getProject(db, "p2")! };
}

/** Each repo's private worktrees, as Conduit would give them. */
const privateIn =
  (byRepo: Record<string, readonly string[] | null>): DeniedIn =>
  async (repo) =>
    byRepo[repo.id] ?? (repo.id in byRepo ? null : []);

describe("guardedAccess", () => {
  it("leaves a repo's private worktrees out of what is read", async () => {
    const { db, arlo } = setup();
    const access = await guardedAccess(db, arlo, 10, privateIn({ p1: ["/repos/arlo/.claude/worktrees/secret"] }));
    expect(access).toEqual({ kind: "repo", roots: ["/repos/arlo"], maxReads: 10, denied: ["/repos/arlo/.claude/worktrees/secret"] });
  });

  it("reads nothing when Conduit cannot say what is private", async () => {
    const { db, arlo } = setup();
    expect(await guardedAccess(db, arlo, 10, privateIn({ p1: null }))).toBe(NO_ACCESS);
  });

  it("leaves out what is private in every repo of a product, and reads none of them if one is unknown", async () => {
    const { db, arlo, lavvo } = setup();
    const product = createProduct(db, "Suite", "suite", [arlo.id, lavvo.id]);

    const both = await guardedAccess(db, product, 10, privateIn({ p1: ["/repos/arlo/a"], p2: ["/repos/lavvo/b"] }));
    expect(both).toMatchObject({ kind: "repo", denied: ["/repos/arlo/a", "/repos/lavvo/b"] });

    expect(await guardedAccess(db, product, 10, privateIn({ p1: [], p2: null }))).toBe(NO_ACCESS);
  });

  it("leaves nothing out where there is no Conduit to ask", async () => {
    const { db, arlo } = setup();
    expect(await guardedAccess(db, arlo, 10)).toEqual({ kind: "repo", roots: ["/repos/arlo"], maxReads: 10, denied: [] });
  });
});

describe("a brief written inside Conduit", () => {
  function briefsWith(deniedIn: DeniedIn) {
    // A brief lists the repo's folder first, so the folder has to exist.
    const { db, arlo } = setup((name) => mkdtempSync(join(tmpdir(), `conduit-access-${name}-`)));
    const requests: WakeRequest[] = [];
    const runtime: LeadRuntime = {
      wake(request) {
        requests.push(request);
        return {
          id: "w",
          stop: () => undefined,
          events: (async function* () {
            yield { type: "text" as const, text: "# Arlo\n\n## Purpose\nA test." };
            yield { type: "finished" as const };
          })(),
        };
      },
    };
    return { arlo, requests, briefs: createBriefs({ db, ledger: createSqliteLedger(db), runtime, deniedIn }) };
  }

  it("is written without reading a private worktree", async () => {
    const { arlo, requests, briefs } = briefsWith(privateIn({ p1: ["/repos/arlo/.claude/worktrees/secret"] }));
    await briefs.ensure(arlo);
    expect(requests[0]?.access).toMatchObject({ kind: "repo", denied: ["/repos/arlo/.claude/worktrees/secret"] });
  });

  it("is not written when Conduit cannot say what is private", async () => {
    const { arlo, requests, briefs } = briefsWith(privateIn({ p1: null }));
    await expect(briefs.ensure(arlo)).rejects.toThrow(/could not say what is private/);
    expect(requests).toHaveLength(0);
  });
});
