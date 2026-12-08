import { DOC_BODY_MAX_LENGTH, DOC_TITLE_MAX_LENGTH, type Doc, type DocRef, type Project } from "@rooms/shared";
import { z } from "zod";
import { DocsRefused, type Docs } from "../docs/docs";
import type { Db } from "../store/db";
import { listProjects } from "../store/projects";
import { actorWord, type HandleOf } from "../work/taskLines";
import type { Work } from "../work/work";
import type { AppTool } from "./runtime";

/**
 * Docs, as an agent uses them:
 *
 *   list_docs      find docs by project or by words
 *   read_doc       one doc's words
 *   write_doc      make a doc, or replace one's words
 *   edit_doc       change one stretch of a doc, leaving the rest as it is
 *   append_to_doc  add to the end of a doc
 *
 * An agent names a doc by its title, a project by handle and a task by key.
 * Everything it writes is kept in the doc's history under its own name, so
 * the person can see what it changed and undo it. It cannot delete a doc:
 * that is for the person.
 */

/** The most lines one list_docs call returns. */
const DOCS_LISTED = 40;

/** How much of a doc one read hands over. A longer doc is read in the app, or edited a stretch at a time. */
const READ_CHARS = 30_000;

const doc = z.string().describe("A doc's title, as list_docs gives it.");

const refuse = (message: string) => new DocsRefused("invalid", message);

