import type { Project, ProjectActivity, SessionStatus } from "@rooms/shared";
import type { LeadTurns } from "../chat/leadTurns";
import { sessionReportPrompt, sessionReportSystemPrompt } from "../leads/prompts";
import type { Db } from "../store/db";
import { getProject, listProjects } from "../store/projects";
import {
  armWatch,
  dropWatchesOlderThan,
  listOpenWatches,
  markReported,
  markSeenWorking,
  type NewWatch,
  type SessionWatch,
} from "../store/sessionWatches";
import type { Sessions } from "./sessions";
import { transcriptTail } from "./transcript";

/**
 * Has a lead report back when a session it gave work to stops.
 *
 * Starting a session is half of handing work over. The other half is hearing
 * how it went, in the conversation where you asked. So each session a lead
 * starts or sends work to is watched. When it stops working, because it
 * finished or because it needs you, the lead is woken with the end of the
 * session's own conversation and tells you what happened.
 *
 * Conduit sends no events, so this looks at every session on a timer, as the
 * sidebar does.
 */
export interface SessionWatcher {
  /** Starts watching a session that was just given work. */
  watch(session: NewWatch): void;
  /** Looks once at every watched session, and has any that stopped reported on. */
  look(): Promise<void>;
  /** Begins looking on a timer. Returns the function that stops it. */
  start(): () => void;
}

interface Deps {
  db: Db;
  turns: LeadTurns;
  sessions: Sessions;
}

const LOOK_EVERY_MS = 5_000;

/** A watch that has seen nothing for this long is given up on. */
const GIVE_UP_AFTER_MS = 6 * 60 * 60 * 1000;

/** How much of the end of a session's conversation the lead is handed. */
const TAIL_CHARS = 6_000;
const CONTEXT_MESSAGES = 30;

/** What a session is doing once it is no longer working, in words for the lead. */
const STOPPED_AS: Partial<Record<SessionStatus, string>> = {
  done: "finished",
  idle: "stopped and is idle",
  needs_you: "stopped and is waiting for the person to answer it",
  stopped: "been closed",
};

export function createSessionWatcher({ db, turns, sessions }: Deps): SessionWatcher {
  /** Watches being reported on right now, so a slow report is not started twice. */
  const reporting = new Set<string>();

  async function look(): Promise<void> {
    const watches = listOpenWatches(db);
    if (watches.length === 0) return;

    dropWatchesOlderThan(db, new Date(Date.now() - GIVE_UP_AFTER_MS).toISOString());
    const activity = await sessions.activity().catch(() => null);
    if (!activity) return;

    for (const watch of watches) {
      if (!reporting.has(watch.id)) await consider(watch, activity);
    }
  }

  async function consider(watch: SessionWatch, running: readonly ProjectActivity[]): Promise<void> {
    const project = running.find((entry) => entry.projectId === watch.projectId);
    // The newest session of that name: an older one of the same name is not the one that was given this work.
    const activity = project?.sessions.findLast((session) => session.name === watch.sessionName);
    if (!activity) return;

    if (activity.status === "working") {
      if (!watch.seenWorking) markSeenWorking(db, watch.id);
      return;
    }

    const stoppedAs = STOPPED_AS[activity.status];
    // Not working and never seen working: it has not begun yet. And a lead never talks over a reply being written.
    if (!watch.seenWorking || !stoppedAs || turns.isBusy(watch.conversationId)) return;

    const speaker = getProject(db, watch.speakerId);
    const session = await sessions.find(activity.id);
    if (!speaker || !session || !markReported(db, watch.id)) return;

    reporting.add(watch.id);
    try {
      await report(watch, speaker, stoppedAs, await transcriptTail(session.conversationId, TAIL_CHARS));
    } finally {
      reporting.delete(watch.id);
    }
  }

  function report(watch: SessionWatch, speaker: Project, stoppedAs: string, tail: string): Promise<void> {
    const handles = new Map(listProjects(db).map((project) => [project.id, project.handle]));
    const target = handles.get(watch.projectId) ?? "the project";

    return turns.run({
      conversationId: watch.conversationId,
      project: speaker,
      reason: "handoff",
      contextMessages: CONTEXT_MESSAGES,
      prompts: (knowledge, history) => ({
        systemPrompt: sessionReportSystemPrompt(speaker, knowledge),
        prompt: sessionReportPrompt({
          speaker,
          sessionName: watch.sessionName,
          target,
          stoppedAs,
          tail,
          history,
          handleOf: (projectId) => handles.get(projectId) ?? "another lead",
        }),
      }),
    });
  }

  return {
    watch: (session) => armWatch(db, session),
    look,

    start() {
      const timer = setInterval(() => {
        look().catch((error) => console.error("[sidecar] could not check on watched sessions:", error));
      }, LOOK_EVERY_MS);

      return () => clearInterval(timer);
    },
  };
}
