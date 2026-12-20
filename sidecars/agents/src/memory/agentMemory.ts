import type { AgentMemoryResponse, MemoryClaim, MemorySource, Message, Project } from "@rooms/shared";
import { createGraphMemory, type Claim, type GraphMemory, type Source } from "open-graph-memory";
import { join } from "node:path";
import type { ConversationBus } from "../chat/conversationBus";
import type { Db } from "../store/db";
import { getDirectChat } from "../store/directChats";
import { listRecentMessages } from "../store/messages";
import { getProject } from "../store/projects";
import { getRoom } from "../store/rooms";
import { EmbedderUnreachable, EXTRACTOR_MODEL, type extractorChat, type ollamaEmbed } from "./models";

/**
 * What the agents you hired remember, beyond the page of notes each keeps.
 *
 * Each has a memory of its own in open-graph-memory: a ledger of small,
 * sourced, dated claims. Rooms' part is deciding what goes in and handing
 * back what comes out:
 *
 *   in    Every time a hired agent finishes a reply, what it took in on the
 *         way is read into claims: what was said to it since it last spoke,
 *         and what leads answered when it asked them. Its own reply is read
 *         too when it is the report of a scheduled run, which is new work.
 *         An ordinary reply is not: it mostly says back what the agent
 *         already holds, and would fill the memory with echoes.
 *   out   The agent's `recall` and `history` tools, and the Memory tab where
 *         you read what it holds and mark what is wrong.
 *
 * Reading an exchange into claims happens after the reply, in the
 * background. A failure there never touches a conversation: it is logged.
 * Without the embedding model what was read is still kept, and becomes
 * searchable when the model is back.
 */
export interface AgentMemory {
  /** Notes an answer a lead gave an agent, to be read into its memory with the reply it is writing. */
  heard(agent: Project, from: Project, question: string, answer: string): void;
  /** What the agent's memory holds on a question, in words for the agent. */
  recall(agent: Project, question: string, asOf?: string): Promise<string>;
  /** Everything claimed about a subject over time, in words for the agent. */
  history(agent: Project, subject: string): string | Promise<string>;
  /** What it holds true now, for the app. */
  view(agent: Project): Promise<AgentMemoryResponse>;
  /** Marks a claim as wrong, in your name. It stays on record as once believed. */
  retract(agent: Project, claimId: string): void;
  /** Starts listening for finished replies. Returns the way to stop. */
  start(): () => void;
  /** Resolves once every exchange noticed so far has been read. For tests. */
  settled(): Promise<void>;
}

interface Deps {
  db: Db;
  bus: ConversationBus;
  dataDir: string;
  chat: ReturnType<typeof extractorChat>;
  embed: ReturnType<typeof ollamaEmbed>;
  embedModel: string;
  /**
   * Conduit only (`CONDUIT_EMBEDDED=1`): while `on()` says so, an exchange is handed to
   * Conduit's ledger instead of being read into Open Graph Memory (`conduit/ledgerMemory.ts`).
   */
  elsewhere?: { on: () => boolean; ingest: (agent: Project, sources: (Source & { where: string })[]) => void };
}

/** How far back in a conversation an exchange can reach: what was said since the agent last spoke, up to this many messages. */
const EXCHANGE_MESSAGES = 12;

/** How many sources a recall hands the agent. */
const RECALLED = 8;

/** How many claims the app is shown. The rest are a recall away. */
const SHOWN = 300;

const EXCERPT_CHARS = 220;

/** How the person is named in what is read, since the extractor needs a name and a claim cannot say "you". */
const PERSON = "The owner";

