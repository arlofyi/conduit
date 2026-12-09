import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createRepoGuard, createServiceGuard, createWebGuard, preferring, serviceToolName } from "./repoGuard";

let repo: string;
let outside: string;

beforeAll(() => {
  const base = mkdtempSync(join(tmpdir(), "rooms-guard-"));
  repo = join(base, "repo");
  outside = join(base, "other-project");

  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(repo, "src", "main.ts"), "");
  writeFileSync(join(outside, "secret.ts"), "");
  symlinkSync(outside, join(repo, "linked"));
});

describe("createRepoGuard", () => {
  it("allows reads inside the repo, absolute or relative", () => {
    const guard = createRepoGuard([repo], 8);

    expect(guard.check("Read", { file_path: join(repo, "src/main.ts") })).toEqual({ allow: true });
    expect(guard.check("Read", { file_path: "src/main.ts" })).toEqual({ allow: true });
    expect(guard.check("Glob", { pattern: "src/**/*.ts" })).toEqual({ allow: true });
    expect(guard.check("Grep", { pattern: "TODO", path: "src" })).toEqual({ allow: true });
  });

  it.each([
    ["an absolute path elsewhere", "Read", () => ({ file_path: join(outside, "secret.ts") })],
    ["a climbing relative path", "Read", () => ({ file_path: "../other-project/secret.ts" })],
    ["a symlink that leaves the repo", "Read", () => ({ file_path: "linked/secret.ts" })],
    ["a glob rooted elsewhere", "Glob", () => ({ pattern: `${outside}/**/*.ts` })],
    ["a glob that climbs", "Glob", () => ({ pattern: "../**/*.ts" })],
    ["a search path elsewhere", "Grep", () => ({ pattern: "x", path: outside })],
    ["a search filter that climbs", "Grep", () => ({ pattern: "x", glob: "../other-project/*.ts" })],
  ])("denies %s", (_label, tool, input) => {
    const decision = createRepoGuard([repo], 8).check(tool, input());
    expect(decision.allow).toBe(false);
  });

  it("denies every tool that is not a read tool", () => {
    const guard = createRepoGuard([repo], 8);

    for (const tool of ["Write", "Edit", "Bash", "Agent", "WebFetch", "mcp__anything__tool"]) {
      expect(guard.check(tool, {}).allow).toBe(false);
    }
  });

  it("stops allowing reads once the budget is spent", () => {
    const guard = createRepoGuard([repo], 2);
    const read = () => guard.check("Read", { file_path: "src/main.ts" });

    expect(read().allow).toBe(true);
    expect(read().allow).toBe(true);
    expect(read()).toMatchObject({ allow: false, reason: expect.stringContaining("Answer now") });
  });

  it("does not spend budget on a denied read", () => {
    const guard = createRepoGuard([repo], 1);

    guard.check("Read", { file_path: join(outside, "secret.ts") });
    expect(guard.check("Read", { file_path: "src/main.ts" }).allow).toBe(true);
  });
});

describe("createRepoGuard for a product", () => {
  it("allows reads in every repo of the product, and takes a relative path from the first", () => {
    const guard = createRepoGuard([repo, outside], 8);

    expect(guard.check("Read", { file_path: join(outside, "secret.ts") })).toEqual({ allow: true });
    expect(guard.check("Read", { file_path: "src/main.ts" })).toEqual({ allow: true });
    expect(guard.check("Grep", { pattern: "x", path: outside })).toEqual({ allow: true });
  });

  it("still denies a folder that is in neither", () => {
    const guard = createRepoGuard([repo, outside], 8);
    expect(guard.check("Read", { file_path: "/etc/hosts" }).allow).toBe(false);
  });
});

describe("createWebGuard", () => {
  it("allows searching and fetching, up to its budget", () => {
    const guard = createWebGuard(2);

    expect(guard.check("WebSearch", { query: "tauri sidecar" }).allow).toBe(true);
    expect(guard.check("WebFetch", { url: "https://tauri.app" }).allow).toBe(true);
    expect(guard.check("WebSearch", { query: "again" })).toMatchObject({
      allow: false,
      reason: expect.stringContaining("Answer now"),
    });
  });

  it("refuses everything that would touch this machine", () => {
    const guard = createWebGuard(8);

    for (const tool of ["Read", "Glob", "Grep", "Write", "Edit", "Bash", "Agent"]) {
      expect(guard.check(tool, { file_path: "/etc/hosts" }).allow).toBe(false);
    }
  });
});

describe("the guard for a connector", () => {
  const names = [serviceToolName("linear", "list_issues"), serviceToolName("linear", "create_issue")];

  it("names a service's tools the way the model sees them", () => {
    expect(names).toEqual(["mcp__linear__list_issues", "mcp__linear__create_issue"]);
    expect(serviceToolName("monday-com", "boards.list")).toBe("mcp__monday-com__boards_list");
  });

  it("allows the tools it was given and refuses every other", () => {
    const guard = createServiceGuard([names[0]!], 5);

    expect(guard.check("mcp__linear__list_issues", {}).allow).toBe(true);
    expect(guard.check("mcp__linear__create_issue", {}).allow).toBe(false);
    expect(guard.check("Read", { file_path: "/etc/passwd" }).allow).toBe(false);
    expect(guard.check("WebFetch", { url: "https://example.com" }).allow).toBe(false);
  });

  it("stops at its budget", () => {
    const guard = createServiceGuard(names, 2);

    expect(guard.check(names[0]!, {}).allow).toBe(true);
    expect(guard.check(names[1]!, {}).allow).toBe(true);
    expect(guard.check(names[0]!, {})).toMatchObject({ allow: false });
  });
});

