// A file's outline without a language server. Pure: one pass over the lines with one
// pattern list per language. It is deliberately shallow: it finds declarations that start
// a line, nests them by indentation, and offers nothing for a language it has no patterns
// for (an empty outline is hidden, never drawn empty). Stage 5's language servers replace
// it per language where one runs.

export type SymKind = "class" | "function" | "method" | "type" | "const" | "module" | "heading";

export interface Sym {
  name: string;
  kind: SymKind;
  /** 1-based. */
  line: number;
  /** Last line the symbol covers: the line before the next symbol at its depth or above. */
  endLine: number;
  /** Nesting, 0 at the top. */
  depth: number;
}

type Pattern = [RegExp, SymKind];

const TS: Pattern[] = [
  [/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, "class"],
  [/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, "function"],
  [/^(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/, "type"],
  [/^(?:export\s+)?(?:declare\s+)?namespace\s+([A-Za-z_$][\w$.]*)/, "module"],
  [/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/, "function"],
  [/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?function\b/, "function"],
  [/^export\s+const\s+([A-Z][A-Z0-9_]*)\b/, "const"],
  // A method inside a class body: `name(args) {`, with the usual modifiers.
  [/^(?:(?:public|private|protected|static|readonly|override|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\([^)]*\)\s*(?::\s*[^{;]+)?\{\s*$/, "method"],
];
const NOT_A_METHOD = new Set(["if", "for", "while", "switch", "catch", "return", "function", "else", "do", "try", "with"]);

const RUST: Pattern[] = [
  [/^(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z_]\w*)/, "function"],
  [/^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|union|trait|type)\s+([A-Za-z_]\w*)/, "type"],
  [/^(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(.+?)\s*(?:where\b.*)?\{?\s*$/, "class"],
  [/^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)/, "module"],
  [/^(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+(?:mut\s+)?([A-Z_][A-Z0-9_]*)\s*:/, "const"],
  [/^macro_rules!\s+([A-Za-z_]\w*)/, "function"],
];
const PYTHON: Pattern[] = [
  [/^class\s+([A-Za-z_]\w*)/, "class"],
  [/^(?:async\s+)?def\s+([A-Za-z_]\w*)/, "function"],
];
const GO: Pattern[] = [
  [/^func\s+\([^)]*\)\s*([A-Za-z_]\w*)/, "method"],
  [/^func\s+([A-Za-z_]\w*)/, "function"],
  [/^type\s+([A-Za-z_]\w*)/, "type"],
];
const PHP: Pattern[] = [
  [/^(?:abstract\s+|final\s+)*(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/, "class"],
  [/^(?:(?:public|private|protected|static|abstract|final)\s+)*function\s+&?([A-Za-z_]\w*)/, "function"],
];
const RUBY: Pattern[] = [
  [/^(?:class|module)\s+([A-Z][\w:]*)/, "class"],
  [/^def\s+((?:self\.)?[A-Za-z_]\w*[?!=]?)/, "function"],
];
const JAVA: Pattern[] = [
  [/^(?:(?:public|private|protected|static|final|abstract|sealed|open|data|internal)\s+)*(?:class|interface|enum|record|object|struct|protocol|extension)\s+([A-Za-z_]\w*)/, "class"],
  [/^(?:(?:public|private|protected|internal|static|final|override|open|suspend|mutating)\s+)*(?:fun|func)\s+(?:<[^>]*>\s*)?([A-Za-z_]\w*)/, "function"],
];

const BY_LANGUAGE: Record<string, Pattern[]> = {
  typescript: TS,
  javascript: TS,
  rust: RUST,
  python: PYTHON,
  go: GO,
  php: PHP,
  ruby: RUBY,
  java: JAVA,
  kotlin: JAVA,
  swift: JAVA,
  csharp: JAVA,
};

/** The languages `symbolsOf` has something for. */
export const OUTLINE_LANGUAGES = [...Object.keys(BY_LANGUAGE), "markdown"];

const indentOf = (line: string): number => {
  let n = 0;
  for (const c of line) {
    if (c === " ") n += 1;
    else if (c === "\t") n += 4;
    else break;
  }
  return n;
};

function markdown(lines: string[]): Sym[] {
  const out: Sym[] = [];
  let fence = false;
  lines.forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) fence = !fence;
    if (fence) return;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw);
    if (m) out.push({ name: m[2], kind: "heading", line: i + 1, endLine: i + 1, depth: m[1].length - 1 });
  });
  return out;
}

/** Each symbol ends where the next one at its depth or above begins. */
function close(out: Sym[], lineCount: number): Sym[] {
  out.forEach((s, i) => {
    const next = out.slice(i + 1).find((n) => n.depth <= s.depth);
    s.endLine = next ? next.line - 1 : lineCount;
  });
  return out;
}

export function symbolsOf(text: string, languageId: string): Sym[] {
  const lines = text.split(/\r?\n/);
  if (languageId === "markdown") return close(markdown(lines), lines.length);
  const patterns = BY_LANGUAGE[languageId];
  if (!patterns) return [];
  const found: { sym: Sym; indent: number }[] = [];
  lines.forEach((raw, i) => {
    const line = raw.trimStart();
    if (!line || line.startsWith("//") || line.startsWith("#") || line.startsWith("*")) return;
    for (const [re, kind] of patterns) {
      const m = re.exec(line);
      if (!m) continue;
      const name = m[1].trim();
      if (kind === "method" && NOT_A_METHOD.has(name)) continue;
      // A method only counts inside something: at the top level `name(args) {` is a call.
      const indent = indentOf(raw);
      if (kind === "method" && languageId !== "go" && indent === 0) continue;
      found.push({ sym: { name, kind, line: i + 1, endLine: i + 1, depth: 0 }, indent });
      break;
    }
  });
  // Depth is how many earlier symbols with a smaller indent are still open above this one.
  const open: number[] = [];
  for (const f of found) {
    while (open.length && open[open.length - 1] >= f.indent) open.pop();
    f.sym.depth = open.length;
    open.push(f.indent);
  }
  return close(
    found.map((f) => f.sym),
    lines.length,
  );
}

/** The symbols around `line`, outermost first: the breadcrumb. */
export function enclosing(symbols: Sym[], line: number): Sym[] {
  const chain: Sym[] = [];
  for (const s of symbols) {
    if (s.line > line) break;
    if (line > s.endLine) continue;
    while (chain.length && chain[chain.length - 1].depth >= s.depth) chain.pop();
    chain.push(s);
  }
  return chain;
}
