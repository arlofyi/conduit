import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createSqliteLedger } from "../ledger/sqliteLedger";
import { openMemoryDb } from "../store/db";
import { createProduct, setProductRepos } from "../store/products";
import { getProject, syncProjects } from "../store/projects";
import { createBriefs, STALE_CHECK_MS } from "./briefs";
import { STALE_AFTER_COMMITS } from "./firstBrief";
import type { LeadRuntime, WakeRequest } from "./runtime";

function setup() {
  const db = openMemoryDb();
  const ledger = createSqliteLedger(db);
  const requests: WakeRequest[] = [];

  /** Every brief comes back as a title naming who wrote it. */
  const runtime: LeadRuntime = {
    wake(request) {
      requests.push(request);
      return {
        id: `wake_${requests.length}`,
        stop: () => undefined,
        events: (async function* () {
          yield { type: "text" as const, text: `# ${request.project.displayName}\n\n## Purpose\nWritten by ${request.project.handle}.` };
          yield { type: "finished" as const };
        })(),
      };
    },
  };

  const repo = (id: string, name: string) => ({
    id,
    name,
    path: mkdtempSync(join(tmpdir(), `rooms-briefs-${id}-`)),
    color: "#c4906c",
    activity: { projectId: id, status: "idle" as const, sessions: [] },
    sessions: [],
  });
  syncProjects(db, [repo("p1", "arlo"), repo("p2", "arlo-desktop"), repo("p3", "lavvo")]);

  return { db, ledger, requests, briefs: createBriefs({ db, ledger, runtime }) };
}

describe("a product's brief", () => {
  it("is written from its repos' briefs, each of which is written first if missing", async () => {
    const { db, ledger, requests, briefs } = setup();
    ledger.writeBrief("p1", "# arlo\n\n## Purpose\nAlready known.", "lead");
    const product = createProduct(db, "Arlo", "arlo-product", ["p1", "p2"]);

    const brief = await briefs.ensure(product);

    expect(requests.map((request) => request.project.handle)).toEqual(["arlo-desktop", "arlo-product"]);
    expect(requests[1]!.prompt).toContain("Already known.");
    expect(requests[1]!.prompt).toContain("Written by arlo-desktop.");
    expect(brief?.body).toContain("Written by arlo-product.");
  });

  it("lets its lead read every repo under it, and no other", async () => {
    const { db, requests, briefs } = setup();
    const product = createProduct(db, "Arlo", "arlo-product", ["p1", "p2"]);

    await briefs.ensure(product);

    expect(requests.at(-1)!.access).toMatchObject({
      kind: "repo",
      roots: [getProject(db, "p1")!.repoPath, getProject(db, "p2")!.repoPath],
    });
  });

  it("is written once, then again when the product's repos change", async () => {
    const { db, requests, briefs } = setup();
    const product = createProduct(db, "Arlo", "arlo-product", ["p1"]);

    await briefs.ensure(product);
    expect(briefs.isDue(product)).toBe(false);
    await briefs.ensure(product);
    expect(requests).toHaveLength(2);

    await new Promise((resolve) => setTimeout(resolve, 3));
    setProductRepos(db, product.id, ["p1", "p3"]);

    expect(briefs.isDue(product)).toBe(true);
  });

  it("does not start two writes when asked twice at once", async () => {
    const { db, requests, briefs } = setup();
    const product = createProduct(db, "Arlo", "arlo-product", []);

    await Promise.all([briefs.ensure(product), briefs.ensure(product)]);

    expect(requests).toHaveLength(1);
  });
});

