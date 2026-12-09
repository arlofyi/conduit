import { describe, expect, it } from "vitest";
import {
  accessIsEmpty,
  accessLabel,
  askSecondsLeft,
  clock,
  draftFromNode,
  draftOf,
  draftProblem,
  emptyDraft,
  isMachineHost,
  isMachineUser,
  machineNameFrom,
  projectMatches,
  runOutcome,
  runSender,
  signInLabel,
  whereLabel,
  type Machine,
} from "./machines";

const machine = (over: Partial<Machine> = {}): Machine => ({
  id: "m1",
  name: "workshop",
  host: "workshop.tail1.ts.net",
  user: "",
  port: null,
  signIn: "own",
  keyPath: null,
  askFirst: false,
  allProjects: false,
  projectIds: [],
  createdAt: 0,
  hasPassword: false,
  ...over,
});

describe("machineNameFrom", () => {
  // The same cases as the Rust test `names_become_typeable`: the two must agree.
  it("makes a name an agent can type back", () => {
    expect(machineNameFrom("My Workshop Mac")).toBe("my-workshop-mac");
    expect(machineNameFrom("  --db_01!! ")).toBe("db-01");
    expect(machineNameFrom("!!!")).toBe("");
  });

  it("keeps it short and never ends on a dash", () => {
    const long = machineNameFrom("a ".repeat(60));
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith("-")).toBe(false);
  });
});

describe("host and user", () => {
  it("takes what ssh can reach", () => {
    expect(isMachineHost("arlo-workshop.tail1234.ts.net")).toBe(true);
    expect(isMachineHost("10.0.4.12")).toBe(true);
    expect(isMachineHost("fd7a:115c::1")).toBe(true);
    expect(isMachineUser("")).toBe(true);
    expect(isMachineUser("deploy_1")).toBe(true);
  });

  it("never takes something ssh could read as an option", () => {
    for (const bad of ["", "-oProxyCommand=x", "a b", "a;b", "host/x", ".x", "a@b"]) expect(isMachineHost(bad)).toBe(false);
    for (const bad of ["-l", "a b", "root@x", "a;b"]) expect(isMachineUser(bad)).toBe(false);
  });
});

describe("draftProblem", () => {
  const ok = { ...emptyDraft(), name: "Box", host: "box.example" };

  it("passes a complete draft", () => {
    expect(draftProblem(ok, [], null)).toBeNull();
  });

  it("names the first thing wrong", () => {
    expect(draftProblem({ ...ok, name: "!!" }, [], null)).toMatch(/Name/);
    expect(draftProblem({ ...ok, host: " " }, [], null)).toMatch(/Address needed/);
    expect(draftProblem({ ...ok, host: "-oX" }, [], null)).toMatch(/Address has/);
    expect(draftProblem({ ...ok, user: "a b" }, [], null)).toMatch(/User/);
    expect(draftProblem({ ...ok, port: 0 }, [], null)).toMatch(/Port/);
    expect(draftProblem({ ...ok, port: 70_000 }, [], null)).toMatch(/Port/);
    expect(draftProblem({ ...ok, signIn: "key", keyPath: " " }, [], null)).toMatch(/Key file/);
  });

  it("refuses a name another machine has, and allows a machine its own", () => {
    const others = [{ id: "m1", name: "box" }];
    expect(draftProblem(ok, others, null)).toMatch(/already exists/);
    expect(draftProblem(ok, others, "m1")).toBeNull();
  });
});

describe("drafts", () => {
  it("a new machine asks first and is for every project", () => {
    expect(emptyDraft().askFirst).toBe(true);
    expect(emptyDraft().allProjects).toBe(true);
    expect(emptyDraft().projectIds).toEqual([]);
  });

  it("a tailnet computer is taken by its full name", () => {
    const draft = draftFromNode({ name: "Arlo Workshop", dnsName: "arlo-workshop.tail1.ts.net", address: "100.64.0.2", os: "linux", online: true, tailscaleSsh: true });
    expect(draft.name).toBe("arlo-workshop");
    expect(draft.host).toBe("arlo-workshop.tail1.ts.net");
    expect(draft.signIn).toBe("own");
  });

  it("falls back to the address when a node has no name", () => {
    const draft = draftFromNode({ name: "", dnsName: "", address: "100.64.0.9", os: "", online: false, tailscaleSsh: false });
    expect(draft.host).toBe("100.64.0.9");
    expect(draft.name).toBe("100-64-0-9");
  });

  it("editing never shares the machine's own list", () => {
    const m = machine({ projectIds: ["p1"] });
    const draft = draftOf(m);
    draft.projectIds.push("p2");
    expect(m.projectIds).toEqual(["p1"]);
  });
});

