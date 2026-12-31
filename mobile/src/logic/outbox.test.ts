import type { ChatItem } from "../data/types";
import {
  applyStates,
  chatKeyOf,
  mergeOutbox,
  nextToSend,
  syncPlan,
  wireMessage,
  type OutMsg,
  type OutState,
  type OutTarget,
} from "./outbox";

const NOW = 1_800_000_000_000;
const session = (id: string): OutTarget => ({ t: "session", id });
let seq = 0;
const out = (id: string, over: Partial<OutMsg> = {}): OutMsg => ({
  v: 1,
  id,
  seq: ++seq,
  target: session("a"),
  text: `text of ${id}`,
  files: [],
  state: "waiting",
  sentAt: NOW,
  ...over,
});
const ids = (ms: readonly OutMsg[]) => ms.map((m) => m.id);
const bubble = (id: string, text: string, over: object = {}): ChatItem => ({ kind: "bubble", id, role: "user", text, ...over });
const reply = (id: string, over: object = {}): ChatItem => ({ kind: "bubble", id, role: "assistant", text: "done", ...over });
const live = { live: true, now: NOW };

describe("which message goes next", () => {
  it("five messages to two chats keep their order", () => {
    let all = [
      out("a1"),
      out("a2"),
      out("b1", { target: session("b") }),
      out("a3"),
      out("b2", { target: session("b") }),
    ];
    const sent: string[] = [];
    for (let i = 0; i < 5; i++) {
      const next = nextToSend(all);
      // at most one per chat, and the chats do not wait for each other
      expect(new Set(next.map(chatKeyOf)).size).toBe(next.length);
      sent.push(...ids(next));
      const gone = new Set(ids(next));
      all = all.map((m) => (gone.has(m.id) ? { ...m, state: "computer" as OutState } : m));
    }
    expect(sent.filter((x) => x[0] === "a")).toEqual(["a1", "a2", "a3"]);
    expect(sent.filter((x) => x[0] === "b")).toEqual(["b1", "b2"]);
  });

  it("order is by seq, not by the clock", () => {
    // his phone's clock went back an hour between the two
    const second = out("second", { seq: 9, sentAt: NOW - 3_600_000 });
    const first = out("first", { seq: 8, sentAt: NOW });
    expect(ids(nextToSend([second, first]))).toEqual(["first"]);
  });

  it("one whose files are still going up, or whose frame is unanswered, keeps later ones back", () => {
    expect(nextToSend([out("1", { state: "files" }), out("2")])).toEqual([]);
    expect(nextToSend([out("1"), out("2")], new Set(["1"]))).toEqual([]);
  });

  // The computer keeps the order behind a held or unsure one itself (`phone_inbox::heads`), and
  // once it has them all, they arrive even if this phone is switched off.
  it("one the computer has does not keep later ones on the phone", () => {
    for (const state of ["computer", "held", "typing", "typed", "with", "unsure", "failed", "unconfirmed"] as OutState[]) {
      expect(ids(nextToSend([out("1", { state }), out("2")]))).toEqual(["2"]);
    }
  });

  it("a message to a session just made goes behind the one that made it", () => {
    const first = out("new", { target: { t: "new", projectId: "p", agent: "claude", name: "", account: "" } });
    expect(ids(nextToSend([first, out("later")]))).toEqual(["new", "later"]);
    const made = { ...first, state: "files" as OutState, sessionId: "a" };
    expect(nextToSend([made, out("later")])).toEqual([]);
  });
});

