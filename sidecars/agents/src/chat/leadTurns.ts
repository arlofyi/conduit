import {
  MESSAGE_PAGE_SIZE,
  REPLY_LOOKUPS,
  type LeadFailure,
  type LeadStatus,
  type Message,
  type Project,
  type ReplyStep,
  type WakeReason,
} from "@rooms/shared";
import { z } from "zod";
import type { Ledger } from "../ledger/ledger";
import { ConnectorNotReady } from "../connectors/connectors";
import type { AccessOf } from "../leads/access";
import type { AppTools } from "../leads/appTools";
import type { Briefs } from "../leads/briefs";
import { knowledgeOf } from "../leads/knowledge";
import { PASS_TOOL, withBrowser, type Knowledge } from "../leads/prompts";
import {
  WakeFailedError,
  type AppTool,
  type LeadRuntime,
  type Wake,
  type WakeAccess,
  type WakeLimits,
} from "../leads/runtime";
import type { OutsideServer } from "../leads/runtime";
import type { Db } from "../store/db";
import { logEvent } from "../store/events";
import {
  deleteMessage,
  insertMessage,
  listMessagePage,
  listRecentMessages,
  type MessagePage,
  saveStreamedReply,
  settleMessage,
} from "../store/messages";
import type { ConversationBus } from "./conversationBus";

/**
 * One speaker's turn in any conversation, whether the lead of a project or
 * of a product, or an agent you hired: gather what it knows, wake it, forward
 * its reply piece by piece, and settle the message.
 *
 * This is the part every kind of conversation shares. What differs between a
 * project room and a common room is only who gets a turn and when, and that
 * lives in directChatService.ts and channelService.ts.
 */
export interface LeadTurns {
  /** Runs one turn to its end. Resolves when the reply is settled, however it ended. */
  run(turn: Turn): Promise<void>;
  /** Stops whichever reply is being written in this conversation, keeping its text (R-UI-28). */
  stop(conversationId: string): void;
  status(conversationId: string, projectId: string): LeadStatus;
  /** True while a reply is being written in this conversation. */
  isBusy(conversationId: string): boolean;
  /** The conversation's messages, with the reply in progress as it stands this instant. */
  /** The newest page of a conversation, with the reply in progress as it stands this instant. */
  messages(conversationId: string): Message[];
  /** One page: the newest, or the one that ends just before a message already held. */
  page(conversationId: string, beforeId?: string): MessagePage;
}

export interface Turn {
  conversationId: string;
  project: Project;
  reason: WakeReason;
  /** How many recent messages the lead is shown. */
  contextMessages: number;
  /** Builds the two prompts once what the speaker knows and the history are in hand. */
  prompts: (knowledge: Knowledge, history: Message[]) => { systemPrompt: string; prompt: string };
  /**
   * For a turn nobody is waiting on, which may think longer and do more than
   * a reply: how hard it works, and how many lookups and app tool calls it gets.
   */
  budget?: { limits: WakeLimits; lookups: number; appToolCalls: number };
  /**
   * Set when a classifier chose this speaker and nobody named it. It may then
   * decline with the pass tool, and the room is told it had nothing to add.
   */
  pass?: PassChoice;
  /**
   * Set for a project's Lead inside Conduit. It reaches Conduit's fleet server and none
   * of Rooms' own app tools, and its reads stay out of the folders named here.
   */
  conduit?: { outside: OutsideServer; denied: readonly string[] };
}

export interface PassChoice {
  /** The members it may hand the message to. Empty when it may only decline. */
  referTo: readonly Project[];
  /** Called when it handed the message to one of them. */
  onReferred?: (to: Project) => void;
}


interface Deps {
  db: Db;
  ledger: Ledger;
  runtime: LeadRuntime;
  briefs: Briefs;
  accessOf: AccessOf;
  appTools: AppTools;
  bus: ConversationBus;
}

const REPLY_LIMITS: WakeLimits = { effort: "quick", firstTextTimeoutMs: 30_000 };

