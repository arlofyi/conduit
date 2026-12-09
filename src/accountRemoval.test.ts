import { describe, expect, it } from "vitest";
import { accountRemovalPrompt, accountUse } from "./accountRemoval";

describe("who uses an account", () => {
  const projects = [
    {
      defaultAccounts: { claude: "work" },
      sessions: [
        { agent: "claude", accountId: "work" }, // pinned
        { agent: "claude" }, // through the project default
        { agent: "claude", accountId: "home" }, // pinned elsewhere
        { agent: "codex" }, // another agent
      ],
    },
    { sessions: [{ agent: "antigravity" }, { agent: "claude" }] },
  ];
  it("counts pins, defaults and rooms apart", () => {
    expect(accountUse("work", projects, { antigravity: "work" }, [{ accountId: "work" }, {}])).toEqual({
      pinned: 1,
      byDefault: 2,
      rooms: 1,
    });
  });
  it("lets a project default beat the global one", () => {
    expect(accountUse("home", projects, { claude: "home" }, []).byDefault).toBe(1);
  });
});

describe("the removal confirm", () => {
  it("says nothing on disk is deleted", () => {
    expect(accountRemovalPrompt("Work", { pinned: 0, byDefault: 0, rooms: 0 })).toBe(
      'Remove the account "Work" from Conduit?\n\nIts folder and its login are left as they are.',
    );
  });
  it("says what happens to the sessions and rooms on it", () => {
    const text = accountRemovalPrompt("Work", { pinned: 1, byDefault: 2, rooms: 1 });
    expect(text).toContain("3 sessions use it. They go back to the default account");
    expect(text).toContain("1 room keeps its history there and will open empty.");
    expect(text).toContain("A Claude session's conversation is copied there");
    expect(accountRemovalPrompt("Work", { pinned: 1, byDefault: 0, rooms: 0 })).toContain(
      "1 session uses it. It goes back to the default account.",
    );
  });
});
