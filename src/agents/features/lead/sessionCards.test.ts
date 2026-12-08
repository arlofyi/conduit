import type { ReplyStep } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import { cardLine, touchedSessions, type LeadSession } from "./sessionCards";

const start = (sessionId: string | undefined, label: string): ReplyStep => ({
  kind: "start_session",
  subject: "this project",
  label,
  ...(sessionId ? { sessionId } : {}),
});
const send = (sessionId: string): ReplyStep => ({ kind: "message_session", subject: "this project", label: sessionId, sessionId });

describe("touchedSessions", () => {
  it("is empty for a reply that touched none", () => {
    expect(touchedSessions([{ kind: "read", subject: "a.ts" }, { kind: "sessions", subject: "this project" }])).toEqual([]);
  });

  it("gives one card per session, in the order they were first touched", () => {
    expect(touchedSessions([start("s1", "probe"), start("s2", "fix-auth")])).toEqual([
      { sessionId: "s1", label: "probe", started: true },
      { sessionId: "s2", label: "fix-auth", started: true },
    ]);
  });

  it("gives no card to a step with no id, however it is named", () => {
    // Conduit has not answered yet, or refused the call.
    expect(touchedSessions([start(undefined, "probe")])).toEqual([]);
  });

  it("keeps two sessions with the same name apart", () => {
    expect(touchedSessions([start("s1", "probe"), start("s2", "probe")]).map((t) => t.sessionId)).toEqual(["s1", "s2"]);
  });

  it("shows one card for a session started and then sent more, under its name", () => {
    expect(touchedSessions([start("s1", "probe"), send("s1")])).toEqual([{ sessionId: "s1", label: "probe", started: true }]);
    expect(touchedSessions([send("s1"), start("s1", "probe")])).toEqual([{ sessionId: "s1", label: "probe", started: true }]);
  });

  it("marks a session that was only sent more work", () => {
    expect(touchedSessions([send("s9")])).toEqual([{ sessionId: "s9", label: "s9", started: false }]);
  });
});

describe("cardLine", () => {
  const session: LeadSession = { id: "s1", name: "probe", state: "Working", needsYou: false };

  it("says what happened and what the session is doing now", () => {
    expect(cardLine({ sessionId: "s1", label: "probe", started: true }, session)).toBe("Started here · Working");
    expect(cardLine({ sessionId: "s1", label: "s1", started: false }, session)).toBe("Sent more work · Working");
  });

  it("says so when the session is gone", () => {
    expect(cardLine({ sessionId: "s1", label: "probe", started: true }, undefined)).toBe("No longer in this project");
  });
});
