import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, WorkspaceEvent } from "@rooms/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { createSqliteLedger } from "../ledger/sqliteLedger";
import type { Ledger } from "../ledger/ledger";
import type { LeadRuntime, WakeEvent, WakeRequest } from "../leads/runtime";
import { openMemoryDb, type Db } from "../store/db";
import { ensureDirectChats, listDirectChats, type StoredDirectChat } from "../store/directChats";
import { listProjects, syncProjects } from "../store/projects";
import { createConversationBus } from "./conversationBus";
import { createDirectChatService, type DirectChatService } from "./directChatService";
import { createBriefs } from "../leads/briefs";
import { accessWithoutConnectors } from "../leads/access";
import { createLeadTurns } from "./leadTurns";

/** A runtime that replays a script per wake and records what it was asked. */
function scriptedRuntime(scripts: WakeEvent[][]) {
  const requests: WakeRequest[] = [];
  const gates: Array<() => void> = [];

  const runtime: LeadRuntime = {
    wake(request) {
      requests.push(request);
      const script = scripts.shift() ?? [{ type: "finished" }];
      let stopped = false;

      return {
        id: `wake_${requests.length}`,
        stop: () => {
          stopped = true;
          gates.shift()?.();
        },
        events: (async function* () {
          for (const event of script) {
            // "stopped" in a script means: wait here until stop() is called.
            if (event.type === "stopped") {
              await new Promise<void>((resolve) => gates.push(resolve));
              if (stopped) yield event;
              return;
            }
            yield event;
          }
        })(),
      };
    },
  };

  return { runtime, requests };
}

const BRIEF: WakeEvent[] = [{ type: "text", text: "# Arlo (arlo)\n\n## Purpose\nA test." }, { type: "finished" }];

let db: Db;
let ledger: Ledger;
let chat: StoredDirectChat;
let project: Project;
let events: WorkspaceEvent[];

function setup(scripts: WakeEvent[][]): { service: DirectChatService; requests: WakeRequest[] } {
  const { runtime, requests } = scriptedRuntime(scripts);
  const bus = createConversationBus();
  bus.subscribe((event) => "conversationId" in event && events.push(event));
  const turns = createLeadTurns({ db, ledger, runtime, briefs: createBriefs({ db, ledger, runtime }), accessOf: accessWithoutConnectors(db), appTools: { for: () => [], artifactOnly: () => [], forConduitLead: () => [] }, bus });
  return { service: createDirectChatService({ db, bus, turns }), requests };
}

/** Resolves once the lead has settled back to idle or error. */
async function settled(service: DirectChatService): Promise<void> {
  for (let i = 0; i < 200; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const status = service.leadStatus(chat);
    const busy = status === "joining" || status === "speaking";
    if (!busy && events.some((event) => event.type === "lead.status")) return;
  }
  throw new Error("The lead never settled.");
}

beforeEach(() => {
  db = openMemoryDb();
  ledger = createSqliteLedger(db);
  events = [];

  const repo = mkdtempSync(join(tmpdir(), "rooms-chat-"));
  syncProjects(db, [
    {
      id: "p1",
      name: "Arlo",
      path: repo,
      color: "#c4906c",
      activity: { projectId: "p1", status: "idle", sessions: [] },
      sessions: [],
    },
  ]);
  ensureDirectChats(db);
  project = listProjects(db)[0]!;
  chat = listDirectChats(db)[0]!;
});