/**
 * A hired agent and a product's lead may search the web or put a question to
 * another lead before they write a word, and that lead takes up to a minute.
 */
const ASKING_REPLY_LIMITS: WakeLimits = { effort: "quick", firstTextTimeoutMs: 180_000 };

/** How often a streaming reply is written to disk, so a crash loses at most this much. */
const SAVE_EVERY_MS = 750;

/** The reply being written in a conversation. Lead turns are sequential, so there is at most one. */
interface ActiveReply {
  wake: Wake;
  messageId: string;
  /** Disk lags these two by up to SAVE_EVERY_MS. */
  body: string;
  steps: ReplyStep[];
}

export function createLeadTurns({ db, ledger, runtime, briefs, accessOf, appTools, bus }: Deps): LeadTurns {
  const active = new Map<string, ActiveReply>();
  const statuses = new Map<string, LeadStatus>();

  const statusKey = (conversationId: string, projectId: string) => `${conversationId}:${projectId}`;

  function setStatus(turn: Turn, status: LeadStatus, failure?: LeadFailure): void {
    statuses.set(statusKey(turn.conversationId, turn.project.id), status);
    bus.publish(turn.conversationId, { type: "lead.status", projectId: turn.project.id, status, failure });
  }

  /**
   * What the speaker knows as this turn starts, or null if that could not be
   * put together. A lead with no brief writes one first (R-LEAD-11), which
   * is the only part that can fail.
   */
  async function gatherKnowledge(turn: Turn): Promise<Knowledge | null> {
    const { project } = turn;

    if (briefs.isDue(project)) {
      setStatus(turn, "joining");
      try {
        const brief = await briefs.ensure(project, (progress) =>
          bus.publish(turn.conversationId, { type: "lead.joining", projectId: project.id, progress }),
        );
        logEvent(db, "brief_refreshed", turn.conversationId, { projectId: project.id, version: brief?.version });
      } catch (error) {
        const failure = briefFailure(error);
        logEvent(db, "brief_refresh_failed", turn.conversationId, { projectId: project.id, ...failure });
        postFailedReply(turn, failure);
        return null;
      }
    } else {
      // A brief the repo has moved on from is written again in the background. This turn
      // answers from the brief as it stands; a later one gets the new one.
      briefs.refreshIfStale(project);
    }

    return knowledgeOf(db, ledger, project);
  }

  /** With no brief a lead cannot join, and without its sign-in a connector cannot work. The failure stands in for the reply. */
  function postFailedReply(turn: Turn, failure: LeadFailure): void {
    const placeholder = insertMessage(db, {
      conversationId: turn.conversationId,
      authorKind: "lead",
      authorProjectId: turn.project.id,
      body: "",
      status: "streaming",
      wakeReason: turn.reason,
    });
    const message = settleMessage(db, placeholder.id, { status: "failed", body: "", failure });

    bus.publish(turn.conversationId, { type: "message.created", message });
    setStatus(turn, "error", failure);
  }

  /** A speaker passed. Its empty reply goes, and one quiet line says it was heard and had nothing to add. */
  function declineReply(turn: Turn, replyId: string, wakeId: string, to: Project | null): void {
    const { conversationId, project } = turn;

    deleteMessage(db, replyId);
    bus.publish(conversationId, { type: "message.removed", messageId: replyId });

    const row = insertMessage(db, {
      conversationId,
      authorKind: "system",
      body: to ? `${project.displayName} passed this to ${to.displayName}.` : `${project.displayName} had nothing to add.`,
      status: "complete",
      systemKind: "passed",
    });
    bus.publish(conversationId, { type: "message.created", message: row });

    logEvent(db, "wake_passed", conversationId, { wakeId, projectId: project.id, to: to?.id ?? null });
    setStatus(turn, "listening");
    if (to) turn.pass?.onReferred?.(to);
  }

  async function streamReply(turn: Turn, knowledge: Knowledge): Promise<void> {
    const { conversationId, project } = turn;
    const history = listRecentMessages(db, conversationId, turn.contextMessages);

    let access: WakeAccess;
    try {
      // A connector changes things in its service only when you asked it yourself (specs/conflicts.md C72).
      access = await accessOf(project, turn.budget?.lookups ?? REPLY_LOOKUPS, turn.reason === "addressed_by_lead" ? "read" : "change");
    } catch (error) {
      if (!(error instanceof ConnectorNotReady)) throw error;
      postFailedReply(turn, { code: "runtime_error", message: error.message });
      return;
    }

    if (turn.conduit && access.kind === "repo") access = { ...access, denied: turn.conduit.denied };

    // Filled in below, once the reply has an id. Tools that attach to the reply read it when they run.
    const replyBeingWritten = { conversationId, messageId: null as string | null };

    // Filled in by the pass tool. A speaker that passes is stopped there, and what it wrote is not kept.
    const passed = { taken: false, to: null as Project | null };
    const pass = passTool(project, turn.pass?.referTo ?? [], (to) => {
      passed.taken = true;
      passed.to = to;
      wake.stop();
    });

    // Decided once, as the turn begins: what is offered is also what the prompt speaks of.
    const offered = turn.conduit ? [...appTools.forConduitLead(project), ...appTools.artifactOnly(project, replyBeingWritten)] : [...appTools.for(project, replyBeingWritten), ...(turn.pass ? [pass] : [])];
    const prompts = turn.prompts(knowledge, history);

    const wake = runtime.wake({
      project,
      reason: turn.reason,
      ...prompts,
      systemPrompt: withBrowser(prompts.systemPrompt, offered),
      access,
      limits: turn.budget?.limits ?? (project.kind === "project" ? REPLY_LIMITS : ASKING_REPLY_LIMITS),
      // A Lead inside Conduit works through Conduit's tools. Of this app's it has the tracker,
      // which the person sees on Conduit's Work page, and writing a page, which Conduit shows
      // beside this chat. Rooms' docs are not shown there, so their tools are not offered.
      appTools: offered,
      outside: turn.conduit?.outside,
      appToolCalls: turn.budget?.appToolCalls,
    });

    const reply = insertMessage(db, {
      conversationId,
      authorKind: "lead",
      authorProjectId: project.id,
      body: "",
      status: "streaming",
      wakeId: wake.id,
      wakeReason: turn.reason,
    });

    replyBeingWritten.messageId = reply.id;

    const current: ActiveReply = { wake, messageId: reply.id, body: "", steps: [] };
    const startedAt = Date.now();
    active.set(conversationId, current);

    bus.publish(conversationId, { type: "message.created", message: reply });
    setStatus(turn, "speaking");
    logEvent(db, "wake_started", conversationId, { wakeId: wake.id, reason: turn.reason, projectId: project.id });

    let lastSavedAt = Date.now();
    let outcome: Outcome = { status: "failed", failure: CUT_OFF };

    try {
      for await (const event of wake.events) {
        if (event.type === "step") {
          current.steps.push(event.step);
          bus.publish(conversationId, { type: "message.step", messageId: reply.id, step: event.step });
          continue;
        }
        if (event.type === "step_changed") {
          // Only a step this reply really has. The change is kept with the reply when it is saved.
          if (event.index >= 0 && event.index < current.steps.length) {
            current.steps[event.index] = event.step;
            bus.publish(conversationId, {
              type: "message.step_changed",
              messageId: reply.id,
              index: event.index,
              step: event.step,
            });
          }
          continue;
        }
        if (event.type !== "text") {
          outcome = outcomeOf(event);
          continue;
        }

        bus.publish(conversationId, {
          type: "message.delta",
          messageId: reply.id,
          offset: current.body.length,
          text: event.text,
        });
        current.body += event.text;

        if (Date.now() - lastSavedAt >= SAVE_EVERY_MS) {
          saveStreamedReply(db, reply.id, current.body, current.steps);
          lastSavedAt = Date.now();
        }
      }
    } catch {
      outcome = { status: "failed", failure: CUT_OFF };
    } finally {
      active.delete(conversationId);
    }

    if (passed.taken) {
      declineReply(turn, reply.id, wake.id, passed.to);
      return;
    }

    const settled = settleMessage(db, reply.id, {
      ...outcome,
      body: current.body,
      steps: current.steps,
      tookMs: Date.now() - startedAt,
    });
    bus.publish(conversationId, { type: "message.settled", message: settled });
    logEvent(db, WAKE_EVENT[outcome.status], conversationId, { wakeId: wake.id, ...outcome.failure });

    if (outcome.status === "failed") setStatus(turn, "error", outcome.failure);
    else setStatus(turn, "listening");
  }


  function page(conversationId: string, beforeId?: string): MessagePage {
    const stored = listMessagePage(db, conversationId, MESSAGE_PAGE_SIZE, beforeId);
    const current = active.get(conversationId);
    if (!current) return stored;

    // The reply being written is ahead of its row, which is only saved every so often.
    return {
      ...stored,
      messages: stored.messages.map((message) =>
        message.id === current.messageId ? { ...message, body: current.body, steps: current.steps } : message,
      ),
    };
  }
  return {
    async run(turn) {
      const knowledge = await gatherKnowledge(turn);
      if (knowledge) await streamReply(turn, knowledge);
    },

    stop(conversationId) {
      active.get(conversationId)?.wake.stop();
    },

    isBusy: (conversationId) => active.has(conversationId),

    status(conversationId, projectId) {
      return statuses.get(statusKey(conversationId, projectId)) ?? "listening";
    },

    messages: (conversationId) => page(conversationId).messages,
    page,
  };
}