export function createAgentMemory({ db, bus, dataDir, chat, embed, embedModel, elsewhere }: Deps): AgentMemory {
  const memory: GraphMemory = createGraphMemory({ path: join(dataDir, "memory.db"), chat, embed, model: EXTRACTOR_MODEL, embedModel });

  /** Answers gathered during the reply an agent is writing, by agent id. */
  const hearing = new Map<string, Source[]>();

  /** Exchanges are read one at a time, in the order they ended. */
  let reading: Promise<void> = Promise.resolve();

  /**
   * Whether the embedding model answers, asked at most once a minute. Without
   * it nothing new is remembered and nothing can be recalled, and the app says so.
   */
  let probe: { at: number; up: Promise<boolean> } | null = null;
  function embedderIsUp(): Promise<boolean> {
    if (!probe || Date.now() - probe.at > 60_000) {
      probe = { at: Date.now(), up: embed(["ready"]).then(() => true, () => false) };
    }
    return probe.up;
  }

  const nameOf = (projectId: string | null) => (projectId && getProject(db, projectId)?.displayName) || "An agent";

  /** One message as a source: who said it, then what. */
  function said(message: Message, session: string): Source {
    const speaker = message.authorKind === "user" ? PERSON : nameOf(message.authorProjectId);
    return { id: message.id, session, at: message.createdAt, text: `${speaker}: ${message.body}` };
  }

  /** What a reply closes: what was said since this agent last spoke there, what it heard on the way, and the reply itself when it is a report. */
  function exchangeOf(agent: Project, reply: Message): Source[] {
    const session = `${reply.conversationId}:${reply.id}`;
    const recent = listRecentMessages(db, reply.conversationId, EXCHANGE_MESSAGES).filter((message) => message.id <= reply.id);
    const lastSpoke = recent.findLastIndex((message) => message.id !== reply.id && message.authorProjectId === agent.id);

    const before = recent
      .slice(lastSpoke + 1)
      .filter((message) => message.id !== reply.id && message.authorKind !== "system" && message.status === "complete" && message.body.trim());

    const heard = (hearing.get(agent.id) ?? []).map((source) => ({ ...source, session }));
    hearing.delete(agent.id);

    const report = reply.wakeReason === "scheduled" ? [said(reply, session)] : [];
    return [...before.map((message) => said(message, session)), ...heard, ...report];
  }

  function read(agent: Project, reply: Message): void {
    const sources = exchangeOf(agent, reply);
    if (sources.length === 0) return;
    if (elsewhere?.on()) {
      elsewhere.ingest(agent, sources.map((source) => ({ ...source, where: whereOf(source) })));
      return;
    }

    reading = reading
      .then(() => memory.ingest(agent.id, sources))
      .then((claims) => {
        if (claims.length > 0) bus.signal("memory.changed");
      })
      .catch((error) => {
        const why = error instanceof EmbedderUnreachable ? "the embedding model is not reachable" : error;
        console.error(`[sidecar] ${agent.handle} did not remember an exchange:`, why);
      });
  }

  /** Where a source was said, from the session it was read as part of. */
  function whereOf(source: Source): string {
    const conversationId = source.session.split(":")[0] ?? "";
    const room = getRoom(db, conversationId);
    if (room) return `#${room.name}`;
    return getDirectChat(db, conversationId) ? "its own room" : "a conversation";
  }

  const toSource = (source: Source): MemorySource => ({
    id: source.id,
    where: whereOf(source),
    at: source.at,
    excerpt: source.text.length > EXCERPT_CHARS ? `${source.text.slice(0, EXCERPT_CHARS).trimEnd()}...` : source.text,
  });

  const day = (iso: string) => iso.slice(0, 10);

  /** A claim as the agent is told it: the sentence, then when it was true if known, and when it was learned. */
  const line = (claim: Claim) => `- ${claim.text} (${claim.validFrom ? `true from ${claim.validFrom}, ` : ""}learned ${day(claim.recordedAt)})`;

  return {
    heard(agent, from, question, answer) {
      const heard = hearing.get(agent.id) ?? [];
      heard.push({
        id: `heard:${agent.id}:${Date.now()}:${heard.length}`,
        // Set when the reply it belongs to settles.
        session: "",
        at: new Date().toISOString(),
        text: `${from.displayName} (the lead of ${from.displayName}, asked "${question}"): ${answer}`,
      });
      hearing.set(agent.id, heard);
    },

    async recall(agent, question, asOf) {
      let evidence;
      try {
        evidence = await memory.evidence(agent.id, question, { limit: RECALLED, ...(asOf ? { asOf } : {}) });
      } catch (error) {
        if (error instanceof EmbedderUnreachable) return "Your memory cannot be searched right now: its embedding model is not running. Answer from your notes and say that you could not check.";
        throw error;
      }

      if (evidence.length === 0) return asOf ? `You have nothing in memory from before ${day(asOf)}.` : "You have nothing in memory yet.";

      return evidence
        .map(({ source, claims }) => {
          const facts = claims.length > 0 ? `\n${claims.map(line).join("\n")}` : "";
          return `${day(source.at)}, in ${whereOf(source)}:\n${source.text}${facts}`;
        })
        .join("\n\n");
    },

    history(agent, subject) {
      const entries = memory.timeline(agent.id, subject);
      if (entries.length === 0) {
        return `You hold no claims whose subject is "${subject}". Subjects are names as they were said. Try recall with a question instead.`;
      }

      return entries
        .map(({ claim, retractedAt }) => `${line(claim)}${retractedAt ? ` [no longer held, since ${day(retractedAt)}]` : ""}`)
        .join("\n");
    },

    async view(agent) {
      const live = memory.claims(agent.id);
      const shown = live.toReversed().slice(0, SHOWN);
      const sources = new Map(memory.sources(agent.id, shown.flatMap((claim) => claim.sources)).map((source) => [source.id, source]));

      const claims = shown.map<MemoryClaim>((claim) => ({
        id: claim.id,
        text: claim.text,
        subject: claim.subject,
        validFrom: claim.validFrom,
        recordedAt: claim.recordedAt,
        sources: claim.sources.flatMap((id) => (sources.has(id) ? [toSource(sources.get(id)!)] : [])),
      }));

      return { claims, total: live.length, unavailable: (await embedderIsUp()) ? null : "no_embedder" };
    },

    retract(agent, claimId) {
      memory.retract(agent.id, claimId, { reason: `${PERSON} marked this as wrong.`, actor: "user" });
      bus.signal("memory.changed");
    },

    start() {
      return bus.subscribe((event) => {
        if (event.type !== "message.settled") return;

        const { message } = event;
        if (message.authorKind !== "lead" || message.status !== "complete" || !message.body.trim()) return;

        const agent = message.authorProjectId ? getProject(db, message.authorProjectId) : null;
        // Only an agent you hired keeps a memory. A lead's is its brief.
        if (agent?.kind === "hired") read(agent, message);
      });
    },

    settled: () => reading,
  };
}
