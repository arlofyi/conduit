import { describe, expect, it } from "vitest";
import {
  agoWords,
  countsOf,
  dueWords,
  failureKind,
  failureWords,
  heldOwner,
  heldSessions,
  inWords,
  jobsBySession,
  needsWhat,
  needsYouCount,
  nowBoard,
  nowKeyAction,
  replyPlan,
  shortenWords,
  shownJobs,
  spanWords,
  stepIndex,
  summarySentence,
  tallyCells,
  upcomingRuns,
  usageLines,
  waitedWords,
  type KeyContext,
  type NowLive,
  type NowProject,
} from "./nowList";
import type { URow, UWindow } from "./usageRows";

const proj = (id: string, ...sessions: (string | [string, true])[]): NowProject => ({
  id,
  name: id.toUpperCase(),
  color: id === "a" ? "#abc" : undefined,
  sessions: sessions.map((s) =>
    typeof s === "string"
      ? { id: s, name: `n-${s}`, agent: "claude" }
      : { id: s[0], name: `n-${s[0]}`, agent: "claude", stopped: true },
  ),
});
const ids = (rows: { sessionId: string }[]) => rows.map((r) => r.sessionId);
const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;

describe("nowBoard", () => {
  it("puts each session in the section its status names", () => {
    const projects = [proj("a", "a1", "a2", "a3"), proj("b", "b1", "b2", "b3")];
    const live: NowLive = {
      a1: { status: "running" },
      a2: { status: "needsInput" },
      a3: { status: "idle", updatedAt: NOW - HOUR },
      b1: { status: "needsInput" },
      b2: { status: "done" },
      b3: { status: "running" },
    };
    const b = nowBoard(projects, live, { nowMs: NOW });
    expect(ids(b.needsYou)).toEqual(["a2", "b1"]);
    expect(ids(b.finished)).toEqual(["b2"]);
    expect(ids(b.working)).toEqual(["a1", "b3"]);
    expect(ids(b.earlier)).toEqual(["a3"]);
  });

  it("carries the project, the session and what the session reported", () => {
    const b = nowBoard(
      [{ id: "a", name: "A", color: "#abc", sessions: [{ id: "s", name: "fix", agent: "codex", branch: "feat/x" }] }],
      {
        s: { status: "running", activity: "Bash: cargo test", compacting: true, permissionMode: "plan", since: 5, updatedAt: 9 },
      },
    );
    expect(b.working[0]).toEqual({
      projectId: "a",
      projectName: "A",
      projectColor: "#abc",
      sessionId: "s",
      sessionName: "fix",
      agent: "codex",
      branch: "feat/x",
      status: "running",
      activity: "Bash: cargo test",
      needsKind: undefined,
      compacting: true,
      permissionMode: "plan",
      updatedAt: 9,
      since: 5,
      failed: undefined,
      ended: undefined,
    });
  });

  it("lists who has waited longest first under Needs you, and unknown times last", () => {
    const live: NowLive = {
      a1: { status: "needsInput", since: NOW - 2 * MIN },
      a2: { status: "needsInput", since: NOW - 9 * MIN },
      a3: { status: "needsInput" },
      a4: { status: "needsInput", updatedAt: NOW - 5 * MIN },
    };
    expect(ids(nowBoard([proj("a", "a1", "a2", "a3", "a4")], live).needsYou)).toEqual(["a2", "a4", "a1", "a3"]);
  });

  it("measures a wait from when the status began, not from when it was last repeated", () => {
    const live: NowLive = {
      a1: { status: "needsInput", since: NOW - 9 * MIN, updatedAt: NOW - 1 * MIN },
      a2: { status: "needsInput", since: NOW - 4 * MIN, updatedAt: NOW - 4 * MIN },
    };
    expect(ids(nowBoard([proj("a", "a2", "a1")], live).needsYou)).toEqual(["a1", "a2"]);
  });

  it("lists the newest finished first", () => {
    const live: NowLive = {
      a1: { status: "done", updatedAt: NOW - 9 * MIN },
      a2: { status: "done", updatedAt: NOW - 1 * MIN },
      a3: { status: "done", updatedAt: NOW - 4 * MIN },
    };
    expect(ids(nowBoard([proj("a", "a1", "a2", "a3")], live).finished)).toEqual(["a2", "a3", "a1"]);
  });

  it("puts a session that holds a question under Needs you whatever its status", () => {
    const live: NowLive = { a1: { status: "running" }, a2: { status: "running" }, a3: { status: "done" } };
    const b = nowBoard([proj("a", "a1", "a2", "a3", "a4")], live, { held: new Set(["a2", "a3", "a4"]) });
    expect(ids(b.needsYou).sort()).toEqual(["a2", "a3", "a4"]);
    expect(ids(b.working)).toEqual(["a1"]);
    expect(b.finished).toEqual([]);
  });

  it("keeps Earlier to idle sessions heard from in the last day", () => {
    const live: NowLive = {
      a1: { status: "idle", updatedAt: NOW - 2 * HOUR },
      a2: { status: "idle", updatedAt: NOW - 25 * HOUR },
      a3: { status: "idle" },
      a4: { status: "idle", updatedAt: NOW - MIN },
    };
    expect(ids(nowBoard([proj("a", "a1", "a2", "a3", "a4")], live, { nowMs: NOW }).earlier)).toEqual(["a4", "a1"]);
  });

  it("counts a stopped or parked session as asleep and never lists it as busy", () => {
    const live: NowLive = { a1: { status: "running" }, a2: { status: "needsInput" } };
    const b = nowBoard([proj("a", ["a1", true], ["a2", true], "a3", "a4")], live, { parked: { a3: true } });
    expect(b.needsYou).toEqual([]);
    expect(b.working).toEqual([]);
    expect(b.asleep.map((r) => [r.sessionId, r.why])).toEqual([
      ["a1", "stopped"],
      ["a2", "stopped"],
      ["a3", "parked"],
    ]);
  });

  it("lists nothing for a session that has never reported", () => {
    const b = nowBoard([proj("a", "a1")], {});
    expect([b.needsYou, b.working, b.finished, b.earlier, b.asleep].every((l) => l.length === 0)).toBe(true);
  });

  it("only sees the projects it is given", () => {
    const live: NowLive = { a1: { status: "needsInput" }, hidden: { status: "needsInput" } };
    expect(ids(nowBoard([proj("a", "a1")], live).needsYou)).toEqual(["a1"]);
  });
});

