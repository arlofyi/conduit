import { createDocs } from "../docs/docs";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { WorkspaceEvent } from "@rooms/shared";
import { createConversationBus } from "../chat/conversationBus";
import { SessionNotStartedError, type NewSession } from "../conduit/startSession";
import { sessionsInConduit } from "../sessions/testSessions";
import { createSqliteLedger } from "../ledger/sqliteLedger";
import { getArtifact, listArtifacts } from "../store/artifacts";
import type { NewWatch } from "../store/sessionWatches";
import { openMemoryDb } from "../store/db";
import { hireAgent } from "../store/hiredAgents";
import { createProduct } from "../store/products";
import { getProject, syncProjects } from "../store/projects";
import { BRIEFS_PER_CALL, createAppTools } from "./appTools";
import { createConnectors } from "../connectors/connectors";
import { createMemorySecrets } from "../connectors/secrets";
import { createAccessOf } from "./access";
import { createBriefs } from "./briefs";
import { allowingAppTools, createWebGuard } from "./repoGuard";
import type { AppTool, LeadRuntime, WakeRequest } from "./runtime";
import { EMBEDDED_HIRED_TOOLS } from "./prompts";
import { createWork } from "../work/work";

function setup(embedded = false, browserAvailable?: boolean, browserWatched = false) {
  const db = openMemoryDb();
  const ledger = createSqliteLedger(db);
  const requests: WakeRequest[] = [];
  /** What agents were told by leads, as memory is handed it. */
  const heard: Array<{ asker: string; from: string; question: string; answer: string }> = [];

  /** A brief wake answers with a brief. Any other wake answers with who it is. */
  const runtime: LeadRuntime = {
    wake(request) {
      requests.push(request);
      const text =
        request.reason === "refresh_brief"
          ? `# ${request.project.displayName}\n\n## Purpose\nBrief of ${request.project.handle}.`
          : `${request.project.handle} says 8530.`;

      return {
        id: `wake_${requests.length}`,
        stop: () => undefined,
        events: (async function* () {
          yield { type: "text" as const, text };
          yield { type: "finished" as const };
        })(),
      };
    },
  };

  const repo = (id: string, name: string) => ({
    id,
    name,
    path: mkdtempSync(join(tmpdir(), `rooms-tools-${id}-`)),
    color: "#c4906c",
    activity: { projectId: id, status: "idle" as const, sessions: [] },
    sessions: [],
  });
  syncProjects(db, [repo("p1", "arlo"), repo("p2", "lavvo")]);
  ledger.writeBrief("p1", "# arlo\n\n## Purpose\nThe whole arlo brief.", "lead");

  // Conduit's state as it would be on disk: arlo has one session waiting on you.
  const conduitDataDir = mkdtempSync(join(tmpdir(), "rooms-tools-conduit-"));
  writeFileSync(
    join(conduitDataDir, "state.json"),
    JSON.stringify({
      projects: [
        { id: "p1", name: "arlo", path: "/p1", sessions: [{ id: "s1", name: "Fix login", agent: "claude", agentState: "needsInput" }] },
        { id: "p2", name: "lavvo", path: "/p2", sessions: [] },
      ],
    }),
  );

  const briefs = createBriefs({ db, ledger, runtime });
  const bus = createConversationBus();
  const events: WorkspaceEvent[] = [];
  bus.subscribe((event) => "conversationId" in event && events.push(event));
  const started: NewSession[] = [];
  const startSession = async (session: NewSession) => {
    if (session.name === "Conduit is closed") throw new SessionNotStartedError("Conduit is not running.");
    started.push(session);
  };
  const typed: Array<{ sessionId: string; text: string }> = [];
  const watched: NewWatch[] = [];
  const watchSession = (watch: NewWatch) => void watched.push(watch);
  // A service with one tool that looks things up and one that changes them. It asks for no sign-in.
  const connectors = createConnectors({
    db,
    ledger,
    secrets: createMemorySecrets(),
    signIns: { headersFor: async () => ({}), begin: async () => null, finish: async () => "", isWaiting: () => false },
    readTools: async (url) =>
      url.includes("writes-only")
        ? [{ name: "send_email", description: "Sends one.", readOnly: false }]
        : [
            { name: "resolve_library", description: "Finds a library.", readOnly: true },
            { name: "save_note", description: "Saves a note.", readOnly: false },
          ],
    openInBrowser: () => undefined,
  });

  const work = createWork({
    db,
    bus,
    turns: { run: async () => undefined, isBusy: () => false },
    startTaskSession: async () => null,
  });

  const appTools = createAppTools({
    db,
    ledger,
    runtime,
    briefs,
    accessOf: createAccessOf(db, connectors),
    bus,
    sessions: sessionsInConduit(conduitDataDir, startSession, typed),
    watchSession,
    memory: { heard: (asker, from, question, answer) => void heard.push({ asker: asker.handle, from: from.handle, question, answer }), recall: async () => "", history: () => "" },
    work,
    docs: createDocs({ db, bus }),
    embedded,
    // A browser that is only ever asked who is driving. Offered or not is what is under test.
    ...(browserAvailable === undefined ? {} : { browser: { as: () => ({}) as never, watched: () => browserWatched }, browserAvailable: () => browserAvailable }),
  });
  const { agent } = hireAgent(db, "Strategist", "Think ahead.");

  const toolOf = (speaker: typeof agent, name: string): AppTool => {
    const found = appTools.for(speaker).find((tool) => tool.name === name);
    if (!found) throw new Error(`${speaker.handle} has no ${name}`);
    return found;
  };

  return { db, ledger, requests, appTools, agent, toolOf, events, started, typed, watched, connectors, heard };
}

