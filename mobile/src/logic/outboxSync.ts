/**
 * Gets the outbox to the computer. A plain class, so a test can cut the link at any step; the
 * socket, the uploads and the clock come in as functions (bridge/OutboxProvider.tsx).
 *
 * On every connection it asks first: which of these do you have? Only what the computer does
 * not know is sent, each under the id it was given when he pressed Send, so sending one again
 * can never deliver it twice. A computer from before `message` frames cannot answer that, so it
 * gets a message once, when he presses Send, and nothing by itself.
 */
import type { ClientMsg, MessageAct, WireMessageState } from "../bridge/protocol";
import { agentText, applyStates, isWaiting, nextToSend, syncPlan, targetNow, wireMessage, type OutFile, type OutMsg } from "./outbox";
import type { NewOut, OutboxStore } from "./outboxStore";

/** How long a frame goes unanswered on a link that holds before it is sent again. */
export const ACK_MS = 15_000;
/** How soon the computer is tried again after it could not take a message or a file. */
export const RETRY_MS = 10_000;
/** The computer clears uploaded files after 7 days (uploads.rs). */
const UPLOAD_KEPT_MS = 6 * 86_400_000;

const NOT_CONNECTED = "Not connected to your computer, which may already have this message. Try again once it is connected.";
const OLD = "Conduit on your computer is too old for this, and a newer one there may already have this message. Update Conduit on your computer first.";
const PRIVATE = "This session is private, so it cannot be written to from a phone.";

/** `lost`: the link's fault, not the computer's answer. */
export type Uploaded = { ok: true; path: string } | { ok: false; error: string; lost?: boolean };

/** What he can press on a message. */
export type OutAct = Exclude<MessageAct, "withdraw"> | "delete" | "edit";

export interface SyncDeps {
  mac: string;
  store: OutboxStore;
  /** false: it did not leave the phone */
  send: (frame: ClientMsg) => boolean;
  upload: (sessionId: string, file: OutFile) => Promise<Uploaded>;
  /** hand it to an older computer the old way; false: it did not leave the phone */
  legacy: (m: OutMsg, text: string) => boolean;
  /** he took it back to change it */
  toBox: (m: OutMsg) => void;
  /** what he pressed could not be done after all: say why */
  refused: (why: string) => void;
  changed: () => void;
  now: () => number;
}

/** `asking`: connected, and waiting to hear what the computer already has. */
export type OutLink = "off" | "asking" | "on" | "old";

