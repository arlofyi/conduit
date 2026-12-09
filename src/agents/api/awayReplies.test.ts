import { describe, expect, it } from "vitest";
import { repliedWhileAway, type ChatThen } from "./awayReplies";

const chat = (id: string, lastActivityAt: string | null, leadStatus: ChatThen["leadStatus"] = "listening"): ChatThen => ({ id, lastActivityAt, leadStatus });

describe("repliedWhileAway", () => {
  it("marks a chat where something was said while the stream was down", () => {
    expect(repliedWhileAway([chat("a", "2026-12-09T10:00:00Z")], [chat("a", "2026-12-09T10:05:00Z")])).toEqual(["a"]);
    expect(repliedWhileAway([chat("a", null)], [chat("a", "2026-12-09T10:05:00Z")])).toEqual(["a"]);
  });

  it("marks a chat whose agent was writing then and has finished", () => {
    const at = "2026-12-09T10:00:00Z";
    expect(repliedWhileAway([chat("a", at, "speaking")], [chat("a", at, "listening")])).toEqual(["a"]);
    expect(repliedWhileAway([chat("a", at, "joining")], [chat("a", at, "listening")])).toEqual(["a"]);
  });

  it("leaves a chat where nothing happened, or where the agent is still writing", () => {
    const at = "2026-12-09T10:00:00Z";
    expect(repliedWhileAway([chat("a", at)], [chat("a", at)])).toEqual([]);
    expect(repliedWhileAway([chat("a", at, "speaking")], [chat("a", at, "speaking")])).toEqual([]);
    expect(repliedWhileAway([chat("a", null)], [chat("a", null)])).toEqual([]);
  });

  it("marks a chat that appeared with something in it, and not an empty one", () => {
    expect(repliedWhileAway([], [chat("new", "2026-12-09T10:05:00Z"), chat("empty", null)])).toEqual(["new"]);
  });

  it("marks nothing when either side is unknown", () => {
    expect(repliedWhileAway(undefined, [chat("a", "2026-12-09T10:05:00Z")])).toEqual([]);
    expect(repliedWhileAway([chat("a", null)], undefined)).toEqual([]);
  });
});
