import { emptySudo, sudoItemOf, sudoOnScreen, sudoReduce, sudoSetAside, sudoTitle } from "./sudo";

const wire = (id: string, createdMs: number, extra: Record<string, unknown> = {}) => ({
  id,
  sessionId: "s1",
  projectId: "p1",
  projectName: "Arlo",
  command: "apt-get",
  needsPassword: true,
  private: false,
  createdMs,
  ...extra,
});

describe("sudo requests on the phone", () => {
  it("reads a snapshot in arrival order and drops junk and private items", () => {
    const s = sudoReduce(emptySudo, {
      t: "snapshot",
      items: [wire("sudo-2", 20), null, { id: 1 }, wire("sudo-1", 10), wire("sudo-3", 5, { private: true })],
    });
    expect(s.items.map((i) => i.id)).toEqual(["sudo-1", "sudo-2"]);
  });

  it("adds once and forgets a resolved one with its error", () => {
    let s = sudoReduce(emptySudo, { t: "added", item: wire("sudo-1", 1) });
    s = sudoReduce(s, { t: "added", item: wire("sudo-1", 1) });
    expect(s.items).toHaveLength(1);
    s = sudoReduce(s, { t: "result", id: "sudo-1", ok: false, error: "That password was not accepted." });
    expect(s.errors["sudo-1"]).toBe("That password was not accepted.");
    s = sudoReduce(s, { t: "resolved", id: "sudo-1" });
    expect(s).toEqual(emptySudo);
  });

  it("a refused answer leaves the card live with the reason; a new try clears it", () => {
    let s = sudoReduce(emptySudo, { t: "added", item: wire("sudo-1", 1) });
    s = sudoReduce(s, { t: "sent", id: "sudo-1" });
    expect(s.sending["sudo-1"]).toBe(true);
    s = sudoReduce(s, { t: "result", id: "sudo-1", ok: false });
    expect(s.sending["sudo-1"]).toBeUndefined();
    expect(s.errors["sudo-1"]).toBeTruthy();
    s = sudoReduce(s, { t: "sent", id: "sudo-1" });
    expect(s.errors["sudo-1"]).toBeUndefined();
  });

  it("never carries a password", () => {
    const item = sudoItemOf({ ...wire("sudo-1", 1), password: "hunter2" });
    expect(JSON.stringify(item)).not.toContain("hunter2");
  });

  it("titles", () => {
    expect(sudoTitle(sudoItemOf(wire("a", 1))!)).toBe("Arlo needs sudo");
    expect(sudoTitle(sudoItemOf(wire("a", 1, { needsPassword: false }))!)).toBe("Allow sudo for Arlo?");
  });
});

describe("sudo requests and the connection", () => {
  const two = () => sudoReduce(emptySudo, { t: "snapshot", items: [wire("sudo-1", 1), wire("sudo-2", 2)] });

  it("a dropped link takes every request off the phone; the next snapshot restores them", () => {
    let s = sudoReduce(two(), { t: "sent", id: "sudo-1" });
    s = sudoReduce(s, { t: "offline" });
    expect(s.items).toEqual([]);
    expect(s.sending).toEqual({});
    s = sudoReduce(s, { t: "snapshot", items: [wire("sudo-2", 2)] });
    expect(s.items.map((i) => i.id)).toEqual(["sudo-2"]);
  });

  it("nothing is put over the screen while not connected, even with items still held", () => {
    const s = two();
    expect(sudoOnScreen(s, true)?.id).toBe("sudo-1");
    expect(sudoOnScreen(s, false)).toBeNull();
    expect(sudoSetAside(s, false)).toBe(0);
  });

  it("offline with nothing held changes nothing", () => {
    expect(sudoReduce(emptySudo, { t: "offline" })).toBe(emptySudo);
  });

  it("Not now sets one request aside without answering it, and the next one shows", () => {
    let s = sudoReduce(two(), { t: "later", id: "sudo-1" });
    expect(s.items).toHaveLength(2); // still waiting on the computer
    expect(s.sending).toEqual({});
    expect(sudoOnScreen(s, true)?.id).toBe("sudo-2");
    expect(sudoSetAside(s, true)).toBe(1);
    s = sudoReduce(s, { t: "later", id: "sudo-2" });
    expect(sudoOnScreen(s, true)).toBeNull();
    expect(sudoSetAside(s, true)).toBe(2);
    s = sudoReduce(s, { t: "review" });
    expect(sudoOnScreen(s, true)?.id).toBe("sudo-1");
  });

  it("a request set aside stays aside across a reconnect, and is forgotten once it is gone", () => {
    let s = sudoReduce(two(), { t: "later", id: "sudo-1" });
    s = sudoReduce(s, { t: "offline" });
    s = sudoReduce(s, { t: "snapshot", items: [wire("sudo-1", 1), wire("sudo-3", 3)] });
    expect(sudoOnScreen(s, true)?.id).toBe("sudo-3");
    s = sudoReduce(s, { t: "resolved", id: "sudo-1" });
    expect(s.later).toEqual({});
    // ids restart per computer boot: a later request with a reused id is not hidden
    s = sudoReduce(s, { t: "snapshot", items: [] });
    s = sudoReduce(s, { t: "snapshot", items: [wire("sudo-1", 9)] });
    expect(sudoOnScreen(s, true)?.id).toBe("sudo-1");
  });

  it("setting aside an unknown request is a no-op", () => {
    const s = two();
    expect(sudoReduce(s, { t: "later", id: "nope" })).toBe(s);
  });
});