describe("labels", () => {
  it("says where a machine is", () => {
    expect(whereLabel(machine())).toBe("workshop.tail1.ts.net");
    expect(whereLabel(machine({ user: "deploy", host: "10.0.4.12", port: 2222 }))).toBe("deploy at 10.0.4.12, port 2222");
  });

  it("says how it signs in, and when a password is missing", () => {
    expect(signInLabel(machine())).toBe("ssh default");
    expect(signInLabel(machine({ signIn: "key" }))).toBe("Key file");
    expect(signInLabel(machine({ signIn: "password", hasPassword: true }))).toBe("Password");
    expect(signInLabel(machine({ signIn: "password" }))).toBe("No password saved");
  });

  it("says who may use it, ignoring projects that are gone", () => {
    const names = { p1: "conduit", p2: "arlo" };
    expect(accessLabel(machine(), names)).toBe("No projects");
    expect(accessLabel(machine({ allProjects: true, projectIds: ["p1"] }), names)).toBe("All projects");
    expect(accessLabel(machine({ projectIds: ["p1", "gone"] }), names)).toBe("conduit");
    expect(accessLabel(machine({ projectIds: ["p1", "p2"] }), names)).toBe("2 projects");
  });

  it("dims the access badge only when no project can use the machine", () => {
    const names = { p1: "conduit" };
    expect(accessIsEmpty(machine(), names)).toBe(true);
    expect(accessIsEmpty(machine({ projectIds: ["gone"] }), names)).toBe(true);
    expect(accessIsEmpty(machine({ projectIds: ["p1"] }), names)).toBe(false);
    // Open to every project: no ids are stored, and it is not unused.
    expect(accessIsEmpty(machine({ allProjects: true, projectIds: [] }), names)).toBe(false);
  });

  it("says how a command ended", () => {
    expect(runOutcome({ state: "done", exitCode: 0 })).toEqual({ label: "Exit 0", tone: "ok" });
    expect(runOutcome({ state: "done", exitCode: 3 })).toEqual({ label: "Exit 3", tone: "bad" });
    expect(runOutcome({ state: "refused", exitCode: null }).label).toBe("Not run");
    expect(runOutcome({ state: "failed", exitCode: null }).label).toBe("Did not finish");
    expect(runOutcome({ state: "waiting", exitCode: null }).tone).toBe("wait");
  });

  it("says who sent a command", () => {
    const projects = { p1: "conduit" };
    const sessions = { s1: "fix-login" };
    expect(runSender({ sessionId: null, projectId: null }, projects, sessions)).toBe("You");
    expect(runSender({ sessionId: "s1", projectId: "p1" }, projects, sessions)).toBe("conduit / fix-login");
    expect(runSender({ sessionId: "s9", projectId: "p1" }, projects, sessions)).toBe("conduit / a closed session");
  });
});

describe("the ask clock", () => {
  it("counts down from five minutes and stops at zero", () => {
    expect(askSecondsLeft({ startedAt: 1_000 }, 1_000)).toBe(300);
    expect(askSecondsLeft({ startedAt: 1_000 }, 54_000)).toBe(247);
    expect(askSecondsLeft({ startedAt: 1_000 }, 999_000)).toBe(0);
    expect(clock(247)).toBe("4:07");
    expect(clock(0)).toBe("0:00");
  });
});

describe("projectMatches", () => {
  const projects = [
    { id: "a", name: "conduit" },
    { id: "b", name: "baby-arlo" },
    { id: "c", name: "Arlo" },
    { id: "d", name: "arlo-spark" },
  ];

  it("offers what is not picked yet, names that start with the text first", () => {
    expect(projectMatches(projects, ["d"], "ARL").map((p) => p.id)).toEqual(["c", "b"]);
  });

  it("offers everything unpicked for an empty search, and no more than the limit", () => {
    expect(projectMatches(projects, [], "").length).toBe(4);
    expect(projectMatches(projects, [], "", 2).length).toBe(2);
  });
});
