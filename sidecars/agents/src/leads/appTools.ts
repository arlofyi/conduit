import { BrowserRefused, type InAppBrowser } from "../browser/browser";
import { browserTools } from "./browserTools";
import {
  AGENT_NOTES_MAX_LENGTH,
  ARTIFACT_MAX_LENGTH,
  ARTIFACT_TITLE_MAX_LENGTH,
  REPLY_LOOKUPS,
  SESSION_STATUS_LABEL,
  slugifyHandle,
  type Project,
} from "@rooms/shared";
import { z } from "zod";
import type { ConversationBus } from "../chat/conversationBus";
import {
  SESSION_BRIEF_MAX_LENGTH,
  SESSION_NAME_MAX_LENGTH,
  SessionNotStartedError,
} from "../conduit/startSession";
import type { Ledger } from "../ledger/ledger";
import type { AgentMemory } from "../memory/agentMemory";
import type { Sessions } from "../sessions/sessions";
import { transcriptTail } from "../sessions/transcript";
import { SessionNotRunningError } from "../sessions/terminal";
import type { Db } from "../store/db";
import { insertArtifact } from "../store/artifacts";
import { logEvent } from "../store/events";
import { saveNotes } from "../store/hiredAgents";
import type { NewWatch } from "../store/sessionWatches";
import { listProjects } from "../store/projects";
import { ConnectorNotReady } from "../connectors/connectors";
import type { AccessOf } from "./access";
import type { Briefs } from "./briefs";
import { knowledgeOf, toldOf } from "./knowledge";
import { askedPrompt, askedSystemPrompt } from "./prompts";
import { collectText, WakeFailedError, type AppTool, type LeadRuntime } from "./runtime";
import type { VaultDocs } from "../conduit/vaultDocs";
import { docTools } from "./docTools";
import { taskTools } from "./taskTools";
import { DocsRefused, type Docs } from "../docs/docs";
import { WorkRefused, type Work } from "../work/work";

/**
 * The tools a speaker has for Rooms itself, as opposed to a repo or the web:
 *
 *   ask_lead       put a question to a project's or a product's lead and get its answer
 *   write_briefs   have leads that have no brief yet write theirs, in the background
 *   read_brief     read a lead's whole brief
 *   list_sessions  see what sessions are running in a project
 *   write_artifact make a page for the person to open beside the chat
 *   start_session    start an agent session on a project, with a brief. This is how work gets done.
 *   message_session  give a session that is already running its next piece of work
 *   the tracker      list, read, make, change and comment on tasks (taskTools.ts)
 *   docs             list, read, write and edit the pages that are kept (docTools.ts)
 *
 * Who gets which:
 *
 *   hired agent    the first four and start_session for any project, the tracker, and write_artifact
 *   product lead   the first four for any project, start_session for the repos under it, the tracker, and write_artifact
 *   project lead   list_sessions and start_session for its own project only, the tracker, and write_artifact
 *   connector      write_artifact only. Its work is done with its service's tools, not these.
 *
 * A lead that was woken by ask_lead gets none of them, so one question can
 * never set off a chain of leads asking each other.
 */
export interface AppTools {
  /**
   * The tools for one speaker. `reply` says which reply is being written, and
   * is needed for anything that attaches to it. Without it, as when a tool is
   * used outside a reply, such tools are not offered.
   */
  for(speaker: Project, reply?: ReplyBeingWritten): AppTool[];
  /**
   * Writing a page, for a Conduit project's Lead (beside the tracker's tools). Its work
   * with sessions goes through Conduit's fleet server, and a page reaches nothing.
   */
  artifactOnly(speaker: Project, reply?: ReplyBeingWritten): AppTool[];
  /** The tools of this app a project's Lead has inside Conduit: the tracker's. */
  forConduitLead(speaker: Project): AppTool[];
}

/**
 * The reply a turn is writing. The message is stored a moment after the wake
 * begins, so `messageId` is filled in then, before any tool can run.
 */
export interface ReplyBeingWritten {
  conversationId: string;
  messageId: string | null;
}

