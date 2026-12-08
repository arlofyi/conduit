import { YOU, describeStep, type Project } from "@rooms/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { createConversationBus } from "../chat/conversationBus";
import { createSqliteLedger } from "../ledger/sqliteLedger";
import { openMemoryDb, type Db } from "../store/db";
import { hireAgent } from "../store/hiredAgents";
import { createProduct } from "../store/products";
import { getProject, syncProjects } from "../store/projects";
import { createWork, WorkRefused, type Work } from "../work/work";
import { knowledgeOf, tasksDigest } from "./knowledge";
import { directChatSystemPrompt } from "./prompts";
import { taskTools } from "./taskTools";

let db: Db;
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

  work = createWork({
    db,
    bus: createConversationBus(),
    turns: { run: async () => undefined, isBusy: () => false },
    startTaskSession: async () => null,
  });
});

const toolOf = (speaker: Project, name: string) => taskTools(db, work, speaker).find((tool) => tool.name === name)!;
const use = (speaker: Project, name: string, input: Record<string, unknown>) => toolOf(speaker, name).run(input);

describe("create_task", () => {
  it("makes the task under the agent's name and gives back its key", async () => {
    const told = await use(cto, "create_task", { title: "Pick a queue", owner: "me", project: "@arlo", priority: "high", due: "2026-12-01" });

    expect(told).toContain('Made T-1 "Pick a queue"');
    expect(work.byKey("T-1")).toMatchObject({ createdBy: cto.id, assignee: cto.id, projectId: "p1", priority: "high", dueOn: "2026-12-01" });
  });

  it("puts a lead's task on its own project, and a subtask on its parent's", async () => {
    await use(arlo, "create_task", { title: "Fix login" });
    await use(cto, "create_task", { title: "Add a test", under: "T-1" });

    expect(work.byKey("T-1").projectId).toBe("p1");
    expect(work.byKey("T-2")).toMatchObject({ parentId: work.byKey("T-1").id, projectId: "p1" });
  });

  it("can give a task to the person, or to nobody", async () => {
    await use(cto, "create_task", { title: "Approve the budget", owner: "you" });
    await use(cto, "create_task", { title: "Someday" });

    expect(work.byKey("T-1").assignee).toBe(YOU);
    expect(work.byKey("T-2").assignee).toBeNull();
  });

  it("refuses an owner it was never told about", async () => {
    await expect(use(cto, "create_task", { title: "Fix login", owner: "nobody-here" })).rejects.toThrow(WorkRefused);
    expect(work.list()).toEqual([]);
  });
});

describe("update_task and comment_on_task", () => {
  it("move a task, hand it on and say what was done, all by key and handle", async () => {
    await use(cto, "create_task", { title: "Fix login", project: "arlo" });
    await use(cto, "create_task", { title: "Rotate the keys" });

    const told = await use(arlo, "update_task", { key: "t1", state: "review", owner: "cto", blocked_by: ["T-2"] });
    await use(arlo, "comment_on_task", { key: "T-1", comment: "Fixed in 3f2a1c9." });

    expect(told).toContain("T-1 (In review, Normal) Fix login. With @cto, in @arlo.");
    expect(work.byKey("T-1")).toMatchObject({ status: "review", assignee: cto.id, blockedBy: [work.byKey("T-2").id], comments: 1 });
    expect(work.get(work.byKey("T-1").id).events.at(-1)).toMatchObject({ kind: "comment", actor: "p1" });
  });

  it("clears a due date and an owner when asked", async () => {
    await use(cto, "create_task", { title: "Fix login", owner: "me", due: "2026-12-01" });
    await use(cto, "update_task", { key: "T-1", owner: "nobody", due: "none" });

    expect(work.byKey("T-1")).toMatchObject({ assignee: null, dueOn: null });
  });
});

