import { describe, expect, it } from "vitest";
// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts).
import { readdirSync, readFileSync, statSync } from "node:fs";
// @ts-expect-error same reason as above
import { join } from "node:path";

/**
 * The route is the truth; five store fields mirror it.
 *
 * `selectedProjectId`, `selectedRootChatId`, `globalView`, `canvasOpen` and `centerMode`
 * used to be written by about twenty actions. They are now written by ONE subscriber to
 * the router (and set to their initial values once), and an action that wants to change
 * which page is showing calls `router.navigate`. A second writer would put the store and
 * the URL out of step, which is the whole class of bug the router exists to remove, so
 * this reads the source and fails on any write outside the two sanctioned regions.
 *
 * The regions are delimited in `src/store.ts` with `// route-mirror:begin` and
 * `// route-mirror:end` comment pairs.
 *
 * Design: docs/superpowers/specs/2026-12-08-routing-design.md, section 3.
 */

const FIELDS = ["selectedProjectId", "selectedRootChatId", "globalView", "canvasOpen", "centerMode"];
const NAME = `(?:${FIELDS.join("|")})`;

/** Blank out every `// route-mirror:begin` ... `// route-mirror:end` region. */
function withoutMirrorRegions(src: string): string {
  return src.replace(/\/\/ route-mirror:begin[\s\S]*?\/\/ route-mirror:end/g, (m) =>
    m.replace(/[^\n]/g, " "),
  );
}

/** The argument text of every call to `name(` in `src`, by paren matching. Good enough for
 *  this codebase: strings and comments containing unbalanced parens would confuse it, and
 *  the worst that does is widen or narrow one argument span. */
function callArgs(src: string, name: RegExp): { at: number; text: string }[] {
  const out: { at: number; text: string }[] = [];
  const re = new RegExp(name.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1; // the "("
    let depth = 0;
    let i = open;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "(") depth++;
      else if (c === ")" && --depth === 0) break;
    }
    out.push({ at: open, text: src.slice(open + 1, i) });
  }
  return out;
}

/** `set(` / `setState(` as a call, not `.subscribe(` or `useState(`/`setStatus(`. */
const SET_CALL = /(?<![\w.$])(?:set|[\w$.]*\.setState|setState)\s*\(/;

/** An object-literal key `field:` (not `.field:` in a ternary read, not `field?:` in a type),
 *  or a shorthand `field` between `{`/`,` and `,`/`}`. */
const KEY = new RegExp(`(?<![.\\w$?])${NAME}\\s*:(?!:)`);
const SHORTHAND = new RegExp(`[{,]\\s*${NAME}\\s*(?=[,}])`);
/** A property assignment: `patch.selectedProjectId = …` (not `==`/`===`). */
const ASSIGN = new RegExp(`\\.${NAME}\\s*=(?!=)`);
/** `Object.assign(x, { …field… })`. */
const ASSIGN_CALL = /Object\.assign\s*\(/;

function lineOf(src: string, at: number): number {
  return src.slice(0, at).split("\n").length;
}

/** Every write of the five fields outside the mirror regions, as `line: text`. */
export function strayWrites(src: string): string[] {
  const text = withoutMirrorRegions(src);
  const hits: string[] = [];
  const report = (at: number) => {
    const line = lineOf(text, at);
    hits.push(`${line}: ${src.split("\n")[line - 1].trim()}`);
  };
  for (const re of [SET_CALL, ASSIGN_CALL]) {
    for (const { at, text: arg } of callArgs(text, re)) {
      for (const probe of [KEY, SHORTHAND]) {
        const g = new RegExp(probe.source, "g");
        let m: RegExpExecArray | null;
        // Report the line of the field name, not of a shorthand's leading comma.
        while ((m = g.exec(arg))) report(at + 1 + m.index + m[0].search(new RegExp(NAME)));
      }
    }
  }
  const g = new RegExp(ASSIGN.source, "g");
  let m: RegExpExecArray | null;
  while ((m = g.exec(text))) report(m.index);
  return [...new Set(hits)];
}

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sourceFiles(path, acc);
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) acc.push(path);
  }
  return acc;
}

describe("the scanner itself", () => {
  it("catches a keyed write, a shorthand write, a patch assignment and Object.assign", () => {
    expect(strayWrites(`set({ selectedProjectId: x, other: 1 });`)).toHaveLength(1);
    expect(strayWrites(`set((s) => ({\n  layouts,\n  selectedProjectId,\n}));`)).toHaveLength(1);
    expect(strayWrites(`set((s) => ({ a, centerMode }));`)).toHaveLength(1);
    expect(strayWrites(`useStore.setState({ canvasOpen: false });`)).toHaveLength(1);
    expect(strayWrites(`patch.selectedRootChatId = null;`)).toHaveLength(1);
    expect(strayWrites(`Object.assign(patch, { globalView: "now" });`)).toHaveLength(1);
  });

  it("ignores types, reads, selectors, parameters and comparisons", () => {
    const clean = [
      `type T = { selectedProjectId: string | null; globalView?: GlobalView | null };`,
      `interface A {\n  canvasOpen: boolean;\n  centerMode: Record<string, CenterMode>;\n}`,
      `const p = useStore((s) => s.selectedProjectId);`,
      `set((s) => ({ layouts: s.selectedProjectId ? a : b }));`,
      `set((s) => ({ x: cond ? s.selectedRootChatId : null }));`,
      `function f(selectedProjectId: string) { return selectedProjectId; }`,
      `if (s.canvasOpen === true && prev.centerMode !== s.centerMode) go();`,
      `const { selectedProjectId, globalView } = get();`,
    ];
    for (const src of clean) expect(strayWrites(src), src).toEqual([]);
  });

  it("ignores writes inside a route-mirror region", () => {
    const src = `// route-mirror:begin\nset({ selectedProjectId: x });\n// route-mirror:end\n`;
    expect(strayWrites(src)).toEqual([]);
    expect(strayWrites(src + `set({ canvasOpen: true });`)).toHaveLength(1);
  });
});

describe("only the route mirror writes the selection fields", () => {
  it("store.ts has no write outside its route-mirror regions", () => {
    const src = readFileSync("src/store.ts", "utf8") as string;
    // The regions exist: the initial state, and the mirror subscriber.
    expect((src.match(/\/\/ route-mirror:begin/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((src.match(/\/\/ route-mirror:begin/g) ?? []).length).toBe(
      (src.match(/\/\/ route-mirror:end/g) ?? []).length,
    );
    expect(strayWrites(src)).toEqual([]);
  });

  it("no other source file writes them through setState", () => {
    const offenders: string[] = [];
    for (const path of sourceFiles("src")) {
      const p = path.replace(/\\/g, "/");
      if (p === "src/store.ts") continue;
      const src = readFileSync(path, "utf8") as string;
      for (const { text } of callArgs(src, /(?<![\w$])[\w$.]*setState\s*\(/)) {
        if (new RegExp(`(?<![.\\w$?])${NAME}\\s*:|[{,]\\s*${NAME}\\s*[,}]`).test(text))
          offenders.push(p);
      }
    }
    expect(offenders).toEqual([]);
  });
});