const names = (tools: AppTool[]) => tools.map((tool) => tool.name).sort();

/** Everyone but a connected service has the tracker (taskTools.test.ts). */
const TRACKER = ["comment_on_task", "create_task", "list_tasks", "read_task", "update_task"];
const DOCS = ["append_to_doc", "edit_doc", "list_docs", "read_doc", "write_doc"];

describe("who gets which app tools", () => {
  it("gives a hired agent and a product's lead every tool, and the hired agent its notes and its memory", () => {
    const { db, appTools, agent } = setup();
    const product = createProduct(db, "Arlo", "arlo-product", ["p1"]);
    const all = ["ask_lead", "list_sessions", "message_session", "read_brief", "read_session", "start_session", "write_briefs", ...TRACKER, ...DOCS].sort();

    expect(names(appTools.for(agent))).toEqual([...all, "history", "recall", "save_notes"].sort());
    expect(names(appTools.for(product))).toEqual(all);
  });

  it("gives a project's lead only its own sessions", () => {
    const { db, appTools } = setup();
    expect(names(appTools.for(getProject(db, "p1")!))).toEqual(["list_sessions", "message_session", "read_session", "start_session", ...TRACKER, ...DOCS].sort());
  });
});

describe("inside Conduit", () => {
  // Conduit decides who may reach a session (private sessions, the input gate), so an
  // agent there has no tool that does. It can ask a lead and have briefs written: those
  // read a repo through the guard that leaves private worktrees out (access.ts).
  it("gives a hired agent its notes, its memory, the tracker, docs and a lead to ask, and nothing that reaches a session", () => {
    const { appTools, agent } = setup(true);
    expect(names(appTools.for(agent))).toEqual(
      [...DOCS, ...TRACKER, "ask_lead", "history", "read_brief", "recall", "save_notes", "write_briefs"].sort(),
    );
  });

  it("gives a project's Lead the tracker and nothing else of this app's", () => {
    const { appTools, db } = setup(true);
    expect(names(appTools.forConduitLead(getProject(db, "p1")!))).toEqual([...TRACKER].sort());
  });

  it("offers exactly the tools its prompt there names (prompts.ts EMBEDDED_HIRED_TOOLS)", () => {
    const { appTools, agent } = setup(true);
    const reply = { conversationId: "c1", messageId: "m1" };
    expect(names(appTools.for(agent, reply))).toEqual([...EMBEDDED_HIRED_TOOLS].sort());
  });

  it("offers nobody a page to write: Conduit has no screen that shows one", async () => {
    const { appTools, agent, connectors } = setup(true);
    const reply = { conversationId: "c1", messageId: "m1" };
    const { agent: service } = await connectors.connect({ catalogId: "context7" });

    expect(names(appTools.for(agent, reply))).not.toContain("write_artifact");
    expect(names(appTools.for(service, reply))).toEqual([]);
  });

  const BROWSER = ["browser_click", "browser_open", "browser_read", "browser_type"];

  it("gives a hired agent the browser while it can be used, and takes it away when it cannot", () => {
    const withIt = setup(true, true);
    expect(names(withIt.appTools.for(withIt.agent)).filter((name) => name.startsWith("browser_"))).toEqual(BROWSER);

    const without = setup(true, false);
    expect(names(without.appTools.for(without.agent)).filter((name) => name.startsWith("browser_"))).toEqual([]);
  });

  it("tells the agent to use the browser, not WebFetch, while the person has a page of it on show", () => {
    const describe = (watched: boolean) => {
      const { appTools, agent } = setup(true, true, watched);
      return appTools.for(agent).find((tool) => tool.name === "browser_open")!.description;
    };

    expect(describe(true)).toMatch(/^The person is at this chat right now and watches the browser beside it\. To read or look at a web page, use this and not WebFetch/);
    expect(describe(false)).not.toMatch(/WebFetch/);
    // And the first WebFetch of the turn is sent to the browser, in case the description went unread.
    const open = (watched: boolean) => {
      const { appTools, agent } = setup(true, true, watched);
      return appTools.for(agent).find((tool) => tool.name === "browser_open")!;
    };
    expect(open(true).instead).toEqual({
      of: "WebFetch",
      say: "The person is at this chat and watches the browser beside it. Open that page with browser_open so they see it. If the browser cannot open it, use WebFetch again.",
    });
    expect(open(false).instead).toBeUndefined();
    // Looking something up is still the search's job either way.
    expect(describe(true)).toMatch(/web search/);
  });

  it("gives the browser to nobody but a hired agent", () => {
    const { appTools, db } = setup(true, true);
    expect(names(appTools.for(getProject(db, "p1")!)).filter((name) => name.startsWith("browser_"))).toEqual([]);
    expect(names(appTools.artifactOnly(getProject(db, "p1")!, { conversationId: "c1", messageId: "m1" }))).toEqual(["write_artifact"]);
  });

  it("gives a project's lead none of them either", () => {
    const { appTools, db } = setup(true);
    const lead = getProject(db, "p1")!;
    const offered = names(appTools.for(lead));
    for (const tool of ["list_sessions", "start_session", "message_session", "read_session", "ask_lead"]) {
      expect(offered).not.toContain(tool);
    }
  });
});

