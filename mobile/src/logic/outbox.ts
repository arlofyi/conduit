/**
 * The rules for messages on their way to the computer. Pure.
 *
 * A message is written to the phone (outboxStore.ts) before the box is cleared, then handed to
 * the computer under an id made here. The computer writes it down before it answers, so asking
 * for the same id again can never deliver it twice (`phone_delivery.rs`). From then on the
 * computer owns its order, the waiting and the typing; the phone only shows how far it got.
 *
 * The phone's clock and the computer's are never compared: order is `seq`, and what the chat
 * shows is matched by the computer's own record id, or by the computer's own times.
 */
import type { ClientMsg, WireMessageState } from "../bridge/protocol";
import type { ChatItem } from "../data/types";
import { composeMessage } from "./attachments";
import { rootKey, sessionKey } from "./offlineCache";

export type OutTarget =
  | { t: "session"; id: string }
  | { t: "chat"; id: string }
  | { t: "new"; projectId: string; agent: string; name: string; account: string };

export type OutState =
  /** on this phone only */
  | "waiting"
  /** its files are going up */
  | "files"
  /** on the computer */
  | "computer"
  /** there, and waiting for `reason` */
  | "held"
  /** being handed to the agent: too late to take back */
  | "typing"
  /** handed over */
  | "typed"
  /** the agent's own record shows it */
  | "with"
  /** handed over, with nothing to show it arrived: his to decide */
  | "unsure"
  | "failed"
  /** sent once to a computer too old to answer */
  | "unconfirmed";

/** `file` is its copy in the outbox; `path` is where the computer put it, `sentAt` when. */
export type OutFile = { name: string; kind: "image" | "file"; file: string; path?: string; sentAt?: number };

export interface OutMsg {
  v: 1;
  id: string;
  /** the order he pressed Send in, on this phone */
  seq: number;
  target: OutTarget;
  text: string;
  files: OutFile[];
  state: OutState;
  /** held: the computer's word for why. failed / unsure: a sentence, or "lost" */
  reason?: string;
  /** when he pressed Send, by this phone's clock */
  sentAt: number;
  /** when it was handed to the agent, by the COMPUTER's clock */
  typedAt?: number;
  /** when this phone heard it was with the agent */
  withAt?: number;
  /** the session a new-session message made */
  sessionId?: string;
  /** the agent's record of it, as the chat's items carry it */
  rec?: string;
  /** its frame has gone out at least once, so the computer may have it */
  tried?: boolean;
  /** he deleted it, or took it back to edit, and the computer has yet to let go of it */
  leaving?: "delete" | "edit";
  /** the computer has said it has it */
  acked?: boolean;
  /** typed, and the agent's record can still show it */
  confirmable?: boolean;
  canWithdraw?: boolean;
  canEnter?: boolean;
  canForce?: boolean;
  /** older computers: the newest time in the chat when it was sent (the computer's clock) */
  after?: string;
}

/** The chat a message is drawn in; a new session has none until the computer has made it. */
export function chatKeyOf(m: Pick<OutMsg, "target" | "sessionId">): string {
  if (m.target.t === "session") return sessionKey(m.target.id);
  if (m.target.t === "chat") return rootKey(m.target.id);
  return m.sessionId ? sessionKey(m.sessionId) : `new:${m.target.projectId}`;
}

export const bySeq = (a: OutMsg, b: OutMsg): number => a.seq - b.seq;

/** Not on the computer yet, as far as this phone knows. */
export const isWaiting = (m: OutMsg): boolean => (m.state === "waiting" || m.state === "files") && !m.leaving;

/**
 * What to hand to the computer now: the first message of each chat that is still only here,
 * unless one before it is on its way (`inFlight`: sent and not answered). Messages the computer
 * already has do not hold later ones back: it keeps the order from there.
 */
export function nextToSend(all: readonly OutMsg[], inFlight: ReadonlySet<string> = new Set()): OutMsg[] {
  const seen = new Set<string>();
  const out: OutMsg[] = [];
  for (const m of all.filter(isWaiting).sort(bySeq)) {
    const key = chatKeyOf(m);
    if (seen.has(key)) continue;
    seen.add(key);
    if (m.state === "waiting" && !inFlight.has(m.id)) out.push(m);
  }
  return out;
}

/** Most ids one `messagesknown` is answered for (`KNOWN_MAX` in bridge.rs). */
const ASK_MAX = 200;
const SETTLED: readonly OutState[] = ["with", "failed", "unconfirmed"];

/**
 * On every connection: ask about each message that could have changed, and send nothing until
 * the answer says which ones the computer does not have. A computer that cannot answer
 * (`supports` false) cannot recognise a repeat either, so it gets nothing by itself.
 */
export function syncPlan(all: readonly OutMsg[], supports: boolean): { ask: string[]; send: OutMsg[] } {
  if (!supports) return { ask: [], send: [] };
  const ask = all.filter((m) => !SETTLED.includes(m.state)).sort(bySeq).slice(-ASK_MAX).map((m) => m.id);
  return { ask, send: ask.length > 0 ? [] : nextToSend(all) };
}

const FROM_COMPUTER: readonly string[] = ["computer", "held", "typing", "typed", "with", "unsure", "failed"];