describe("needsYouCount", () => {
  it("is the number of cards under Needs you", () => {
    const projects = [proj("a", "a1", "a2", "a3")];
    const live: NowLive = { a1: { status: "needsInput" }, a2: { status: "running" }, a3: { status: "done" } };
    const held = new Set(["a2"]);
    expect(needsYouCount(projects, live, held)).toBe(nowBoard(projects, live, { held }).needsYou.length);
    expect(needsYouCount(projects, live, held)).toBe(2);
    expect(needsYouCount(projects, live)).toBe(1);
  });

  it("does not count a held item whose session this window does not show", () => {
    expect(needsYouCount([proj("a", "a1")], {}, new Set(["elsewhere"]))).toBe(0);
  });
});

describe("heldSessions", () => {
  it("names every session with a question or a permission, once", () => {
    expect([...heldSessions([{ session: "a" }, { session: "b" }], [{ session: "b" }, { session: "c" }])].sort()).toEqual(["a", "b", "c"]);
  });
});

describe("durations", () => {
  it("words a span", () => {
    expect(spanWords(-5)).toBe("under a minute");
    expect(spanWords(59_000)).toBe("under a minute");
    expect(spanWords(MIN)).toBe("1 min");
    expect(spanWords(59 * MIN + 59_000)).toBe("59 min");
    expect(spanWords(HOUR)).toBe("1 h");
    expect(spanWords(2 * HOUR + 5 * MIN)).toBe("2 h 5 min");
    expect(spanWords(7 * HOUR + 30 * MIN)).toBe("7 h");
    expect(spanWords(24 * HOUR)).toBe("1 day");
    expect(spanWords(73 * HOUR)).toBe("3 days");
  });

  it("words the past and the future", () => {
    expect(agoWords(20_000)).toBe("just now");
    expect(agoWords(4 * MIN)).toBe("4 min ago");
    expect(inWords(0)).toBe("due now");
    expect(inWords(-MIN)).toBe("due now");
    expect(inWords(12 * MIN)).toBe("in 12 min");
  });

  it("says how long a row has waited, or nothing when nobody recorded it", () => {
    expect(waitedWords({ since: NOW - 4 * MIN, updatedAt: NOW }, NOW)).toBe("4 min");
    expect(waitedWords({ updatedAt: NOW - 2 * HOUR }, NOW)).toBe("2 h");
    expect(waitedWords({}, NOW)).toBeNull();
  });
});