describe("coming back online", () => {
  it("on reconnect it asks before it sends", () => {
    const all = [out("1"), out("2", { state: "held" }), out("3", { state: "typed" }), out("4", { state: "unsure" })];
    expect(syncPlan(all, true)).toEqual({ ask: ["1", "2", "3", "4"], send: [] });
  });

  it("has nothing to ask about a message that is settled", () => {
    const all = [out("1", { state: "with" }), out("2", { state: "failed" }), out("3", { state: "unconfirmed" })];
    expect(syncPlan(all, true)).toEqual({ ask: [], send: [] });
  });

  it("only ids the computer does not know are sent", () => {
    const all = applyStates(
      [out("1"), out("2", { target: session("b") }), out("3", { target: session("c") })],
      [
        { id: "1", state: "typed", canWithdraw: false, canEnter: false, canForce: false },
        { id: "2", state: "unknown" },
        { id: "3", state: "computer", canWithdraw: true },
      ],
      NOW,
    );
    expect(ids(nextToSend(all))).toEqual(["2"]);
  });

  it("a week-old message is still sent", () => {
    const old = out("old", { sentAt: NOW - 7 * 86_400_000 });
    expect(ids(nextToSend(applyStates([old], [{ id: "old", state: "unknown" }], NOW)))).toEqual(["old"]);
  });

  it("an older computer gets nothing that was waiting", () => {
    expect(syncPlan([out("1"), out("2", { state: "held" })], false)).toEqual({ ask: [], send: [] });
  });

  it("asks about the newest when there are more than one answer holds", () => {
    const many = Array.from({ length: 230 }, (_, i) => out(`m${i}`, { state: "typed" }));
    const { ask } = syncPlan(many, true);
    expect(ask).toHaveLength(200);
    expect(ask[199]).toBe("m229");
  });
});

describe("what the computer says", () => {
  it("each state, with what it allows", () => {
    const [m] = applyStates(
      [out("1")],
      [{ id: "1", state: "held", reason: "asking", sessionId: "a", canWithdraw: true, canEnter: false, canForce: true }],
      NOW,
    );
    expect(m).toMatchObject({ state: "held", reason: "asking", canWithdraw: true, canForce: true, acked: true });
    const [t] = applyStates([m], [{ id: "1", state: "typed", typedAt: 5, canWithdraw: false, canForce: false }], NOW);
    expect(t).toMatchObject({ state: "typed", typedAt: 5, canWithdraw: false, canForce: false });
    // the reason was for being held
    expect(t.reason).toBeUndefined();
  });

  it("a message taken back is gone", () => {
    expect(applyStates([out("1"), out("2")], [{ id: "1", state: "withdrawn" }], NOW).map((m) => m.id)).toEqual(["2"]);
  });

  // The computer had it and has no memory of it: its list was lost or set aside. It may have
  // been delivered, so it is his to decide; sending it by itself could say it twice.
  it("one the computer had and no longer knows is unsure, never sent again by itself", () => {
    const [m] = applyStates([out("1", { state: "computer", acked: true })], [{ id: "1", state: "unknown" }], NOW);
    expect(m).toMatchObject({ state: "unsure", reason: "lost", canEnter: false });
    expect(nextToSend([m])).toEqual([]);
  });

  it("says nothing about messages that are not here, and ignores a state it does not know", () => {
    const all = [out("1", { state: "held", reason: "asking" })];
    expect(applyStates(all, [{ id: "else", state: "with" }, { id: "1", state: "teleported" }], NOW)).toEqual(all);
  });

  it("a new session is named once the computer has made it", () => {
    const m = out("1", { target: { t: "new", projectId: "p", agent: "claude", name: "", account: "" } });
    expect(chatKeyOf(m)).toBe("new:p");
    const [made] = applyStates([m], [{ id: "1", state: "typing", sessionId: "s9" }], NOW);
    expect(chatKeyOf(made)).toBe("s:s9");
  });
});

