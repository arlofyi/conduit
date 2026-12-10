import { isClosed, type ConnectorTool, type Project } from "@rooms/shared";
import type { Ledger } from "../ledger/ledger";
import { getConnector, listConnectors } from "../store/connectors";
import type { Db } from "../store/db";
import { listDocRefs } from "../store/docs";
import { getHiredAgent } from "../store/hiredAgents";
import { listProductRepos } from "../store/products";
import { listProjects } from "../store/projects";
import { listTasks } from "../store/tasks";
import { mostPressingFirst, taskLine } from "../work/taskLines";
import type { Knowledge } from "./prompts";

/**
 * What a speaker knows as a wake begins, read fresh from the ledger each time
 * (principle P3: if it is not in the ledger, they do not know it).
 */
export function knowledgeOf(db: Db, ledger: Ledger, project: Project): Knowledge {
  switch (project.kind) {
    case "project":
      return {
        kind: "project",
        brief: ledger.readBrief(project.id),
        told: toldOf(ledger, project),
        tasks: tasksDigest(db, project),
        docs: docsDigest(db, project),
      };

    case "product":
      return {
        kind: "product",
        brief: ledger.readBrief(project.id),
        told: toldOf(ledger, project),
        repos: reposDigest(db, ledger, project),
        services: servicesDigest(db),
        tasks: tasksDigest(db, project),
        docs: docsDigest(db, project),
      };

    case "hired": {
      const hired = getHiredAgent(db, project.id);
      return {
        kind: "hired",
        instructions: hired?.instructions ?? "",
        notes: hired?.notes ?? "",
        projects: projectsDigest(db, ledger),
        services: servicesDigest(db),
        tasks: tasksDigest(db, project),
        docs: docsDigest(db, project),
      };
    }

    case "connector": {
      const connector = getConnector(db, project.id);
      return { kind: "connector", summary: connector?.summary ?? "", tools: toolsDigest(connector?.tools ?? []) };
    }
  }
}

/** What the person told a lead about its project, beside its brief. Empty when they told it nothing. */
export function toldOf(ledger: Ledger, project: Project): string {
  return ledger.readBriefNotes(project.id)?.body.trim() ?? "";
}

/** A person's word on a project in a digest: cut short, since the whole is a read_brief away. */
function toldLine(ledger: Ledger, project: Project, maxChars: number): string {
  const told = toldOf(ledger, project);
  if (!told) return "";
  const cut = told.length > maxChars ? `${told.slice(0, maxChars).trimEnd()} (more in read_brief)` : told;
  return `\nThe person adds: ${cut}`;
}

/** Each tool of a service on a line, marked by whether the service says it changes anything. */
function toolsDigest(tools: readonly ConnectorTool[]): string {
  return tools
    .map((tool) => `- ${tool.name} (${tool.readOnly ? "looks up" : "can change things"}): ${tool.description}`)
    .join("\n");
}

/** The services that can be asked right now. One waiting on a sign-in is left out: it could not answer. */
function servicesDigest(db: Db): string {
  const agents = new Map(listProjects(db).map((project) => [project.id, project]));

  return listConnectors(db)
    .filter((connector) => connector.status === "connected")
    .flatMap((connector) => {
      const agent = agents.get(connector.projectId);
      return agent ? [`- ${agent.displayName} (@${agent.handle}): ${connector.summary}`] : [];
    })
    .join("\n");
}

/** The most tasks a speaker is handed. The rest are a tool call away. */
const TASKS_SHOWN = 15;

/**
 * The open tasks that concern a speaker: the ones that are with it, and for a
 * lead also the ones on its own project, or on its product and the repos
 * under it. Most pressing first.
 */
export function tasksDigest(db: Db, speaker: Project): string {
  const everyone = listProjects(db);
  const handleOf = (id: string) => everyone.find((project) => project.id === id)?.handle ?? null;

  const own = new Set([speaker.id]);
  if (speaker.kind === "product") for (const repo of listProductRepos(db, speaker.id)) own.add(repo.id);
  const leads = speaker.kind === "project" || speaker.kind === "product";

  const open = listTasks(db)
    .filter((task) => !isClosed(task.status))
    .filter((task) => task.assignee === speaker.id || (leads && task.projectId !== null && own.has(task.projectId)))
    .sort(mostPressingFirst);

  const lines = open.slice(0, TASKS_SHOWN).map((task) => taskLine(task, handleOf));
  if (open.length > TASKS_SHOWN) lines.push(`And ${open.length - TASKS_SHOWN} more. list_tasks shows them.`);
  return lines.join("\n");
}

