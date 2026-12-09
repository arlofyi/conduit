import { describe, expect, it } from "vitest";
// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts).
import { readFileSync } from "node:fs";
import { MAX_TOOLS, FULL_NAME_MAX } from "./tools";
import { NO_SERVICE, SEND_MAX_BYTES } from "./service";

/**
 * The plugin-writing manual (`conduit-plugins` skill) is read by an agent that follows it
 * literally, so a name it teaches that the API does not have is a plugin that throws on
 * load. This ties the manual to `conduit.d.ts`, the author-facing mirror of `plugin.ts` and
 * `api.ts`, in both directions: everything it names exists, and every `add…` extension
 * point and every app event is taught.
 *
 * Paths are relative to the repository root, where vitest runs (as the seam tests do).
 */

const SKILL_PATH = "src-tauri/resources/conduit-plugin/skills/conduit-plugins/SKILL.md";
const DTS_PATH = "src/plugins/app/conduit.d.ts";
const RUST = {
  native: "src-tauri/src/plugin_native.rs",
  proc: "src-tauri/src/plugin_proc.rs",
  net: "src-tauri/src/plugin_net.rs",
  plugins: "src-tauri/src/plugins.rs",
  mcp: "src-tauri/src/plugin_mcp.rs",
  agent: "src-tauri/src/plugin_agent.rs",
  files: "src-tauri/src/plugin_files.rs",
  service: "src-tauri/src/plugin_service.rs",
  git: "src-tauri/src/plugin_git.rs",
} as const;
/** Where the frontend's tool handler timeout lives (it imports the store, so it is read as text). */
const INDEX_PATH = "src/plugins/index.ts";
/** The heading of the manual's agents part; it runs to the next `## ` heading. */
const AGENTS_HEADING = "## Giving agents skills, servers and tools";
/** The heading of the manual's native part; it runs to the next `## ` heading. */
const NATIVE_HEADING = "## Your computer: files, programs, the network and secrets";

const read = (p: string): string => readFileSync(p, "utf8") as string;

/** The names in the manual that look like members of the plugin API. */
const MEMBER = "add[A-Z]\\w*|openPage|loadData|saveData|registerEvent|register|onload|onunload";
const API_MEMBER = new RegExp(`\\b(${MEMBER})\\b`, "g");
const IS_MEMBER = new RegExp(`^(?:${MEMBER})$`);

/** Fenced code blocks, and the text with them blanked out. */
function splitFences(md: string): { fences: string[]; prose: string } {
  const fences: string[] = [];
  const prose = md.replace(/^```[^\n]*\n([\s\S]*?)^```[ \t]*$/gm, (_m, body: string) => {
    fences.push(body);
    return "";
  });
  return { fences, prose };
}

