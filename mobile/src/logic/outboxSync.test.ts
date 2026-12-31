import type { ClientMsg, WireMessageState } from "../bridge/protocol";
import type { ChatItem } from "../data/types";
import { draftKeyOf, mergeOutbox, NEW_DRAFT, newSessionStep, type OutMsg, type OutTarget } from "./outbox";
import { OutboxStore, type OutboxFs } from "./outboxStore";
import { ACK_MS, OutboxSync, RETRY_MS, type SyncDeps, type Uploaded } from "./outboxSync";

const session = (id: string): OutTarget => ({ t: "session", id });
type MessageFrame = Extract<ClientMsg, { type: "message" }>;

/** The contract `phone_delivery.rs` keeps: a message is written down once per id. */
function computer() {
  const got = new Map<string, { frame: MessageFrame; state: string; more: Partial<WireMessageState> }>();
  const order: string[] = [];
  const answer = (id: string): WireMessageState => {
    const e = got.get(id);
    if (!e) return { id, state: "unknown" };
    return { id, state: e.state, canWithdraw: e.state === "computer" || e.state === "held", ...e.more };
  };
  return {
    got,
    order,
    texts: () => order.map((id) => got.get(id)!.frame.text),
    take(f: ClientMsg): WireMessageState[] {
      if (f.type === "messagesknown") return f.ids.map(answer);
      if (f.type === "message") {
        if (!got.has(f.id)) {
          got.set(f.id, { frame: f, state: "computer", more: {} });
          order.push(f.id);
        }
        return [answer(f.id)];
      }
      if (f.type === "messageact") {
        const e = got.get(f.id);
        if (e && f.act === "withdraw" && ["computer", "held"].includes(e.state)) e.state = "withdrawn";
        return [answer(f.id)];
      }
      return [];
    },
  };
}

function memory() {
  const files = new Map<string, string>();
  const fs: OutboxFs = {
    read: async (p) => files.get(p) ?? null,
    write: (p, t) => void files.set(p, t),
    copyIn: (uri, p) => void files.set(p, `body of ${uri}`),
    uri: (p) => `saved:${p}`,
    list: (d) => [...files.keys()].filter((k) => k.startsWith(`${d}/`)).map((k) => k.slice(d.length + 1)).filter((n) => !n.includes("/")),
    listDirs: (d) => {
      const at = d ? `${d}/` : "";
      const inside = [...files.keys()].filter((k) => k.startsWith(at)).map((k) => k.slice(at.length));
      return [...new Set(inside.filter((n) => n.includes("/")).map((n) => n.split("/")[0]))];
    },
    remove: (p) => void files.delete(p),
    removeDir: (d) => {
      for (const k of [...files.keys()]) if (k.startsWith(`${d}/`)) files.delete(k);
    },
  };
  return { files, fs };
}

