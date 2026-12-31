/**
 * Every message he pressed Send on, and every draft, on the phone's own storage:
 *
 *   <root>/<computer>/<id>.json     one message
 *   <root>/<computer>/<id>/<n>      copies of its files
 *   <root>/<computer>/drafts.json   text not sent yet, by chat
 *
 * One file per message, so a write that is cut off costs that message's last change and nothing
 * else, and so native code can read it later (sending from the background, the widget). It is
 * NOT part of the offline copy (`offlineStore.ts`): turning that off, or the system clearing
 * its cache, must not touch it. The file system is passed in (data/outboxFs.ts on the phone, a
 * Map under jest).
 */
import { macFolder } from "./offlineCache";
import { bySeq, hasProblem, isWaiting, type OutFile, type OutMsg, type OutTarget } from "./outbox";

export const OUTBOX_ROOT = "conduit-outbox";
/** Most messages kept waiting for one computer. */
export const MAX_WAITING = 50;
/** A message the agent has, or that was typed in with no way to tell, stays this long at most. */
const DONE_MS = 24 * 3_600_000;
/** How soon a draft is written after the last key. */
const DRAFT_MS = 500;

const TMP = ".tmp";

const NO_ROOM = "This phone could not save the message. Its storage may be full. Nothing was sent.";
const TOO_MANY = `${MAX_WAITING} messages are already waiting for this computer. Delete some, or connect to send them.`;

export interface OutboxFs {
  /** a file's text, or null when it is not there */
  read(path: string): Promise<string | null>;
  /** write the whole file or throw: first beside it as `<path>.tmp`, then in its place */
  write(path: string, text: string): void;
  /** copy a picked file in, or throw */
  copyIn(uri: string, path: string): void;
  /** a saved file's address, to draw or copy it */
  uri(path: string): string;
  /** the names of the files directly in a folder */
  list(dir: string): string[];
  /** and of its folders ("" = the root) */
  listDirs(dir: string): string[];
  remove(path: string): void;
  removeDir(path: string): void;
}

/** A message as the box hands it over. `uri` is the picked file. */
export interface NewOut {
  target: OutTarget;
  text: string;
  files: { name: string; kind: "image" | "file"; uri: string }[];
  after?: string;
}