/** The most docs a speaker is handed by title. The rest are a tool call away. */
const DOCS_SHOWN = 12;

/**
 * The docs a speaker would reach for, by title, most recently changed first:
 * for a lead the ones on its own project, or on its product and the repos
 * under it, and for a hired agent all of them. Titles only. Their words are
 * a read_doc away.
 */
export function docsDigest(db: Db, speaker: Project): string {
  const own = new Set([speaker.id]);
  if (speaker.kind === "product") for (const repo of listProductRepos(db, speaker.id)) own.add(repo.id);

  const docs = listDocRefs(db)
    .filter((doc) => speaker.kind === "hired" || (doc.projectId !== null && own.has(doc.projectId)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const lines = docs.slice(0, DOCS_SHOWN).map((doc) => `- "${doc.title}", changed ${doc.updatedAt.slice(0, 10)}`);
  if (docs.length > DOCS_SHOWN) lines.push(`And ${docs.length - DOCS_SHOWN} more. list_docs shows them.`);
  return lines.join("\n");
}

/** A hired agent is handed every project. Each one's share is cut to this, so thirty of them still fit. */
const PER_PROJECT_CHARS = 1_400;

/** A product's lead is handed only its own repos, so each can say more, and what it owns matters. */
const PER_REPO_CHARS = 3_000;

const NOTHING_KNOWN = "No brief yet. Nothing is known about this project.";

/**
 * Every project and product, as its own lead describes it: the Purpose and
 * State of its brief. One nobody has talked to yet has no brief, and is
 * listed as such, so the agent knows it exists and that it knows nothing of it.
 */
export function projectsDigest(db: Db, ledger: Ledger): string {
  const everyone = listProjects(db).filter((project) => project.kind === "project" || project.kind === "product");
  const productOf = new Map(everyone.map((project) => [project.id, project]));

  return everyone
    .map((project) => {
      const brief = ledger.readBrief(project.id);
      const summary = brief ? sectionsOf(brief.body, ["Purpose", "State"], PER_PROJECT_CHARS) : NOTHING_KNOWN;
      return `### ${project.displayName} (@${project.handle})${placeOf(project, productOf)}\n${summary}${toldLine(ledger, project, PER_PROJECT_CHARS / 2)}`;
    })
    .join("\n\n");
}

/** Says how a project and a product relate, so the agent can tell a product from the repos under it. */
function placeOf(project: Project, byId: ReadonlyMap<string, Project>): string {
  if (project.kind === "product") return ", a product made of several of the projects here";

  const product = project.productId ? byId.get(project.productId) : undefined;
  return product ? `, part of ${product.displayName}` : "";
}

/** The repos under a product: where each one is, and what its own lead says it is, does and owns. */
function reposDigest(db: Db, ledger: Ledger, product: Project): string {
  return listProductRepos(db, product.id)
    .map((repo) => {
      const brief = ledger.readBrief(repo.id);
      const summary = brief
        ? sectionsOf(brief.body, ["Purpose", "State", "Owned surface"], PER_REPO_CHARS)
        : NOTHING_KNOWN;
      return `### ${repo.displayName} (@${repo.handle})\nPath: ${repo.repoPath}\n${summary}${toldLine(ledger, repo, PER_REPO_CHARS / 2)}`;
    })
    .join("\n\n");
}

/** The text under these headings of a brief, cut to a length. The whole brief if it has none of them. */
function sectionsOf(briefBody: string, titles: readonly string[], maxChars: number): string {
  const parts = titles
    .map((title) => {
      const match = new RegExp(`^## ${title}\\s*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m").exec(briefBody);
      return match?.[1]?.trim();
    })
    .filter(Boolean)
    .join("\n");

  const text = parts || briefBody;
  return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text;
}
