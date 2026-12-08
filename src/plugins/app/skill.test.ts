import { describe, expect, it } from "vitest";
// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts).
import { readFileSync } from "node:fs";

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
