import type { WireProjectsView } from "../bridge/protocol";
import { OFFLINE_ROOT, OfflineStore } from "./offlineStore";
import { MAX_WAITING, OUTBOX_ROOT, OutboxStore, type OutboxFs } from "./outboxStore";
import type { OutTarget } from "./outbox";

const NOW = 1_800_000_000_000;
const a: OutTarget = { t: "session", id: "a" };
const draft = (text: string, files: { name: string; kind: "image" | "file"; uri: string }[] = []) => ({ target: a, text, files });

/** One phone's storage, as path -> text. `full` refuses every write, as a full disk does. */
function phone() {
  const files = new Map<string, string>();
  const state = { full: false };
  const under = (root: string): OutboxFs => ({
    read: async (p) => files.get(`${root}/${p}`) ?? null,
    write: (p, t) => {
      if (state.full) throw new Error("ENOSPC");
      files.set(`${root}/${p}`, t);
    },
    copyIn: (uri, p) => {
      if (state.full) throw new Error("ENOSPC");
      files.set(`${root}/${p}`, `copy of ${uri}`);
    },
    uri: (p) => `saved:${p}`,
    listDirs: (dir) => {
      const at = dir ? `${root}/${dir}/` : `${root}/`;
      const inside = [...files.keys()].filter((k) => k.startsWith(at)).map((k) => k.slice(at.length));
      return [...new Set(inside.filter((n) => n.includes("/")).map((n) => n.split("/")[0]))];
    },
    list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${root}/${dir}/`)).map((k) => k.slice(`${root}/${dir}/`.length)).filter((n) => !n.includes("/")),
    remove: (p) => void files.delete(`${root}/${p}`),
    removeDir: (d) => {
      for (const k of [...files.keys()]) if (k.startsWith(`${root}/${d}/`)) files.delete(k);
    },
  });
  let n = 0;
  const open = () => new OutboxStore(under(OUTBOX_ROOT), { newId: () => `id${++n}`, now: () => NOW });
  const text = () => [...files.values()].join("\n");
  return { files, state, under, open, text };
}

describe("messages on the phone", () => {
  it("the box is cleared only after the write", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    p.state.full = true;
    const no = await s.add("mac", draft("a long thought", [{ name: "x.jpg", kind: "image", uri: "file:///x" }]));
    expect(no.ok).toBe(false);
    expect(!no.ok && no.error).toMatch(/storage/i);
    expect(s.all("mac")).toEqual([]);
    p.state.full = false;
    const yes = await s.add("mac", draft("a long thought"));
    expect(yes.ok).toBe(true);
    // already on disk when it says so
    expect(p.text()).toContain("a long thought");
  });

  it("a message, its files and its place in the order survive a restart", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    await s.add("mac", draft("one", [{ name: "x.jpg", kind: "image", uri: "file:///x" }]));
    const two = await s.add("mac", draft("two"));
    if (two.ok) s.patch("mac", { ...two.msg, state: "held", reason: "asking", acked: true });
    const again = p.open();
    const { messages } = await again.load("mac");
    expect(messages.map((m) => [m.seq, m.text, m.state])).toEqual([[1, "one", "waiting"], [2, "two", "held"]]);
    expect(messages[0].files[0]).toMatchObject({ name: "x.jpg", file: "id1/0" });
    expect(p.files.get(`${OUTBOX_ROOT}/mac/id1/0`)).toBe("copy of file:///x");
    const three = await again.add("mac", draft("three"));
    expect(three.ok && three.msg.seq).toBe(3);
  });

  it("an upload cut off by the restart starts again", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    const r = await s.add("mac", draft("one"));
    if (r.ok) s.patch("mac", { ...r.msg, state: "files" });
    expect((await p.open().load("mac")).messages[0].state).toBe("waiting");
  });

  it("the fifty-first is refused", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    for (let i = 0; i < MAX_WAITING; i++) expect((await s.add("mac", draft(`m${i}`))).ok).toBe(true);
    expect(s.waiting("mac")).toBe(50);
    const no = await s.add("mac", draft("one more"));
    expect(no).toEqual({ ok: false, error: "50 messages are already waiting for this computer. Delete some, or connect to send them." });
    // one the computer has taken is not waiting any more
    s.patch("mac", { ...s.all("mac")[0], state: "computer" });
    expect((await s.add("mac", draft("one more"))).ok).toBe(true);
  });

  it("removing one removes its files", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    const r = await s.add("mac", draft("one", [{ name: "x", kind: "file", uri: "file:///x" }]));
    if (r.ok) s.remove("mac", r.msg.id);
    expect(s.all("mac")).toEqual([]);
    expect([...p.files.keys()]).toEqual([]);
  });

  it("files of a message taken back to edit stay until the next start", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    const kept = await s.add("mac", draft("other", [{ name: "y", kind: "file", uri: "file:///y" }]));
    const r = await s.add("mac", draft("one", [{ name: "x", kind: "file", uri: "file:///x" }]));
    if (!r.ok || !kept.ok) throw new Error("not saved");
    s.remove("mac", r.msg.id, true);
    expect(p.text()).toContain("copy of file:///x");
    await p.open().load("mac");
    expect(p.text()).not.toContain("copy of file:///x");
    expect(p.text()).toContain("copy of file:///y");
  });

  it("turning off saved chats leaves the outbox", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    await s.add("mac", draft("keep me"));
    s.setDraft("mac", "s:a", "and me");
    s.flushDrafts();
    const kept = [...p.files.keys()];
    const offline = new OfflineStore({
      ...p.under(OFFLINE_ROOT),
      listDirs: () => [...new Set([...p.files.keys()].filter((k) => k.startsWith(`${OFFLINE_ROOT}/`)).map((k) => k.split("/")[1]))],
      size: () => 0,
    });
    offline.saveProjects("mac", { projects: [], profiles: [] } as unknown as WireProjectsView);
    await offline.flush();
    expect(p.files.size).toBeGreaterThan(kept.length);
    offline.setEnabled(false);
    expect([...p.files.keys()]).toEqual(kept);
  });

  it("a half-written file is skipped and named", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    await s.add("mac", draft("good"));
    p.files.set(`${OUTBOX_ROOT}/mac/broken.json`, '{"v":1,"id":"bro');
    p.files.set(`${OUTBOX_ROOT}/mac/newer.json`, '{"v":2,"id":"newer"}');
    const { messages, unreadable } = await p.open().load("mac");
    expect(messages.map((m) => m.text)).toEqual(["good"]);
    expect(unreadable.sort()).toEqual(["broken.json", "newer.json"]);
    // left where they are: it may be a newer app's
    expect(p.files.has(`${OUTBOX_ROOT}/mac/broken.json`)).toBe(true);
  });

  // The phone's file system replaces a file by deleting it and renaming the new one: closed in
  // between, only the new one is there, under its temporary name.
  it("a write cut off between its two steps loses nothing", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    await s.add("mac", draft("the only copy"));
    s.setDraft("mac", "s:a", "half a thought");
    s.flushDrafts();
    for (const name of ["id1.json", "drafts.json"]) {
      const at = `${OUTBOX_ROOT}/mac/${name}`;
      p.files.set(`${at}.tmp`, p.files.get(at)!);
      p.files.delete(at);
    }
    const again = p.open();
    const { messages, unreadable } = await again.load("mac");
    expect(messages.map((m) => m.text)).toEqual(["the only copy"]);
    expect(unreadable).toEqual([]);
    expect(again.draft("mac", "s:a")).toBe("half a thought");
    again.remove("mac", "id1");
    expect(p.text()).not.toContain("the only copy");
    // cut off a step earlier: the old one is whole and the new one is not
    const r = await again.add("mac", draft("whole"));
    p.files.set(`${OUTBOX_ROOT}/mac/${r.ok && r.msg.id}.json.tmp`, '{"v":1,"id"');
    expect((await p.open().load("mac")).messages.map((m) => m.text)).toEqual(["whole"]);
  });

  it("each computer has its own, and dropping one leaves the other", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    await s.load("other");
    await s.add("mac", draft("one"));
    await s.add("other", draft("two"));
    s.drop("mac");
    expect(s.all("mac")).toEqual([]);
    expect(s.all("other").map((m) => m.text)).toEqual(["two"]);
    expect(p.text()).not.toContain("one");
  });

  it("nothing is lost when a message is sent before the saved ones are read", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    await s.add("mac", draft("old"));
    const next = p.open();
    const reading = next.load("mac");
    const r = await next.add("mac", draft("new"));
    await reading;
    expect(r.ok && r.msg.seq).toBe(2);
    expect(next.all("mac").map((m) => m.text)).toEqual(["old", "new"]);
  });

  it("what is settled is not kept for ever", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    for (const state of ["with", "typed", "held", "failed"] as const) {
      const r = await s.add("mac", draft(state));
      if (r.ok) s.patch("mac", { ...r.msg, state, sentAt: NOW - 25 * 3_600_000 });
    }
    expect((await p.open().load("mac")).messages.map((m) => m.text)).toEqual(["held", "failed"]);
  });

  // The computer removed this phone. Pairing again makes a new device id, so these would never
  // be sent; the words are still his.
  it("messages of a computer this phone is no longer paired with stay readable", async () => {
    const p = phone();
    const s = p.open();
    await s.load("gone");
    await s.load("mac");
    await s.add("gone", draft("never sent"));
    const done = await s.add("gone", draft("the agent has it"));
    if (done.ok) s.patch("gone", { ...done.msg, state: "with" });
    await s.add("mac", draft("mine"));
    const again = p.open();
    expect((await again.left(["mac"])).map((l) => l.messages.map((m) => m.text))).toEqual([["never sent"]]);
    again.dropLeft((await again.left(["mac"])).map((l) => l.dir));
    expect(await again.left(["mac"])).toEqual([]);
    expect(p.text()).not.toMatch(/never sent|the agent has it/);
    expect(p.text()).toContain("mine");
  });

  it("a session that turned private takes its words off the disk", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    await s.add("mac", draft("for a private session", [{ name: "x", kind: "file", uri: "file:///x" }]));
    s.setDraft("mac", "s:a", "half a private thought");
    s.flushDrafts();
    s.nowPrivate("mac", new Set(["a"]));
    expect(p.text()).not.toMatch(/private/);
    // still here to copy until the app closes
    expect(s.all("mac").map((m) => m.text)).toEqual(["for a private session"]);
    s.patch("mac", { ...s.all("mac")[0], state: "failed" });
    expect(p.text()).not.toMatch(/private/);
    // no longer private: what is still here is kept again
    s.nowPrivate("mac", new Set(), new Set(["a"]));
    expect(p.text()).toMatch(/for a private session/);
    expect(p.text()).toMatch(/half a private thought/);
  });

  it("forgetting a computer counts everything that would go with it", async () => {
    const p = phone();
    const s = p.open();
    for (const state of ["waiting", "failed", "unsure", "held", "typed", "with"] as const) {
      const r = await s.add("mac", draft(state));
      if (r.ok) s.patch("mac", { ...r.msg, state });
    }
    // held: the computer has it, and delivers it without this phone
    expect(await s.unsent("mac")).toBe(3);
  });
});

describe("drafts", () => {
  it("a draft survives a restart", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    s.setDraft("mac", "s:a", "half a thou");
    s.setDraft("mac", "s:a", "half a thought");
    s.setDraft("mac", "s:b", "x");
    s.setDraft("mac", "s:b", "");
    s.flushDrafts();
    const again = p.open();
    await again.load("mac");
    expect(again.draft("mac", "s:a")).toBe("half a thought");
    expect(again.draft("mac", "s:b")).toBe("");
    expect(p.text()).not.toContain("s:b");
  });

  it("a private session's draft is never written", async () => {
    const p = phone();
    const s = p.open();
    await s.load("mac");
    s.setDraft("mac", "s:a", "plain", false);
    s.flushDrafts();
    s.setDraft("mac", "s:a", "secret words", true);
    s.flushDrafts();
    expect(s.draft("mac", "s:a")).toBe("secret words");
    expect(p.text()).not.toMatch(/secret|plain/);
  });

  it("is written by itself shortly after the typing stops, and a full disk does not throw", async () => {
    jest.useFakeTimers();
    const p = phone();
    const s = p.open();
    await s.load("mac");
    s.setDraft("mac", "s:a", "typed");
    expect(p.text()).not.toContain("typed");
    jest.advanceTimersByTime(1000);
    expect(p.text()).toContain("typed");
    p.state.full = true;
    s.setDraft("mac", "s:a", "typed more");
    expect(() => jest.advanceTimersByTime(1000)).not.toThrow();
    expect(s.draft("mac", "s:a")).toBe("typed more");
    jest.useRealTimers();
  });
});
