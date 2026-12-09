import { describe, expect, it } from "vitest";
import {
  accountOf,
  accountOptionLabel,
  carriedNotice,
  missingInUse,
  missingNotice,
  newlyMissing,
} from "./accountHealth";

const projects = [
  {
    defaultAccounts: { claude: "work" },
    sessions: [{ agent: "claude" }, { agent: "claude", accountId: "home" }, { agent: "codex" }],
  },
  { sessions: [{ agent: "claude" }] },
];

describe("accountOf", () => {
  it("resolves pin, then project default, then global default", () => {
    expect(accountOf(projects[0].sessions[1], projects[0], { claude: "g" })).toBe("home");
    expect(accountOf(projects[0].sessions[0], projects[0], { claude: "g" })).toBe("work");
    expect(accountOf(projects[1].sessions[0], projects[1], { claude: "g" })).toBe("g");
    expect(accountOf(projects[0].sessions[2], projects[0], { claude: "g" })).toBeNull();
  });
});

describe("missing accounts", () => {
  it("reports only the missing accounts some session resolves to", () => {
    expect(missingInUse(["work", "spare"], projects, {})).toEqual(["work"]);
    expect(missingInUse(["g"], projects, { claude: "g" })).toEqual(["g"]);
    expect(missingInUse([], projects, { claude: "g" })).toEqual([]);
  });
  it("warns once per account, not on every recheck", () => {
    expect(newlyMissing([], ["work"])).toEqual(["work"]);
    expect(newlyMissing(["work"], ["work"])).toEqual([]);
    expect(newlyMissing(["work"], ["work", "home"])).toEqual(["home"]);
  });
  it("names the accounts and says where their sessions run", () => {
    expect(missingNotice(["Work"])).toContain('account "Work" was not found');
    expect(missingNotice(["Work"])).toContain("normal login");
    expect(missingNotice(["Work", "Home"])).toContain('"Work", "Home"');
  });
  it("marks a missing account in a picker", () => {
    expect(accountOptionLabel("Work", true)).toBe("Work (folder not found)");
    expect(accountOptionLabel("Work", false)).toBe("Work");
  });
});

describe("carriedNotice", () => {
  it("is silent when nothing moved, and counts what did", () => {
    expect(carriedNotice(0)).toBeNull();
    expect(carriedNotice(1)?.body.startsWith("1 conversation was copied")).toBe(true);
    expect(carriedNotice(3)?.body.startsWith("3 conversations were copied")).toBe(true);
    expect(carriedNotice(3)?.kind).toBe("info");
  });
  it("says a failed change failed", () => {
    expect(carriedNotice(null)).toEqual({
      body: "That account change could not be saved.",
      kind: "error",
    });
  });
});
