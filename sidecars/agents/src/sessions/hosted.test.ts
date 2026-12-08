import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS, type Project, type Settings } from "@rooms/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { openMemoryDb, type Db } from "../store/db";
import { getProject, syncProjects } from "../store/projects";
import { createHostedSessions, type HostedSessions } from "./hosted";
import { writeHostFiles } from "./hostFiles";
import type { Tmux } from "./tmux";

let db: Db;
let project: Project;
let hosted: HostedSessions;
let settings: Settings;
/** Every tmux command the host ran, in order. */
let ran: string[][];
/** The terminals the fake tmux has open. */
let open: Set<string>;
let changes: number;

/** A tmux that opens and closes terminals in memory, so no agent is ever started by a test. */
function fakeTmux(): Tmux {
  return {
    async run(args) {
      ran.push([...args]);
      const [command] = args;

      if (command === "new-session") open.add(args[args.indexOf("-s") + 1]!);
      if (command === "kill-session") open.delete(args[args.indexOf("-t") + 1]!);
      if (command === "list-panes") return [...open].map((name) => `${name} 0 ${Math.floor(Date.now() / 1000)}`).join("\n");
      return "";
    },
    runWithInput: async () => undefined,
    control: () => {
      throw new Error("No test watches a terminal.");
    },
  };
}

const started = () => ran.find((args) => args[0] === "new-session")!;
const lastStarted = () => ran.findLast((args) => args[0] === "new-session")!;

beforeEach(() => {
  db = openMemoryDb();
  const repo = mkdtempSync(join(tmpdir(), "rooms-hosted-repo-"));
  syncProjects(db, [
    { id: "p1", name: "arlo", path: repo, color: "#c4906c", activity: { projectId: "p1", status: "idle", sessions: [] }, sessions: [] },
  ]);
  project = getProject(db, "p1")!;

  ran = [];
  open = new Set();
  changes = 0;
  settings = structuredClone(DEFAULT_SETTINGS);

  hosted = createHostedSessions({
    db,
    tmux: fakeTmux(),
    files: writeHostFiles(mkdtempSync(join(tmpdir(), "rooms-hosted-data-"))),
    settings: () => settings,
    port: 8530,
    onChange: () => void (changes += 1),
  });
});

describe("starting a session", () => {
  it("opens a terminal in the repo and runs the agent there, telling it which session it is", async () => {
    const session = await hosted.start({ project, name: "Fix login", startedBy: "you" });
    const args = started();

    expect(args[args.indexOf("-c") + 1]).toBe(project.repoPath);
    expect(args).toContain(`ROOMS_SESSION_ID=${session.id}`);
    expect(args.slice(args.indexOf("rooms-session") + 1, args.indexOf("rooms-session") + 4)).toEqual([
      "claude",
      "--session-id",
      session.conversationId,
    ]);
    expect(session).toMatchObject({ agent: "claude", stopped: false, branch: null, agentState: "idle" });
    expect(changes).toBe(1);
  });

  it("counts a session given work as working from its first moment", async () => {
    const session = await hosted.start({ project, name: "Fix login", brief: "Fix the redirect.", startedBy: "you" });

    expect(session.agentState).toBe("running");
    expect(started().some((arg) => arg.startsWith("ROOMS_BRIEF_FILE="))).toBe(true);
  });

  it("says the permission mode only when it is not the agent's own default", async () => {
    await hosted.start({ project, name: "One", startedBy: "you" });
    expect(started()).toContain("acceptEdits");

    settings.sessions.permissionMode = "default";
    await hosted.start({ project, name: "Two", startedBy: "you" });
    expect(lastStarted()).not.toContain("--permission-mode");
  });

  it("signs in with the account chosen in Settings", async () => {
    settings.accounts = { list: [{ id: "work", label: "Work", configDir: "/accounts/work" }], defaultId: "work" };
    const session = await hosted.start({ project, name: "Fix login", startedBy: "you" });

    expect(started()).toContain("CLAUDE_CONFIG_DIR=/accounts/work");
    expect(session.accountId).toBe("work");
  });

  it("refuses a model that is not a plain name, and starts nothing", async () => {
    await expect(hosted.start({ project, name: "Bad", model: "opus\nrm -rf", startedBy: "you" })).rejects.toThrow(
      "is not a model or effort name",
    );
    expect(open.size).toBe(0);
    expect(await hosted.list()).toEqual([]);
  });

  it("refuses an agent it does not know", async () => {
    await expect(hosted.start({ project, name: "Odd", agent: "nobody", startedBy: "you" })).rejects.toThrow(
      'does not know an agent called "nobody"',
    );
  });
});

describe("a session's life", () => {
  it("is stopped when its terminal is gone, and running again once resumed", async () => {
    const session = await hosted.start({ project, name: "Fix login", startedBy: "you" });

    await hosted.stop(session.id);
    expect((await hosted.list())[0]).toMatchObject({ stopped: true, agentState: "idle" });

    await hosted.resume(session.id);
    expect((await hosted.list())[0]?.stopped).toBe(false);
  });

  it("notices a terminal that closed on its own", async () => {
    const session = await hosted.start({ project, name: "Fix login", startedBy: "you" });
    open.delete(session.id);

    expect((await hosted.list())[0]?.stopped).toBe(true);
  });

  it("follows what the agent reports, and its conversation when that moves", async () => {
    const session = await hosted.start({ project, name: "Fix login", startedBy: "you" });

    hosted.hear(session.id, { event: "prompt", conversationId: null, notificationType: null });
    expect(hosted.get(session.id)?.agentState).toBe("running");

    hosted.hear(session.id, { event: "start", conversationId: "after-clear", notificationType: null });
    expect(hosted.get(session.id)?.conversationId).toBe("after-clear");

    const news = hosted.hear(session.id, { event: "stop", conversationId: null, notificationType: null });
    expect(news?.agentState).toBe("done");
  });

  it("ignores a report about a session it does not host", () => {
    expect(hosted.hear("ses_unknown", { event: "stop", conversationId: null, notificationType: null })).toBeNull();
  });

  it("forgets a removed session", async () => {
    const session = await hosted.start({ project, name: "Fix login", startedBy: "you" });
    await hosted.remove(session.id);

    expect(hosted.get(session.id)).toBeNull();
    expect(open.has(session.id)).toBe(false);
  });
});

describe("stopping idle sessions", () => {
  const longAgo = () => db.prepare("UPDATE sessions SET agent_state = 'done', state_changed_at = '2020-01-01T00:00:00.000Z'").run();

  it("does nothing unless Settings asks for it", async () => {
    const session = await hosted.start({ project, name: "Fix login", startedBy: "you" });
    longAgo();

    await hosted.stopIdle();
    expect(open.has(session.id)).toBe(true);
  });

  it("stops one that finished long ago, and leaves a pinned one running", async () => {
    settings.sessions.idleStop = true;
    const idle = await hosted.start({ project, name: "Idle", startedBy: "you" });
    const pinned = await hosted.start({ project, name: "Pinned", startedBy: "you" });
    hosted.keepRunning(pinned.id, true);
    longAgo();

    await hosted.stopIdle();
    expect(open.has(idle.id)).toBe(false);
    expect(open.has(pinned.id)).toBe(true);
  });
});