describe("direct chat", () => {
  it("writes a first brief, then answers from it", async () => {
    const { service, requests } = setup([
      BRIEF,
      [{ type: "text", text: "The entry " }, { type: "text", text: "point is main.ts." }, { type: "finished" }],
    ]);

    service.send(chat, project, "What is the entry point?");
    await settled(service);

    expect(requests.map((request) => request.reason)).toEqual(["refresh_brief", "direct"]);
    expect(requests[1]!.systemPrompt).toContain("## Purpose\nA test.");
    expect(requests[1]!.prompt).toContain("You: What is the entry point?");

    const [yours, reply] = service.messages(chat);
    expect(yours).toMatchObject({ authorKind: "user", status: "complete" });
    expect(reply).toMatchObject({ authorKind: "lead", status: "complete", body: "The entry point is main.ts." });
    expect(ledger.readBrief(project.id)?.version).toBe(1);
  });

  it("announces each step, with offsets a late listener can line up", async () => {
    const { service } = setup([BRIEF, [{ type: "text", text: "Hello" }, { type: "text", text: " there" }, { type: "finished" }]]);

    service.send(chat, project, "Hi");
    await settled(service);

    expect(events.map((event) => event.type)).toEqual([
      "message.created", // yours
      "lead.status", // joining
      "message.created", // the reply, empty
      "lead.status", // speaking
      "message.delta",
      "message.delta",
      "message.settled",
      "lead.status", // listening
    ]);
    expect(events.filter((event) => event.type === "message.delta").map((event) => event.offset)).toEqual([0, 5]);
    expect(events.every((event) => event.conversationId === chat.id)).toBe(true);
  });

  it("skips the brief when one exists", async () => {
    ledger.writeBrief(project.id, "# Arlo (arlo)", "lead");
    const { service, requests } = setup([[{ type: "text", text: "Yes." }, { type: "finished" }]]);

    service.send(chat, project, "Still there?");
    await settled(service);

    expect(requests.map((request) => request.reason)).toEqual(["direct"]);
  });

  it("answers several quick messages with one reply", async () => {
    ledger.writeBrief(project.id, "# Arlo (arlo)", "lead");
    const { service, requests } = setup([
      [{ type: "text", text: "First." }, { type: "finished" }],
      [{ type: "text", text: "Both." }, { type: "finished" }],
    ]);

    service.send(chat, project, "One");
    service.send(chat, project, "Two");
    service.send(chat, project, "Three");
    await settled(service);

    // The first turn starts at once. The other two messages share the turn after it.
    expect(requests).toHaveLength(2);
    expect(requests[1]!.prompt).toContain("You: Three");
  });

  it("keeps the partial text when stopped", async () => {
    ledger.writeBrief(project.id, "# Arlo (arlo)", "lead");
    const { service } = setup([[{ type: "text", text: "Half an ans" }, { type: "stopped" }]]);

    service.send(chat, project, "Explain");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(service.messages(chat)[1]).toMatchObject({ status: "streaming", body: "Half an ans" });

    service.stop(chat);
    await settled(service);

    expect(service.messages(chat)[1]).toMatchObject({ status: "stopped", body: "Half an ans" });
    expect(service.leadStatus(chat)).toBe("listening");
  });

  it("records a failed reply and lets you retry it", async () => {
    ledger.writeBrief(project.id, "# Arlo (arlo)", "lead");
    const failure = { code: "runtime_error", message: "Claude is having trouble right now." } as const;
    const { service } = setup([
      [{ type: "failed", failure }],
      [{ type: "text", text: "Here now." }, { type: "finished" }],
    ]);

    service.send(chat, project, "Hello?");
    await settled(service);

    const failed = service.messages(chat)[1]!;
    expect(failed).toMatchObject({ status: "failed", failure });
    expect(service.leadStatus(chat)).toBe("error");

    events = [];
    service.rerun(chat, project, failed.id);
    await settled(service);

    expect(events[0]).toMatchObject({ type: "message.removed", messageId: failed.id });
    expect(service.messages(chat).map((message) => message.status)).toEqual(["complete", "complete"]);
  });

  it("reports a sign-in problem found while writing the brief", async () => {
    const failure = { code: "auth_required", message: "Leads are not signed in." } as const;
    const { service, requests } = setup([[{ type: "failed", failure }]]);

    service.send(chat, project, "Hello");
    await settled(service);

    expect(requests).toHaveLength(1);
    expect(service.messages(chat)[1]).toMatchObject({ authorKind: "lead", status: "failed", failure });
    expect(ledger.readBrief(project.id)).toBeNull();
  });

  describe("inside Conduit, as the project's Lead", () => {
    const fleetUrl = "http://127.0.0.1:8475/mcp?lead=p1&key=k";

    function setupLead(scripts: WakeEvent[][], lead: { denied?: string[]; orchestrating?: boolean } | null) {
      const { runtime, requests } = scriptedRuntime(scripts);
      const bus = createConversationBus();
      bus.subscribe((event) => "conversationId" in event && events.push(event));
      const turns = createLeadTurns({
        db,
        ledger,
        runtime,
        briefs: createBriefs({ db, ledger, runtime }),
        accessOf: accessWithoutConnectors(db),
        // A Lead is given the tracker's tools and writing a page, and none of the others Rooms would offer.
        appTools: {
          for: () => [{ name: "start_session", description: "", input: {}, step: () => ({ kind: "tasks", subject: "" }), run: async () => "" }],
          forConduitLead: () => [{ name: "list_tasks", description: "", input: {}, step: () => ({ kind: "tasks", subject: "" }), run: async () => "" }],
          artifactOnly: () => [{ name: "write_artifact", description: "", input: {}, step: () => ({ kind: "artifact", subject: "" }), run: async () => "" }],
        },
        bus,
      });
      const service = createDirectChatService({
        db,
        bus,
        turns,
        leadOf: async () =>
          lead ? { fleetUrl, denied: lead.denied ?? [], orchestrating: lead.orchestrating ?? true } : null,
      });
      return { service, requests };
    }

    it("gives the turn Conduit's fleet server, a Lead's budget and the Lead's prompt", async () => {
      const { service, requests } = setupLead([BRIEF, [{ type: "text", text: "ok" }, { type: "finished" }]], {
        denied: ["/r/.claude/worktrees/secret"],
      });

      service.send(chat, project, "Start work on auth.");
      await settled(service);

      const turn = requests[1]!;
      expect(turn.outside).toEqual({ name: "conduit-fleet", url: fleetUrl, maxCalls: 30 });
      expect(turn.access).toMatchObject({ kind: "repo", maxReads: 40, denied: ["/r/.claude/worktrees/secret"] });
      expect(turn.limits).toEqual({ effort: "thorough", firstTextTimeoutMs: 180_000 });
      expect(turn.appTools?.map((tool) => tool.name)).toEqual(["list_tasks", "write_artifact"]);
      expect(turn.appToolCalls).toBe(12);
      expect(turn.systemPrompt).toContain("You are the Lead for Arlo");
      expect(turn.systemPrompt).toContain("fleet_spawn");
      expect(turn.systemPrompt).toContain("## Purpose\nA test.");
      expect(turn.systemPrompt).not.toContain("A Conductor runs this project");
    });

    it("tells a Lead it can only read while a Conductor runs the project", async () => {
      const { service, requests } = setupLead([BRIEF, [{ type: "finished" }]], { orchestrating: false });

      service.send(chat, project, "Start work on auth.");
      await settled(service);

      expect(requests[1]!.systemPrompt).toContain("A Conductor runs this project");
    });

    it("answers as it always did when Conduit has handed nothing over", async () => {
      const { service, requests } = setupLead([BRIEF, [{ type: "finished" }]], null);

      service.send(chat, project, "What is this?");
      await settled(service);

      expect(requests[1]!.outside).toBeUndefined();
      expect(requests[1]!.appTools).toHaveLength(1);
      expect(requests[1]!.systemPrompt).not.toContain("conduit-fleet");
    });

    const news = (seq: number, name: string) => ({
      seq,
      workerId: name,
      workerName: name,
      kind: "finished" as const,
      text: `<conduit-fleet>\nworker "${name}" finished its turn\n</conduit-fleet>`,
    });

    it("writes a line for each piece of news and wakes the Lead once with all of it", async () => {
      const { service, requests } = setupLead([BRIEF, [{ type: "text", text: "Both passed." }, { type: "finished" }]], {});

      await service.report(chat, project, [news(1, "fix-auth"), news(2, "docs")]);

      const wake = requests[1]!;
      expect(wake.reason).toBe("worker_news");
      expect(wake.prompt).toContain('worker "fix-auth" finished its turn');
      expect(wake.prompt).toContain('worker "docs" finished its turn');
      expect(wake.prompt).toContain("Nobody has written to you just now.");
      expect(wake.outside?.name).toBe("conduit-fleet");
      expect(requests).toHaveLength(2);

      const shown = service.messages(chat).map((message) => [message.authorKind, message.body]);
      expect(shown).toEqual([
        ["system", "fix-auth finished."],
        ["system", "docs finished."],
        ["lead", "Both passed."],
      ]);
      expect(service.isBusy(chat)).toBe(false);
    });

    it("keeps the lines but wakes nobody when the chat is not a Lead's", async () => {
      const { service, requests } = setupLead([], null);

      await service.report(chat, project, [news(1, "fix-auth")]);

      expect(requests).toEqual([]);
      expect(service.messages(chat).map((message) => message.body)).toEqual(["fix-auth finished."]);
    });

    it("answers the next message as a message, not as news again", async () => {
      const { service, requests } = setupLead(
        [BRIEF, [{ type: "text", text: "Done." }, { type: "finished" }], [{ type: "text", text: "Yes." }, { type: "finished" }]],
        {},
      );

      await service.report(chat, project, [news(1, "fix-auth")]);
      service.send(chat, project, "Did it pass?");
      await settled(service);

      expect(requests.map((request) => request.reason)).toEqual(["refresh_brief", "worker_news", "direct"]);
      expect(requests[2]!.prompt).not.toContain("<conduit-fleet>");
    });
  });
});
