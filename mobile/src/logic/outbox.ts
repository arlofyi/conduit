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
import type { AppSymbol } from "../components/androidSymbols";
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

/** Where its words belong now: the session a new one became, or where he sent it. */
export const targetNow = (m: Pick<OutMsg, "target" | "sessionId">): OutTarget =>
  m.target.t === "new" && m.sessionId ? { t: "session", id: m.sessionId } : m.target;

/** The new-session form has one draft, whichever project is picked in it. */
export const NEW_DRAFT = "new";
/** The box a message goes back to when he takes it back to change. */
export const draftKeyOf = (m: Pick<OutMsg, "target" | "sessionId">): string => (m.target.t === "new" && !m.sessionId ? NEW_DRAFT : chatKeyOf(m));

/** How long the new-session form waits before it goes back to the list, which shows the rest. */
const START_WAIT_MS = 12_000;

/** What the form does after Start. `leave`: the list shows it as waiting to start. */
export function newSessionStep(
  m: OutMsg | undefined,
  o: { link: "off" | "asking" | "on" | "old"; waitedMs: number },
): { do: "wait" } | { do: "leave" } | { do: "open"; sessionId: string } | { do: "back"; reason: string } {
  if (!m) return { do: "leave" };
  if (m.sessionId) return { do: "open", sessionId: m.sessionId };
  if (m.state === "failed") return { do: "back", reason: m.reason ?? "Your computer could not start it." };
  const going = (o.link === "on" || o.link === "asking") && m.state !== "held" && m.state !== "unsure";
  return { do: going && o.waitedMs < START_WAIT_MS ? "wait" : "leave" };
}

/** What a session that is still to be started is called in the list. */
export const newSessionTitle = (m: OutMsg): string =>
  (m.target.t === "new" && m.target.name.trim()) || m.text.trim().split("\n")[0].slice(0, 60) || "New session";

export const bySeq = (a: OutMsg, b: OutMsg): number => a.seq - b.seq;

export const hasProblem = (m: OutMsg): boolean => m.state === "failed" || m.state === "unsure";

/** New sessions that are not there yet: the list shows them above the others. */
export const startingSessions = (all: readonly OutMsg[]): OutMsg[] => all.filter((m) => m.target.t === "new" && !m.sessionId);

/** Messages that need him, whose chat is not (or no longer) among `there`: no row can show them.
 * `there` null: the list has not arrived. */
export function withoutAPlace(all: readonly OutMsg[], kind: "session" | "chat", there: ReadonlySet<string> | null): OutMsg[] {
  if (!there) return [];
  return all.filter((m) => {
    const t = targetNow(m);
    return t.t === kind && hasProblem(m) && !there.has(t.id);
  });
}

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
  [...m.files.map((f) => `@${f.name}`), m.text.trim()].filter(Boolean).join(" ") || "Start this session";

// ---- how far each message got ----

/** What he can press on a message. `again` on one still here means "send it now". */
export type StateAct = "enter" | "again" | "fine" | "force" | "edit" | "copy" | "delete";

export interface StateLine {
  /** its own shape for every state, so none depends on colour */
  icon: AppSymbol;
  /** always set: a screen reader hears it at once */
  label: string;
  /** what is drawn under the message; null while there is nothing worth saying yet */
  words: string | null;
  actions: StateAct[];
  /** it will not go on by itself */
  problem: boolean;
}

/** An ordinary send is over before this, so its words never appear and the chat never jumps. */
const WORDS_AFTER_MS = 2_000;

/** The computer's word for why it holds a message (`Hold::wire` in phone_inbox.rs). */
function heldText(reason: string | undefined, agent: string): string {
  switch (reason) {
    case "asking":
      return `On your computer, waiting: ${agent} is asking you something`;
    case "typing":
      return "On your computer, waiting: someone is typing there";
    case "loading":
      return `On your computer, waiting: ${agent} is still starting`;
    case "consent":
      return "On your computer, waiting for your yes there";
    case "turn":
      return "On your computer. It goes next, after this reply";
    case "busy":
      return "On your computer, waiting: something else is running in its terminal";
    case "other":
      return "On your computer, waiting: a message from another phone needs an answer first";
    case "limit":
      return "On your computer, waiting: the hourly limit is reached";
    case "window":
      return "On your computer, waiting: Conduit's window is not open there";
    default:
      return "On your computer, waiting";
  }
}

