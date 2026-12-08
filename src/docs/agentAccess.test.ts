import { describe, expect, it } from "vitest";
import { accessSummary, ago, writeLine, NO_ACCESS, projectAllowed, pruned, readAccess, withAllProjects, withProject } from "./agentAccess";

describe("agent access", () => {
  it("reads anything unexpected as off", () => {
    expect(readAccess(null)).toEqual(NO_ACCESS);
    expect(readAccess({ allProjects: "yes", projectIds: ["a", 3], rootChat: "everything", hiredAgents: "read" })).toEqual({
      allProjects: false,
      projectIds: ["a"],
      rootChat: "off",
      hiredAgents: "read",
    });
  });

  it("switches one project without touching the others", () => {
    let a = withProject(NO_ACCESS, "p1", true);
    a = withProject(a, "p2", true);
    a = withProject(a, "p1", true);
    expect(a.projectIds).toEqual(["p2", "p1"]);
    expect(projectAllowed(a, "p1")).toBe(true);
    expect(projectAllowed(withProject(a, "p1", false), "p1")).toBe(false);
    expect(projectAllowed(a, "p3")).toBe(false);
  });

  it("keeps today's projects on when every project is turned off", () => {
    const all = withAllProjects(NO_ACCESS, true, ["p1", "p2"]);
    expect(projectAllowed(all, "later")).toBe(true);
    const some = withAllProjects(all, false, ["p1", "p2"]);
    expect(some.allProjects).toBe(false);
    expect(some.projectIds).toEqual(["p1", "p2"]);
    // Already off: the chosen list is not replaced.
    expect(withAllProjects({ ...NO_ACCESS, projectIds: ["p1"] }, false, ["p1", "p2"]).projectIds).toEqual(["p1"]);
  });

  it("drops projects that are gone", () => {
    expect(pruned({ ...NO_ACCESS, projectIds: ["p1", "gone"] }, ["p1"]).projectIds).toEqual(["p1"]);
  });

  it("says who can reach the notes", () => {
    expect(accessSummary(NO_ACCESS, 4)).toBe("No agent can use your notes.");
    expect(accessSummary({ allProjects: false, projectIds: ["a"], rootChat: "read", hiredAgents: "write" }, 4)).toBe(
      "Can use your notes: sessions in 1 project, root chats (read), hired agents (read and write).",
    );
    expect(accessSummary({ ...NO_ACCESS, allProjects: true }, 4)).toBe("Can use your notes: sessions in every project.");
  });

  it("words an agent's write", () => {
    expect(writeLine({ who: "agent: Planner", tool: "vault_write", path: "Plans/Roadmap.md" })).toBe("Planner rewrote Roadmap");
    expect(writeLine({ who: "chat: Research", tool: "vault_create", path: "New.md" })).toBe("Research created New");
    expect(writeLine({ who: "Fix login (Conduit)", tool: "vault_append", path: "Log.md" })).toBe("Fix login (Conduit) added to Log");
    expect(writeLine({ who: "you", tool: "restore", path: "Log.md" })).toBe("You restored Log");
    expect(writeLine({ who: "", tool: "other", path: "x.md" })).toBe("An agent changed x");
  });

  it("says how long ago", () => {
    const now = 10_000_000_000;
    expect(ago(now - 5_000, now)).toBe("just now");
    expect(ago(now - 125_000, now)).toBe("2 min ago");
    expect(ago(now - 3 * 3600_000, now)).toBe("3 h ago");
    expect(ago(now + 5_000, now)).toBe("just now");
  });
});