export class OutboxSync {
  private state: OutLink = "off";
  /** bumps on every connect and drop: what an earlier one started must not act on this one */
  private gen = 0;
  /** sent and not answered, or not to be tried again yet */
  private held = new Map<string, ReturnType<typeof setTimeout>>();
  private answering = new Set<string>();
  private askTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly d: SyncDeps) {}

  get link(): OutLink {
    return this.state;
  }

  /** His messages, without the ones he has deleted and the computer has yet to let go of. */
  messages(): OutMsg[] {
    return this.d.store.all(this.d.mac).filter((m) => !m.leaving);
  }

  private find(id: string): OutMsg | undefined {
    return this.d.store.all(this.d.mac).find((m) => m.id === id);
  }

  private patch(m: OutMsg): void {
    this.d.store.patch(this.d.mac, m);
    this.d.changed();
  }

  private drop(id: string, keepFiles = false): void {
    this.release(id);
    this.d.store.remove(this.d.mac, id, keepFiles);
    this.d.changed();
  }

  private release(id: string): boolean {
    const t = this.held.get(id);
    if (t !== undefined) clearTimeout(t);
    this.answering.delete(id);
    return this.held.delete(id);
  }

  private holdFor(id: string, ms: number): void {
    this.release(id);
    this.held.set(id, setTimeout(() => { this.release(id); this.pump(); }, ms));
  }

  // ---- the link ----

  /** `supports`: the computer takes `message` frames (`hello.messages`). */
  connected(supports: boolean): void {
    this.dropped();
    const gen = this.gen;
    void this.d.store.load(this.d.mac).then(() => {
      if (gen !== this.gen) return;
      if (supports) this.ask();
      else this.state = "old";
      this.d.changed();
    });
  }

  dropped(): void {
    this.gen++;
    this.state = "off";
    for (const id of [...this.held.keys()]) this.release(id);
    if (this.askTimer) clearTimeout(this.askTimer);
    this.askTimer = null;
  }

  private ask(): void {
    const { ask } = syncPlan(this.d.store.all(this.d.mac), true);
    if (ask.length === 0) {
      this.state = "on";
      this.pump();
      return;
    }
    this.state = "asking";
    this.d.send({ type: "messagesknown", ids: ask });
    this.askTimer = setTimeout(() => this.ask(), ACK_MS);
  }

  // ---- what the computer says ----

  states(items: readonly WireMessageState[]): void {
    const before = this.d.store.all(this.d.mac);
    const said = new Map(items.map((i) => [i.id, i.state]));
    for (const id of said.keys()) {
      const mine = this.answering.has(id);
      this.release(id);
      // It got the message and could not write it down: not again at once.
      if (mine && said.get(id) === "unknown") this.holdFor(id, RETRY_MS);
    }
    const after = new Map(applyStates(before, items, this.d.now()).map((m) => [m.id, m]));
    for (const m of before) {
      if (!said.has(m.id)) continue;
      const next = after.get(m.id);
      const gone = !next || (m.leaving && said.get(m.id) === "unknown");
      if (gone) {
        if (m.leaving === "edit") this.d.toBox(m);
        this.drop(m.id, m.leaving === "edit");
      } else if (m.leaving && next.canWithdraw) {
        this.patch(next);
        this.d.send({ type: "messageact", id: m.id, act: "withdraw" });
      } else if (next !== m) {
        // too late to take it back: it is shown again, for what it is
        this.patch({ ...next, leaving: undefined });
      }
    }
    if (this.state === "asking") {
      if (this.askTimer) clearTimeout(this.askTimer);
      this.askTimer = null;
      this.state = "on";
      this.d.changed();
    }
    this.pump();
  }

  // ---- sending ----

  async add(m: NewOut): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
    if (m.target.t === "session" && this.d.store.isPrivate(this.d.mac, m.target.id)) return { ok: false, error: PRIVATE };
    const r = await this.d.store.add(this.d.mac, m);
    if (!r.ok) return r;
    this.d.changed();
    if (this.state === "old") this.hand(r.msg);
    else this.pump();
    return { ok: true, id: r.msg.id };
  }

  private pump(): void {
    if (this.state !== "on") return;
    const all = this.messages();
    for (const m of nextToSend(all, new Set(this.held.keys()))) this.hand(m);
  }

  private stale(f: OutFile): boolean {
    return !f.path || this.d.now() - (f.sentAt ?? 0) > UPLOAD_KEPT_MS;
  }

  /** One message, to whichever computer is there. */
  private hand(m: OutMsg): void {
    if (m.target.t === "session" && m.files.some((f) => this.stale(f))) {
      void this.uploadThenHand(m.id, m.target.id);
      return;
    }
    if (this.state === "old") {
      if (this.d.legacy(m, agentText(m))) this.patch({ ...m, state: "unconfirmed" });
      return;
    }
    if (this.state !== "on") return;
    // Written before it goes: from here on the computer may have it.
    const sent = m.tried ? m : { ...m, tried: true };
    if (sent !== m) this.patch(sent);
    if (!this.d.send(wireMessage(sent))) return;
    this.holdFor(m.id, ACK_MS);
    this.answering.add(m.id);
  }

  private async uploadThenHand(id: string, sessionId: string): Promise<void> {
    const start = this.find(id);
    if (!start) return;
    this.patch({ ...start, state: "files" });
    for (let i = 0; i < start.files.length; i++) {
      const f = this.find(id)?.files[i];
      if (!f) return; // deleted meanwhile
      if (!this.stale(f)) continue;
      const r = await this.d.upload(sessionId, f);
      const m = this.find(id);
      if (!m) return;
      // Heard while this computer is gone, it is another one's answer: he switched meanwhile.
      const lost = this.state === "off" || (!r.ok && !!r.lost);
      if (lost || !r.ok) {
        this.patch(lost ? { ...m, state: "waiting" } : { ...m, state: "failed", reason: r.ok ? undefined : r.error });
        if (lost) this.holdFor(id, RETRY_MS);
        this.pump();
        return;
      }
      const files = m.files.map((x, n) => (n === i ? { ...x, path: r.path, sentAt: this.d.now() } : x));
      this.patch({ ...m, files });
    }
    const m = this.find(id);
    if (!m) return;
    const ready: OutMsg = { ...m, state: "waiting" };
    this.patch(ready);
    if (this.state === "old") this.hand(ready);
    else this.pump();
  }

  // ---- what he presses ----

  /** Null when it is done or under way; else why not. */
  act(id: string, act: OutAct): string | null {
    const m = this.find(id);
    if (!m) return null;
    const lost = m.state === "unsure" && m.reason === "lost";
    if (act === "delete" || act === "edit") return this.takeBack(m, act, lost);
    if (act === "again" && (m.state === "failed" || lost)) {
      void this.renew(m).then((why) => why && this.d.refused(why));
      return null;
    }
    if (act === "again" && isWaiting(m)) {
      if (this.state !== "old") return this.state === "off" ? NOT_CONNECTED : null;
      this.hand(m);
      return null;
    }
    if (act === "fine" && lost) {
      this.drop(id);
      return null;
    }
    if (this.state === "old") return OLD;
    return this.d.send({ type: "messageact", id, act }) ? null : NOT_CONNECTED;
  }

  private takeBack(m: OutMsg, act: "delete" | "edit", lost: boolean): string | null {
    const onlyHere = (!m.acked && !m.tried) || lost || m.state === "failed" || m.state === "unconfirmed";
    if (onlyHere) {
      if (act === "edit") this.d.toBox(m);
      this.drop(m.id, act === "edit");
      return null;
    }
    const cannotAsk = this.state === "off" ? NOT_CONNECTED : this.state === "old" ? OLD : null;
    if (cannotAsk && (m.acked || act === "edit")) return cannotAsk;
    // The computer may have it: it goes from here once the computer has let go of it.
    this.patch({ ...m, leaving: act });
    this.d.send({ type: "messageact", id: m.id, act: "withdraw" });
    return null;
  }

  /** The same words and files as a new message, in the old one's place; else why not. */
  private async renew(m: OutMsg): Promise<string | null> {
    const { store, mac } = this.d;
    const files = m.files.map((f) => ({ name: f.name, kind: f.kind, uri: store.uriOf(mac, f) }));
    const r = await this.add({ target: targetNow(m), text: m.text, files });
    if (!r.ok) return r.error;
    this.drop(m.id);
    return null;
  }

  settle(ids: readonly string[]): void {
    for (const id of ids) this.drop(id);
  }

  /** `open`: the sessions that are there and not private. */
  nowPrivate(sessions: ReadonlySet<string>, open: ReadonlySet<string> = new Set()): void {
    this.d.store.nowPrivate(this.d.mac, sessions, open);
  }
}