interface Deps {
  db: Db;
  ledger: Ledger;
  runtime: LeadRuntime;
  briefs: Briefs;
  accessOf: AccessOf;
  bus: ConversationBus;
  /** Every session, in Rooms and in Conduit, and the way to start one (sessions/sessions.ts). */
  sessions: Sessions;
  /** Has the speaker report back when a session it gave work to stops (sessions/sessionWatch.ts). */
  watchSession: (watch: NewWatch) => void;
  /** The tracker (work/work.ts). */
  work: Work;
  docs: Docs;
  /** What hired agents remember (memory/agentMemory.ts). */
  memory: Pick<AgentMemory, "heard" | "recall" | "history">;
  /** The browser inside the app (browser/browser.ts). Left out, nobody is offered it. */
  browser?: Pick<InAppBrowser, "as"> & Partial<Pick<InAppBrowser, "watched">>;
  /** Whether that browser can be used right now. Asked as each turn begins. Left out, it always can. */
  browserAvailable?: () => boolean;
  /**
   * Running inside Conduit (config.ts `embedded`). Nobody is then offered a tool that
   * reaches a session: listing, starting, messaging or reading one. Conduit has its own
   * rules for those (the fleet server), and these tools do not go through them.
   *
   * Asking a lead, and having briefs written, ARE offered there. Both read a repo, and
   * every repo read leaves private sessions' worktrees out (access.ts `guardedAccess`).
   */
  embedded?: boolean;
  /**
   * Inside Conduit, the doc tools read and write the person's vault through Conduit
   * (conduit/vaultDocs.ts) instead of this engine's own docs, which Conduit has no
   * screen for. Left out, the doc tools are Rooms' own.
   */
  vault?: VaultDocs;
}

/** The most projects one write_briefs call may start. Each brief is a long model run. */
export const BRIEFS_PER_CALL = 10;

/** How many briefs are written at once, across every call. */
const BRIEFS_AT_ONCE = 3;

/** How much of the end of a session's conversation a lead is handed when it asks to read one. */
const SESSION_TAIL_CHARS = 6_000;

/** How many sessions one reply may start. A session is real work on real code, so a reply cannot fan out. */
export const SESSIONS_PER_REPLY = 3;

/** A lead answering another speaker has someone waiting on it, and a smaller budget than for you. */
const ASKED_LOOKUPS = Math.floor(REPLY_LOOKUPS / 2);
const ASKED_LIMITS = { effort: "quick", firstTextTimeoutMs: 60_000 } as const;

const handle = z.string().describe("A handle as listed to you, without the @: arlo-desktop");

/** Thrown for a mistake the speaker can fix. Its message is handed back as the tool's answer. */
class Refused extends Error {}