describe("a project's brief kept current", () => {
  /** A real git repo with `count` commits, for the staleness check. */
  function gitRepo(count: number): string {
    const dir = mkdtempSync(join(tmpdir(), "rooms-briefs-git-"));
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args]);
    git("init", "-q");
    for (let i = 0; i < count; i += 1) git("commit", "-q", "--allow-empty", "-m", `c${i}`);
    return dir;
  }

  function setupWithRepo(commits: number) {
    const db = openMemoryDb();
    const ledger = createSqliteLedger(db);
    const requests: WakeRequest[] = [];
    let fail = false;
    const runtime: LeadRuntime = {
      wake(request) {
        requests.push(request);
        return {
          id: `wake_${requests.length}`,
          stop: () => undefined,
          events: (async function* () {
            if (fail) throw new Error("The lead could not start.");
            yield { type: "text" as const, text: `# ${request.project.displayName}\n\n## Purpose\nRewritten.` };
            yield { type: "finished" as const };
          })(),
        };
      },
    };
    syncProjects(db, [
      {
        id: "p1",
        name: "arlo",
        path: gitRepo(commits),
        color: "#c4906c",
        activity: { projectId: "p1", status: "idle" as const, sessions: [] },
        sessions: [],
      },
    ]);
    let clock = 1_000_000;
    const briefs = createBriefs({ db, ledger, runtime, now: () => clock });
    return {
      db,
      ledger,
      requests,
      briefs,
      project: getProject(db, "p1")!,
      tick: (ms: number) => (clock += ms),
      failNext: () => (fail = true),
      /** Makes the brief older than every commit. */
      age: () => db.prepare("UPDATE briefs SET written_at = '2000-01-01T00:00:00.000Z'").run(),
    };
  }

  it("is stale once enough commits have landed since it was written, and not before", async () => {
    const few = setupWithRepo(STALE_AFTER_COMMITS - 1);
    few.ledger.writeBrief("p1", "# arlo\n\n## Purpose\nOld.", "lead");
    few.age();
    expect(await few.briefs.isStale(few.project)).toBe(false);

    const many = setupWithRepo(STALE_AFTER_COMMITS);
    many.ledger.writeBrief("p1", "# arlo\n\n## Purpose\nOld.", "lead");
    expect(await many.briefs.isStale(many.project)).toBe(false);
    many.age();
    expect(await many.briefs.isStale(many.project)).toBe(true);
  });

  it("is never stale without a brief, or outside a git repo", async () => {
    const { briefs, project } = setupWithRepo(STALE_AFTER_COMMITS);
    expect(await briefs.isStale(project)).toBe(false);

    const { ledger, briefs: plain } = setup();
    ledger.writeBrief("p1", "# arlo\n\n## Purpose\nOld.", "lead");
    expect(await plain.isStale(getProject(setup().db, "p1")!)).toBe(false);
  });

  it("is rewritten from the last brief and what the person told it, which it leaves alone", async () => {
    const { ledger, requests, briefs, project } = setupWithRepo(1);
    ledger.writeBrief("p1", "# arlo\n\n## Purpose\nEdited by me.", "user");
    ledger.writeBriefNotes("p1", "Jev is our classifier now.");

    const brief = await briefs.refresh(project);

    expect(brief?.body).toContain("Rewritten.");
    expect(brief?.writtenBy).toBe("lead");
    expect(requests[0]!.prompt).toContain("Edited by me.");
    expect(requests[0]!.prompt).toContain("The person edited this version");
    expect(requests[0]!.prompt).toContain("Jev is our classifier now.");
    expect(ledger.readBriefNotes("p1")?.body).toBe("Jev is our classifier now.");
  });

  it("refreshes a stale brief in the background, looking at most once in a while", async () => {
    const { ledger, requests, briefs, project, age, tick } = setupWithRepo(STALE_AFTER_COMMITS);
    ledger.writeBrief("p1", "# arlo\n\n## Purpose\nOld.", "lead");
    age();

    briefs.refreshIfStale(project);
    await vi.waitFor(() => expect(ledger.readBrief("p1")?.body).toContain("Rewritten."));
    expect(requests).toHaveLength(1);

    age();
    briefs.refreshIfStale(project);
    await new Promise((done) => setTimeout(done, 200));
    expect(requests).toHaveLength(1);

    tick(STALE_CHECK_MS);
    briefs.refreshIfStale(project);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
  });

  it("says why the last write failed, until one works", async () => {
    const { briefs, project, failNext } = setupWithRepo(1);
    failNext();
    await expect(briefs.refresh(project)).rejects.toThrow();
    expect(briefs.lastFailure("p1")).toContain("could not start");
    expect(briefs.isWriting("p1")).toBe(false);
  });
});
