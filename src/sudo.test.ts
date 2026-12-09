import { describe, expect, it } from "vitest";
import { addRequest, cardTitle, mergeSnapshot, passwordMayTakeFocus, removeRequest, type SudoRequest } from "./sudo";

const req = (id: string, createdMs: number, needsPassword = true): SudoRequest => ({
  id,
  sessionId: "s",
  projectId: "p",
  projectName: "Arlo",
  command: "apt-get",
  needsPassword,
  private: false,
  createdMs,
});

describe("sudo request list", () => {
  it("adds once, in arrival order", () => {
    let l = addRequest([], req("sudo-2", 20));
    l = addRequest(l, req("sudo-1", 10));
    l = addRequest(l, req("sudo-1", 10));
    expect(l.map((r) => r.id)).toEqual(["sudo-1", "sudo-2"]);
  });

  it("removes, and is a no-op for an unknown id", () => {
    const l = [req("sudo-1", 1)];
    expect(removeRequest(l, "sudo-9")).toBe(l);
    expect(removeRequest(l, "sudo-1")).toEqual([]);
  });

  it("a snapshot never resurrects a request resolved while it was in flight", () => {
    const live = [req("sudo-3", 3)];
    const snap = [req("sudo-1", 1), req("sudo-2", 2)];
    const out = mergeSnapshot(live, snap, new Set(["sudo-2"]));
    expect(out.map((r) => r.id)).toEqual(["sudo-1", "sudo-3"]);
  });

  it("asks for the password only when nothing is unlocked", () => {
    expect(cardTitle(req("a", 1, true))).toBe("Arlo needs sudo");
    expect(cardTitle(req("a", 1, false))).toBe("Allow sudo for Arlo?");
  });
});

describe("passwordMayTakeFocus", () => {
  it("takes the keyboard when nothing has it, or only a button does", () => {
    expect(passwordMayTakeFocus(null)).toBe(true);
    expect(passwordMayTakeFocus({ tag: "BUTTON", editable: false })).toBe(true);
    expect(passwordMayTakeFocus({ tag: "DIV", editable: false })).toBe(true);
  });
  it("never takes it from a terminal (a textarea) or a field being typed in", () => {
    expect(passwordMayTakeFocus({ tag: "TEXTAREA", editable: false })).toBe(false);
    expect(passwordMayTakeFocus({ tag: "input", editable: false })).toBe(false);
    expect(passwordMayTakeFocus({ tag: "SELECT", editable: false })).toBe(false);
    expect(passwordMayTakeFocus({ tag: "DIV", editable: true })).toBe(false);
  });
});