describe("the header", () => {
  const board = (w: number, r: number, f: number, e = 0) =>
    nowBoard(
      [proj("a", ...Array.from({ length: w + r + f + e }, (_, i) => `s${i}`))],
      Object.fromEntries(
        Array.from({ length: w + r + f + e }, (_, i) => [
          `s${i}`,
          { status: i < w ? "needsInput" : i < w + r ? "running" : i < w + r + f ? "done" : "idle", updatedAt: NOW },
        ]),
      ),
      { nowMs: NOW },
    );

  it("says the counts in one sentence, what needs you first", () => {
    expect(summarySentence(countsOf(board(2, 3, 1)))).toBe("2 waiting on you, 3 working, 1 finished");
    expect(summarySentence(countsOf(board(0, 1, 0)))).toBe("1 working");
    expect(summarySentence(countsOf(board(0, 0, 0, 2)))).toBe("All quiet");
  });

  it("keeps a zero cell, and warns only where something waits", () => {
    const cells = tallyCells(board(0, 2, 1, 3), null);
    expect(cells.map((c) => [c.id, c.count])).toEqual([
      ["needs", 0],
      ["working", 2],
      ["finished", 1],
      ["earlier", 3],
    ]);
    expect(cells.filter((c) => c.warn).map((c) => c.id)).toEqual(["needs"]);
    expect(new Set(cells.map((c) => c.target)).size).toBe(4);
  });

  it("shows the user's tasks in the last cell once a task list is connected", () => {
    const last = tallyCells(board(1, 0, 0), 7)[3];
    expect([last.id, last.label, last.count]).toEqual(["tasks", "Your tasks", 7]);
    expect(tallyCells(board(1, 0, 0), 0)[3].id).toBe("tasks");
  });
});

describe("shortenWords", () => {
  it("flattens whitespace and markdown marks", () => {
    expect(shortenWords("## Done\n\nI **fixed** the `parser`.\n")).toBe("Done I fixed the parser.");
  });

  it("drops code blocks, also one the tail cut left open", () => {
    expect(shortenWords("Here:\n```ts\nconst a = 1;\n```\nAll good.")).toBe("Here: All good.");
    expect(shortenWords("Look:\n```sh\nrm -rf")).toBe("Look:");
  });

  it("cuts at a word and says so", () => {
    const out = shortenWords("alpha beta gamma delta epsilon", 18)!;
    expect(out).toBe("alpha beta gamma…");
    expect(out.length).toBeLessThanOrEqual(19);
  });

  it("is null when there is nothing to say", () => {
    expect(shortenWords(null)).toBeNull();
    expect(shortenWords("  \n ")).toBeNull();
    expect(shortenWords("```\ncode only\n```")).toBeNull();
  });
});

describe("a failed turn", () => {
  it("keeps only a short safe kind, as Rust does", () => {
    expect(failureKind("rate_limit")).toBe("rate_limit");
    expect(failureKind("Rate limit!")).toBe("unknown");
    expect(failureKind("")).toBe("unknown");
    expect(failureKind(undefined)).toBe("unknown");
    expect(failureKind("a".repeat(41))).toBe("unknown");
  });

  it("says what went wrong in words", () => {
    expect(failureWords("rate_limit")).toBe("It hit a rate limit");
    expect(failureWords("unknown")).toBe("The turn ended on an error");
    expect(failureWords("context_overflow")).toBe("The turn ended on an error (context overflow)");
  });
});

describe("needsWhat", () => {
  it("never offers a text reply while a menu is on screen", () => {
    expect(needsWhat("permission").canReply).toBe(false);
    expect(needsWhat("question").canReply).toBe(false);
    expect(needsWhat("input").canReply).toBe(true);
    expect(needsWhat(undefined).canReply).toBe(true);
  });
});

describe("heldOwner", () => {
  it("gives Now the items of sessions it lists, and only on its own route", () => {
    expect(heldOwner("now", true)).toBe("now");
    expect(heldOwner("now", false)).toBe("dock");
    for (const route of ["project", "home", "canvas", "room", "work", "docs", "agent", "lead"]) {
      expect(heldOwner(route, true)).toBe("dock");
    }
  });
});