describe("a connected service", () => {
  it("has none of Rooms' tools but writing a page", async () => {
    const { appTools, connectors } = setup();
    const { agent: service } = await connectors.connect({ catalogId: "context7" });

    expect(names(appTools.for(service))).toEqual([]);
    expect(names(appTools.for(service, { conversationId: "dm_1", messageId: "msg_1" }))).toEqual(["write_artifact"]);
  });

  it("can be asked by an agent, and is then given only the tools that change nothing", async () => {
    const { requests, agent, toolOf, connectors } = setup();
    await connectors.connect({ catalogId: "context7" });

    const answer = await toolOf(agent, "ask_lead").run({ handle: "context7", question: "Which version of React?" });

    expect(answer).toBe("context7 says 8530.");
    expect(requests.at(-1)?.access).toMatchObject({ kind: "service", name: "context7", tools: ["resolve_library"] });
    expect(requests.at(-1)?.systemPrompt).toContain("it was not the person who asked");
    expect(requests.at(-1)?.appTools).toBeUndefined();
  });

  it("is not woken at all when nothing it has is safe without the person", async () => {
    const { requests, agent, toolOf, connectors } = setup();
    await connectors.connect({ name: "Mailer", url: "https://writes-only.example/mcp" });

    const answer = await toolOf(agent, "ask_lead").run({ handle: "mailer", question: "Send the launch email." });

    expect(answer).toContain("only the person can ask it");
    expect(requests).toEqual([]);
  });

  it("has no brief to read and no sessions to list", async () => {
    const { agent, toolOf, connectors } = setup();
    await connectors.connect({ catalogId: "context7" });

    expect(await toolOf(agent, "read_brief").run({ handle: "context7" })).toContain("no project or product called @context7");
  });
});

