import type { Message, Project } from "@rooms/shared";
import type { ChatFn, EmbedFn } from "open-graph-memory";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConversationBus, type ConversationBus } from "../chat/conversationBus";
import { syncProjects } from "../store/projects";
import { openMemoryDb, type Db } from "../store/db";
import { ensureDirectChats, listDirectChats } from "../store/directChats";
import { hireAgent } from "../store/hiredAgents";
import { insertMessage } from "../store/messages";
import { getProject } from "../store/projects";
import { createAgentMemory, type AgentMemory } from "./agentMemory";
import { EmbedderUnreachable } from "./models";

// One dimension per word it knows: two texts are close when they share words.
const WORDS = ["neon", "billing", "staging", "merged", "windows", "landing"];
const embed: EmbedFn = async (texts) => texts.map((text) => WORDS.map((word) => (text.toLowerCase().includes(word) ? 1 : 0.01)));

/** A stand-in for the extractor: every line it is shown becomes one claim about whoever said it, citing that line. */
const chat: ChatFn = async (messages) => {
  const lines = [...messages[1]!.content.matchAll(/^\[(.+?)\] ([^:(]+)[^:]*: (.+)$/gm)];
  return JSON.stringify({
    claims: lines.map(([, id, who, what]) => ({ subject: who!.trim(), predicate: "said", object: what, text: `${who!.trim()} said: ${what}`, when: null, turns: [id] })),
  });
};

let db: Db;
let bus: ConversationBus;
let dataDir: string;
let memory: AgentMemory;
let agent: Project;
let arlo: Project;
let roomId: string;
let signals: string[];

function open(embedder: EmbedFn = embed): AgentMemory {
  const opened = createAgentMemory({ db, bus, dataDir, chat, embed: embedder, embedModel: "test-embed" });
  opened.start();
  return opened;
}

/** A message in the agent's room, announced as settled the way a finished reply is. */
function say(by: "user" | "agent", body: string, wakeReason?: "scheduled"): Message {
  const message = insertMessage(db, {
    conversationId: roomId,
    authorKind: by === "user" ? "user" : "lead",
    authorProjectId: by === "agent" ? agent.id : undefined,
    body,
    status: "complete",
    wakeReason,
  });
  bus.publish(roomId, { type: "message.settled", message });
  return message;
}

beforeEach(() => {
  db = openMemoryDb();
  bus = createConversationBus();
  dataDir = mkdtempSync(join(tmpdir(), "rooms-memory-"));

  syncProjects(db, [{ id: "p1", name: "arlo", path: "/arlo", color: "#c4906c", activity: { projectId: "p1", status: "idle", sessions: [] }, sessions: [] }]);
  agent = hireAgent(db, "Project manager", "Keep things in line.").agent;
  arlo = getProject(db, "p1")!;
  ensureDirectChats(db);
  roomId = listDirectChats(db).find((chat) => chat.projectId === agent.id)!.id;

  signals = [];
  bus.subscribe((event) => void (event.type === "memory.changed" && signals.push(event.type)));
  memory = open();
});

afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("what a hired agent remembers", () => {
  it("reads what it took in on the way to a reply: what it was told and what a lead answered, not its own echo", async () => {
    say("user", "Is Neon still billing?");
    memory.heard(agent, arlo, "Is prod Neon running?", "Prod Neon is still running and billing.");
    say("agent", "Yes. Neon is billing until it is suspended.");
    await memory.settled();

    const { claims, total } = await memory.view(agent);
    expect(total).toBe(2);
    expect(claims.map((claim) => claim.subject).sort()).toEqual(["The owner", "arlo"]);
    expect(claims.find((claim) => claim.subject === "arlo")!.sources[0]).toMatchObject({ where: "its own room", excerpt: expect.stringContaining("Prod Neon is still running") });
    expect(signals).toEqual(["memory.changed"]);
  });

  it("reads its own words when they are the report of a scheduled run", async () => {
    memory.heard(agent, arlo, "What changed?", "The landing site merged into staging.");
    say("agent", "Arlo merged the landing site. Nothing needs you.", "scheduled");
    await memory.settled();

    expect((await memory.view(agent)).claims.map((claim) => claim.subject).sort()).toEqual(["Project manager", "arlo"]);
  });

  it("takes in only what was said since it last spoke", async () => {
    say("user", "Is Neon still billing?");
    say("agent", "Yes.");
    say("user", "And is the landing site merged?");
    say("agent", "Not into staging.");
    await memory.settled();

    const about = (await memory.view(agent)).claims.map((claim) => claim.text);
    expect(about.filter((text) => text.includes("Is Neon still billing?"))).toHaveLength(1);
    expect(about).toHaveLength(2);
  });

  it("remembers nothing for a lead, whose memory is its brief", async () => {
    const reply = insertMessage(db, { conversationId: roomId, authorKind: "lead", authorProjectId: arlo.id, body: "Neon is billing.", status: "complete" });
    bus.publish(roomId, { type: "message.settled", message: reply });
    await memory.settled();

    expect((await memory.view(arlo)).total).toBe(0);
  });
});

describe("what it is handed back", () => {
  beforeEach(async () => {
    say("user", "The landing site is not merged into staging.");
    say("agent", "Noted, the landing work waits on staging.");
    await memory.settled();
  });

  it("recalls the passage that bears on a question, with the facts taken from it", async () => {
    const recalled = await memory.recall(agent, "Is the landing site merged into staging?");

    expect(recalled).toContain("The owner: The landing site is not merged into staging.");
    expect(recalled).toContain("- The owner said: The landing site is not merged into staging.");
    expect(recalled).toContain("in its own room");
  });

  it("knows nothing from before it was told", async () => {
    expect(await memory.recall(agent, "landing", "2000-01-01T00:00:00.000Z")).toBe("You have nothing in memory from before 2000-01-01.");
  });

  it("keeps a claim you marked wrong as something once believed", async () => {
    const [wrong] = (await memory.view(agent)).claims.filter((claim) => claim.subject === "The owner");
    memory.retract(agent, wrong!.id);

    expect((await memory.view(agent)).total).toBe(0);
    expect(memory.history(agent, "The owner")).toMatch(/not merged into staging.*\[no longer held, since \d{4}-\d{2}-\d{2}\]/);
  });

  it("says how to look instead, for a subject it holds nothing on", () => {
    expect(memory.history(agent, "Stripe")).toContain('no claims whose subject is "Stripe"');
  });
});

describe("with no embedding model", () => {
  const down: EmbedFn = async () => {
    throw new EmbedderUnreachable(new Error("connection refused"));
  };

  it("still keeps what it read, to be searchable once the model is back, and says why it cannot search", async () => {
    dataDir = mkdtempSync(join(tmpdir(), "rooms-memory-"));
    const without = open(down);

    say("user", "Is Neon still billing?");
    say("agent", "Yes.");
    await without.settled();

    expect(await without.view(agent)).toMatchObject({ total: 1, unavailable: "no_embedder" });
    expect(await without.recall(agent, "Neon")).toContain("cannot be searched right now");
  });
});