type Outcome =
  | { status: "complete"; failure?: undefined }
  | { status: "stopped"; failure?: undefined }
  | { status: "failed"; failure: LeadFailure };

const WAKE_EVENT = {
  complete: "wake_finished",
  stopped: "wake_stopped",
  failed: "wake_failed",
} as const;

const CUT_OFF: LeadFailure = {
  code: "runtime_error",
  message: "The lead's reply was cut off.",
};

function outcomeOf(
  event: { type: "finished" } | { type: "stopped" } | { type: "failed"; failure: LeadFailure },
): Outcome {
  switch (event.type) {
    case "finished":
      return { status: "complete" };
    case "stopped":
      return { status: "stopped" };
    case "failed":
      return { status: "failed", failure: event.failure };
  }
}

function briefFailure(error: unknown): LeadFailure {
  // An auth problem is the same problem whether it surfaced in a brief or a reply.
  if (error instanceof WakeFailedError && error.failure.code === "auth_required") {
    return error.failure;
  }
  return { code: "brief_failed", message: "The lead could not read the project to write its brief." };
}

/**
 * How a speaker the gate chose says it has nothing to add, and who has. It
 * is a tool and not a word in the reply, so nothing that was never meant to
 * be read can reach the room by being typed a little differently.
 */
function passTool(speaker: Project, referTo: readonly Project[], onPass: (to: Project | null) => void): AppTool {
  return {
    name: PASS_TOOL,
    description:
      "Say nothing in reply to this message. Call it when the message is not for you, or when you would only repeat or agree with what is already said above. Do not write anything before or after calling it.",
    input:
      referTo.length > 0
        ? { to: z.string().optional().describe(`The handle of the one agent here the message is plainly for, if there is one: ${referTo.map((project) => project.handle).join(", ")}. Leave it out when unsure.`) }
        : {},
    step: () => ({ kind: "other", subject: "nothing to add", label: speaker.handle }),
    run: async ({ to }) => {
      const handle = typeof to === "string" ? to.replace(/^@/, "").toLowerCase() : null;
      onPass(referTo.find((project) => project.handle === handle) ?? null);
      return "Passed. Write nothing.";
    },
  };
}