describe("one bubble, never two", () => {
  it("a message on its way is drawn at the end, once", () => {
    const m = out("1", { text: "hello" });
    const { feed, settled } = mergeOutbox([reply("r1")], [m], live);
    expect(feed.map((i) => i.id)).toEqual(["r1", "out-1"]);
    expect(feed[1]).toMatchObject({ kind: "bubble", role: "user", text: "hello", out: m, at: new Date(NOW).toISOString() });
    expect(settled).toEqual([]);
  });

  it("the agent's own record takes its place, and keeps the ticks until there is a reply", () => {
    const m = out("1", { state: "with", rec: "R1", withAt: NOW });
    const said = bubble("b1", "hello", { rec: "R1" });
    const now = mergeOutbox([reply("r0"), said], [m], live);
    expect(now.feed.map((i) => i.id)).toEqual(["r0", "b1"]);
    expect(now.feed[1]).toMatchObject({ out: m });
    expect(now.settled).toEqual([]);
    const later = mergeOutbox([reply("r0"), said, reply("r1")], [m], live);
    expect(later.feed.map((i) => i.id)).toEqual(["r0", "b1", "r1"]);
    expect(later.feed[1]).not.toHaveProperty("out");
    expect(later.settled).toEqual(["1"]);
  });

  it("two identical messages settle one by one", () => {
    const yes = (id: string, rec: string | undefined, state: OutState) => out(id, { text: "yes", rec, state, withAt: NOW });
    const feed = [bubble("b1", "yes", { rec: "R1" })];
    const a = mergeOutbox(feed, [yes("1", "R1", "with"), yes("2", undefined, "typed")], live);
    expect(a.feed.map((i) => i.id)).toEqual(["b1", "out-2"]);
    const b = mergeOutbox([...feed, reply("r1"), bubble("b2", "yes", { rec: "R2" })], [yes("1", "R1", "with"), yes("2", "R2", "with")], live);
    expect(b.feed.map((i) => i.id)).toEqual(["b1", "r1", "b2"]);
    expect(b.settled).toEqual(["1"]);
  });

  // e.g. a /clear right after: the chat on screen never had it
  it("one the agent has goes even when the chat on screen does not show it", () => {
    const m = out("1", { state: "with", rec: "R1", withAt: NOW });
    expect(mergeOutbox([], [m], live).feed).toHaveLength(1);
    expect(mergeOutbox([], [m], { live: true, now: NOW + 11_000 })).toEqual({ feed: [], settled: ["1"] });
    // a saved copy proves nothing
    expect(mergeOutbox([], [m], { live: false, now: NOW + 11_000 }).settled).toEqual([]);
  });

  it("a slash command goes once the chat has moved past it, by the computer's own times", () => {
    const at = (ms: number) => new Date(ms).toISOString();
    const m = out("1", { text: "/compact", state: "typed", typedAt: 1_000_000 });
    expect(mergeOutbox([reply("r0", { at: at(999_000) })], [m], live).settled).toEqual([]);
    expect(mergeOutbox([reply("r0", { at: at(1_000_500) })], [m], live)).toMatchObject({ settled: ["1"], feed: [{ id: "r0" }] });
    // an ordinary one waits for its own record, whatever else the busy agent does meanwhile
    const busy = out("2", { state: "typed", confirmable: true, typedAt: 1_000_000 });
    expect(mergeOutbox([reply("r0", { at: at(1_000_500) })], [busy], live).settled).toEqual([]);
  });

  it("with an older computer it stays until the chat shows its words", () => {
    const at = (n: number) => new Date(n).toISOString();
    const m = (id: string) => out(id, { text: "go  on", state: "unconfirmed", after: at(5_000) });
    // the same words from before it was sent are not it
    const old = bubble("b0", "go on", { at: at(4_000) });
    expect(mergeOutbox([old], [m("1")], live)).toMatchObject({ settled: [], feed: [{ id: "b0" }, { id: "out-1" }] });
    const feed = [old, bubble("b1", "go on", { at: at(6_000) })];
    const { settled, feed: shown } = mergeOutbox(feed, [m("1"), m("2")], live);
    expect(settled).toEqual(["1"]);
    expect(shown.map((i) => i.id)).toEqual(["b0", "b1", "out-2"]);
  });

  it("a feed with nothing of his in it is handed back as it was", () => {
    const feed = [reply("r1")];
    expect(mergeOutbox(feed, [], live).feed).toBe(feed);
  });

  it("files are named in the bubble", () => {
    const m = out("1", { text: "what is this", files: [{ name: "photo 1.jpg", kind: "image", file: "0" }] });
    expect(mergeOutbox([], [m], live).feed[0]).toMatchObject({ text: "@photo 1.jpg what is this" });
  });
});

describe("the frame", () => {
  it("names one place, and its files by where the computer put them", () => {
    const m = out("1", { text: " look ", files: [{ name: "a b.jpg", kind: "image", file: "0", path: ".conduit-uploads/a b.jpg" }] });
    expect(wireMessage(m)).toEqual({ type: "message", id: "1", text: '@".conduit-uploads/a b.jpg" look', sessionId: "a" });
    expect(wireMessage(out("2", { text: "hi", target: { t: "chat", id: "c" } }))).toEqual({ type: "message", id: "2", text: "hi", chatId: "c" });
    expect(wireMessage(out("3", { text: "hi", target: { t: "new", projectId: "p", agent: "claude", name: "Login", account: "" } }))).toEqual({
      type: "message", id: "3", text: "hi", projectId: "p", agent: "claude", name: "Login", account: "",
    });
  });
});
