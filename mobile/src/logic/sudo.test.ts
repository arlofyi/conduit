import { emptySudo, sudoItemOf, sudoReduce, sudoTitle } from "./sudo";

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
    expect(s).toEqual({ items: [], sending: {}, errors: {} });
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