describe("replyPlan", () => {
  it("sends to a running session", () => {
    expect(replyPlan({ running: true, spawning: false, agent: "codex" })).toEqual({ kind: "send" });
    expect(replyPlan({ running: true, spawning: true, agent: "claude" })).toEqual({ kind: "send" });
  });

  it("starts a Claude session with the message rather than dropping it", () => {
    expect(replyPlan({ running: false, spawning: false, agent: "claude" })).toEqual({ kind: "start-and-send" });
  });

  it("refuses, with the reason, where the message cannot ride the start", () => {
    const plan = replyPlan({ running: false, spawning: false, agent: "codex", agentLabel: "Codex" });
    expect(plan.kind).toBe("refuse");
    if (plan.kind === "refuse") {
      expect(plan.reason).toContain("Codex");
      expect(plan.canStart).toBe(true);
    }
  });

  it("never types into the shell an exited agent left behind", () => {
    const plan = replyPlan({ running: true, spawning: false, agent: "claude", ended: true });
    expect(plan.kind).toBe("refuse");
    if (plan.kind === "refuse") expect(plan.canStart).toBe(false);
  });

  it("refuses while a start is still in flight, because the message would be lost", () => {
    const plan = replyPlan({ running: false, spawning: true, agent: "claude" });
    expect(plan).toEqual({ kind: "refuse", reason: "This session is still starting. Try again in a moment.", canStart: false });
  });
});

describe("nowKeyAction", () => {
  const onCard: KeyContext = { typing: false, covered: false, onCard: true, onControl: false };
  const onPage: KeyContext = { ...onCard, onCard: false };

  it("moves with J, K and the arrows, with or without a card in focus", () => {
    for (const ctx of [onCard, onPage]) {
      expect(nowKeyAction({ key: "j" }, ctx)).toEqual({ type: "move", step: 1 });
      expect(nowKeyAction({ key: "ArrowDown" }, ctx)).toEqual({ type: "move", step: 1 });
      expect(nowKeyAction({ key: "K" }, ctx)).toEqual({ type: "move", step: -1 });
      expect(nowKeyAction({ key: "ArrowUp" }, ctx)).toEqual({ type: "move", step: -1 });
    }
  });

  it("acts on the focused card", () => {
    expect(nowKeyAction({ key: "Enter" }, onCard)).toEqual({ type: "open" });
    expect(nowKeyAction({ key: "p" }, onCard)).toEqual({ type: "peek" });
    expect(nowKeyAction({ key: "r" }, onCard)).toEqual({ type: "reply" });
    expect(nowKeyAction({ key: "e" }, onCard)).toEqual({ type: "seen" });
    expect(nowKeyAction({ key: "1" }, onCard)).toEqual({ type: "answer", index: 0 });
    expect(nowKeyAction({ key: "9" }, onCard)).toEqual({ type: "answer", index: 8 });
    expect(nowKeyAction({ key: "0" }, onCard)).toBeNull();
  });

  it("does nothing card-shaped with no card in focus", () => {
    for (const key of ["Enter", "p", "r", "e", "1"]) expect(nowKeyAction({ key }, onPage)).toBeNull();
  });

  it("leaves Enter to a button inside a card, and still takes the letters there", () => {
    const onButton: KeyContext = { ...onPage, onControl: true };
    expect(nowKeyAction({ key: "Enter" }, onButton)).toBeNull();
    expect(nowKeyAction({ key: "p" }, onButton)).toEqual({ type: "peek" });
  });

  it("never fires while typing or while something covers the page", () => {
    for (const key of ["j", "k", "Enter", "p", "r", "e", "1", "ArrowDown"]) {
      expect(nowKeyAction({ key }, { ...onCard, typing: true })).toBeNull();
      expect(nowKeyAction({ key }, { ...onCard, covered: true })).toBeNull();
    }
  });

  it("leaves every chord to the app's own shortcuts", () => {
    for (const key of ["j", "k", "p", "1", "Enter", "ArrowLeft", "["]) {
      expect(nowKeyAction({ key, metaKey: true }, onCard)).toBeNull();
      expect(nowKeyAction({ key, ctrlKey: true }, onCard)).toBeNull();
      expect(nowKeyAction({ key, altKey: true }, onCard)).toBeNull();
    }
  });

  it("repeats a move while the key is held, and nothing else", () => {
    expect(nowKeyAction({ key: "j", repeat: true }, onCard)).toEqual({ type: "move", step: 1 });
    expect(nowKeyAction({ key: "e", repeat: true }, onCard)).toBeNull();
    expect(nowKeyAction({ key: "1", repeat: true }, onCard)).toBeNull();
  });
});

describe("stepIndex", () => {
  it("lands on the first card from nowhere, and stops at both ends", () => {
    expect(stepIndex(-1, 1, 4)).toBe(0);
    expect(stepIndex(-1, -1, 4)).toBe(0);
    expect(stepIndex(0, -1, 4)).toBe(0);
    expect(stepIndex(1, 1, 4)).toBe(2);
    expect(stepIndex(3, 1, 4)).toBe(3);
    expect(stepIndex(0, 1, 0)).toBe(-1);
  });
});