export function createAppTools({
  db,
  ledger,
  runtime,
  briefs,
  accessOf,
  bus,
  sessions,
  watchSession,
  work,
  docs,
  memory,
  browser,
  browserAvailable,
  embedded = false,
  vault,
}: Deps): AppTools {

  /** The speaker hears how it went, in the conversation the work was asked for in. Outside a reply there is nowhere to report. */
  function reportBackOn(speaker: Project, reply: ReplyBeingWritten | undefined, target: Project, sessionName: string): void {
    if (!reply) return;
    watchSession({ conversationId: reply.conversationId, speakerId: speaker.id, projectId: target.id, sessionName });
  }

  /** Briefs waiting to be written (a stale one is rewritten), and how many are being written now. */
  const queue: { project: Project; stale: boolean }[] = [];
  let writing = 0;

  function writeNextBrief(): void {
    while (writing < BRIEFS_AT_ONCE) {
      const next = queue.shift();
      if (!next) return;
      const { project } = next;

      writing += 1;
      (next.stale ? briefs.refresh(project) : briefs.ensure(project))
        .then((brief) => logEvent(db, "brief_refreshed", null, { projectId: project.id, version: brief?.version }))
        .catch((error) => console.error(`[sidecar] could not write a brief for ${project.handle}:`, error))
        .finally(() => {
          writing -= 1;
          writeNextBrief();
        });
    }
  }

  const named = (asked: string) => asked.replace(/^@/, "").toLowerCase();
  const isLead = (project: Project) => project.kind === "project" || project.kind === "product";

  /** A project or a product, by handle. Nobody else has a brief or sessions. */
  function requireLead(asked: string): Project {
    const lead = listProjects(db).find((project) => project.handle === named(asked) && isLead(project));
    if (!lead) throw new Refused(`There is no project or product called @${named(asked)}.`);
    return lead;
  }

  /** Who a question can be put to: a lead, or a service you connected. Agents you hired are not asked. */
  function requireAnswerer(asked: string): Project {
    const answerer = listProjects(db).find(
      (project) => project.handle === named(asked) && (isLead(project) || project.kind === "connector"),
    );
    if (!answerer) throw new Refused(`There is no project, product or connected service called @${named(asked)}.`);
    return answerer;
  }

  async function sessionsOf(project: Project): Promise<string> {
    const repos = project.kind === "product" ? listProjects(db).filter((repo) => repo.productId === project.id) : [project];
    const running = await sessions.activity();

    const lines = repos.flatMap((repo) => {
      const inRepo = running.find((entry) => entry.projectId === repo.id)?.sessions ?? [];
      return inRepo.map(
        (session) =>
          `- ${repo.handle}: "${session.name}" (${session.agent}, ${SESSION_STATUS_LABEL[session.status]}` +
          `${session.branch ? `, branch ${session.branch}` : ""})`,
      );
    });

    return lines.length > 0 ? lines.join("\n") : `No sessions are running in @${project.handle}.`;
  }

  async function ask(asker: Project, target: Project, question: string): Promise<string> {
    if (target.id === asker.id) throw new Refused("That is you. Answer from what you know.");

    await briefs.ensure(target);

    // Asked by another agent, a connector may only look things up (specs/conflicts.md C72).
    const access = await accessOf(target, ASKED_LOOKUPS, "read");
    if (access.kind === "service" && access.tools.length === 0) {
      throw new Refused(
        `@${target.handle} marks none of its tools as safe to run without the person, so only the person can ask it.`,
      );
    }

    const wake = runtime.wake({
      project: target,
      reason: "addressed_by_lead",
      systemPrompt: askedSystemPrompt(target, knowledgeOf(db, ledger, target), asker),
      prompt: askedPrompt(asker, question),
      access,
      limits: ASKED_LIMITS,
      // No app tools: a lead that was asked answers, and does not ask onward.
    });

    logEvent(db, "wake_started", null, { wakeId: wake.id, reason: "addressed_by_lead", projectId: target.id, askedBy: asker.id });
    const answer = await collectText(wake);

    // What a lead told an agent you hired is worth more to it than its own summary of it.
    if (asker.kind === "hired") memory.heard(asker, target, question, answer);
    return answer;
  }

  async function queueBriefs(handles: readonly string[]): Promise<string> {
    if (handles.length > BRIEFS_PER_CALL) {
      throw new Refused(`That is ${handles.length} projects. Ask for ${BRIEFS_PER_CALL} at most in one call.`);
    }

    const leads = handles.map(requireLead);
    const waiting = (lead: Project) => queue.some((entry) => entry.project.id === lead.id) || briefs.isWriting(lead.id);
    const stale = new Set<string>();
    for (const lead of leads) if (!briefs.isDue(lead) && (await briefs.isStale(lead))) stale.add(lead.id);

    const due = leads.filter((lead) => briefs.isDue(lead) && !waiting(lead));
    const old = leads.filter((lead) => stale.has(lead.id) && !waiting(lead));
    const busy = leads.filter(waiting);
    const has = leads.filter((lead) => !briefs.isDue(lead) && !stale.has(lead.id) && !waiting(lead));

    queue.push(...due.map((project) => ({ project, stale: false })), ...old.map((project) => ({ project, stale: true })));
    writeNextBrief();

    return [
      due.length > 0 &&
        `Started: ${list(due)}. Each takes about a minute and they are written ${BRIEFS_AT_ONCE} at a time. ` +
          "They are not ready yet. Read them with read_brief in a later reply.",
      old.length > 0 && `Out of date, being written again: ${list(old)}. Until then read_brief gives the old one.`,
      busy.length > 0 && `Already being written: ${list(busy)}.`,
      has.length > 0 && `Already have a brief: ${list(has)}.`,
    ]
      .filter(Boolean)
      .join("\n");
  }

  const listSessions = (project: Project): AppTool => ({
    name: "list_sessions",
    description: `See what sessions are running in ${project.displayName} right now: each session, its agent and whether it is working, waiting on the person, done or idle.`,
    input: {},
    step: () => ({ kind: "sessions", subject: project.handle }),
    run: () => sessionsOf(project),
  });

  /** Learning about a project from its lead: a question, or its brief. No session is touched. */
  const asking = (asker: Project): AppTool[] => [
    {
      name: "ask_lead",
      description:
        "Put one question to the lead of a project or a product, or to a connected service, and get its answer. Use it when the answer is in a project's code, which its lead can read and you may not be able to, or in a service's data. It takes up to a minute, so ask one clear question.",
      input: { handle, question: z.string().min(3).describe("The question, with everything the lead needs to answer it.") },
      step: ({ handle: asked }) => ({ kind: "ask", subject: String(asked) }),
      run: ({ handle: asked, question }) => ask(asker, requireAnswerer(String(asked)), String(question)),
    },
    {
      name: "write_briefs",
      description: `Have the leads of projects that have no brief yet, or an out-of-date one, write theirs. It starts the work and returns at once. At most ${BRIEFS_PER_CALL} projects in one call. Each brief costs the person about a minute of model time, so ask for the ones the question needs.`,
      input: { handles: z.array(handle).min(1) },
      step: ({ handles }) => ({ kind: "queue_briefs", subject: countOf(handles) }),
      run: ({ handles }) => queueBriefs(handles as string[]),
    },
    {
      name: "read_brief",
      description:
        "Read the whole brief of a project or a product: what its own lead knows about it, and what the person told it. Longer than the summary you were given.",
      input: { handle },
      step: ({ handle: asked }) => ({ kind: "read_brief", subject: String(asked) }),
      run: async ({ handle: asked }) => {
        const lead = requireLead(String(asked));
        const brief = ledger.readBrief(lead.id);
        const told = toldOf(ledger, lead);
        const head = brief
          ? `${brief.body}\n\n(Version ${brief.version}, written ${brief.writtenAt.slice(0, 10)}${brief.writtenBy === "user" ? ", edited by the person" : ""}.)`
          : `@${lead.handle} has no brief yet. write_briefs starts one.`;
        return told ? `${head}\n\n## What the person told @${lead.handle}\nThis outranks the brief where they disagree.\n\n${told}` : head;
      },
    },
  ];

  const everything = (asker: Project): AppTool[] => [
    ...asking(asker),
    {
      name: "list_sessions",
      description:
        "See what sessions are running in a project, or in every repo of a product: each session, its agent and whether it is working, waiting on the person, done or idle.",
      input: { handle },
      step: ({ handle: asked }) => ({ kind: "sessions", subject: String(asked) }),
      run: ({ handle: asked }) => sessionsOf(requireLead(String(asked))),
    },
  ];

  const writeArtifact = (speaker: Project, reply: ReplyBeingWritten): AppTool => ({
    name: "write_artifact",
    description:
      "Make a page the person can open beside the chat, for something better seen than read: a comparison, a diagram, a timeline, a plan, a mock-up of a screen. " +
      "Give a whole HTML document with its CSS and any JavaScript inline. It is drawn in a sealed panel about 900px wide that cannot load anything from the network except fonts from Google Fonts and scripts from cdnjs, jsDelivr and unpkg, so embed everything else. " +
      "Make it readable on a dark and on a light background with prefers-color-scheme. " +
      "Do not use it for something a few sentences would say. In your reply, say in a line what the page shows: the person sees a card to open it.",
    input: {
      title: z.string().min(2).max(ARTIFACT_TITLE_MAX_LENGTH).describe("A short name for the page: 'Release plan', 'Sidebar options'."),
      html: z.string().min(20).max(ARTIFACT_MAX_LENGTH).describe("The whole HTML document."),
    },
    step: ({ title }) => ({ kind: "artifact", subject: String(title) }),
    run: async ({ title, html }) => {
      if (!reply.messageId) throw new Refused("There is no reply to attach a page to yet. Try again in a moment.");

      const artifact = insertArtifact(db, {
        conversationId: reply.conversationId,
        messageId: reply.messageId,
        projectId: speaker.id,
        title: String(title).trim(),
        html: String(html),
      });
      bus.publish(reply.conversationId, { type: "artifact.created", artifact });

      return `Saved "${artifact.title}". The person sees a card for it under your reply and can open it. Tell them in a line what it shows.`;
    },
  });

  /** A hired agent's memory: one page it writes for itself and is handed back on every wake. */
  const saveNotesTool = (speaker: Project): AppTool => ({
    name: "save_notes",
    description:
      "Replace your notes with what you write here. Your notes are handed back to you every time you are woken, and nothing else carries over, so this is how you remember. " +
      `Write them whole each time, tidy and current, at most ${AGENT_NOTES_MAX_LENGTH} characters. What the person should read belongs in a doc instead.`,
    input: { notes: z.string().min(1).describe("Your notes in full, in Markdown. They replace what was there.") },
    step: () => ({ kind: "notes", subject: "its notes" }),
    run: async ({ notes }) => {
      const text = String(notes).trim();
      if (text.length > AGENT_NOTES_MAX_LENGTH) {
        throw new Refused(`That is ${text.length} characters and your notes hold ${AGENT_NOTES_MAX_LENGTH}. Cut them to what you need next time, and put the rest in a doc.`);
      }

      saveNotes(db, speaker.id, text);
      return "Saved. These are your notes from now on.";
    },
  });

  /** A hired agent's long memory: everything it was told and reported, as dated claims with their sources. */
  const memoryTools = (speaker: Project): AppTool[] => [
    {
      name: "recall",
      description:
        "Search your memory: what you were told, what leads answered you, and what you reported, on earlier occasions. It returns the passages that bear on your question, with the facts taken from each and their dates. " +
        "Use it before you say what changed, what was decided, or what a project's state was, instead of going by your notes alone. With as_of you get only what you knew by that date, which is how you compare then with now.",
      input: {
        question: z.string().min(3).describe("What you want to know, as a question: 'What was Arlo's plan for the landing site?'"),
        as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Only what you knew by the end of this day, as YYYY-MM-DD."),
      },
      step: ({ question }) => ({ kind: "recall", subject: String(question) }),
      run: ({ question, as_of }) => memory.recall(speaker, String(question), as_of ? `${String(as_of)}T23:59:59.999Z` : undefined),
    },
    {
      name: "history",
      description:
        "Everything your memory holds about one subject, oldest first, including what stopped being true and when. Use it to see how something changed over time. The subject is a name as it was said: a project, a person, a product.",
      input: { subject: z.string().min(1).describe("A name: 'Arlo', 'the landing site'.") },
      step: ({ subject }) => ({ kind: "recall", subject: `the history of ${String(subject)}` }),
      run: async ({ subject }) => memory.history(speaker, String(subject)),
    },
  ];

  /** The projects a speaker may start work in: its own, the repos under its product, or for a hired agent any. */
  function mayStartIn(speaker: Project, target: Project): boolean {
    if (target.kind !== "project") return false;
    if (speaker.kind === "hired") return true;
    return speaker.kind === "product" ? target.productId === speaker.id : target.id === speaker.id;
  }

  const startSessionTool = (speaker: Project, reply?: ReplyBeingWritten): AppTool => {
    let started = 0;
    const own = speaker.kind === "project";

    return {
      name: "start_session",
      description:
        `Start an agent session${own ? ` on ${speaker.displayName}` : " on a project"}, with a brief you write. This is how work gets done: the session can change files and run commands, which you cannot. ` +
        "Use it only when the person has asked for the work to be done: 'do it', 'go for it', 'start it', 'spawn it'. When they have only asked a question, answer it and offer to start one. " +
        "The session has seen none of this conversation, so the brief must stand alone: what to change, in which files where you know them, what to leave alone, and how to tell it is done. " +
        `At most ${SESSIONS_PER_REPLY} in one reply.`,
      input: {
        ...(own ? {} : { handle }),
        name: z.string().min(3).max(SESSION_NAME_MAX_LENGTH).describe("A short name for the session, shown in the sidebar: 'Add Google Play links'."),
        brief: z.string().min(20).max(SESSION_BRIEF_MAX_LENGTH).describe("The whole instruction for the session."),
        own_branch: z
          .boolean()
          .optional()
          .describe("True to have it work on a branch of its own in a separate worktree. Use it for anything risky or large."),
        task: z
          .string()
          .optional()
          .describe("The key of the tracker task this session is for, like T-12. The task then shows the session's progress and moves to review when it finishes."),
      },
      step: ({ handle: asked, name }) => ({
        kind: "start_session",
        subject: own ? speaker.handle : String(asked).replace(/^@/, ""),
        label: String(name).trim(),
      }),
      run: async ({ handle: asked, name, brief, own_branch: ownBranch, task: taskKeyGiven }) => {
        const target = own ? speaker : requireLead(String(asked));
        // Looked up before anything starts, so a mistyped key costs nothing.
        const task = taskKeyGiven ? work.byKey(String(taskKeyGiven)) : null;
        if (!mayStartIn(speaker, target) || !target.repoPath) {
          throw new Refused(`You cannot start a session in @${target.handle}. ${whereItCan(speaker)}`);
        }
        if (started >= SESSIONS_PER_REPLY) {
          throw new Refused(`You have started ${SESSIONS_PER_REPLY} sessions in this reply, which is the most one reply may start.`);
        }

        const sessionName = String(name).trim();
        const session = await sessions.start({
          project: target,
          name: sessionName,
          brief: String(brief),
          // Left unsaid, a session works wherever Settings says new ones do.
          ownBranch: ownBranch === undefined ? undefined : Boolean(ownBranch),
          startedBy: speaker.id,
        });
        started += 1;
        reportBackOn(speaker, reply, target, sessionName);
        if (task) work.attachSession(task.id, session.id, speaker.id);

        logEvent(db, "wake_started", null, { reason: "handoff", projectId: target.id, startedBy: speaker.id, session: sessionName });
        return `Started "${sessionName}" in @${target.handle}. It is running now, and the person can open it from the sidebar. You will be woken to report when it stops, so do not promise to check on it. Tell them in a line that it has started and what it will do.`;
      },
    };
  };

  /**
   * The one running session in a project that a name points at. The name has
   * to match exactly, or be the only one that contains what was given, so work
   * is never typed into a session the speaker did not mean.
   */
  async function requireRunningSession(project: Project, wanted: string, among: "running" | "all" = "running") {
    const activity = await sessions.activity();
    const running = (activity.find((entry) => entry.projectId === project.id)?.sessions ?? []).filter(
      (session) => among === "all" || session.status !== "stopped",
    );

    const needle = wanted.trim().toLowerCase();
    const exact = running.filter((session) => session.name.toLowerCase() === needle);
    const close = running.filter((session) => session.name.toLowerCase().includes(needle));
    const found = exact.length > 0 ? exact : close;

    if (found.length === 1) return found[0]!;

    const names = running.map((session) => `"${session.name}"`).join(", ");
    throw new Refused(
      running.length === 0
        ? `No session is running in @${project.handle}. Start one with start_session.`
        : `${found.length === 0 ? "No" : "More than one"} running session in @${project.handle} is called "${wanted}". Running now: ${names}.`,
    );
  }

  const messageSessionTool = (speaker: Project, reply?: ReplyBeingWritten): AppTool => {
    let sent = 0;
    const own = speaker.kind === "project";

    return {
      name: "message_session",
      description:
        `Give a session that is already running${own ? ` on ${speaker.displayName}` : ""} its next piece of work. ` +
        "Prefer this to starting a new session when the work follows on from what a running session is doing or has just done: it keeps everything it has learned, and two sessions never trip over each other in one repo. " +
        "The message is typed into the session as if the person had sent it. If the session is in the middle of something, it takes the message up when it gets there. " +
        "Like start_session, use it only when the person has asked for the work to be done. Name the session exactly as list_sessions gives it.",
      input: {
        ...(own ? {} : { handle }),
        session: z.string().min(2).describe("The session's name, as list_sessions gives it."),
        message: z.string().min(10).max(SESSION_BRIEF_MAX_LENGTH).describe("The next piece of work, as a complete instruction."),
      },
      step: ({ handle: asked, session }) => ({
        kind: "message_session",
        subject: own ? speaker.handle : String(asked).replace(/^@/, ""),
        label: String(session).trim(),
      }),
      run: async ({ handle: asked, session, message }) => {
        const target = own ? speaker : requireLead(String(asked));
        if (!mayStartIn(speaker, target)) {
          throw new Refused(`You cannot give work to a session in @${target.handle}. ${whereItCan(speaker)}`);
        }
        if (sent >= SESSIONS_PER_REPLY) {
          throw new Refused(`You have sent work to ${SESSIONS_PER_REPLY} sessions in this reply, which is the most one reply may.`);
        }

        const found = await requireRunningSession(target, String(session));
        await sessions.terminals(found.host).sendMessage(found.id, String(message));
        sent += 1;
        reportBackOn(speaker, reply, target, found.name);

        logEvent(db, "wake_started", null, { reason: "handoff", projectId: target.id, startedBy: speaker.id, session: found.name });
        return (
          `Sent to "${found.name}" in @${target.handle}. ` +
          (found.status === "working" ? "It is busy, and will take this up when it gets to it. " : "") +
          "You will be woken to report when it stops. Tell the person in a line what you asked it to do."
        );
      },
    };
  };

  const readSessionTool = (speaker: Project): AppTool => {
    const own = speaker.kind === "project";

    return {
      name: "read_session",
      description:
        `Read the end of a session's conversation${own ? ` on ${speaker.displayName}` : ""}: what it was told, what it did and what it last said. ` +
        "Use it when the person asks how a session is going, what it changed, or why it stopped. Name the session exactly as list_sessions gives it. Only a Claude session keeps a conversation that can be read.",
      input: {
        ...(own ? {} : { handle }),
        session: z.string().min(2).describe("The session's name, as list_sessions gives it."),
      },
      step: ({ handle: asked, session }) => ({
        kind: "sessions",
        subject: own ? speaker.handle : String(asked).replace(/^@/, ""),
        label: String(session).trim(),
      }),
      run: async ({ handle: asked, session }) => {
        const target = own ? speaker : requireLead(String(asked));
        const found = await requireRunningSession(target, String(session), "all");
        const known = await sessions.find(found.id);
        if (!known || known.agent !== "claude") return `"${found.name}" is not a Claude session, so its conversation cannot be read.`;

        return `"${found.name}" in @${target.handle} is ${SESSION_STATUS_LABEL[found.status]}. The end of its conversation:\n\n${await transcriptTail(known.conversationId, SESSION_TAIL_CHARS)}`;
      },
    };
  };

  return {
    artifactOnly(speaker, reply) {
      return reply ? [writeArtifact(speaker, reply)].map(answeringRefusals) : [];
    },
    forConduitLead(speaker) {
      // The tracker and nothing else of this app's: its sessions go through Conduit's fleet server.
      return taskTools(db, work, speaker).map(answeringRefusals);
    },

    for(speaker, reply) {
      // Inside Conduit no screen shows a page an agent wrote, so nobody there is offered the tool:
      // an agent that used it told the person about a card that never appeared.
      const attached = reply && !embedded ? [writeArtifact(speaker, reply)] : [];
      // A connector works in its service. Of Rooms' own tools it only writes pages.
      if (speaker.kind === "connector") return attached.map(answeringRefusals);

      const own =
        speaker.kind === "project" ? (embedded ? [] : [listSessions(speaker)]) : embedded ? asking(speaker) : everything(speaker);
      const remembering = speaker.kind === "hired" ? [saveNotesTool(speaker), ...memoryTools(speaker)] : [];
      // A hired agent works across everything and already has the web. A project's lead reads its repo.
      const browsing = speaker.kind === "hired" && browser && (browserAvailable?.() ?? true) ? browserTools(browser, speaker) : [];
      const forSessions = embedded ? [] : [startSessionTool(speaker, reply), messageSessionTool(speaker, reply), readSessionTool(speaker)];

      return [...own, ...remembering, ...browsing, ...forSessions, ...taskTools(db, work, speaker), ...(vault ? vault.toolsFor(speaker) : docTools(db, docs, work, speaker)), ...attached].map(answeringRefusals);
    },
  };
}

/** A refusal or a lead that could not answer comes back as the tool's answer, so the speaker can carry on. */
function answeringRefusals(tool: AppTool): AppTool {
  return {
    ...tool,
    run: async (input) => {
      try {
        return await tool.run(input);
      } catch (error) {
        if (error instanceof Refused || error instanceof ConnectorNotReady || error instanceof WorkRefused) return error.message;
        if (error instanceof DocsRefused || error instanceof BrowserRefused) return error.message;
        if (error instanceof WakeFailedError) return `That lead could not answer: ${error.failure.message}`;
        if (error instanceof SessionNotStartedError) return `The session was not started. ${error.message}`;
        if (error instanceof SessionNotRunningError) return "That session is no longer running, so nothing was sent.";
        throw error;
      }
    },
  };
}

function whereItCan(speaker: Project): string {
  return speaker.kind === "product" ? "You can start one in the repos under your product." : "You can start one in your own project.";
}

function list(leads: readonly Project[]): string {
  return leads.map((lead) => `@${lead.handle}`).join(", ");
}

function countOf(handles: unknown): string {
  const n = Array.isArray(handles) ? handles.length : 0;
  return `${n} project${n === 1 ? "" : "s"}`;
}