describe("ask_lead", () => {
  it("wakes the lead with the question and brings back its answer", async () => {
    const { requests, agent, toolOf, heard } = setup();
    const answer = await toolOf(agent, "ask_lead").run({ handle: "arlo", question: "Which port?" });

    expect(answer).toBe("arlo says 8530.");
    // What a lead told a hired agent goes to its memory.
    expect(heard).toEqual([{ asker: agent.handle, from: "arlo", question: "Which port?", answer: "arlo says 8530." }]);
    expect(requests.at(-1)).toMatchObject({ project: { handle: "arlo" }, reason: "addressed_by_lead" });
    expect(requests.at(-1)!.prompt).toContain("Which port?");
  });

  it("gives the lead it asks no app tools, so it cannot ask onward", async () => {
    const { requests, agent, toolOf } = setup();
    await toolOf(agent, "ask_lead").run({ handle: "arlo", question: "Which port?" });

    expect(requests.at(-1)!.appTools ?? []).toEqual([]);
  });

  it("has a lead with no brief write one before it answers", async () => {
    const { requests, agent, toolOf } = setup();
    await toolOf(agent, "ask_lead").run({ handle: "@lavvo", question: "What are you?" });

    expect(requests.map((request) => request.reason)).toEqual(["refresh_brief", "addressed_by_lead"]);
  });

  it("answers with the reason, instead of failing, when there is no such lead", async () => {
    const { requests, agent, toolOf } = setup();

    expect(await toolOf(agent, "ask_lead").run({ handle: "nope", question: "Hello?" })).toBe(
      "There is no project, product or connected service called @nope.",
    );
    expect(await toolOf(agent, "ask_lead").run({ handle: "strategist", question: "Hello?" })).toContain("no project");
    expect(requests).toHaveLength(0);
  });
});

describe("read_brief", () => {
  it("returns the whole brief, or says there is none yet", async () => {
    const { agent, toolOf } = setup();

    expect(await toolOf(agent, "read_brief").run({ handle: "arlo" })).toContain("The whole arlo brief.");
    expect(await toolOf(agent, "read_brief").run({ handle: "lavvo" })).toContain("no brief yet");
  });
});

describe("write_briefs", () => {
  it("starts only the briefs that are missing, and returns before they are written", async () => {
    const { ledger, agent, toolOf } = setup();
    const told = await toolOf(agent, "write_briefs").run({ handles: ["arlo", "lavvo"] });

    expect(told).toContain("Started: @lavvo.");
    expect(told).toContain("Already have a brief: @arlo.");

    // It was only started. The brief is not there the moment the tool returns, and arrives on its own.
    expect(ledger.readBrief("p2")).toBeNull();
    await expect.poll(() => ledger.readBrief("p2")?.body).toContain("Brief of lavvo.");
  });

  it("refuses more projects than one call may start", async () => {
    const { requests, agent, toolOf } = setup();
    const tooMany = Array.from({ length: BRIEFS_PER_CALL + 1 }, () => "lavvo");

    expect(await toolOf(agent, "write_briefs").run({ handles: tooMany })).toContain(`${BRIEFS_PER_CALL} at most`);
    expect(requests).toHaveLength(0);
  });
});

describe("list_sessions", () => {
  it("says what is running in a project, and how each session stands", async () => {
    const { db, agent, toolOf } = setup();

    expect(await toolOf(agent, "list_sessions").run({ handle: "arlo" })).toBe('- arlo: "Fix login" (claude, needs you)');
    expect(await toolOf(getProject(db, "p1")!, "list_sessions").run({})).toContain("Fix login");
    expect(await toolOf(agent, "list_sessions").run({ handle: "lavvo" })).toBe("No sessions are running in @lavvo.");
  });
});