interface Box {
  messages: OutMsg[];
  drafts: Map<string, string>;
  /** chats whose words are never written down (private sessions) */
  secret: Set<string>;
  reading: Promise<{ unreadable: string[] }> | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseMessage(text: string | null): OutMsg | null {
  try {
    const m: unknown = JSON.parse(text ?? "");
    if (!isObject(m) || m.v !== 1) return null;
    const whole =
      typeof m.id === "string" && typeof m.seq === "number" && typeof m.text === "string" && typeof m.state === "string" &&
      typeof m.sentAt === "number" && Array.isArray(m.files) && isObject(m.target) && typeof m.target.t === "string";
    if (!whole) return null;
    const msg = m as unknown as OutMsg;
    // an upload does not outlive the app
    return msg.state === "files" ? { ...msg, state: "waiting" } : msg;
  } catch {
    return null;
  }
}

function parseDrafts(text: string | null): Map<string, string> {
  try {
    const d: unknown = JSON.parse(text ?? "");
    const drafts = isObject(d) && isObject(d.drafts) ? d.drafts : {};
    return new Map(Object.entries(drafts).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return new Map();
  }
}

export class OutboxStore {
  private boxes = new Map<string, Box>();
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  private dirtyDrafts = new Set<string>();

  constructor(
    private readonly fs: OutboxFs,
    private readonly env: { newId: () => string; now: () => number },
  ) {}

  private box(mac: string): Box {
    const dir = macFolder(mac);
    let b = this.boxes.get(dir);
    if (!b) this.boxes.set(dir, (b = { messages: [], drafts: new Map(), secret: new Set(), reading: null }));
    return b;
  }

  /** Read what is saved (once per run). A file that cannot be read is named and left alone. */
  async load(mac: string): Promise<{ messages: OutMsg[]; unreadable: string[] }> {
    const b = this.box(mac);
    b.reading ??= this.readAll(mac, b);
    const { unreadable } = await b.reading;
    return { messages: this.all(mac), unreadable };
  }

  private async readAll(mac: string, b: Box): Promise<{ unreadable: string[] }> {
    const dir = macFolder(mac);
    const unreadable: string[] = [];
    let names: string[] = [];
    try {
      // A write cut off just before its last step has left the whole file under its temporary name.
      const all = new Set(this.fs.list(dir));
      const cut = [...all].filter((n) => n.endsWith(".json.tmp") && !all.has(n.slice(0, -TMP.length)));
      names = [...all].filter((n) => n.endsWith(".json")).concat(cut);
    } catch {
      return { unreadable: [dir] };
    }
    for (const name of names) {
      const text = await this.fs.read(`${dir}/${name}`);
      if (name === "drafts.json" || name === `drafts.json${TMP}`) {
        // what is typed now is newer than what was saved
        for (const [k, v] of parseDrafts(text)) if (!b.drafts.has(k)) b.drafts.set(k, v);
        continue;
      }
      const m = parseMessage(text);
      if (!m) unreadable.push(name);
      else if (this.isOver(m)) this.removeFiles(dir, m.id);
      else b.messages.push(m);
    }
    this.clearLeftFiles(dir, new Set([...b.messages.map((m) => m.id), ...unreadable.map((n) => n.split(".")[0])]));
    return { unreadable };
  }

  /** Files whose message is gone: it was taken back to edit, or its save failed half way. */
  private clearLeftFiles(dir: string, ids: ReadonlySet<string>): void {
    try {
      for (const d of this.fs.listDirs(dir)) if (!ids.has(d)) this.fs.removeDir(`${dir}/${d}`);
    } catch {
      // next time
    }
  }

  private isOver(m: OutMsg): boolean {
    return (m.state === "with" || (m.state === "typed" && !m.confirmable)) && this.env.now() - m.sentAt > DONE_MS;
  }

  all(mac: string): OutMsg[] {
    return [...this.box(mac).messages].sort(bySeq);
  }

  /** How many are still only on this phone. */
  waiting(mac: string): number {
    return this.box(mac).messages.filter(isWaiting).length;
  }

  /** Save a message, with copies of its files. Only `ok` means the box may be cleared. */
  async add(mac: string, m: NewOut): Promise<{ ok: true; msg: OutMsg } | { ok: false; error: string }> {
    await this.load(mac);
    const b = this.box(mac);
    if (this.waiting(mac) >= MAX_WAITING) return { ok: false, error: TOO_MANY };
    const dir = macFolder(mac);
    const id = this.env.newId();
    const files: OutFile[] = m.files.map((f, i) => ({ name: f.name, kind: f.kind, file: `${id}/${i}` }));
    const seq = b.messages.reduce((n, x) => Math.max(n, x.seq), 0) + 1;
    const msg: OutMsg = { v: 1, id, seq, target: m.target, text: m.text, files, state: "waiting", sentAt: this.env.now() };
    if (m.after) msg.after = m.after;
    try {
      m.files.forEach((f, i) => this.fs.copyIn(f.uri, `${dir}/${files[i].file}`));
      this.fs.write(`${dir}/${id}.json`, JSON.stringify(msg));
    } catch {
      this.removeFiles(dir, id);
      return { ok: false, error: NO_ROOM };
    }
    b.messages.push(msg);
    return { ok: true, msg };
  }

  /**
   * A message changed. Kept in memory even when it cannot be written: the file then says less
   * than is true, and the computer is asked again on the next connection.
   */
  patch(mac: string, m: OutMsg): void {
    const b = this.box(mac);
    const i = b.messages.findIndex((x) => x.id === m.id);
    if (i < 0) return;
    b.messages[i] = m;
    if (this.isSecret(b, m)) return;
    try {
      this.fs.write(`${macFolder(mac)}/${m.id}.json`, JSON.stringify(m));
    } catch {
      // see above
    }
  }

  /** `keepFiles`: he is editing it, and the box shows them; the next start clears them. */
  remove(mac: string, id: string, keepFiles = false): void {
    const b = this.box(mac);
    b.messages = b.messages.filter((m) => m.id !== id);
    this.removeFiles(macFolder(mac), id, keepFiles);
  }

  private removeFiles(dir: string, id: string, keepFiles = false): void {
    const one = `${dir}/${id}.json`;
    const steps = [() => this.fs.remove(one), () => this.fs.remove(one + TMP)];
    if (!keepFiles) steps.push(() => this.fs.removeDir(`${dir}/${id}`));
    for (const go of steps) {
      try {
        go();
      } catch {
        // tried again when it is next read
      }
    }
  }

  uriOf(mac: string, f: OutFile): string {
    return this.fs.uri(`${macFolder(mac)}/${f.file}`);
  }

  // ---- private sessions ----

  isPrivate(mac: string, sessionId: string): boolean {
    return this.box(mac).secret.has(`s:${sessionId}`);
  }

  private isSecret(b: Box, m: OutMsg): boolean {
    const id = m.target.t === "session" ? m.target.id : m.sessionId;
    return id !== undefined && b.secret.has(`s:${id}`);
  }

  /** `sessions` are private and `open` are not (one in neither is as it was). Private: whatever was written about them comes off the disk, and
   * nothing more is written. What is in memory stays until the app closes, to be copied. */
  nowPrivate(mac: string, sessions: ReadonlySet<string>, open: ReadonlySet<string> = new Set()): void {
    const b = this.box(mac);
    const kept = b.messages.filter((m) => this.isSecret(b, m));
    const opened = [...open].filter((id) => !sessions.has(id) && b.secret.delete(`s:${id}`));
    if (opened.length > 0) {
      for (const m of kept) this.patch(mac, m);
      this.writeDrafts(mac);
    }
    const added = [...sessions].map((id) => `s:${id}`).filter((k) => !b.secret.has(k));
    if (added.length === 0) return;
    for (const k of added) b.secret.add(k);
    for (const m of b.messages) if (this.isSecret(b, m)) this.removeFiles(macFolder(mac), m.id);
    if (added.some((k) => b.drafts.has(k))) this.writeDrafts(mac);
  }

  // ---- drafts ----

  draft(mac: string, key: string): string {
    return this.box(mac).drafts.get(key) ?? "";
  }

  /** `secret`: a private session's, kept in memory only. */
  setDraft(mac: string, key: string, text: string, secret = false): void {
    const b = this.box(mac);
    if (secret) b.secret.add(key);
    if (text) b.drafts.set(key, text);
    else b.drafts.delete(key);
    this.dirtyDrafts.add(mac);
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => this.flushDrafts(), DRAFT_MS);
  }

  /** Write them now: leaving the chat, or the app. */
  flushDrafts(): void {
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = null;
    for (const mac of this.dirtyDrafts) this.writeDrafts(mac);
    this.dirtyDrafts.clear();
  }

  private writeDrafts(mac: string): void {
    const b = this.box(mac);
    const drafts = Object.fromEntries([...b.drafts].filter(([k]) => !b.secret.has(k)));
    try {
      this.fs.write(`${macFolder(mac)}/drafts.json`, JSON.stringify({ v: 1, drafts }));
    } catch {
      // kept in memory; the next key tries again
    }
  }

  // ---- computers this phone is no longer paired with ----

  /** How many messages would be deleted with this computer that it may never have had. */
  async unsent(mac: string): Promise<number> {
    await this.load(mac);
    return this.box(mac).messages.filter((m) => isWaiting(m) || (hasProblem(m) && !m.leaving)).length;
  }

  /** What was never delivered to computers other than these (`known`: paired device ids). */
  async left(known: readonly string[]): Promise<{ dir: string; messages: OutMsg[] }[]> {
    const mine = new Set(known.map(macFolder));
    const out: { dir: string; messages: OutMsg[] }[] = [];
    let dirs: string[] = [];
    try {
      dirs = this.fs.listDirs("").filter((d) => !mine.has(d));
    } catch {
      return [];
    }
    for (const dir of dirs) {
      const { messages } = await this.load(dir);
      const unsent = messages.filter((m) => m.state !== "with" && m.state !== "typed" && !m.leaving);
      // Nothing is deleted here: a list of computers that could not be read looks like none.
      if (unsent.length > 0) out.push({ dir, messages: unsent });
    }
    return out;
  }

  dropLeft(dirs: readonly string[]): void {
    for (const dir of dirs) this.drop(dir);
  }

  /** Forget this computer: every message, file and draft. */
  drop(mac: string): void {
    const dir = macFolder(mac);
    this.boxes.delete(dir);
    this.dirtyDrafts.delete(mac);
    this.fs.removeDir(dir);
  }
}