/** A phone and a computer with a link that can be cut at any point. */
function pair(disk = memory()) {
  const pc = computer();
  let n = 0;
  const store = new OutboxStore(disk.fs, { newId: () => `id${++n}-${disk.files.size}`, now: () => Date.now() });
  const link = { up: false, loseFrame: false, loseReply: false };
  const sent: ClientMsg[] = [];
  const uploads: string[] = [];
  const legacy: string[] = [];
  const back: { text: string; files: number }[] = [];
  const refused: string[] = [];
  let onUpload: (name: string) => Promise<Uploaded> = async (name) => ({ ok: true, path: `.conduit-uploads/${name}` });
  const deps: SyncDeps = {
    mac: "mac",
    store,
    send: (f) => {
      if (!link.up) return false;
      sent.push(f);
      if (link.loseFrame) return true; // it left the phone and never arrived
      const items = pc.take(f);
      if (!link.loseReply && items.length > 0) void Promise.resolve().then(() => link.up && sync.states(items)); // (jest's fake clock owns queueMicrotask)
      return true;
    },
    upload: async (_session, f) => {
      uploads.push(f.name);
      return onUpload(f.name);
    },
    legacy: (m) => {
      if (!link.up) return false;
      legacy.push(m.text);
      return true;
    },
    toBox: (m) => void back.push({ text: m.text, files: m.files.length }),
    changed: () => {},
    refused: (why) => void refused.push(why),
    now: () => Date.now(),
  };
  const sync = new OutboxSync(deps);
  const flush = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };
  return {
    pc,
    store,
    sync,
    link,
    sent,
    uploads,
    legacy,
    back,
    refused,
    disk,
    flush,
    setUpload: (f: typeof onUpload) => (onUpload = f),
    all: () => store.all("mac"),
    async on(supports = true) {
      link.up = true;
      sync.connected(supports);
      await flush();
    },
    async off() {
      link.up = false;
      sync.dropped();
      await flush();
    },
    async type(text: string, target = session("a"), files: { name: string; kind: "image" | "file"; uri: string }[] = []) {
      const r = await sync.add({ target, text, files });
      await flush();
      return r;
    },
    async wait(ms: number) {
      jest.advanceTimersByTime(ms);
      await flush();
    },
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const fresh: OutTarget = { t: "new", projectId: "p", agent: "claude", name: "Login", account: "" };

describe("new sessions and the general chat", () => {
  it("a new session written offline waits, and then opens its chat", async () => {
    const p = pair();
    const r = await p.type("fix the login", fresh);
    if (!r.ok) throw new Error("not saved");
    // nothing is started and nothing opens: it is listed as waiting
    expect(newSessionStep(p.all()[0], { link: p.sync.link, waitedMs: 0 })).toEqual({ do: "leave" });
    await p.on();
    expect(p.pc.got.get(r.id)!.frame).toMatchObject({ projectId: "p", agent: "claude", name: "Login", text: "fix the login" });
    expect(newSessionStep(p.all()[0], { link: p.sync.link, waitedMs: 0 })).toEqual({ do: "wait" });
    p.pc.got.get(r.id)!.state = "typing";
    p.pc.got.get(r.id)!.more = { sessionId: "s9" };
    p.sync.states(p.pc.take({ type: "messagesknown", ids: [r.id] }));
    expect(newSessionStep(p.all()[0], { link: p.sync.link, waitedMs: 0 })).toEqual({ do: "open", sessionId: "s9" });
    expect(p.all()[0].sessionId).toBe("s9");
  });

  it("a repeat opens the session already made", async () => {
    const p = pair();
    await p.on();
    p.link.loseReply = true;
    const r = await p.type("fix the login", fresh);
    if (!r.ok) throw new Error("not saved");
    p.pc.got.get(r.id)!.state = "with"; // made, and working on it, while the phone heard nothing
    p.pc.got.get(r.id)!.more = { sessionId: "s9" };
    await p.off();
    p.link.loseReply = false;
    await p.on();
    expect(p.sent.filter((f) => f.type === "message")).toHaveLength(1);
    expect(p.pc.order).toHaveLength(1);
    expect(newSessionStep(p.all()[0], { link: p.sync.link, waitedMs: 0 })).toEqual({ do: "open", sessionId: "s9" });
  });

  it("the form does not wait for ever, and hands the words back when the computer refuses", () => {
    const m: OutMsg = { v: 1, id: "1", seq: 1, target: fresh, text: "x", files: [], state: "computer", sentAt: 0 };
    const on = { link: "on" as const, waitedMs: 0 };
    expect(newSessionStep(m, { ...on, waitedMs: 12_000 })).toEqual({ do: "leave" });
    expect(newSessionStep({ ...m, state: "held", reason: "limit" }, on)).toEqual({ do: "leave" });
    expect(newSessionStep({ ...m, state: "unsure" }, on)).toEqual({ do: "leave" });
    expect(newSessionStep(undefined, on)).toEqual({ do: "leave" });
    expect(newSessionStep({ ...m, state: "failed", reason: "That project is gone." }, on)).toEqual({ do: "back", reason: "That project is gone." });
  });

  it("a new session's words come back to the form, whichever project it was for", () => {
    const m: OutMsg = { v: 1, id: "1", seq: 1, target: fresh, text: "x", files: [], state: "waiting", sentAt: 0 };
    expect(draftKeyOf(m)).toBe(NEW_DRAFT);
    expect(draftKeyOf({ ...m, target: session("a") })).toBe("s:a");
  });

  it("a general chat keeps its order across a running turn", async () => {
    const p = pair();
    const chat: OutTarget = { t: "chat", id: "c" };
    await p.on();
    await p.type("first", chat);
    await p.type("second", chat);
    expect(p.pc.texts()).toEqual(["first", "second"]);
    const say = (i: number, state: string, more = {}) => {
      p.pc.got.get(p.pc.order[i])!.state = state;
      p.pc.got.get(p.pc.order[i])!.more = more;
      p.sync.states(p.pc.take({ type: "messagesknown", ids: p.pc.order }));
    };
    const running: ChatItem[] = [{ kind: "bubble", id: "u0", role: "user", text: "earlier" }, { kind: "bubble", id: "r0", role: "assistant", text: "working on it" }];
    const shown = (feed: ChatItem[]) => mergeOutbox(feed, p.all(), { live: true, now: Date.now() }).feed.map((i) => (i.kind === "bubble" ? i.text : i.kind));
    say(0, "held", { reason: "turn" });
    expect(shown(running)).toEqual(["earlier", "working on it", "first", "second"]);
    // its turn begins: the chat has it, and the next one is still behind it
    say(0, "with");
    expect(shown([...running, { kind: "bubble", id: "u1", role: "user", text: "first" }])).toEqual(["earlier", "working on it", "first", "second"]);
  });
});

describe("sending", () => {
  it("five messages written offline to two chats all arrive, once, in order", async () => {
    const p = pair();
    for (const [t, s] of [["a1", "a"], ["b1", "b"], ["a2", "a"], ["b2", "b"], ["a3", "a"]]) await p.type(t, session(s));
    expect(p.pc.order).toEqual([]);
    await p.on();
    expect(p.pc.texts().filter((t) => t[0] === "a")).toEqual(["a1", "a2", "a3"]);
    expect(p.pc.texts().filter((t) => t[0] === "b")).toEqual(["b1", "b2"]);
    expect(p.all().every((m) => m.state === "computer")).toBe(true);
  });

  it("on reconnect it asks before it sends", async () => {
    const p = pair();
    await p.type("one");
    await p.on();
    expect(p.sent.map((f) => f.type)).toEqual(["messagesknown", "message"]);
  });

  it("a cut before the frame, or after it and before the answer: it arrives exactly once", async () => {
    for (const cut of ["loseFrame", "loseReply"] as const) {
      const p = pair();
      await p.on();
      p.link[cut] = true;
      await p.type("only once");
      expect(p.all()[0].state).toBe("waiting");
      await p.off();
      p.link[cut] = false;
      await p.on();
      expect(p.pc.texts()).toEqual(["only once"]);
      expect(p.all()[0].state).toBe("computer");
    }
  });

  it("a frame nobody answers on a link that holds is sent again, under the same id", async () => {
    const p = pair();
    await p.on();
    p.link.loseReply = true;
    await p.type("once");
    p.link.loseReply = false;
    await p.wait(ACK_MS + 1);
    expect(p.sent.filter((f) => f.type === "message")).toHaveLength(2);
    expect(p.pc.texts()).toEqual(["once"]);
    expect(p.all()[0].state).toBe("computer");
  });

  it("an unanswered question is asked again, and nothing goes out meanwhile", async () => {
    const p = pair();
    await p.type("one");
    p.link.loseReply = true;
    await p.on();
    await p.type("two");
    expect(p.pc.order).toEqual([]);
    p.link.loseReply = false;
    await p.wait(ACK_MS + 1);
    expect(p.pc.texts()).toEqual(["one", "two"]);
  });

  // The computer answers `unknown` to a message it could not write down: its disk is full.
  it("a computer that could not save it is tried again later, not at once", async () => {
    const p = pair();
    await p.on();
    const take = p.pc.take;
    p.pc.take = (f) => (f.type === "message" ? [{ id: f.id, state: "unknown" }] : take(f));
    await p.type("patient");
    expect(p.sent.filter((f) => f.type === "message")).toHaveLength(1);
    p.pc.take = take;
    await p.wait(RETRY_MS + 1);
    expect(p.pc.texts()).toEqual(["patient"]);
  });

  it("the app closed in the middle: the next one picks up where it was", async () => {
    const p = pair();
    await p.on();
    p.link.loseReply = true;
    await p.type("before");
    const next = pair(p.disk);
    next.pc.take = p.pc.take;
    await next.on();
    expect(p.pc.texts()).toEqual(["before"]);
    expect(next.all().map((m) => [m.text, m.state])).toEqual([["before", "computer"]]);
  });
});

describe("files", () => {
  const photo = (name: string) => ({ name, kind: "image" as const, uri: `file:///${name}` });

  it("go up first, then the message names them", async () => {
    const p = pair();
    await p.on();
    await p.type("look", session("a"), [photo("1.jpg"), photo("2.jpg")]);
    expect(p.uploads).toEqual(["1.jpg", "2.jpg"]);
    expect(p.pc.texts()).toEqual(["@.conduit-uploads/1.jpg @.conduit-uploads/2.jpg look"]);
  });

  it("a file already uploaded is not sent again", async () => {
    const p = pair();
    await p.on();
    let cut = true;
    p.setUpload(async (name) => {
      if (name === "2.jpg" && cut) {
        void p.off();
        return { ok: false, error: "Not connected to your computer.", lost: true };
      }
      return { ok: true, path: name };
    });
    await p.type("look", session("a"), [photo("1.jpg"), photo("2.jpg")]);
    expect(p.all()[0]).toMatchObject({ state: "waiting", files: [{ path: "1.jpg" }, { name: "2.jpg" }] });
    cut = false;
    await p.on();
    expect(p.uploads).toEqual(["1.jpg", "2.jpg", "2.jpg"]);
    expect(p.pc.texts()).toEqual(["@1.jpg @2.jpg look"]);
  });

  // The computer clears its uploads after 7 days.
  it("one that has been there for a week goes up again", async () => {
    const p = pair();
    await p.on();
    p.link.loseFrame = true;
    await p.type("look", session("a"), [photo("1.jpg")]);
    await p.off();
    p.link.loseFrame = false;
    jest.setSystemTime(Date.now() + 7 * 86_400_000);
    await p.on();
    expect(p.uploads).toEqual(["1.jpg", "1.jpg"]);
    expect(p.pc.order).toHaveLength(1);
  });

  it("a file the computer refuses ends the message with the reason, and the next one goes", async () => {
    const p = pair();
    await p.on();
    p.setUpload(async () => ({ ok: false, error: "That file is too large." }));
    await p.type("look", session("a"), [photo("1.jpg")]);
    await p.type("next");
    expect(p.all().map((m) => [m.state, m.reason])).toEqual([["failed", "That file is too large."], ["computer", undefined]]);
  });

  // He switched to another computer meanwhile: that one's answer says nothing about this message.
  it("an answer that comes while this computer is gone is not its answer", async () => {
    for (const other of [{ ok: false, error: "No such session." }, { ok: true, path: "elsewhere/1.jpg" }] as Uploaded[]) {
      const p = pair();
      await p.on();
      p.setUpload(async () => {
        p.link.up = false;
        p.sync.dropped();
        return other;
      });
      await p.type("look", session("a"), [{ name: "1.jpg", kind: "image", uri: "file:///1.jpg" }]);
      expect(p.all()[0]).toMatchObject({ state: "waiting" });
      expect(p.all()[0].files[0].path).toBeUndefined();
      p.setUpload(async (name) => ({ ok: true, path: name }));
      await p.on();
      expect(p.pc.texts()).toEqual(["@1.jpg look"]);
    }
  });

  it("deleting it while a file goes up sends nothing", async () => {
    const p = pair();
    await p.on();
    let done: (u: Uploaded) => void = () => {};
    p.setUpload(() => new Promise((r) => (done = r)));
    await p.type("look", session("a"), [photo("1.jpg")]);
    expect(p.all()[0].state).toBe("files");
    p.sync.act(p.all()[0].id, "delete");
    done({ ok: true, path: "x" });
    await p.flush();
    expect(p.all()).toEqual([]);
    expect(p.pc.order).toEqual([]);
  });
});

describe("what he can do with one", () => {
  it("delete or edit one that is only here", async () => {
    const p = pair();
    await p.type("one");
    await p.type("two");
    const [one, two] = p.all();
    expect(p.sync.act(one.id, "delete")).toBeNull();
    expect(p.sync.act(two.id, "edit")).toBeNull();
    expect(p.all()).toEqual([]);
    expect(p.back).toEqual([{ text: "two", files: 0 }]);
    await p.on();
    expect(p.pc.order).toEqual([]);
  });

  // It may have left the phone already, so the computer is told before it goes from here.
  it("delete or edit one the computer holds: taken back there first", async () => {
    const p = pair();
    await p.on();
    await p.type("one");
    expect(p.sync.act(p.all()[0].id, "edit")).toBeNull();
    expect(p.back).toEqual([]);
    await p.flush();
    expect(p.all()).toEqual([]);
    expect(p.back).toEqual([{ text: "one", files: 0 }]);
    // too late for this one: it stays, and nothing comes back to the box
    await p.type("two");
    const two = p.all()[0];
    p.pc.got.get(two.id)!.state = "typing";
    p.sync.act(two.id, "edit");
    await p.flush();
    expect(p.all()[0].state).toBe("typing");
    expect(p.back).toHaveLength(1);
  });

  it("one the computer holds cannot be changed without a connection, and it says so", async () => {
    const p = pair();
    await p.on();
    await p.type("one");
    await p.off();
    expect(p.sync.act(p.all()[0].id, "delete")).toMatch(/not connected/i);
    expect(p.all()).toHaveLength(1);
  });

  // The answer was lost, so it may be there: deleting it only here would let it run.
  it("deleting one whose answer never came asks the computer too", async () => {
    const p = pair();
    await p.on();
    p.link.loseReply = true;
    await p.type("stop me");
    p.link.loseReply = false;
    expect(p.sync.act(p.all()[0].id, "delete")).toBeNull();
    await p.flush();
    expect(p.all()).toEqual([]);
    expect(p.pc.got.values().next().value!.state).toBe("withdrawn");
  });

  it("send again: a failed one goes as a new message, with its files", async () => {
    const p = pair();
    await p.on();
    p.setUpload(async () => ({ ok: false, error: "No room." }));
    await p.type("look", session("a"), [{ name: "1.jpg", kind: "image", uri: "file:///1.jpg" }]);
    p.setUpload(async (name) => ({ ok: true, path: name }));
    const failed = p.all()[0];
    expect(p.sync.act(failed.id, "again")).toBeNull();
    await p.flush();
    expect(p.pc.texts()).toEqual(["@1.jpg look"]);
    expect(p.all().map((m) => m.id)).not.toContain(failed.id);
  });

  it("send again: when there is no room he is told, and the failed one stays", async () => {
    const p = pair();
    await p.on();
    p.setUpload(async () => ({ ok: false, error: "No." }));
    await p.type("look", session("a"), [{ name: "1.jpg", kind: "image", uri: "file:///1.jpg" }]);
    p.disk.fs.write = () => {
      throw new Error("ENOSPC");
    };
    p.sync.act(p.all()[0].id, "again");
    await p.flush();
    expect(p.refused).toEqual([expect.stringMatching(/storage|room|space/i)]);
    expect(p.all()).toHaveLength(1);
  });

  // The session was made and its start failed: it is there, and "again" made a second one.
  it("send again and edit go to the session a new one became", async () => {
    const p = pair();
    await p.on();
    await p.type("build it", fresh);
    const id = p.all()[0].id;
    p.sync.states([{ id, state: "failed", reason: "It did not start.", sessionId: "s9" }]);
    expect(draftKeyOf(p.all()[0])).toBe("s:s9");
    p.sync.act(id, "again");
    await p.flush();
    expect(p.pc.order).toHaveLength(2);
    expect(p.pc.got.get(p.pc.order[1])!.frame).toMatchObject({ text: "build it", sessionId: "s9" });
  });

  it("one the computer has forgotten: again makes a new one, fine lets it go", async () => {
    const lost = async () => {
      const p = pair();
      await p.on();
      await p.type("maybe");
      p.pc.got.clear();
      p.pc.order.length = 0;
      await p.off();
      await p.on();
      expect(p.all()[0]).toMatchObject({ state: "unsure", reason: "lost" });
      expect(p.pc.order).toEqual([]);
      return p;
    };
    const a = await lost();
    a.sync.act(a.all()[0].id, "again");
    await a.flush();
    expect(a.pc.texts()).toEqual(["maybe"]);
    const b = await lost();
    b.sync.act(b.all()[0].id, "fine");
    expect(b.all()).toEqual([]);
  });

  it("what only the computer can do is asked of the computer", async () => {
    const p = pair();
    await p.on();
    await p.type("one");
    for (const act of ["enter", "force", "fine", "again"] as const) p.sync.act(p.all()[0].id, act);
    const id = p.all()[0].id;
    expect(p.sent.filter((f) => f.type === "messageact")).toEqual(
      ["enter", "force", "fine", "again"].map((act) => ({ type: "messageact", id, act })),
    );
  });
});

describe("an older computer", () => {
  it("gets one send and no retry", async () => {
    const p = pair();
    await p.on(false);
    await p.type("hi");
    expect(p.legacy).toEqual(["hi"]);
    expect(p.all()[0].state).toBe("unconfirmed");
    await p.off();
    await p.on(false);
    await p.wait(ACK_MS * 3);
    expect(p.legacy).toEqual(["hi"]);
    expect(p.sent).toEqual([]);
  });

  it("gets nothing that was waiting, until he presses it", async () => {
    const p = pair();
    await p.type("offline words");
    await p.on(false);
    expect(p.legacy).toEqual([]);
    expect(p.all()[0].state).toBe("waiting");
    p.sync.act(p.all()[0].id, "again");
    await p.flush();
    expect(p.legacy).toEqual(["offline words"]);
  });

  // It was handed to a newer Conduit, which may have it. The older one cannot say, or let go.
  it("cannot take back what a newer one may have, and says so", async () => {
    const p = pair();
    await p.on();
    p.link.loseReply = true;
    await p.type("maybe there");
    await p.off();
    await p.on(false);
    const id = p.all()[0].id;
    for (const act of ["edit", "enter", "fine", "force"] as const) {
      expect(p.sync.act(id, act)).toMatch(/Update Conduit on your computer/);
    }
    expect(p.back).toEqual([]);
    expect(p.sync.messages().map((m) => m.text)).toEqual(["maybe there"]);
    // deleting it needs no answer now: a newer Conduit is told when it is back
    expect(p.sync.act(id, "delete")).toBeNull();
    expect(p.sync.messages()).toEqual([]);
  });

  it("once it is updated, what was waiting goes by itself", async () => {
    const p = pair();
    await p.type("offline words");
    await p.on(false);
    await p.off();
    await p.on(true);
    expect(p.pc.texts()).toEqual(["offline words"]);
  });
});

describe("a private session", () => {
  it("is refused before anything is written", async () => {
    const p = pair();
    await p.on();
    p.sync.nowPrivate(new Set(["a"]));
    const r = await p.type("a private thought");
    expect(r).toEqual({ ok: false, error: "This session is private, so it cannot be written to from a phone." });
    expect([...p.disk.files.values()].join()).not.toContain("thought");
    expect(p.pc.order).toEqual([]);
  });

  it("can be written to again once it is not private any more", async () => {
    const p = pair();
    await p.on();
    p.sync.nowPrivate(new Set(["a"]), new Set(["b"]));
    // a list that does not name it says nothing about it
    p.sync.nowPrivate(new Set(), new Set(["b"]));
    expect(await p.type("too soon")).toMatchObject({ ok: false });
    p.sync.nowPrivate(new Set(), new Set(["a", "b"]));
    expect(await p.type("hello")).toMatchObject({ ok: true });
    expect(p.pc.texts()).toEqual(["hello"]);
  });
});

it("settled messages are let go, files and all", async () => {
  const p = pair();
  await p.on();
  await p.type("one", session("a"), [{ name: "1.jpg", kind: "image", uri: "file:///1.jpg" }]);
  p.sync.settle(p.all().map((m: OutMsg) => m.id));
  expect(p.all()).toEqual([]);
  expect([...p.disk.files.keys()].filter((k) => !k.endsWith("drafts.json"))).toEqual([]);
});