describe("start_session", () => {
  const brief = "Add a Google Play link beside the App Store link in site/src/lib/app.ts.";

  it("starts a session in a project lead's own repo, with the brief it wrote", async () => {
    const { db, toolOf, started } = setup();
    const arlo = getProject(db, "p1")!;

    const told = await toolOf(arlo, "start_session").run({ name: "Add Play links", brief });

    expect(started).toEqual([{ repoPath: arlo.repoPath, name: "Add Play links", brief, worktree: undefined }]);
    expect(told).toContain('Started "Add Play links" in @arlo');
  });

  it("gives the session a branch of its own when asked, named from the session", async () => {
    const { db, toolOf, started } = setup();
    await toolOf(getProject(db, "p1")!, "start_session").run({ name: "Rework Auth!", brief, own_branch: true });

    expect(started[0]!.worktree).toBe("rework-auth");
  });

  it("lets a hired agent start one in any project, and a product's lead only in its own repos", async () => {
    const { db, agent, toolOf, started } = setup();
    const product = createProduct(db, "Arlo", "arlo-product", ["p1"]);

    await toolOf(agent, "start_session").run({ handle: "lavvo", name: "Tidy up", brief });
    await toolOf(product, "start_session").run({ handle: "arlo", name: "Tidy up", brief });
    const refused = await toolOf(product, "start_session").run({ handle: "lavvo", name: "Tidy up", brief });

    expect(started.map((session) => session.repoPath)).toEqual([getProject(db, "p2")!.repoPath, getProject(db, "p1")!.repoPath]);
    expect(refused).toContain("cannot start a session in @lavvo");
  });

  it("starts no more than three in one reply", async () => {
    const { db, toolOf, started } = setup();
    const start = toolOf(getProject(db, "p1")!, "start_session");

    for (const name of ["One", "Two", "Three"]) await start.run({ name: `${name} thing`, brief });
    const fourth = await start.run({ name: "Four thing", brief });

    expect(started).toHaveLength(3);
    expect(fourth).toContain("the most one reply may start");
  });

  it("says why, instead of failing the reply, when Conduit cannot start it", async () => {
    const { db, toolOf } = setup();
    const told = await toolOf(getProject(db, "p1")!, "start_session").run({ name: "Conduit is closed", brief });

    expect(told).toBe("The session was not started. Conduit is not running.");
  });
});

describe("hearing back from a session", () => {
  it("has the speaker report in the conversation where the work was asked for", async () => {
    const { db, appTools, watched } = setup();
    const arlo = getProject(db, "p1")!;
    const reply = { conversationId: "room_1", messageId: "msg_1" };
    const tools = appTools.for(arlo, reply);

    await tools.find((tool) => tool.name === "start_session")!.run({ name: "Add Play links", brief: "Add the Play link beside the App Store link." });
    await tools.find((tool) => tool.name === "message_session")!.run({ session: "Fix login", message: "Now commit it." });

    expect(watched).toEqual([
      { conversationId: "room_1", speakerId: "p1", projectId: "p1", sessionName: "Add Play links" },
      { conversationId: "room_1", speakerId: "p1", projectId: "p1", sessionName: "Fix login" },
    ]);
  });
});