export function docTools(db: Db, docs: Docs, work: Work, speaker: Project): AppTool[] {
  const named = (asked: string) => asked.trim().replace(/^@/, "").toLowerCase();

  function handles(): HandleOf {
    const byId = new Map(listProjects(db).map((project) => [project.id, project.handle]));
    return (id) => byId.get(id) ?? null;
  }

  function projectOf(handle: string): string {
    const asked = named(handle);
    const project = listProjects(db).find(
      (entry) => entry.handle === asked && (entry.kind === "project" || entry.kind === "product"),
    );
    if (!project) throw refuse(`There is no project or product called @${asked}.`);
    return project.id;
  }

  /**
   * The one doc a title points at. The title has to match exactly, or be the
   * only one that holds what was given, so an agent never writes over a doc
   * it did not mean.
   */
  function find(asked: string): DocRef {
    const all = docs.list();
    const needle = asked.trim().toLowerCase();

    const byId = all.find((entry) => entry.id === asked.trim());
    if (byId) return byId;

    const exact = all.filter((entry) => entry.title.toLowerCase() === needle);
    const close = all.filter((entry) => entry.title.toLowerCase().includes(needle));
    const found = exact.length > 0 ? exact : close;
    if (found.length === 1) return found[0]!;

    const candidates = (found.length > 0 ? found : all).slice(0, 12).map((entry) => `"${entry.title}"`);
    throw refuse(
      all.length === 0
        ? "There are no docs yet. Make one with write_doc."
        : `${found.length === 0 ? "No" : "More than one"} doc is called "${asked}". ${found.length === 0 ? "There are" : "Did you mean"}: ${candidates.join(", ")}.`,
    );
  }

  /** Where a doc sits, as the titles above it: "Specs / Launch". Empty at the top. */
  function placeOf(entry: DocRef, all: readonly DocRef[]): string {
    const above: string[] = [];
    for (let parent = parentOf(entry, all); parent; parent = parentOf(parent, all)) above.unshift(parent.title);
    return above.join(" / ");
  }

  const parentOf = (entry: DocRef, all: readonly DocRef[]) => all.find((other) => other.id === entry.parentId);

  function line(entry: DocRef, all: readonly DocRef[], handleOf: HandleOf): string {
    const place = placeOf(entry, all);
    const project = entry.projectId ? handleOf(entry.projectId) : null;

    const facts = [
      place && `under ${place}`,
      project && `@${project}`,
      `${entry.words} words`,
      `last changed by ${actorWord(entry.updatedBy, handleOf)}, ${entry.updatedAt.slice(0, 10)}`,
    ].filter(Boolean);

    return `- "${entry.title}" (${facts.join("; ")})`;
  }

  function list(filters: { project?: string; text?: string }): string {
    const inProject = filters.project === undefined ? undefined : projectOf(filters.project);
    const all = docs.list();

    // A search answers with the stretch of text around the match, which says why each doc is there.
    const found = (filters.text?.trim() ? docs.search(filters.text) : [...all].sort(newestFirst)).filter(
      (entry) => inProject === undefined || entry.projectId === inProject,
    );
    if (found.length === 0) return "No docs match.";

    const handleOf = handles();
    const lines = found
      .slice(0, DOCS_LISTED)
      .map((entry) => line(entry, all, handleOf) + (filters.text?.trim() && entry.excerpt ? `\n  ${entry.excerpt}` : ""));
    if (found.length > DOCS_LISTED) lines.push(`And ${found.length - DOCS_LISTED} more. Narrow the search to see them.`);
    return lines.join("\n");
  }

  /** A lead's own docs are about its project unless it says otherwise. A hired agent belongs to none. */
  const ownProject = speaker.kind === "project" || speaker.kind === "product" ? speaker.id : null;

  const said = (written: Pick<Doc, "title">) => `"${written.title}"`;

  return [
    {
      name: "list_docs",
      description:
        "Find docs: the pages the person and every agent write and keep, such as specs, plans, notes and runbooks. With no filters it lists every doc, most recently changed first. Each line gives the title, where it sits, its project, its length and who last changed it.",
      input: {
        project: z.string().optional().describe("A project's or a product's handle, without the @."),
        text: z.string().optional().describe("Words to look for in titles and in the docs themselves."),
      },
      step: () => ({ kind: "docs", subject: "the docs" }),
      run: async (input) => list(input as Parameters<typeof list>[0]),
    },
    {
      name: "read_doc",
      description: "Read one doc. Read a doc before you change it, so you change what is there now and not what you remember.",
      input: { doc },
      step: ({ doc: asked }) => ({ kind: "read_doc", subject: String(asked).trim() }),
      run: async ({ doc: asked }) => {
        const found = docs.get(find(String(asked)).id);
        const cut = found.body.length > READ_CHARS;

        return [
          `# ${found.title}`,
          cut ? found.body.slice(0, READ_CHARS) : found.body || "(This doc is empty.)",
          cut && `(Cut here. The doc is ${found.body.length.toLocaleString("en")} characters long, and this is the first ${READ_CHARS.toLocaleString("en")}.)`,
        ]
          .filter(Boolean)
          .join("\n\n");
      },
    },
    {
      name: "write_doc",
      description:
        "Write a doc, in Markdown. Use it for something worth keeping and coming back to: a spec, a plan, a decision and its reasons, notes, a runbook. " +
        "Do not use it for an answer that is only for this conversation. " +
        "Give `title` and `body` to make a new doc. Give `doc` as well to replace the words of one that exists: read it first, and prefer edit_doc for a small change to a long doc.",
      input: {
        title: z.string().min(2).max(DOC_TITLE_MAX_LENGTH).optional().describe("Needed for a new doc. For one that exists, renames it."),
        body: z.string().max(DOC_BODY_MAX_LENGTH).describe("The whole doc, in Markdown. Do not repeat the title as a heading."),
        doc: doc.optional().describe("The title of the doc to replace. Left out, a new doc is made."),
        project: z.string().optional().describe("The project or product it is about, by handle."),
        under: doc.optional().describe("The title of the doc to put it under."),
        tasks: z.array(z.string()).optional().describe("The keys of the tasks it is about, like T-12."),
      },
      step: ({ title, doc: asked }) => ({ kind: "write_doc", subject: String(title ?? asked ?? "a doc").trim() }),
      run: async (input) => {
        const taskIds = (input.tasks as string[] | undefined)?.map((key) => work.byKey(key).id);
        const parentId = input.under === undefined ? undefined : find(String(input.under)).id;
        const projectId = input.project === undefined ? undefined : projectOf(String(input.project));

        if (input.doc !== undefined) {
          const existing = find(String(input.doc));
          const written = docs.update(
            existing.id,
            { title: input.title as string | undefined, body: String(input.body), projectId, parentId, taskIds },
            speaker.id,
          );
          return `Replaced the words of ${said(written)}. It is now version ${written.version}, and the version before is kept.`;
        }

        if (input.title === undefined) throw refuse("A new doc needs a title.");

        const written = docs.create(
          {
            title: String(input.title),
            body: String(input.body),
            // Left out, a doc put under another takes no project of its own, and a lead's doc takes the lead's.
            projectId: projectId ?? (parentId ? null : ownProject),
            parentId,
            taskIds,
          },
          speaker.id,
        );
        return `Wrote ${said(written)}. The person can open it under Docs. Refer to it by its title.`;
      },
    },
    {
      name: "edit_doc",
      description:
        "Change one stretch of a doc and leave the rest exactly as it is. Give the text to find, copied exactly from the doc, and what to put in its place. " +
        "It is refused when that text is not in the doc, or is there more than once: give more of the text around it so it can only mean one place.",
      input: {
        doc,
        find: z.string().min(1).describe("The exact text to replace, as it is in the doc now."),
        replace: z.string().describe("What to put there instead. Empty removes the text."),
      },
      step: ({ doc: asked }) => ({ kind: "edit_doc", subject: String(asked).trim() }),
      run: async ({ doc: asked, find: wanted, replace }) => {
        const found = docs.get(find(String(asked)).id);
        const stretch = String(wanted);

        const times = found.body.split(stretch).length - 1;
        if (times === 0) throw refuse(`That text is not in ${said(found)}. Read the doc and copy the text exactly.`);
        if (times > 1) throw refuse(`That text is in ${said(found)} ${times} times. Give more of the text around the one you mean.`);

        // A function, so "$1" and the like in the new text are taken as written.
        const edited = docs.update(found.id, { body: found.body.replace(stretch, () => String(replace)) }, speaker.id);
        return `Edited ${said(edited)}. It is now version ${edited.version}.`;
      },
    },
    {
      name: "append_to_doc",
      description: "Add to the end of a doc: a new section, a new entry in a log, the next day's notes. The rest is left as it is.",
      input: { doc, text: z.string().min(1).describe("Markdown, added after a blank line.") },
      step: ({ doc: asked }) => ({ kind: "edit_doc", subject: String(asked).trim() }),
      run: async ({ doc: asked, text }) => {
        const found = docs.get(find(String(asked)).id);
        const body = found.body.trim() ? `${found.body.replace(/\s+$/, "")}\n\n${String(text)}` : String(text);

        const added = docs.update(found.id, { body }, speaker.id);
        return `Added to ${said(added)}. It is now version ${added.version}.`;
      },
    },
  ];
}

const newestFirst = (a: DocRef, b: DocRef) => b.updatedAt.localeCompare(a.updatedAt);
