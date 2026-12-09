import { describe, expect, it } from "vitest";
import {
  historyOnOpen,
  appendItem,
  canSend,
  chatOptionsLabel,
  clearUnread,
  doneNotice,
  forkNotice,
  greeting,
  isRenderable,
  leavesUnread,
  markUnread,
  relativeTime,
  roomLinkKind,
  type ChatItem,
} from "./rootChat";

const bubble: ChatItem = { kind: "bubble", role: "user", text: "hi" };

describe("appendItem", () => {
  it("appends without mutating and tolerates undefined", () => {
    const first = appendItem(undefined, bubble);
    expect(first).toEqual([bubble]);
    const second = appendItem(first, { kind: "event", event: "read", label: "read" });
    expect(second).toHaveLength(2);
    expect(first).toHaveLength(1); // no mutation
  });
});

describe("isRenderable", () => {
  it("renders bubbles and events, hides usage records", () => {
    expect(isRenderable(bubble)).toBe(true);
    expect(isRenderable({ kind: "event", event: "read", label: "read" })).toBe(true);
    expect(isRenderable({ kind: "usage", inputTokens: 5 })).toBe(false);
  });

  it("hides every other transcript kind, since RootChatView draws only bubbles and events", () => {
    // parse_line now emits the full kind set; a kind the view cannot draw must not count
    // as shown, or the home state disappears behind an invisible row.
    for (const kind of ["task", "command", "command_output", "auto", "note", "plan", "divider"]) {
      expect(isRenderable({ kind, text: "x" } as unknown as ChatItem), kind).toBe(false);
    }
  });
});

describe("canSend", () => {
  it("requires non-blank text and no running turn", () => {
    expect(canSend("hello", false)).toBe(true);
    expect(canSend("   ", false)).toBe(false);
    expect(canSend("hello", true)).toBe(false);
  });
});

describe("greeting", () => {
  it("maps hours to day parts", () => {
    expect(greeting(3)).toBe("Up late");
    expect(greeting(9)).toBe("Morning");
    expect(greeting(14)).toBe("Afternoon");
    expect(greeting(20)).toBe("Evening");
    expect(greeting(23)).toBe("Night owl");
  });
});

describe("relativeTime", () => {
  const now = 1_700_000_000_000; // ms
  const at = (secAgo: number) => now / 1000 - secAgo;
  it("buckets seconds, minutes, hours, days", () => {
    expect(relativeTime(at(10), now)).toBe("just now");
    expect(relativeTime(at(120), now)).toBe("2m ago");
    expect(relativeTime(at(7200), now)).toBe("2h ago");
    expect(relativeTime(at(172800), now)).toBe("2d ago");
  });
});

describe("chatOptionsLabel", () => {
  it("is empty for a plain Claude chat and names only what differs", () => {
    expect(chatOptionsLabel({})).toBe("");
    expect(chatOptionsLabel({ agent: "claude" })).toBe("");
    expect(chatOptionsLabel({ agent: "antigravity", model: "gemini-3.8-flash-low", research: true })).toBe(
      "Antigravity · gemini-3.8-flash-low · deep research",
    );
    expect(chatOptionsLabel({ effort: "high" })).toBe("high effort");
  });
});

describe("roomLinkKind", () => {
  it("sends web links out, scrolls anchors, and names a file link it cannot open", () => {
    expect(roomLinkKind("https://example.com/a")).toBe("web");
    expect(roomLinkKind("mailto:a@b.c")).toBe("web");
    expect(roomLinkKind("#setup")).toBe("anchor");
    expect(roomLinkKind("src/x.ts")).toBe("file");
    expect(roomLinkKind("/Users/me/x.ts")).toBe("file");
    expect(roomLinkKind("")).toBe("none");
    expect(roomLinkKind("   ")).toBe("none");
  });
});

describe("room unread marks", () => {
  it("marks a room only when it is not the page in front", () => {
    expect(leavesUnread(null, "a")).toBe(true);
    expect(leavesUnread("b", "a")).toBe(true);
    expect(leavesUnread("a", "a")).toBe(false);
  });
  it("marks and clears without touching other rooms, and keeps identity when unchanged", () => {
    const one = markUnread({}, "a");
    expect(one).toEqual({ a: true });
    expect(markUnread(one, "a")).toBe(one);
    const two = markUnread(one, "b");
    expect(clearUnread(two, "a")).toEqual({ b: true });
    expect(clearUnread(two, "zzz")).toBe(two);
  });
});

describe("doneNotice", () => {
  const user: ChatItem = { kind: "bubble", role: "user", text: "q" };
  const reply: ChatItem = { kind: "bubble", role: "assistant", text: "a" };
  const tool: ChatItem = { kind: "event", event: "tool", label: "Read" };
  it("says stopped when the person stopped the turn, never an error", () => {
    expect(doneNotice([user], { stopped: true })).toBe("stopped");
    expect(doneNotice([user, reply], { stopped: true, isError: true })).toBe("stopped");
  });
  it("adds nothing to an ordinary finished turn", () => {
    expect(doneNotice([user, reply], { isError: false, result: "a" })).toBeNull();
    expect(doneNotice([user, reply], {})).toBeNull();
  });
  it("shows an error only when the agent wrote nothing since the last message", () => {
    expect(doneNotice([user, tool], { isError: true, result: "Not signed in" })).toBe(
      "error: Not signed in",
    );
    expect(doneNotice([reply, user], { isError: true, result: "" })).toBe(
      "error: the turn ended without a reply",
    );
    expect(doneNotice(undefined, { isError: true })).toBe("error: the turn ended without a reply");
    expect(doneNotice([user, reply, tool], { isError: true, result: "x" })).toBeNull();
  });
});

describe("forkNotice", () => {
  it("names the room that forked when this window knows it", () => {
    expect(forkNotice("Planning", "Auth deep dive")).toBe(
      '"Planning" started a new room: "Auth deep dive". It keeps the same projects and settings.',
    );
    expect(forkNotice(undefined, "Auth deep dive").startsWith("A room started")).toBe(true);
  });
});

describe("historyOnOpen", () => {
  it("takes the transcript for a room at rest", () => {
    expect(historyOnOpen([1, 2, 3], [1], false)).toEqual([1]);
    expect(historyOnOpen(undefined, [1, 2], false)).toEqual([1, 2]);
  });
  it("keeps a running turn's streamed lines when the transcript is behind them", () => {
    expect(historyOnOpen([1, 2, 3], [1], true)).toEqual([1, 2, 3]);
    expect(historyOnOpen([1, 2, 3], [], true)).toEqual([1, 2, 3]);
  });
  it("takes the transcript for a running room once it has as much or more", () => {
    expect(historyOnOpen([1], [1, 2], true)).toEqual([1, 2]);
    expect(historyOnOpen([1, 2], [3, 4], true)).toEqual([3, 4]);
    expect(historyOnOpen(undefined, [1], true)).toEqual([1]);
  });
});