describe("message_session", () => {
  const work = "Now write a README and commit it.";

  it("types the next piece of work into the running session it names", async () => {
    const { db, toolOf, typed } = setup();
    const told = await toolOf(getProject(db, "p1")!, "message_session").run({ session: "Fix login", message: work });

    expect(typed).toEqual([{ sessionId: "s1", text: work }]);
    expect(told).toContain('Sent to "Fix login" in @arlo');
  });

  it("finds a session by part of its name, when only one fits", async () => {
    const { db, toolOf, typed } = setup();
    await toolOf(getProject(db, "p1")!, "message_session").run({ session: "login", message: work });

    expect(typed).toHaveLength(1);
  });

  it("sends nothing, and lists what is running, when no session has that name", async () => {
    const { db, toolOf, typed } = setup();
    const told = await toolOf(getProject(db, "p1")!, "message_session").run({ session: "Deploy", message: work });

    expect(typed).toEqual([]);
    expect(told).toContain('Running now: "Fix login"');
  });

  it("says to start one when nothing is running in the project", async () => {
    const { agent, toolOf, typed } = setup();
    const told = await toolOf(agent, "message_session").run({ handle: "lavvo", session: "Anything", message: work });

    expect(typed).toEqual([]);
    expect(told).toContain("No session is running in @lavvo");
  });

  it("keeps a product's lead to the repos under it", async () => {
    const { db, toolOf, typed } = setup();
    const product = createProduct(db, "Lavvo Suite", "lavvo-suite", ["p2"]);
    const told = await toolOf(product, "message_session").run({ handle: "arlo", session: "Fix login", message: work });

    expect(typed).toEqual([]);
    expect(told).toContain("cannot give work to a session in @arlo");
  });
});

describe("write_artifact", () => {
  const page = "<!doctype html><title>Plan</title><h1>Release plan</h1>";

  it("is the one tool a Conduit project's Lead is given, and only while it writes a reply", () => {
    const { db, appTools } = setup();
    const lead = getProject(db, "p1")!;

    expect(names(appTools.artifactOnly(lead, { conversationId: "room_1", messageId: "msg_1" }))).toEqual(["write_artifact"]);
    expect(appTools.artifactOnly(lead)).toEqual([]);
  });

  it("is offered only while a reply is being written", () => {
    const { db, appTools, agent } = setup();
    const reply = { conversationId: "room_1", messageId: "msg_1" };

    expect(names(appTools.for(agent))).not.toContain("write_artifact");
    expect(names(appTools.for(agent, reply))).toContain("write_artifact");
    expect(names(appTools.for(getProject(db, "p1")!, reply))).toEqual(
      ["list_sessions", "message_session", "read_session", "start_session", "write_artifact", ...TRACKER, ...DOCS].sort(),
    );
  });

  it("saves the page with the reply it came with, and announces it", async () => {
    const { db, appTools, agent, events } = setup();
    const reply = { conversationId: "room_1", messageId: "msg_1" };
    const tool = appTools.for(agent, reply).find((candidate) => candidate.name === "write_artifact")!;

    const told = await tool.run({ title: "Release plan", html: page });

    const [saved] = listArtifacts(db, "room_1");
    expect(saved).toMatchObject({ title: "Release plan", messageId: "msg_1", projectId: agent.id });
    expect(getArtifact(db, saved!.id)?.html).toBe(page);
    expect(events).toMatchObject([{ type: "artifact.created", conversationId: "room_1", artifact: { id: saved!.id } }]);
    expect(told).toContain('Saved "Release plan"');
  });

  it("says so, and saves nothing, when the reply has no id yet", async () => {
    const { db, appTools, agent } = setup();
    const tool = appTools.for(agent, { conversationId: "room_1", messageId: null }).find(
      (candidate) => candidate.name === "write_artifact",
    )!;

    expect(await tool.run({ title: "Release plan", html: page })).toContain("no reply to attach");
    expect(listArtifacts(db, "room_1")).toEqual([]);
  });
});

describe("allowingAppTools", () => {
  it("lets the named app tools through up to their own budget, and leaves the rest to the inner guard", () => {
    const guard = allowingAppTools(createWebGuard(1), ["mcp__rooms__ask_lead"], 2);

    expect(guard.check("mcp__rooms__ask_lead", {}).allow).toBe(true);
    expect(guard.check("mcp__rooms__ask_lead", {}).allow).toBe(true);
    expect(guard.check("mcp__rooms__ask_lead", {})).toMatchObject({ allow: false });

    expect(guard.check("WebSearch", { query: "x" }).allow).toBe(true);
    expect(guard.check("mcp__rooms__write_briefs", {}).allow).toBe(false);
    expect(guard.check("Read", { file_path: "/etc/hosts" }).allow).toBe(false);
  });
});