describe("folders inside the repo a lead may not read", () => {
  let root: string;
  let guard: ReturnType<typeof createRepoGuard>;
  const allowed = (tool: string, input: unknown) => guard.check(tool, input).allow;

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "rooms-guard-denied-")), "repo");
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "privateer"));
    mkdirSync(join(root, ".claude", "worktrees", "secret"), { recursive: true });
    mkdirSync(join(root, ".conduit-uploads"));
    symlinkSync(join(root, ".claude", "worktrees", "secret"), join(root, "link"));
  });

  const fresh = () => createRepoGuard([root], 100, [join(root, ".claude", "worktrees", "secret")]);

  it("refuses a read inside one, however the path is written", () => {
    guard = fresh();

    expect(allowed("Read", { file_path: ".claude/worktrees/secret/x.ts" })).toBe(false);
    expect(allowed("Read", { file_path: join(root, ".claude/worktrees/secret/x.ts") })).toBe(false);
    expect(allowed("Read", { file_path: "./src/../.claude/worktrees/secret/x.ts" })).toBe(false);
    expect(allowed("Read", { file_path: "link/x.ts" })).toBe(false);
  });

  it("still reads the rest of the repo, including a name that only starts the same", () => {
    guard = fresh();

    expect(allowed("Read", { file_path: "src/x.ts" })).toBe(true);
    expect(allowed("Read", { file_path: "privateer/x.ts" })).toBe(true);
    expect(allowed("Read", { file_path: ".claude/worktrees/secretive/x.ts" })).toBe(true);
  });

  it("refuses a search that starts inside one", () => {
    guard = fresh();

    expect(allowed("Grep", { pattern: "x", path: ".claude/worktrees/secret" })).toBe(false);
    expect(allowed("Glob", { pattern: ".claude/worktrees/secret/**/*.ts" })).toBe(false);
    expect(allowed("Grep", { pattern: "x", path: "link" })).toBe(false);
  });

  it("refuses a search wide enough to cover one, and says to narrow it", () => {
    guard = fresh();

    for (const [tool, input] of [
      ["Grep", { pattern: "x" }],
      ["Grep", { pattern: "x", path: "." }],
      ["Grep", { pattern: "x", path: ".claude" }],
      ["Glob", { pattern: "**/*.ts" }],
      ["Glob", { pattern: "*.ts", path: root }],
    ] as const) {
      const decision = guard.check(tool, input);
      expect(decision.allow, JSON.stringify(input)).toBe(false);
      expect(decision.allow === false && decision.reason).toMatch(/narrow|inside one folder/i);
    }
  });

  it("lets a search run in a folder that holds none", () => {
    guard = fresh();

    expect(allowed("Grep", { pattern: "x", path: "src" })).toBe(true);
    expect(allowed("Glob", { pattern: "src/**/*.ts" })).toBe(true);
  });

  it("searches the whole repo when nothing is denied", () => {
    guard = createRepoGuard([root], 100);

    expect(allowed("Grep", { pattern: "x" })).toBe(true);
    expect(allowed("Glob", { pattern: "**/*.ts" })).toBe(true);
  });

  it("never reads what a phone attached to a session", () => {
    guard = createRepoGuard([root], 100);

    expect(allowed("Read", { file_path: ".conduit-uploads/photo.png" })).toBe(false);
    expect(allowed("Grep", { pattern: "x", path: ".conduit-uploads" })).toBe(false);
  });

  it("does not spend a read on a call it refused", () => {
    guard = createRepoGuard([root], 1, [join(root, ".claude", "worktrees", "secret")]);

    expect(allowed("Read", { file_path: "link/x.ts" })).toBe(false);
    expect(allowed("Read", { file_path: "src/x.ts" })).toBe(true);
  });
});

describe("preferring one tool to another", () => {
  const inner = { check: () => ({ allow: true }) as const };
  const say = "Use browser_open.";

  it("sends the first call elsewhere, once, and lets the next through", () => {
    const guard = preferring(inner, [{ of: "WebFetch", say }]);

    expect(guard.check("WebFetch", {})).toEqual({ allow: false, reason: say });
    // The other tool may not have worked for that page. Asked again, it is the agent's call.
    expect(guard.check("WebFetch", {})).toEqual({ allow: true });
  });

  it("leaves every other tool, and a turn with nothing preferred, to the guard it wraps", () => {
    expect(preferring(inner, [{ of: "WebFetch", say }]).check("WebSearch", {})).toEqual({ allow: true });
    expect(preferring(inner, []).check("WebFetch", {})).toEqual({ allow: true });
  });

  it("never lets through what the guard it wraps refuses", () => {
    const closed = { check: () => ({ allow: false, reason: "no" }) as const };
    const guard = preferring(closed, [{ of: "WebFetch", say }]);
    guard.check("WebFetch", {});
    expect(guard.check("WebFetch", {})).toEqual({ allow: false, reason: "no" });
  });
});