describe("upcomingRuns", () => {
  const s = (id: string, nextRunAt: string | null, enabled = true) => ({
    id,
    agentId: `agent-${id}`,
    title: `t-${id}`,
    enabled,
    nextRunAt,
    lastOutcome: null,
  });

  it("lists what will fire, soonest first, and never a paused one", () => {
    const runs = upcomingRuns(
      [s("late", "2026-12-10T09:00:00Z"), s("paused", "2026-12-09T08:00:00Z", false), s("soon", "2026-12-09T09:00:00Z"), s("none", null), s("bad", "nonsense")],
      { "agent-soon": "Mara" },
    );
    expect(runs.map((r) => r.id)).toEqual(["soon", "late"]);
    expect(runs[0].agentName).toBe("Mara");
    expect(runs[1].agentName).toBe("An agent");
    expect(runs[0].at).toBe(Date.parse("2026-12-09T09:00:00Z"));
  });

  it("keeps the list short", () => {
    const many = Array.from({ length: 9 }, (_, i) => s(`s${i}`, `2026-12-1${i}T00:00:00Z`));
    expect(upcomingRuns(many, {})).toHaveLength(5);
  });
});

describe("usageLines", () => {
  const win = (key: string, used: number, extra: Partial<UWindow> = {}): UWindow => ({
    key,
    label: key,
    kind: "fiveHour",
    group: "g",
    used,
    quota: true,
    resetsAt: null,
    disabled: false,
    ...extra,
  });
  const row = (key: string, windows: UWindow[], extra: Partial<URow> = {}): URow => ({
    agent: "claude",
    key,
    accountId: null,
    label: key,
    windows,
    connectable: false,
    minRemaining: 1,
    ...extra,
  });

  it("names each account's worst window, the fullest account first", () => {
    const lines = usageLines(
      [row("calm", [win("a", 0.1), win("b", 0.3)]), row("hot", [win("c", 0.92), win("d", 0.2)], { stale: true })],
      {},
    );
    expect(lines.map((l) => [l.account, l.window.key])).toEqual([
      ["hot", "c"],
      ["calm", "b"],
    ]);
    expect(lines[0].stale).toBe(true);
  });

  it("leaves out an account nothing could be read for, and a window the user hid", () => {
    const lines = usageLines(
      [row("unknown", [win("ctx", 0.9, { quota: false, kind: "context" })]), row("known", [win("w", 0.8, { kind: "weekly" }), win("f", 0.2)])],
      { weekly: false },
    );
    expect(lines.map((l) => [l.account, l.window.key])).toEqual([["known", "f"]]);
  });

  it("keeps to the few that matter", () => {
    const rows = Array.from({ length: 6 }, (_, i) => row(`r${i}`, [win(`w${i}`, i / 10)]));
    expect(usageLines(rows, {}).map((l) => l.account)).toEqual(["r5", "r4", "r3"]);
  });
});

describe("dueWords", () => {
  const noon = new Date(2026, 11, 9, 12, 0, 0).getTime();

  it("compares a calendar day with today", () => {
    expect(dueWords("2026-12-09", noon)).toEqual({ text: "due today", late: false });
    expect(dueWords("2026-12-10", noon)).toEqual({ text: "due tomorrow", late: false });
    expect(dueWords("2026-12-14", noon)).toEqual({ text: "due in 5 days", late: false });
    expect(dueWords("2026-12-08", noon)).toEqual({ text: "due yesterday", late: true });
    expect(dueWords("2026-12-01", noon)).toEqual({ text: "8 days late", late: true });
  });

  it("says nothing for no date or one it cannot read", () => {
    expect(dueWords(null, noon)).toBeNull();
    expect(dueWords("soon", noon)).toBeNull();
  });
});

describe("jobs on the page", () => {
  const job = (id: string, owner: string | null, running = true, startedMs = 0) => ({ id, name: id, owner, running, startedMs });

  it("shows running jobs of listed sessions and of no session, oldest first", () => {
    const jobs = [job("late", "s1", true, 9), job("hidden", "other"), job("done", "s1", false), job("nobody", null, true, 1)];
    expect(shownJobs(jobs, new Set(["s1"])).map((j) => j.id)).toEqual(["nobody", "late"]);
  });

  it("joins a session's running job names", () => {
    expect(jobsBySession([job("build", "s1"), job("test", "s1"), job("old", "s1", false), job("x", null)])).toEqual({ s1: "build, test" });
  });
});
