import { YOU, describeStep, type Project } from "@rooms/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { createConversationBus } from "../chat/conversationBus";
import { createDocs, DocsRefused, type Docs } from "../docs/docs";
import { createSqliteLedger } from "../ledger/sqliteLedger";
import { openMemoryDb, type Db } from "../store/db";
import { hireAgent } from "../store/hiredAgents";
import { getProject, syncProjects } from "../store/projects";
import { createWork, type Work } from "../work/work";
import { docTools } from "./docTools";
import { docsDigest, knowledgeOf } from "./knowledge";
import { directChatSystemPrompt } from "./prompts";

let db: Db;
let docs: Docs;
let work: Work;
let cto: Project;
let arlo: Project;

const repo = (id: string, name: string) => ({
  id,
  name,
  path: `/${id}`,
  color: "#c4906c",
  activity: { projectId: id, status: "idle" as const, sessions: [] },
  sessions: [],
});

beforeEach(() => {
  db = openMemoryDb();
  syncProjects(db, [repo("p1", "arlo"), repo("p2", "lavvo")]);
  cto = hireAgent(db, "CTO", "Decide.").agent;
  arlo = getProject(db, "p1")!;

  const bus = createConversationBus();
  docs = createDocs({ db, bus });
  work = createWork({ db, bus, turns: { run: async () => undefined, isBusy: () => false }, startTaskSession: async () => null });
});

const toolOf = (speaker: Project, name: string) => docTools(db, docs, work, speaker).find((tool) => tool.name === name)!;
const use = (speaker: Project, name: string, input: Record<string, unknown>) => toolOf(speaker, name).run(input);
const byTitle = (title: string) => docs.get(docs.list().find((doc) => doc.title === title)!.id);

describe("write_doc", () => {
  it("makes a doc under the agent's name, on a lead's own project unless it says otherwise", async () => {
    const told = await use(arlo, "write_doc", { title: "Login flow", body: "How sign in works." });
    await use(cto, "write_doc", { title: "Queue decision", body: "We chose SQS.", project: "@lavvo" });
    await use(cto, "write_doc", { title: "Reading list", body: "Nothing yet." });

    expect(told).toContain('Wrote "Login flow"');
    expect(byTitle("Login flow")).toMatchObject({ createdBy: arlo.id, projectId: "p1", version: 1 });
    expect(byTitle("Queue decision").projectId).toBe("p2");
    expect(byTitle("Reading list").projectId).toBeNull();
  });

  it("puts a doc under another, and ties it to tasks by key", async () => {
    work.create({ title: "Ship login" }, YOU);
    await use(arlo, "write_doc", { title: "Specs", body: "" });
    await use(arlo, "write_doc", { title: "Login spec", body: "Details.", under: "Specs", tasks: ["T-1"] });

    expect(byTitle("Login spec")).toMatchObject({ parentId: byTitle("Specs").id, taskIds: [work.byKey("T-1").id] });
  });

  it("replaces the words of a doc that exists, and keeps what was there", async () => {
    const doc = docs.create({ title: "Runbook", body: "Old steps." }, YOU);
    const told = await use(cto, "write_doc", { doc: "runbook", body: "New steps." });

    expect(told).toContain("It is now version 2");
    expect(docs.get(doc.id)).toMatchObject({ body: "New steps.", updatedBy: cto.id });
    expect(docs.version(doc.id, 1).body).toBe("Old steps.");
  });

  it("refuses a new doc with no title", async () => {
    await expect(use(cto, "write_doc", { body: "Words." })).rejects.toThrow("needs a title");
  });
});

