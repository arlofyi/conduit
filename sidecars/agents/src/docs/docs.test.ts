import { YOU } from "@rooms/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { createConversationBus } from "../chat/conversationBus";
import { openMemoryDb, type Db } from "../store/db";
import { hireAgent } from "../store/hiredAgents";
import { syncProjects } from "../store/projects";
import { insertTask } from "../store/tasks";
import { createDocs, DocsRefused, type Docs } from "./docs";
import { excerptAround, plainText, wordCount } from "./plainText";

let db: Db;
let docs: Docs;
let signals: string[];
let agentId: string;

beforeEach(() => {
  db = openMemoryDb();
  syncProjects(db, [
    { id: "p1", name: "arlo", path: "/p1", color: "#c4906c", activity: { projectId: "p1", status: "idle", sessions: [] }, sessions: [] },
  ]);
  agentId = hireAgent(db, "CTO", "Decide.").agent.id;

  signals = [];
  const bus = createConversationBus();
  bus.subscribe((event) => void signals.push(event.type));
  docs = createDocs({ db, bus });
});

/** Moves a doc's last save into the past, so the next one is not taken for the same sitting. */
const longAgo = (docId: string) =>
  db.prepare("UPDATE doc_versions SET saved_at = '2020-01-01T00:00:00.000Z' WHERE doc_id = ?").run(docId);

describe("making a doc", () => {
  it("starts at version 1, under the name of whoever made it, and says so to the app", () => {
    const doc = docs.create({ title: "  Launch plan ", body: "# Goals\n\nShip it.", projectId: "p1" }, YOU);

    expect(doc).toMatchObject({ title: "Launch plan", version: 1, createdBy: YOU, updatedBy: YOU, projectId: "p1", parentId: null });
    expect(docs.versions(doc.id)).toHaveLength(1);
    expect(signals).toEqual(["docs.changed"]);
  });

  it("is untitled when no title is given, and lists without its words", () => {
    const doc = docs.create({ body: "## Notes\n\n- one **bold** thing\n- [a link](https://example.com)" }, YOU);
    const [listed] = docs.list();

    expect(doc.title).toBe("Untitled");
    expect(listed).toMatchObject({ excerpt: "Notes one bold thing a link", words: 6 });
    expect(listed).not.toHaveProperty("body");
  });

  it("goes below the docs already beside it", () => {
    const first = docs.create({ title: "One" }, YOU);
    const second = docs.create({ title: "Two" }, YOU);

    expect(second.rank).toBeGreaterThan(first.rank);
  });

  it("refuses a project that is not one, a parent that is not there, and a task that is not there", () => {
    expect(() => docs.create({ title: "A", projectId: agentId }, YOU)).toThrow(DocsRefused);
    expect(() => docs.create({ title: "A", parentId: "doc_missing" }, YOU)).toThrow("does not exist");
    expect(() => docs.create({ title: "A", taskIds: ["task_missing"] }, YOU)).toThrow("does not exist");
    expect(docs.list()).toEqual([]);
  });
});

describe("saving a doc", () => {
  it("folds the saves of one sitting into one version", () => {
    const doc = docs.create({ title: "Notes", body: "a" }, YOU);
    docs.update(doc.id, { body: "ab" }, YOU);
    const typed = docs.update(doc.id, { body: "abc" }, YOU);

    expect(typed.version).toBe(1);
    expect(docs.version(doc.id, 1).body).toBe("abc");
  });

  it("keeps a new version once time has passed, or when someone else saves", () => {
    const doc = docs.create({ title: "Notes", body: "mine" }, YOU);

    const byAgent = docs.update(doc.id, { body: "the agent's" }, agentId);
    expect(byAgent).toMatchObject({ version: 2, updatedBy: agentId });

    longAgo(doc.id);
    expect(docs.update(doc.id, { body: "the agent's, later" }, agentId).version).toBe(3);
    expect(docs.versions(doc.id).map((kept) => kept.version)).toEqual([3, 2, 1]);
    expect(docs.version(doc.id, 1).body).toBe("mine");
  });

  it("does not count a move or a new icon as a save", () => {
    const doc = docs.create({ title: "Notes", body: "a" }, YOU);
    longAgo(doc.id);

    const moved = docs.update(doc.id, { icon: "N", rank: 0.5 }, agentId);
    expect(moved).toMatchObject({ version: 1, updatedBy: YOU, icon: "N", rank: 0.5 });
  });

  it("refuses to write over a save it has not seen, and says whose it was", () => {
    const doc = docs.create({ title: "Notes", body: "mine" }, YOU);
    docs.update(doc.id, { body: "the agent's" }, agentId);

    expect(() => docs.update(doc.id, { body: "mine, again", baseVersion: 1 }, YOU)).toThrow("changed by CTO");
    expect(docs.get(doc.id).body).toBe("the agent's");
  });

  it("brings an old version back as a new one", () => {
    const doc = docs.create({ title: "Notes", body: "first" }, YOU);
    docs.update(doc.id, { body: "second" }, agentId);

    const restored = docs.restore(doc.id, 1, YOU);
    expect(restored).toMatchObject({ body: "first", version: 3 });
    expect(docs.version(doc.id, 2).body).toBe("second");
  });

  it("ties a doc to tasks, replacing the whole list", () => {
    const task = insertTask(
      db,
      { title: "Ship", body: "", status: "todo", priority: "normal", projectId: null, assignee: null, parentId: null, labels: [], dueOn: null },
      YOU,
    );
    const doc = docs.create({ title: "Spec", taskIds: [task.id] }, YOU);
    expect(doc.taskIds).toEqual([task.id]);

    expect(docs.update(doc.id, { taskIds: [] }, YOU).taskIds).toEqual([]);
  });
});

