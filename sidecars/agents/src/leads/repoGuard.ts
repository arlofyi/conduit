import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Decides, for every tool call a lead makes, whether it may run.
 *
 * A lead may read its own repo and nothing else (invariant I8, R-ROOM-11).
 * A product's lead has several: the repos you put under that product.
 * The Agent SDK is already told to offer only read tools and to deny anything
 * that would prompt. This guard is the layer that does not depend on those
 * settings: it sees the actual path of every call and denies any that leaves
 * the project, and it enforces the read budget (R-LEAD-16).
 */

export type GuardDecision = { allow: true } | { allow: false; reason: string };

/** Decides whether one tool call may run. Every wake has exactly one. */
export interface ToolGuard {
  check(toolName: string, toolInput: unknown): GuardDecision;
}

export type RepoGuard = ToolGuard;

export const READ_TOOLS = ["Read", "Glob", "Grep"] as const;

const ALLOW: GuardDecision = { allow: true };

/** Where Conduit keeps files a phone attached to a session. Never a lead's to read. */
export const UPLOADS_DIR = ".conduit-uploads";

/**
 * `roots` are the folders that may be read. A relative path is taken from the first.
 *
 * `denied` are folders INSIDE the roots that may not be read: inside Conduit, the
 * worktrees of private sessions, which live under the project's own folder. Two rules
 * keep them out, because a search reads everything beneath where it starts:
 * a call may not name a path inside one, and a Glob or Grep may not start from a folder
 * that contains one. The second costs a lead its whole-repo search while a private
 * session exists, and it is told to search a narrower folder instead.
 */
export function createRepoGuard(
  roots: readonly [string, ...string[]],
  maxReads: number,
  denied: readonly string[] = [],
): RepoGuard {
  const allowed = roots.map(canonical);
  const home = allowed[0]!;
  const off = denied.map(canonical);
  const uploads = allowed.map((root) => resolve(root, UPLOADS_DIR));
  let reads = 0;

  const targetOf = (path: string) => canonical(isAbsolute(path) ? path : resolve(home, path));
  const isAllowed = (path: string) => allowed.some((root) => isInside(root, targetOf(path)));
  const isHidden = (path: string) => [...off, ...uploads].some((folder) => isInside(folder, targetOf(path)));

  return {
    check(toolName, toolInput) {
      if (!isReadTool(toolName)) {
        return deny(`${toolName} is not available. You can only read files in ${yours(roots)}.`);
      }

      const paths = pathsIn(toolName, toolInput);
      const escaped = paths.find((path) => !isAllowed(path));
      if (escaped !== undefined) {
        return deny(`${escaped} is outside ${yours(roots)}. You cannot read it.`);
      }

      const hidden = paths.find(isHidden);
      if (hidden !== undefined) {
        return deny(`${hidden} cannot be read.`);
      }

      if (toolName !== "Read" && off.length > 0) {
        // A search with no folder named starts from the repo itself.
        const starts = paths.length > 0 ? paths.map(targetOf) : [home];
        if (starts.some((start) => off.some((folder) => isInside(start, folder)))) {
          return deny(
            "That search is too wide: it covers folders you cannot read. " +
              "Search inside one folder of the repo instead, such as src.",
          );
        }
      }

      reads += 1;
      if (reads > maxReads) {
        return deny(
          `You have used all ${maxReads} of your reads. Answer now with what you know, ` +
            "and say what you would still need to look into.",
        );
      }

      return ALLOW;
    },
  };
}

function yours(roots: readonly string[]): string {
  return roots.length === 1 ? "your own repo" : "your product's repos";
}

function deny(reason: string): GuardDecision {
  return { allow: false, reason };
}

function isReadTool(name: string): name is (typeof READ_TOOLS)[number] {
  return (READ_TOOLS as readonly string[]).includes(name);
}

/** Every filesystem location a tool call would touch. */
function pathsIn(toolName: (typeof READ_TOOLS)[number], toolInput: unknown): string[] {
  const input = (toolInput ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof input[key] === "string" ? [input[key] as string] : []);

  switch (toolName) {
    case "Read":
      return text("file_path");
    case "Glob":
      // A glob pattern can itself be absolute or climb with "..".
      return [...text("path"), ...text("pattern").map(staticPrefix)];
    case "Grep":
      return [...text("path"), ...text("glob").map(staticPrefix)];
  }
}