describe("list_tasks and read_task", () => {
  beforeEach(async () => {
    await use(cto, "create_task", { title: "Fix login", project: "arlo", owner: "me", priority: "urgent" });
    await use(cto, "create_task", { title: "Write the changelog", project: "lavvo", state: "done" });
    await use(cto, "create_task", { title: "Approve the budget", owner: "you", description: "The Q1 numbers." });
  });

  it("lists open tasks, most pressing first, and never an id", async () => {
    const listed = await use(cto, "list_tasks", {});

    expect(listed.split("\n")).toEqual([
      "- T-1 (To do, Urgent) Fix login. With @cto, in @arlo.",
      "- T-3 (To do, Normal) Approve the budget. With the person.",
    ]);
  });

  it("narrows by state, owner, project and words", async () => {
    expect(await use(cto, "list_tasks", { state: "done" })).toContain("T-2");
    expect(await use(cto, "list_tasks", { owner: "me" })).toBe("- T-1 (To do, Urgent) Fix login. With @cto, in @arlo.");
    expect(await use(cto, "list_tasks", { project: "lavvo", state: "all" })).toContain("Write the changelog");
    expect(await use(cto, "list_tasks", { text: "q1" })).toContain("T-3");
    expect(await use(cto, "list_tasks", { text: "nothing like this" })).toBe("No tasks match.");
  });

  it("reads one task in full, with its subtasks and comments", async () => {
    await use(cto, "create_task", { title: "Add a test", under: "T-1" });
    await use(arlo, "comment_on_task", { key: "T-1", comment: "Safari only." });

    const sheet = await use(cto, "read_task", { key: "T-1" });

    expect(sheet).toContain("T-1: Fix login");
    expect(sheet).toContain("With: @cto. Project: @arlo.");
    expect(sheet).toContain("- T-4 (To do) Add a test");
    expect(sheet).toMatch(/- @arlo, \d{4}-\d{2}-\d{2}: Safari only\./);
  });
});

describe("how a step in the tracker reads in a reply's trail", () => {
  const stepOf = (name: string, input: Record<string, unknown>) => describeStep(toolOf(cto, name).step(input), "done");

  it("names the task, and where it went", () => {
    expect(stepOf("create_task", { title: "Fix login" })).toBe("Made task Fix login");
    expect(stepOf("update_task", { key: "t12", state: "review" })).toBe("Moved T-12 to In review");
    expect(stepOf("update_task", { key: "T-12", priority: "high" })).toBe("Updated T-12");
    expect(stepOf("comment_on_task", { key: "T-12" })).toBe("Commented on T-12");
    expect(stepOf("read_task", { key: "T-12" })).toBe("Read T-12");
    expect(stepOf("list_tasks", {})).toBe("Checked the tracker");
  });
});

describe("what an agent is told of the tracker when it wakes", () => {
  it("is handed the open tasks that are with it, and a lead also the ones on its project", async () => {
    await use(cto, "create_task", { title: "Pick a queue", owner: "me" });
    await use(cto, "create_task", { title: "Fix login", project: "arlo", priority: "urgent" });
    await use(cto, "create_task", { title: "Shipped already", project: "arlo", state: "done" });
    await use(cto, "create_task", { title: "Not theirs", project: "lavvo" });

    expect(tasksDigest(db, cto)).toBe("- T-1 (To do, Normal) Pick a queue. With @cto.");
    expect(tasksDigest(db, arlo)).toBe("- T-2 (To do, Urgent) Fix login. With nobody, in @arlo.");
  });

  it("gives a product's lead the tasks on its repos too", async () => {
    const product = createProduct(db, "Arlo", "arlo-product", ["p1"]);
    await use(cto, "create_task", { title: "Fix login", project: "arlo" });
    await use(cto, "create_task", { title: "Plan the launch", project: "arlo-product" });

    expect(tasksDigest(db, product).split("\n")).toHaveLength(2);
  });

  it("puts them in the prompt, and leaves the section out when there are none", async () => {
    const ledger = createSqliteLedger(db);
    expect(directChatSystemPrompt(arlo, knowledgeOf(db, ledger, arlo))).not.toContain("## Open tasks");

    await use(arlo, "create_task", { title: "Fix login" });
    const prompt = directChatSystemPrompt(arlo, knowledgeOf(db, ledger, arlo));

    expect(prompt).toContain("## Open tasks");
    expect(prompt).toContain("T-1 (To do, Normal) Fix login");
    expect(prompt).toContain("comment_on_task");
  });
});