describe("the tree", () => {
  it("refuses to move a doc under itself or under one of its own", () => {
    const top = docs.create({ title: "Top" }, YOU);
    const child = docs.create({ title: "Child", parentId: top.id }, YOU);
    const grandchild = docs.create({ title: "Grandchild", parentId: child.id }, YOU);

    expect(() => docs.update(top.id, { parentId: top.id }, YOU)).toThrow("under itself");
    expect(() => docs.update(top.id, { parentId: grandchild.id }, YOU)).toThrow("under itself");
    expect(docs.update(grandchild.id, { parentId: null }, YOU).parentId).toBeNull();
  });

  it("deletes a doc with everything under it, and says how many went", () => {
    const top = docs.create({ title: "Top" }, YOU);
    const child = docs.create({ title: "Child", parentId: top.id }, YOU);
    docs.create({ title: "Grandchild", parentId: child.id }, YOU);
    const other = docs.create({ title: "Other" }, YOU);

    expect(docs.remove(top.id)).toBe(3);
    expect(docs.list().map((doc) => doc.id)).toEqual([other.id]);
    expect(() => docs.versions(child.id)).toThrow(DocsRefused);
  });
});

describe("the list of docs", () => {
  it("carries each doc's first words and its word count, and keeps them current", () => {
    const doc = docs.create({ title: "Plan", body: "# Launch\n\nShip the **landing page** first." }, YOU);

    expect(docs.list()).toMatchObject([{ id: doc.id, excerpt: "Launch Ship the landing page first.", words: 6 }]);

    docs.update(doc.id, { body: "Two words" }, YOU);
    expect(docs.list()).toMatchObject([{ excerpt: "Two words", words: 2 }]);
  });

  it("works out the summary of a doc saved before summaries were kept", () => {
    const doc = docs.create({ title: "Old", body: "Written long ago." }, YOU);
    db.prepare("UPDATE docs SET excerpt = NULL, words = NULL WHERE id = ?").run(doc.id);

    expect(docs.list()).toMatchObject([{ excerpt: "Written long ago.", words: 3 }]);
  });
});

describe("searching", () => {
  it("finds words that stand together in the text though marks sit between them in the Markdown", () => {
    docs.create({ title: "Launch plan", body: "Then the **pricing** page goes live." }, YOU);

    expect(docs.search("pricing page").map((doc) => doc.title)).toEqual(["Launch plan"]);
    expect(docs.search("page pricing")).toEqual([]);
  });

  it("puts a match in the title before a match in the words, with the text around the match", () => {
    docs.create({ title: "Pricing notes", body: "Nothing about it here." }, YOU);
    docs.create({ title: "Launch plan", body: "First the landing page, then the **pricing** page goes live." }, YOU);

    const found = docs.search("PRICING");
    expect(found.map((doc) => doc.title)).toEqual(["Pricing notes", "Launch plan"]);
    expect(found[1]?.excerpt).toContain("then the pricing page");
  });

  it("finds nothing for nothing", () => {
    docs.create({ title: "Notes" }, YOU);
    expect(docs.search("  ")).toEqual([]);
    expect(docs.search("absent")).toEqual([]);
  });
});

describe("plain text", () => {
  it("leaves the words and drops the marks", () => {
    const text = plainText("# Title\n\n> quoted\n\n1. one\n- [x] done\n\n| a | b |\n| --- | --- |\n\n```ts\nconst x = 1;\n```\n![pic](x.png)");

    expect(text).toBe("Title quoted one done a b const x = 1;");
    expect(wordCount(text)).toBe(10);
    expect(wordCount("")).toBe(0);
  });

  it("cuts an excerpt around a match, marking what was left off", () => {
    expect(excerptAround("a".repeat(200) + " needle " + "b".repeat(200), "needle", 60)).toMatch(/^\.\.\.a+ needle b+\.\.\.$/);
    expect(excerptAround("short", "absent")).toBeNull();
  });
});