function applyState(m: OutMsg, s: WireMessageState, now: number): OutMsg | null {
  if (s.state === "withdrawn") return null;
  if (s.state === "unknown") {
    // Never here: it is still ours to send. Here once and forgotten: it may have been
    // delivered, so he decides.
    return m.acked
      ? { ...m, state: "unsure", reason: "lost", canEnter: false, canWithdraw: false, canForce: false }
      : { ...m, state: "waiting" };
  }
  if (!FROM_COMPUTER.includes(s.state)) return m; // a newer computer's word
  return {
    ...m,
    state: s.state as OutState,
    reason: s.reason,
    typedAt: s.typedAt ?? m.typedAt,
    withAt: s.state === "with" ? (m.withAt ?? now) : undefined,
    sessionId: s.sessionId ?? m.sessionId,
    rec: s.rec ?? m.rec,
    acked: true,
    confirmable: s.confirmable === true,
    canWithdraw: s.canWithdraw === true,
    canEnter: s.canEnter === true,
    canForce: s.canForce === true,
  };
}

/** A `messageStates` answer or push. Taken-back messages go. */
export function applyStates(all: OutMsg[], items: readonly WireMessageState[], now: number): OutMsg[] {
  const said = new Map(items.map((i) => [i.id, i]));
  let changed = false;
  const next: OutMsg[] = [];
  for (const m of all) {
    const s = said.get(m.id);
    const after = s ? applyState(m, s, now) : m;
    if (after !== m) changed = true;
    if (after) next.push(after);
  }
  return changed ? next : all;
}

/** What goes to the agent: its files by path, then the words. */
export const agentText = (m: Pick<OutMsg, "text" | "files">): string =>
  composeMessage(m.text, m.files.map((f, i) => ({ id: String(i), name: f.name, kind: f.kind, uri: "", state: "ready", path: f.path })));

export function wireMessage(m: OutMsg): ClientMsg {
  const base = { type: "message" as const, id: m.id, text: agentText(m) };
  if (m.target.t === "session") return { ...base, sessionId: m.target.id };
  if (m.target.t === "chat") return { ...base, chatId: m.target.id };
  const { projectId, agent, name, account } = m.target;
  return { ...base, projectId, agent, name, account };
}

/** What his bubble says until the chat has the message itself. */
export const bubbleText = (m: Pick<OutMsg, "text" | "files">): string =>
  [...m.files.map((f) => `@${f.name}`), m.text.trim()].filter(Boolean).join(" ");

/** How long a message the agent has stays drawn when the chat on screen does not show it. */
const UNSEEN_MS = 10_000;

const words = (s: string): string => s.replace(/\s+/g, " ").trim();
const ms = (at: string | undefined): number => (at ? Date.parse(at) : NaN);

/**
 * A chat's feed with his messages in it: each one either in its own place, as the agent
 * recorded it, or at the end while it is on its way. Never both. `settled` are the ones the
 * phone need not keep any longer. `live`: the feed came from the computer on this connection.
 */
export function mergeOutbox(
  feed: ChatItem[],
  mine: readonly OutMsg[],
  { live, now }: { live: boolean; now: number },
): { feed: ChatItem[]; settled: string[] } {
  if (mine.length === 0) return { feed, settled: [] };
  const settled: string[] = [];
  const ticked = new Map<number, OutMsg>();
  const trailing: OutMsg[] = [];
  const taken = new Set<number>();
  let lastReply = -1;
  let newest = -Infinity;
  feed.forEach((it, i) => {
    if (it.kind === "bubble" && it.role === "assistant") lastReply = i;
    const at = ms(it.at);
    if (at > newest) newest = at;
  });
  const place = (hit: (it: ChatItem) => boolean): number => {
    const i = feed.findIndex((it, n) => !taken.has(n) && it.kind === "bubble" && it.role === "user" && hit(it));
    if (i >= 0) taken.add(i);
    return i;
  };
  for (const m of [...mine].sort(bySeq)) {
    if (m.rec) {
      const i = place((it) => it.kind === "bubble" && it.rec === m.rec);
      if (i >= 0) {
        // the ticks are his answer until the agent's own is there
        if (i < lastReply) settled.push(m.id);
        else ticked.set(i, m);
        continue;
      }
    }
    if (m.state === "unconfirmed") {
      const text = words(agentText(m));
      const after = ms(m.after);
      const i = place((it) => it.kind === "bubble" && words(it.text) === text && !(ms(it.at) <= after));
      if (i >= 0) {
        settled.push(m.id);
        continue;
      }
    }
    if (live && m.state === "with" && now - (m.withAt ?? now) > UNSEEN_MS) {
      settled.push(m.id);
      continue;
    }
    if (live && m.state === "typed" && !m.confirmable && m.typedAt !== undefined && newest > m.typedAt) {
      settled.push(m.id);
      continue;
    }
    trailing.push(m);
  }
  if (ticked.size === 0 && trailing.length === 0) return { feed, settled };
  const placed = ticked.size === 0 ? feed : feed.map((it, i) => (ticked.has(i) ? ({ ...it, out: ticked.get(i) } as ChatItem) : it));
  return {
    feed: [
      ...placed,
      ...trailing.map(
        (m): ChatItem => ({ kind: "bubble", id: `out-${m.id}`, role: "user", text: bubbleText(m), at: new Date(m.sentAt).toISOString(), out: m }),
      ),
    ],
    settled,
  };
}
