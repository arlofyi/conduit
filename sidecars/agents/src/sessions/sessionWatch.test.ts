import { sessionsInConduit } from "./testSessions";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { LeadTurns, Turn } from "../chat/leadTurns";
import { openMemoryDb, type Db } from "../store/db";
import { syncProjects } from "../store/projects";
import { createSessionWatcher, type SessionWatcher } from "./sessionWatch";

let db: Db;
let conduitDataDir: string;
let turnsRun: Turn[];
let busy: boolean;
let watcher: SessionWatcher;

/** Writes Conduit's state as it would be with the one session in this state. */
function conduitSays(agentState: "running" | "done" | "needsInput" | null): void {
  const sessions = agentState === null ? [] : [{ id: "s1", name: "Add Play links", agent: "claude", agentState }];
  writeFileSync(
    join(conduitDataDir, "state.json"),
    JSON.stringify({ projects: [{ id: "p1", name: "arlo", path: "/p1", sessions }] }),
  );
}

beforeEach(() => {
  db = openMemoryDb();
  conduitDataDir = mkdtempSync(join(tmpdir(), "rooms-watch-"));
  turnsRun = [];
  busy = false;

  syncProjects(db, [
    { id: "p1", name: "arlo", path: "/p1", color: "#c4906c", activity: { projectId: "p1", status: "idle", sessions: [] }, sessions: [] },
  ]);

  const turns: LeadTurns = {
    run: async (turn) => void turnsRun.push(turn),
    stop: () => undefined,
    status: () => "listening",
    isBusy: () => busy,
    messages: () => [],
    page: () => ({ messages: [], hasEarlier: false }),
  };

  watcher = createSessionWatcher({ db, turns, sessions: sessionsInConduit(conduitDataDir) });
  watcher.watch({ conversationId: "room_1", speakerId: "p1", projectId: "p1", sessionName: "Add Play links" });
});

describe("a session a lead gave work to", () => {
  it("is reported on once, when it stops after having worked", async () => {
    conduitSays("running");
    await watcher.look();
    expect(turnsRun).toHaveLength(0);

    conduitSays("done");
    await watcher.look();
    await watcher.look();

    expect(turnsRun).toHaveLength(1);
    expect(turnsRun[0]).toMatchObject({ conversationId: "room_1", project: { id: "p1" }, reason: "handoff" });

    const { prompt } = turnsRun[0]!.prompts({ kind: "project", brief: null }, []);
    expect(prompt).toContain('The session "Add Play links" in @arlo has finished.');
  });

  it("is not reported on before it has begun", async () => {
    conduitSays("done");
    await watcher.look();

    conduitSays(null);
    await watcher.look();

    expect(turnsRun).toHaveLength(0);
  });

  it("says when it is waiting on you", async () => {
    conduitSays("running");
    await watcher.look();
    conduitSays("needsInput");
    await watcher.look();

    const { prompt } = turnsRun[0]!.prompts({ kind: "project", brief: null }, []);
    expect(prompt).toContain("waiting for the person to answer it");
  });

  it("waits its turn while a reply is being written in that conversation", async () => {
    conduitSays("running");
    await watcher.look();
    conduitSays("done");

    busy = true;
    await watcher.look();
    expect(turnsRun).toHaveLength(0);

    busy = false;
    await watcher.look();
    expect(turnsRun).toHaveLength(1);
  });

  it("is watched afresh when it is given more work", async () => {
    conduitSays("running");
    await watcher.look();
    conduitSays("done");
    await watcher.look();

    watcher.watch({ conversationId: "room_1", speakerId: "p1", projectId: "p1", sessionName: "Add Play links" });
    conduitSays("running");
    await watcher.look();
    conduitSays("done");
    await watcher.look();

    expect(turnsRun).toHaveLength(2);
  });
});