describe("edit_doc and append_to_doc", () => {
  it("changes one stretch and leaves the rest as it is", async () => {
    const doc = docs.create({ title: "Plan", body: "Step one: design.\nStep two: build.\nCost: $100." }, YOU);
    await use(cto, "edit_doc", { doc: "Plan", find: "Cost: $100.", replace: "Cost: $1 to $2." });

    expect(docs.get(doc.id).body).toBe("Step one: design.\nStep two: build.\nCost: $1 to $2.");
  });

  it("refuses text that is not there, or that is there more than once", async () => {
    docs.create({ title: "Plan", body: "Step one. Step two." }, YOU);

    await expect(use(cto, "edit_doc", { doc: "Plan", find: "Step three", replace: "x" })).rejects.toThrow("is not in");
    await expect(use(cto, "edit_doc", { doc: "Plan", find: "Step", replace: "Stage" })).rejects.toThrow("2 times");
  });

  it("adds to the end after a blank line", async () => {
    const doc = docs.create({ title: "Log", body: "Day one.\n" }, YOU);
    await use(cto, "append_to_doc", { doc: "Log", text: "Day two." });

    expect(docs.get(doc.id).body).toBe("Day one.\n\nDay two.");
  });
});

describe("finding and reading docs", () => {
  beforeEach(() => {
    const specs = docs.create({ title: "Specs", projectId: "p1" }, YOU);
    docs.create({ title: "Login spec", body: "Sign in with a magic link.", parentId: specs.id, projectId: "p1" }, YOU);
    docs.create({ title: "Login notes", body: "Loose thoughts." }, cto.id);
  });

  it("lists each doc with where it sits, its project and who last changed it", async () => {
    const listed = await use(cto, "list_docs", {});

    expect(listed).toContain('- "Login spec" (under Specs; @arlo; 6 words; last changed by the person,');
    expect(listed).toContain('- "Login notes" (2 words; last changed by @cto,');
  });

  it("narrows by project and by words, showing the text around a match", async () => {
    expect(await use(cto, "list_docs", { project: "arlo" })).not.toContain("Login notes");

    const found = await use(cto, "list_docs", { text: "magic link" });
    expect(found).toContain('"Login spec"');
    expect(found).toContain("Sign in with a magic link.");
    expect(await use(cto, "list_docs", { text: "absent" })).toBe("No docs match.");
  });

  it("reads a doc named exactly, or by the only title that holds the words", async () => {
    expect(await use(cto, "read_doc", { doc: "login spec" })).toBe("# Login spec\n\nSign in with a magic link.");
    expect(await use(cto, "read_doc", { doc: "Specs" })).toContain("(This doc is empty.)");
    expect(await use(cto, "read_doc", { doc: "notes" })).toContain("Loose thoughts.");
  });

  it("refuses a title that could mean more than one doc, and names them", async () => {
    await expect(use(cto, "read_doc", { doc: "Login" })).rejects.toThrow(DocsRefused);
    await expect(use(cto, "read_doc", { doc: "Login" })).rejects.toThrow('"Login spec", "Login notes"');
  });

  it("says in the reply trail what was done to which doc", () => {
    expect(describeStep(toolOf(cto, "write_doc").step({ title: "Launch plan" }), "done")).toBe("Wrote doc Launch plan");
    expect(describeStep(toolOf(cto, "edit_doc").step({ doc: "Launch plan" }), "doing")).toBe("Editing doc Launch plan");
  });
});

describe("what an agent knows of the docs", () => {
  it("hands a lead the titles on its own project, and a hired agent all of them", () => {
    docs.create({ title: "Arlo spec", projectId: "p1" }, YOU);
    docs.create({ title: "Lavvo spec", projectId: "p2" }, YOU);

    expect(docsDigest(db, arlo)).toContain('"Arlo spec"');
    expect(docsDigest(db, arlo)).not.toContain("Lavvo spec");
    expect(docsDigest(db, cto)).toContain("Lavvo spec");
  });

  it("puts them in the prompt only when there are some", () => {
    const ledger = createSqliteLedger(db);
    expect(directChatSystemPrompt(arlo, knowledgeOf(db, ledger, arlo))).not.toContain("## Docs");

    docs.create({ title: "Arlo spec", projectId: "p1" }, YOU);
    expect(directChatSystemPrompt(arlo, knowledgeOf(db, ledger, arlo))).toContain('## Docs');
  });
});
