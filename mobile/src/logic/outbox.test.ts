import type { ChatItem } from "../data/types";
import {
  applyStates,
  chatKeyOf,
  mergeOutbox,
  nextToSend,
  chatMarks,
  newestAt,
  stateLine,
  syncPlan,
  waitingText,
  withoutAPlace,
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

  // The computer streams the agent's record at once and names it (`rec`) up to a second later.
  it("the agent's record takes its place before the computer has named it", () => {
    const at = (n: number) => new Date(NOW + n).toISOString();
    const typed = (id: string, over: Partial<OutMsg> = {}) =>
      out(id, { text: "yes", state: "typed", confirmable: true, typedAt: NOW, target: { t: "session", id: "s" }, ...over });
    const old = bubble("b0", "yes", { rec: "R0", at: at(-5_000) });
    const said = bubble("b1", "yes", { rec: "R1", at: at(300) });
    const one = mergeOutbox([old, said], [typed("1")], live);
    expect(one.feed.map((i) => i.id)).toEqual(["b0", "b1"]);
    expect(one.feed[1]).toMatchObject({ out: { id: "1" } });
    expect(one.settled).toEqual([]);
    // two of them and one record: the other still waits at the end
    const two = mergeOutbox([old, said], [typed("1"), typed("2")], live);
    expect(two.feed.map((i) => i.id)).toEqual(["b0", "b1", "out-2"]);
    // a record that is known to be another message's is not this one's
    const known = mergeOutbox([said], [typed("1"), typed("2", { state: "with", rec: "R1", withAt: NOW })], live);
    expect(known.feed.map((i) => i.id)).toEqual(["b1", "out-1"]);
    expect(known.feed[0]).toMatchObject({ out: { id: "2" } });
  });

  it("a session started with no first message leaves no empty bubble", () => {
    const bare = (state: OutState) => out("1", { text: "", files: [], state, sessionId: "s", withAt: NOW });
    expect(mergeOutbox([], [bare("typing")], live)).toEqual({ feed: [], settled: [] });
    expect(mergeOutbox([], [bare("with")], live)).toEqual({ feed: [], settled: ["1"] });
    // but a start that went wrong is said, with something to hold on to
    expect(mergeOutbox([], [bare("failed")], live).feed).toMatchObject([{ text: "Start this session" }]);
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

  // The general chat's turns carry no record id: the computer started the turn with it, and its
  // own `user` line is the bubble.
  it("a general chat message goes once the chat has its words after the last reply", () => {
    const m = (id: string, text: string) => out(id, { text, target: { t: "chat", id: "c" }, state: "with", withAt: NOW });
    const feed = [bubble("b0", "yes"), reply("r0"), bubble("b1", "yes")];
    expect(mergeOutbox(feed, [m("1", "yes")], live)).toMatchObject({ settled: ["1"], feed: [{ id: "b0" }, { id: "r0" }, { id: "b1" }] });
    // an earlier "yes" that was answered already is not this one
    expect(mergeOutbox([bubble("b0", "yes"), reply("r0")], [m("2", "yes")], live).feed.map((i) => i.id)).toEqual(["b0", "r0", "out-2"]);
    expect(mergeOutbox(feed, [m("3", "yes")], { ...live, live: false }).settled).toEqual([]);
    // back after a break: the reply is there too, and the computer's own times say which one
    const at = (ms: number) => new Date(ms).toISOString();
    const later = [bubble("b0", "yes", { at: at(1_000) }), reply("r0"), bubble("b1", "yes", { at: at(9_000) }), reply("r1")];
    const { settled, feed: shown } = mergeOutbox(later, [{ ...m("4", "yes"), typedAt: 8_900 }], live);
    expect([settled, shown.map((i) => i.id)]).toEqual([["4"], ["b0", "r0", "b1", "r1"]]);
    // its bubble can be there a moment before the computer says it is with the agent
    const early = mergeOutbox(feed, [{ ...m("5", "yes"), state: "typing" }], live);
    expect([early.settled, early.feed.map((i) => i.id)]).toEqual([[], ["b0", "r0", "b1"]]);
  });

  it("the newest time in a chat is by its times, not by its place", () => {
    expect(newestAt([])).toBeUndefined();
    const t = ["2026-12-31T10:00:00Z", "2026-12-31T12:00:00+01:00"];
    expect(newestAt([bubble("a", "x", { at: t[1] }), bubble("b", "x", { at: t[0] }), bubble("c", "x")])).toBe(t[1]);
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

describe("how far each message got", () => {
  const on = { link: "on" as const, forMs: 5_000, agent: "Claude" };
  const all: OutState[] = ["waiting", "files", "computer", "held", "typed", "with", "unsure", "failed", "unconfirmed"];
  const PROBLEM: OutState[] = ["unsure", "failed", "unconfirmed"];

  it("every state has its own shape, so none depends on colour", () => {
    expect(new Set(all.map((state) => stateLine(out("1", { state }), on).icon)).size).toBe(all.length);
  });

  it("words wait two seconds, except where he has something to decide", () => {
    for (const state of all) {
      const quick = stateLine(out("1", { state }), { ...on, forMs: 1_900 });
      expect(quick.words !== null).toBe(PROBLEM.includes(state));
      expect(quick.label).not.toBe(""); // a screen reader hears it at once
      expect(stateLine(out("1", { state }), on).words !== null).toBe(state !== "with");
    }
  });

  it("says where it is, in his words", () => {
    const say = (over: Partial<OutMsg>, o = {}) => stateLine(out("1", over), { ...on, ...o }).words;
    expect(say({ state: "waiting" }, { link: "off" })).toBe("Saved on this phone, waiting for your computer");
    expect(say({ state: "waiting" })).toBe("Saved on this phone, sending");
    expect(say({ state: "waiting" }, { link: "old" })).toMatch(/Update Conduit on your computer/);
    expect(say({ state: "computer" })).toBe("On your computer");
    expect(say({ state: "held", reason: "asking" })).toBe("On your computer, waiting: Claude is asking you something");
    expect(say({ state: "held", reason: "consent" })).toBe("On your computer, waiting for your yes there");
    expect(say({ state: "held", reason: "busy" })).toBe("On your computer, waiting: something else is running in its terminal");
    expect(say({ state: "held", reason: "other" })).toBe("On your computer, waiting: a message from another phone needs an answer first");
    // a newer computer's word is not shown raw
    expect(say({ state: "held", reason: "moon-phase" })).toBe("On your computer, waiting");
    expect(say({ state: "failed", reason: "The folder is gone." })).toBe("Not sent. The folder is gone.");
    expect(say({ state: "unsure" })).toBe("Typed in, but not picked up yet");
    expect(say({ state: "unsure", reason: "lost" })).toMatch(/may have arrived/);
  });

  it("a busy agent is waited for; one that cannot confirm says only what is known", () => {
    expect(stateLine(out("1", { state: "typed", confirmable: true }), on).words).toBe("Waiting for the agent's next step");
    expect(stateLine(out("1", { state: "typed" }), { ...on, agent: "Codex" }).words).toBe("Typed into Codex");
  });

  it("an upload counts its files", () => {
    const f = (path?: string) => ({ name: "x", kind: "image" as const, file: "0", path });
    expect(stateLine(out("1", { state: "files", files: [f("a"), f(), f()] }), on).words).toBe("Sending 2 of 3 files");
    expect(stateLine(out("1", { state: "files", files: [f()] }), on).words).toBe("Sending 1 file");
  });

  it("offers to take back only what the agent cannot have yet", () => {
    const acts = (over: Partial<OutMsg>, o = {}) => stateLine(out("1", over), { ...on, ...o }).actions;
    for (const state of ["waiting", "files"] as const) expect(acts({ state })).toEqual(["edit", "delete"]);
    for (const state of ["computer", "held"] as const) {
      expect(acts({ state, canWithdraw: true })).toEqual(["edit", "delete"]);
      expect(acts({ state })).toEqual([]);
    }
    for (const state of ["typing", "typed", "with"] as const) expect(acts({ state, canWithdraw: true })).toEqual([]);
    expect(acts({ state: "held", reason: "asking", canWithdraw: true, canForce: true })).toEqual(["force", "edit", "delete"]);
    expect(acts({ state: "unsure" })).toEqual(["again", "fine", "copy"]);
    expect(acts({ state: "unsure", canEnter: true })).toEqual(["enter", "again", "fine", "copy"]);
    // never reached the agent, and nothing else would ever take it off the screen
    expect(acts({ state: "failed" })).toEqual(["again", "edit", "copy", "delete"]);
    expect(acts({ state: "unconfirmed" })).toEqual(["copy", "delete"]);
    expect(acts({ state: "waiting" }, { link: "old" })).toEqual(["again", "edit", "delete"]);
  });

  it("a chat is marked in the list while something of his is stuck or waiting there", () => {
    const all = [
      out("1"),
      out("2", { state: "files" }),
      out("3", { target: session("b"), state: "typed" }),
      out("4", { target: session("c") }),
      out("5", { target: session("c"), state: "failed" }),
      out("6", { target: { t: "new", projectId: "p", agent: "claude", name: "", account: "" } }),
      out("7", { target: session("d"), state: "held" }),
    ];
    expect(chatMarks(all)).toEqual({
      "s:a": { kind: "waiting", count: 2, text: "2 messages waiting" },
      "s:c": { kind: "problem", count: 1, text: "1 message not sent" },
      "new:p": { kind: "waiting", count: 1, text: "1 message waiting" },
      "s:d": { kind: "waiting", count: 1, text: "1 message waiting" },
    });
  });

  it("the offline line gives the total", () => {
    expect(waitingText(0)).toBe(null);
    expect(waitingText(1)).toBe("1 message waiting to send");
    expect(waitingText(3)).toBe("3 messages waiting to send");
  });
});

describe("messages whose chat is gone", () => {
  const places = { sessions: new Set(["here"]), chats: new Set(["talk"]) };
  const to = (id: string, target: OutTarget, over: Partial<OutMsg> = {}) => out(id, { state: "failed", target, ...over });

  // The mark hangs on the chat's row. With the row gone, the words and the reason were nowhere.
  it("are listed when they need him and no row can show them", () => {
    const all = [
      to("1", { t: "session", id: "here" }),
      to("2", { t: "session", id: "deleted" }),
      to("3", { t: "chat", id: "talk" }),
      to("4", { t: "chat", id: "deleted" }),
      to("5", { t: "session", id: "deleted" }, { state: "unsure" }),
      to("6", { t: "session", id: "deleted" }, { state: "waiting" }),
      to("7", { t: "new", projectId: "p", agent: "claude", name: "", account: "" }),
      to("8", { t: "new", projectId: "p", agent: "claude", name: "", account: "" }, { sessionId: "deleted" }),
    ];
    expect(withoutAPlace(all, "session", places.sessions).map((m) => m.id)).toEqual(["2", "5", "8"]);
    expect(withoutAPlace(all, "chat", places.chats).map((m) => m.id)).toEqual(["4"]);
    // the list has not arrived: nothing is known to be gone
    expect(withoutAPlace(all, "chat", null)).toEqual([]);
  });
});