/** The directory part of a glob before its first wildcard: "../other/**" gives "../other". */
function staticPrefix(pattern: string): string {
  const firstWildcard = pattern.search(/[*?[{]/);
  const fixed = firstWildcard === -1 ? pattern : pattern.slice(0, firstWildcard);
  const lastSlash = fixed.lastIndexOf("/");
  return lastSlash === -1 ? "." : fixed.slice(0, lastSlash) || "/";
}

/** `target` is already canonical. */
function isInside(root: string, target: string): boolean {
  const fromRoot = relative(root, target);
  return fromRoot === "" || (!fromRoot.startsWith(`..${sep}`) && fromRoot !== ".." && !isAbsolute(fromRoot));
}

/**
 * Resolves symlinks so a link inside the repo cannot point a read outside it.
 *
 * A path that does not exist yet is resolved as far as it does exist: the deepest folder
 * that is there is made real and the rest is added back. Taking the whole path as written
 * would let `link/new-file` pass as a path under the repo when `link` leads elsewhere.
 */
function canonical(path: string): string {
  const full = resolve(path);
  let existing = full;
  const missing: string[] = [];

  for (;;) {
    try {
      return resolve(realpathSync(existing), ...missing);
    } catch {
      const parent = dirname(existing);
      if (parent === existing) return full;
      missing.unshift(basename(existing));
      existing = parent;
    }
  }
}

// ---- App tools: asking a lead, reading a brief ----

/**
 * Lets a wake call the app tools it was given, up to a budget of their own,
 * and leaves every other call to the guard for its repo or the web.
 * `names` are the tools' names as the runtime presents them to the model.
 */
export function allowingAppTools(guard: ToolGuard, names: readonly string[], maxCalls: number): ToolGuard {
  let calls = 0;

  return {
    check(toolName, toolInput) {
      if (!names.includes(toolName)) return guard.check(toolName, toolInput);

      calls += 1;
      return calls > maxCalls
        ? deny(`You have used all ${maxCalls} of your calls to Rooms. Answer now with what you have.`)
        : ALLOW;
    },
  };
}

// ---- One outside tool server: Conduit's fleet tools, for a project's Lead ----

/** How the runtime names a tool of an outside server to the model. */
export const outsideToolPrefix = (server: string) => `mcp__${server}__`;

/**
 * Lets a wake call the tools of one outside server, up to a budget of their own, and
 * leaves every other call to `guard`. The server decides what each tool may do; this
 * only bounds how many times it is asked, and keeps any other server's tools out.
 */
export function allowingOutside(guard: ToolGuard, server: string, maxCalls: number): ToolGuard {
  const prefix = outsideToolPrefix(server);
  let calls = 0;

  return {
    check(toolName, toolInput) {
      if (!toolName.startsWith(prefix)) return guard.check(toolName, toolInput);

      calls += 1;
      return calls > maxCalls
        ? deny(`You have used all ${maxCalls} of your calls to Conduit for this reply. Answer now with what you have.`)
        : ALLOW;
    },
  };
}

// ---- One tool in place of another, for a turn ----

/**
 * Sends the first call to each of `preferred` elsewhere, once. A tool's description can
 * say "use me and not WebFetch" and go unread: the model reaches for the tool it knows.
 * This is the same request made where it cannot be missed. Only once, because the other
 * tool may not manage that page, and then the choice is the agent's again. It never
 * allows anything the guard it wraps refuses.
 */
export function preferring(guard: ToolGuard, preferred: readonly { of: string; say: string }[]): ToolGuard {
  const waiting = new Map(preferred.map(({ of, say }) => [of, say]));

  return {
    check(toolName, toolInput) {
      const say = waiting.get(toolName);
      if (say === undefined) return guard.check(toolName, toolInput);

      waiting.delete(toolName);
      return deny(say);
    },
  };
}

// ---- Hired agents: the web, and nothing on this machine ----

export const WEB_TOOLS = ["WebSearch", "WebFetch"] as const;

/**
 * The guard for a hired agent. It has no repo, so the only tools it may use
 * are web search and fetching a page, up to a budget. Anything that would
 * touch this machine is refused.
 */
export function createWebGuard(maxCalls: number): ToolGuard {
  let calls = 0;

  return {
    check(toolName) {
      if (!(WEB_TOOLS as readonly string[]).includes(toolName)) {
        return deny(`${toolName} is not available. You can search the web and read pages, and nothing else.`);
      }

      calls += 1;
      if (calls > maxCalls) {
        return deny(
          `You have used all ${maxCalls} of your web lookups. Answer now with what you found, ` +
            "and say what you would still need to check.",
        );
      }

      return ALLOW;
    },
  };
}

// ---- Connectors: one service's tools, and nothing on this machine ----

/** How a service's tool is named to the model: mcp__linear__create_issue. */
export function serviceToolName(service: string, tool: string): string {
  const plain = (text: string) => text.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `mcp__${plain(service)}__${plain(tool)}`;
}

/**
 * The guard for a connector. `names` are the tools it may call this wake, as
 * the model sees them. A connector asked by another agent is given only the
 * ones that change nothing, so a tool missing from the list is refused here
 * even though the service would have run it.
 */
export function createServiceGuard(names: readonly string[], maxCalls: number): ToolGuard {
  let calls = 0;

  return {
    check(toolName) {
      if (!names.includes(toolName)) {
        return deny(`${toolName} is not available to you right now. Use the tools you were given, or say what you could not do.`);
      }

      calls += 1;
      if (calls > maxCalls) {
        return deny(
          `You have used all ${maxCalls} of your calls. Answer now: say what you did, ` +
            "and what is still left to do.",
        );
      }

      return ALLOW;
    },
  };
}