/** Inline code spans in prose (fences already removed). */
function inlineSpans(prose: string): string[] {
  return Array.from(prose.matchAll(/`([^`\n]+)`/g), (m) => m[1]);
}

/** Every member and field name `conduit.d.ts` declares (methods, properties, fields). */
function declaredNames(dts: string): Set<string> {
  const out = new Set<string>();
  for (const m of dts.matchAll(/^\s*(?:readonly\s+)?(?:get\s+)?([A-Za-z_]\w*)\s*[?]?\s*[(<:]/gm)) out.add(m[1]);
  return out;
}

/** The `add…` methods declared on the `Plugin` class. */
function addMethods(dts: string): string[] {
  const cls = /export class Plugin \{([\s\S]*?)^\s{2}\}/m.exec(dts);
  if (!cls) throw new Error("no `export class Plugin` in conduit.d.ts");
  return Array.from(cls[1].matchAll(/^\s*(add[A-Z]\w*)\s*\(/gm), (m) => m[1]);
}

/** The event names in `AppEventName`. */
function eventNames(dts: string): string[] {
  const t = /export type AppEventName\s*=([\s\S]*?);/.exec(dts);
  if (!t) throw new Error("no `AppEventName` in conduit.d.ts");
  return Array.from(t[1].matchAll(/"([^"]+)"/g), (m) => m[1]);
}

describe("the conduit-plugins manual", () => {
  const skill = read(SKILL_PATH);
  const dts = read(DTS_PATH);
  const { fences, prose } = splitFences(skill);
  const spans = inlineSpans(prose);

  it("names only API members that conduit.d.ts declares", () => {
    const declared = declaredNames(dts);
    const named = new Set<string>();
    for (const s of spans) for (const m of s.matchAll(API_MEMBER)) named.add(m[1]);
    // In code samples, a call or definition: `this.addPage(`, `async onload(`.
    for (const f of fences) {
      for (const m of f.matchAll(/(?:\.|^\s*(?:async\s+)?)([A-Za-z_]\w*)\s*\(/gm)) {
        if (IS_MEMBER.test(m[1])) named.add(m[1]);
      }
    }
    expect(named.size).toBeGreaterThan(5);
    const missing = [...named].filter((n) => !declared.has(n));
    expect(missing).toEqual([]);
  });

  it("teaches every add… method the Plugin class declares", () => {
    const adds = addMethods(dts);
    expect(adds.length).toBeGreaterThan(5);
    const untaught = adds.filter((n) => !spans.some((s) => new RegExp(`\\b${n}\\b`).test(s)));
    expect(untaught).toEqual([]);
  });

  it("names every app event", () => {
    const events = eventNames(dts);
    expect(events.length).toBeGreaterThan(5);
    const unnamed = events.filter((e) => !spans.includes(e));
    expect(unnamed).toEqual([]);
  });

  it("states the plugin id rule that plugins.rs enforces, with examples the rule agrees with", () => {
    // A TS mirror of `is_valid_id` (src-tauri/src/plugins.rs): lowercase letters, digits,
    // `.` and `-`, first and last character a letter or digit. A folder that fails it is
    // silently not listed, so the manual must state it exactly.
    const isValidId = (id: string): boolean => /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(id);
    expect(skill).toContain("`my-notes` is valid; `My_Notes` is not");
    expect(isValidId("my-notes")).toBe(true);
    expect(isValidId("My_Notes")).toBe(false);
    expect(skill).toContain("does not appear in Settings, Plugins");
  });
});

// ---- The native part: `app.fs`, `exec`, `spawn`, `http`, `secrets`, `paths` ----

/** The body of the `{ ... }` that follows the first match of `start`, braces balanced. */
function braced(src: string, start: RegExp): string {
  const m = start.exec(src);
  if (!m) throw new Error(`no ${start} in conduit.d.ts`);
  let i = src.indexOf("{", m.index + m[0].length - 1);
  const from = i + 1;
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(from, i);
  }
  throw new Error(`unbalanced braces after ${start}`);
}

/** Method names declared at the top level of an interface or object-type body. */
function methodsIn(body: string): string[] {
  let depth = 0;
  const out: string[] = [];
  for (const line of body.split("\n")) {
    const m = depth === 0 ? /^\s*([A-Za-z_]\w*)\s*[<(]/.exec(line) : null;
    if (m) out.push(m[1]);
    for (const c of line) {
      if (c === "{") depth++;
      else if (c === "}") depth--;
    }
  }
  return out;
}

/** Every native member `conduit.d.ts` declares, qualified as the manual writes it. */
function declaredNative(dts: string): string[] {
  const app = braced(dts, /export interface App \{/);
  const out: string[] = [];
  for (const group of ["fs", "http", "secrets"]) {
    for (const m of methodsIn(braced(app, new RegExp(`^\\s*${group}:\\s*\\{`, "m")))) out.push(`${group}.${m}`);
  }
  for (const m of ["paths", "exec", "spawn"]) if (methodsIn(app).includes(m)) out.push(m);
  for (const m of methodsIn(braced(dts, /export interface SpawnHandle \{/))) out.push(`handle.${m}`);
  return out.sort();
}

/** What the manual's native part teaches, in the same qualified form. */
const TAUGHT_NATIVE = [
  "fs.readText", "fs.readBytes", "fs.writeText", "fs.writeBytes", "fs.list", "fs.stat", "fs.mkdir", "fs.remove",
  "exec", "spawn", "http.fetch", "secrets.get", "secrets.set", "secrets.delete", "paths",
  "handle.write", "handle.end", "handle.kill", "handle.onStdout", "handle.onStderr", "handle.onExit",
].sort();

/** `pub const NAME: T = <expr>;` evaluated, where expr is a product of integer literals. */
function rustConst(src: string, name: string): number {
  const m = new RegExp(`pub const ${name}: [^=]+= ([^;]+);`).exec(src);
  if (!m) throw new Error(`no pub const ${name}`);
  return m[1].split("*").reduce((acc, part) => {
    const lit = part.trim().replace(/_/g, "");
    if (!/^\d+$/.test(lit)) throw new Error(`${name}: cannot evaluate ${m[1]}`);
    return acc * Number(lit);
  }, 1);
}

/** The number on a limits line, in bytes, milliseconds or a plain count. */
function lineValue(line: string): number {
  const m = /(\d+(?:\.\d+)?)\s*(MiB|KiB|ms|s)?\b/.exec(line);
  if (!m) throw new Error(`no number on the limits line: ${line}`);
  const n = Number(m[1]);
  const scale: Record<string, number> = { MiB: 1024 * 1024, KiB: 1024, ms: 1, s: 1000 };
  return n * (m[2] ? scale[m[2]] : 1);
}

describe("the conduit-plugins manual, native part", () => {
  const skill = read(SKILL_PATH);
  const dts = read(DTS_PATH);
  const at = skill.indexOf(NATIVE_HEADING);
  const rest = at < 0 ? "" : skill.slice(at + NATIVE_HEADING.length);
  const next = rest.search(/^## /m);
  const native = next < 0 ? rest : rest.slice(0, next);

  it("has a native part", () => {
    expect(at).toBeGreaterThan(0);
    expect(native.length).toBeGreaterThan(1000);
  });

  it("teaches exactly the native members conduit.d.ts declares", () => {
    expect(declaredNative(dts)).toEqual(TAUGHT_NATIVE);
  });

  it("names every native member", () => {
    const unnamed = TAUGHT_NATIVE.filter((q) => {
      const name = q.startsWith("handle.") ? q.slice("handle.".length) : q;
      const re = q.startsWith("handle.")
        ? new RegExp(`\\.${name}\\(`)
        : new RegExp(`(?:^|[^\\w.])(?:this\\.app\\.|app\\.)?${name.replace(".", "\\.")}\\b`, "m");
      return !re.test(native);
    });
    expect(unnamed).toEqual([]);
  });

  it("names no fs, http or secrets member that conduit.d.ts does not declare", () => {
    const declared = new Set(declaredNative(dts));
    const named = new Set(Array.from(native.matchAll(/\b(fs|http|secrets)\.([A-Za-z_]\w*)\s*\(/g), (m) => `${m[1]}.${m[2]}`));
    expect(named.size).toBeGreaterThan(10);
    expect([...named].filter((n) => !declared.has(n))).toEqual([]);
  });

  it("states each limit as the number the Rust source enforces", () => {
    const src = { native: read(RUST.native), proc: read(RUST.proc), net: read(RUST.net) };
    const pinned: [label: string, file: keyof typeof src, constant: string][] = [
      ["File read or write", "native", "MAX_FILE_BYTES"],
      ["`exec` output", "proc", "MAX_OUTPUT_BYTES"],
      ["Program timeout, default", "proc", "DEFAULT_TIMEOUT_MS"],
      ["Program timeout, longest", "proc", "MAX_TIMEOUT_MS"],
      ["Running programs", "proc", "MAX_RUNNING_PER_PLUGIN"],
      ["HTTP response body", "net", "MAX_RESPONSE_BYTES"],
      ["HTTP timeout, default", "net", "DEFAULT_HTTP_TIMEOUT_MS"],
      ["HTTP timeout, longest", "net", "MAX_HTTP_TIMEOUT_MS"],
      ["Redirects followed", "net", "MAX_REDIRECTS"],
    ];
    const lines = native.split("\n").filter((l) => l.startsWith("- **") && /\d/.test(l) && /:\*\*/.test(l));
    for (const [label, file, constant] of pinned) {
      const line = lines.find((l) => l.startsWith(`- **${label}:**`));
      expect(line, `no limits line "${label}"`).toBeDefined();
      expect(lineValue(line!.slice(`- **${label}:**`.length)), label).toBe(rustConst(src[file], constant));
    }
    // Every limits line is pinned, except the secret's, which is computed (`max_secret_bytes`).
    const secret = lines.filter((l) => l.startsWith("- **Secret value:**"));
    expect(secret).toHaveLength(1);
    expect(secret[0]).toContain("about 1.9 KiB (macOS Keychain only for now; an error on other platforms)");
    const unpinned = lines.filter((l) => !l.startsWith("- **Secret value:**") && !pinned.some(([label]) => l.startsWith(`- **${label}:**`)));
    expect(unpinned).toEqual([]);
  });

  it("never promises a 64 KiB secret", () => {
    // MAX_SECRET_BYTES is only an upper bound; one `security -i` line holds about 1.9 KiB.
    expect(native).not.toContain("64 KiB");
  });
});

// ---- The agents part: skills, MCP servers and tools ----

describe("the conduit-plugins manual, agents part", () => {
  const skill = read(SKILL_PATH);
  const dts = read(DTS_PATH);
  const at = skill.indexOf(AGENTS_HEADING);
  const rest = at < 0 ? "" : skill.slice(at + AGENTS_HEADING.length);
  const next = rest.search(/^## /m);
  const agents = next < 0 ? rest : rest.slice(0, next);

  it("has one agents part and no second tools section", () => {
    expect(at).toBeGreaterThan(0);
    expect(agents.length).toBeGreaterThan(1500);
    expect(skill.match(/^## .*(?:agents|Tools for agents)/gim)).toHaveLength(1);
  });

  it("names addTool, which conduit.d.ts declares, and the manifest keys it teaches", () => {
    expect(declaredNames(dts).has("addTool")).toBe(true);
    expect(agents).toContain("`addTool`");
    const codeSpans = inlineSpans(splitFences(agents).prose).join(" ");
    for (const k of ["contributes", "skills", "mcpServers", "command", "args", "env", "url", "${pluginDir}"]) {
      expect(codeSpans, k).toMatch(new RegExp(`(?:^|[^\\w])${k.replace(/[$.{}]/g, "\\$&")}(?:$|[^\\w])`));
    }
    // The manifest type in Rust accepts exactly these keys.
    const rs = read(RUST.plugins);
    for (const f of ["skills: Vec<String>", "mcp_servers:", "command: String", "args: Vec<String>", "env:", "url: String"]) {
      expect(rs, f).toContain(f);
    }
  });

  it("teaches the names agents see", () => {
    expect(agents).toContain("mcp__conduit-plugins__");
    expect(agents).toContain("plugin-<id with every `.` as `_`>_<name>");
  });

  it("states each limit as the number the Rust source enforces", () => {
    const src = { plugins: read(RUST.plugins), mcp: read(RUST.mcp), agent: read(RUST.agent) };
    const pinned: [label: string, file: keyof typeof src, constant: string][] = [
      ["Skills per plugin", "plugins", "MAX_SKILLS"],
      ["One SKILL.md", "plugins", "MAX_SKILL_BYTES"],
      ["MCP servers per plugin", "plugins", "MAX_MCP_SERVERS"],
      ["Delivered server name", "agent", "MAX_SERVER_KEY_CHARS"],
      ["Tools per plugin", "mcp", "MAX_TOOLS_PER_PLUGIN"],
      ["Tool arguments", "mcp", "MAX_ARG_BYTES"],
      ["Tool result", "mcp", "MAX_RESULT_BYTES"],
      ["Time for a tool to answer", "mcp", "CALL_SECS"],
      ["Full tool name", "mcp", "MAX_FULL_TOOL_NAME"],
      ["Waiting calls per session", "mcp", "MAX_CALLS_PER_SESSION"],
      ["Tool name length", "mcp", "MAX_TOOL_NAME_CHARS"],
      ["Tool description", "mcp", "MAX_DESCRIPTION_BYTES"],
      ["Tool input schema", "mcp", "MAX_SCHEMA_BYTES"],
      ["Waiting calls overall", "mcp", "MAX_CALLS"],
    ];
    const lines = agents.split("\n").filter((l) => l.startsWith("- **") && /:\*\*/.test(l));
    for (const [label, file, constant] of pinned) {
      const line = lines.find((l) => l.startsWith(`- **${label}:**`));
      expect(line, `no limits line "${label}"`).toBeDefined();
      const want = rustConst(src[file], constant);
      expect(lineValue(line!.slice(`- **${label}:**`.length)), label).toBe(constant === "CALL_SECS" ? want * 1000 : want);
    }
    // Skill and server name lengths are literals in `name_ok(s, N)` in plugins.rs.
    expect(src.plugins).toMatch(/is_skill_name[\s\S]*?name_ok\(s, 64\)/);
    expect(src.plugins).toMatch(/is_mcp_server_name[\s\S]*?name_ok\(s, 32\)/);
    expect(agents).toContain("up to 64\n  characters");
    expect(agents).toContain("up to 32\n  characters");
    // The handler's time is the frontend's `TOOL_TIMEOUT_MS`, under Rust's `CALL_SECS`.
    const HANDLER = "Time for a tool's handler";
    const handler = lines.find((l) => l.startsWith(`- **${HANDLER}:**`));
    expect(handler, `no limits line "${HANDLER}"`).toBeDefined();
    const ms = /export const TOOL_TIMEOUT_MS = ([\d_]+);/.exec(read(INDEX_PATH));
    expect(ms, "no TOOL_TIMEOUT_MS in index.ts").not.toBeNull();
    const timeoutMs = Number(ms![1].replace(/_/g, ""));
    expect(lineValue(handler!.slice(`- **${HANDLER}:**`.length))).toBe(timeoutMs);
    expect(timeoutMs).toBeLessThan(rustConst(src.mcp, "CALL_SECS") * 1000);
    const unpinned = lines.filter(
      (l) => !l.startsWith(`- **${HANDLER}:**`) && !pinned.some(([label]) => l.startsWith(`- **${label}:**`)),
    );
    expect(unpinned).toEqual([]);
  });

  it("ties the frontend's limits to Rust's", () => {
    const mcp = read(RUST.mcp);
    expect(MAX_TOOLS).toBe(rustConst(mcp, "MAX_TOOLS_PER_PLUGIN"));
    expect(FULL_NAME_MAX).toBe(rustConst(mcp, "MAX_FULL_TOOL_NAME"));
  });
});

// ---- Stage 5: listed files, the background program, install from git ----

/** The part of the manual under a `## ` heading, up to the next one. */
function section(skill: string, heading: string): string {
  const at = skill.indexOf(heading);
  if (at < 0) return "";
  const rest = skill.slice(at + heading.length);
  const next = rest.search(/^## /m);
  return next < 0 ? rest : rest.slice(0, next);
}

/** The manual's limits lines for one part, each checked against a Rust constant. `secs`
 *  marks constants Rust counts in whole seconds (the manual writes "30 s"). */
function checkLimits(
  part: string,
  pinned: [label: string, file: string, constant: string, secs?: boolean][],
): void {
  const lines = part.split("\n").filter((l) => l.startsWith("- **") && /:\*\*/.test(l));
  const limitsAt = part.indexOf("### Limits");
  expect(limitsAt, "no ### Limits").toBeGreaterThan(0);
  const inLimits = part.slice(limitsAt).split("\n").filter((l) => l.startsWith("- **"));
  for (const [label, file, constant, secs] of pinned) {
    const line = lines.find((l) => l.startsWith(`- **${label}:**`));
    expect(line, `no limits line "${label}"`).toBeDefined();
    const want = rustConst(read(file), constant);
    expect(lineValue(line!.slice(`- **${label}:**`.length)), label).toBe(secs ? want * 1000 : want);
  }
  const unpinned = inLimits.filter((l) => !pinned.some(([label]) => l.startsWith(`- **${label}:**`)));
  expect(unpinned).toEqual([]);
}

describe("the conduit-plugins manual, stage 5", () => {
  const skill = read(SKILL_PATH);
  const dts = read(DTS_PATH);
  const filesPart = section(skill, "## Listing files the approval covers");
  const servicePart = section(skill, "## A background program");
  const gitPart = section(skill, "## Installing from git");

  it("has the three parts", () => {
    expect(filesPart.length).toBeGreaterThan(1000);
    expect(servicePart.length).toBeGreaterThan(2000);
    expect(gitPart.length).toBeGreaterThan(800);
  });

  it("states the listed-files limits as the numbers Rust enforces", () => {
    checkLimits(filesPart, [
      ["Files listed", RUST.files, "MAX_FILES"],
      ["One listed file", RUST.files, "MAX_FILE_BYTES"],
      ["Listed files together", RUST.files, "MAX_FILES_TOTAL_BYTES"],
    ]);
  });

  it("states the service limits as the numbers Rust enforces", () => {
    checkLimits(servicePart, [
      ["One line", RUST.service, "MAX_LINE_BYTES"],
      ["Lines delivered to windows", RUST.service, "MAX_LINES_PER_SEC"],
      ["Lines kept for `recent()`", RUST.service, "RECENT_LINES"],
      ["Log kept", RUST.service, "STDERR_TAIL_BYTES"],
      ["First restart delay", RUST.service, "BACKOFF_START_MS"],
      ["Longest restart delay", RUST.service, "BACKOFF_MAX_MS"],
      ["A run that resets the delay", RUST.service, "STABLE_RUN_MS"],
      ["Exits before `failed`", RUST.service, "FAIL_EXITS"],
      ["Time to stop before SIGKILL", RUST.service, "STOP_GRACE_MS"],
      ["Re-check of the files", RUST.service, "RECHECK_SECS", true],
    ]);
    // The lines that carry a second number: bytes kept, and the failure window.
    expect(servicePart).toContain(`and ${rustConst(read(RUST.service), "RECENT_BYTES") / 1024} KiB together`);
    expect(servicePart).toContain(`within ${rustConst(read(RUST.service), "FAIL_WINDOW_MS") / 1000} s`);
  });

  it("states the install limits as the numbers Rust enforces", () => {
    checkLimits(gitPart, [
      ["Download time", RUST.git, "CLONE_SECS", true],
      ["Files and folders in the repository", RUST.git, "MAX_TREE_FILES"],
      ["Repository size", RUST.git, "MAX_TREE_BYTES"],
    ]);
    // The prose repeats them.
    const git = read(RUST.git);
    expect(gitPart).toContain(`at most ${rustConst(git, "MAX_TREE_FILES")} files`);
    expect(gitPart).toContain(`${rustConst(git, "MAX_TREE_BYTES") / 1024 / 1024} MiB`);
    expect(gitPart).toContain(`${rustConst(git, "CLONE_SECS")} s`);
  });

  it("names the environment variables Rust gives a service, and the source file it writes", () => {
    const svc = read(RUST.service);
    for (const v of ["CONDUIT_PLUGIN_ID", "CONDUIT_PLUGIN_DATA", "CONDUIT_PARENT_PID"]) {
      expect(svc, v).toContain(`"${v}"`);
      expect(servicePart, v).toContain(v);
    }
    // The two folder variables are constants in plugin_agent.rs, used by the service too.
    const agent = read(RUST.agent);
    for (const [name, v] of [["PLUGIN_DIR_ENV", "CONDUIT_PLUGIN_DIR"], ["PLUGIN_FILES_ENV", "CONDUIT_PLUGIN_FILES"]]) {
      expect(agent, v).toContain(`pub const ${name}: &str = "${v}";`);
      expect(svc, name).toContain(name);
      expect(servicePart, v).toContain(v);
    }
    expect(skill).toContain("`CONDUIT_PLUGIN_DIR`");
    expect(gitPart).toContain(".conduit-source.json");
    expect(read(RUST.git)).toContain('".conduit-source.json"');
    expect(read(RUST.files)).toContain('".conduit-source.json"');
  });

  it("keeps the frontend's service limit and message equal to Rust's", () => {
    const svc = read(RUST.service);
    expect(SEND_MAX_BYTES).toBe(rustConst(svc, "MAX_LINE_BYTES"));
    expect(svc).toContain(`pub const NO_SERVICE: &str = "${NO_SERVICE}";`);
  });

  it("teaches every member of Service and of ServiceStatus that conduit.d.ts declares", () => {
    const members = methodsIn(braced(dts, /export interface Service \{/));
    expect(members.sort()).toEqual(["onMessage", "onStatus", "recent", "restart", "send", "status"]);
    const spans = inlineSpans(splitFences(servicePart).prose).join(" ");
    const code = splitFences(servicePart).fences.join("\n");
    for (const m of members) {
      expect(new RegExp(`\\b${m}\\b`).test(spans + " " + code), m).toBe(true);
    }
    const body = braced(dts, /export interface ServiceStatus \{/);
    const fields = Array.from(body.matchAll(/^\s*([A-Za-z_]\w*)\??\s*:/gm), (m) => m[1]);
    expect(fields.sort()).toEqual(["droppedLines", "lastExit", "pid", "restarts", "sinceMs", "state"]);
    for (const f of fields) expect(servicePart, f).toContain(f);
    for (const st of ["off", "starting", "running", "backoff", "failed"]) expect(servicePart).toContain(`\`${st}\``);
  });

  it("states the rulings the program rules rest on", () => {
    const flat = (t: string) => t.replace(/\s+/g, " ");
    const files = flat(filesPart);
    const service = flat(servicePart);
    expect(flat(skill)).toContain("An absolute or relative path as the command is refused");
    expect(service).toContain("working directory is the person's home folder");
    expect(service).toContain("does not stop your service");
    expect(service).toContain("standard input closes");
    expect(service).toContain("when the state last changed, in milliseconds since the Unix epoch");
    expect(service).not.toContain("time in this state");
    expect(files).toContain("only at the START of a value");
    expect(files).toContain("a literal absolute path typed into an argument or env value");
    expect(flat(gitPart)).toContain("The plugin was turned off; turn it on again to keep using the old version.");
    expect(gitPart).not.toContain("public host");
    // The rules are Rust's: the strings the manual leans on exist there.
    const rs = read(RUST.files);
    expect(rs).toContain('"data.json", ".conduit-source.json", "manifest.json"');
    expect(rs).toContain("may not set PATH");
    expect(rs).toContain("may only appear at the start of a value");
    expect(read(RUST.service)).toContain("dirs::home_dir()");
    expect(read(RUST.service)).toContain("epoch_ms()");
    expect(read(RUST.git)).toContain("The plugin was turned off; turn it on again to keep using the old version.");
    expect(read(DTS_PATH)).toContain("in milliseconds since the Unix epoch");
  });

  it("no longer teaches the stage 4 rules that stage 5 replaced", () => {
    const flat = skill.replace(/\s+/g, " ");
    expect(flat).not.toContain("is not part of what the person approved");
    // `${pluginDir}` replaced in any position, or the folder allowed as a value.
    expect(flat).not.toMatch(/`\$\{pluginDir\}` in `command`, `args` and `env` values is replaced by your plugin's own folder \(absolute\)/);
    expect(flat).not.toMatch(/\$\{pluginDir\}[^.]*\b(anywhere|in any position)\b/i);
    expect(flat).not.toMatch(/`\$\{pluginDir\}` alone[^.]*\b(is allowed|works|is fine)\b/i);
    expect(flat).not.toMatch(/any (program|path)[^.]*as the command/i);
  });
});