export function stateLine(m: OutMsg, o: { link: "off" | "asking" | "on" | "old"; forMs: number; agent: string }): StateLine {
  const line = (icon: AppSymbol, label: string, actions: StateAct[] = [], problem = false): StateLine => ({
    icon,
    label,
    words: problem || o.forMs >= WORDS_AFTER_MS ? label : null,
    actions,
    problem,
  });
  const back: StateAct[] = m.canWithdraw ? ["edit", "delete"] : [];
  switch (m.state) {
    case "waiting":
      if (o.link === "old") {
        return line("clock", "Saved on this phone. Update Conduit on your computer to have it sent by itself", ["again", "edit", "delete"]);
      }
      return line("clock", o.link === "off" ? "Saved on this phone, waiting for your computer" : "Saved on this phone, sending", ["edit", "delete"]);
    case "files": {
      const n = m.files.length;
      const up = Math.min(n, m.files.filter((f) => f.path).length + 1);
      return line("arrow.up", n === 1 ? "Sending 1 file" : `Sending ${up} of ${n} files`, ["edit", "delete"]);
    }
    case "computer":
      return line("checkmark", "On your computer", back);
    case "held":
      return line("pause", heldText(m.reason, o.agent), [...(m.canForce ? (["force"] as const) : []), ...back]);
    case "typing":
      return line("keyboard", `Handing it to ${o.agent}`);
    case "typed":
      return line("keyboard", m.confirmable ? "Waiting for the agent's next step" : `Typed into ${o.agent}`);
    case "with":
      return { ...line("checkmark.circle", `With ${o.agent}`), words: null };
    case "unsure": {
      const why =
        m.reason === "lost" ? "Your computer no longer knows this message. It may have arrived" : (m.reason ?? "Typed in, but not picked up yet");
      return line("questionmark", why, [...(m.canEnter ? (["enter"] as const) : []), "again", "fine", "copy"], true);
    }
    case "failed":
      return line("exclamationmark", m.reason ? `Not sent. ${m.reason}` : "Not sent", ["again", "edit", "copy", "delete"], true);
    case "unconfirmed":
      return line("paperplane", "Sent, not confirmed. Update Conduit on your computer", ["copy", "delete"], true);
  }
}

/** The word on a button. */
export function actLabel(act: StateAct, state: OutState): string {
  switch (act) {
    case "enter":
      return "Press Enter";
    case "again":
      return state === "waiting" ? "Send now" : "Send again";
    case "fine":
      return "It's fine";
    case "force":
      return "Send anyway";
    case "edit":
      return "Edit";
    case "copy":
      return "Copy";
    case "delete":
      return "Delete";
  }
}

/** What a chat's row in the list says about his messages there. */
export interface ChatMark {
  kind: "waiting" | "problem";
  count: number;
  text: string;
}

/** By chat key: messages that wait, or need him to decide (which says more, so it wins). */
export function chatMarks(all: readonly OutMsg[]): Record<string, ChatMark> {
  const out: Record<string, ChatMark> = {};
  for (const m of all) {
    const kind = hasProblem(m) ? "problem" : isWaiting(m) || m.state === "held" ? "waiting" : null;
    if (!kind) continue;
    const key = chatKeyOf(m);
    const was = out[key];
    if (was?.kind === "problem" && kind === "waiting") continue;
    const count = was?.kind === kind ? was.count + 1 : 1;
    const n = count === 1 ? "1 message" : `${count} messages`;
    out[key] = { kind, count, text: kind === "problem" ? `${n} not sent` : `${n} waiting` };
  }
  return out;
}

/** For the offline line and the notification; null when nothing waits. */
export const waitingText = (n: number): string | null => (n === 0 ? null : `${n} message${n === 1 ? "" : "s"} waiting to send`);

/** How long a message the agent has stays drawn when the chat on screen does not show it. */
const UNSEEN_MS = 10_000;

const words = (s: string): string => s.replace(/\s+/g, " ").trim();
const ms = (at: string | undefined): number => (at ? Date.parse(at) : NaN);

/** The newest time in a chat, as its item says it. */
export function newestAt(feed: readonly ChatItem[]): string | undefined {
  let best: string | undefined;
  for (const it of feed) if (it.at && !(ms(it.at) <= ms(best))) best = it.at;
  return best;
}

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
  const named = new Set(mine.map((m) => m.rec));
  let lastReply = -1;
  let newest = -Infinity;
  feed.forEach((it, i) => {
    if (it.kind === "bubble" && it.role === "assistant") lastReply = i;
    const at = ms(it.at);
    if (at > newest) newest = at;
  });
  const place = (hit: (it: ChatItem, n: number) => boolean): number => {
    const i = feed.findIndex((it, n) => !taken.has(n) && it.kind === "bubble" && it.role === "user" && hit(it, n));
    if (i >= 0) taken.add(i);
    return i;
  };
  for (const m of [...mine].sort(bySeq)) {
    if (m.text.trim() === "" && m.files.length === 0 && !hasProblem(m)) {
      // a session started with no first message: the chat being there is the answer
      if (live && m.state === "with") settled.push(m.id);
      continue;
    }
    if (m.rec) {
      const i = place((it) => it.kind === "bubble" && it.rec === m.rec);
      if (i >= 0) {
        // the ticks are his answer until the agent's own is there
        if (i < lastReply) settled.push(m.id);
        else ticked.set(i, m);
        continue;
      }
    }
    // Its record is in the chat up to a second before the computer has said which one it is.
    if (!m.rec && m.target.t !== "chat" && (m.state === "typing" || m.state === "typed")) {
      const text = words(agentText(m));
      const i = place((it) => it.kind === "bubble" && !(it.rec && named.has(it.rec)) && words(it.text) === text && ms(it.at) >= (m.typedAt ?? NaN));
      if (i >= 0) {
        ticked.set(i, m);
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
    // A general chat's turns carry no record id. The turn he started is the one after the last
    // reply, or the one the computer dates after it took the message.
    if (m.target.t === "chat" && (m.state === "with" || m.state === "typing")) {
      const text = words(agentText(m));
      const i = place((it, n) => it.kind === "bubble" && words(it.text) === text && (n > lastReply || ms(it.at) >= (m.typedAt ?? NaN) - 1_000));
      if (i >= 0) {
        if (live && m.state === "with") settled.push(m.id);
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
