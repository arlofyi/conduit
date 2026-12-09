import { readFileSync } from "fs";
import { join } from "path";

// On Android, react-native-webview hands DocView's props to its native view untouched, and a
// value of the wrong type is a ClassCastException on the main thread: the app dies the moment
// a document opens. iOS's JS wrapper normalizes the same props, so an iPhone never shows it.
// It shipped twice (0.60.0 `decelerationRate="normal"` -> Double, 0.60.1
// `dataDetectorTypes="none"` -> ReadableArray). This reads the native spec and DocView's
// <WebView> and checks every prop whose value is a LITERAL against the native type.

const spec = readFileSync(
  join(__dirname, "../../node_modules/react-native-webview/src/RNCWebViewNativeComponent.ts"),
  "utf8",
);
const doc = readFileSync(join(__dirname, "DocView.tsx"), "utf8");

/** Native prop name -> its declared type text (first line of it). */
function nativeTypes(): Map<string, string> {
  const out = new Map<string, string>();
  const props = spec.slice(spec.indexOf("export interface NativeProps"));
  for (const m of props.matchAll(/^\s{2}(\w+)\??:\s*([^\n]*)$/gm)) {
    if (!out.has(m[1])) out.set(m[1], m[2]);
  }
  return out;
}

/** DocView's WebView props as `name -> raw value text` ("" for a bare boolean). */
function docProps(): Map<string, string> {
  const start = doc.search(/<WebView\s*\n/);
  const block = doc.slice(start, doc.indexOf("/>", start));
  const out = new Map<string, string>();
  const noComments = block.replace(/\/\/[^\n]*/g, "");
  for (const m of noComments.matchAll(/^\s+(\w+)(?:=(\{[^\n]*\}|"[^"]*"))?\s*$/gm)) out.set(m[1], m[2] ?? "");
  return out;
}

type Kind = "string" | "boolean" | "number" | "array";

/** What a literal value is on the wire, or null when it is an expression we cannot judge. */
function literalKind(v: string): Kind | null {
  if (v === "" || v === "{true}" || v === "{false}") return "boolean";
  if (v.startsWith('"')) return "string";
  if (/^\{-?\d+(\.\d+)?\}$/.test(v)) return "number";
  if (/^\{\[/.test(v)) return "array";
  return null;
}

/** An expression that only gives a value on iOS (`Platform.OS === "ios" ? x : undefined`). */
const IOS_ONLY = /^\{Platform\.OS === "ios" \? .+ : undefined\}$/;

function accepts(nativeType: string, kind: Kind): boolean {
  if (/\bDouble\b|\bInt32\b|\bFloat\b/.test(nativeType)) return kind === "number";
  if (/ReadonlyArray|\[\]/.test(nativeType)) return kind === "array";
  if (/\bboolean\b/.test(nativeType)) return kind === "boolean";
  if (/\bstring\b|'/.test(nativeType)) return kind === "string";
  return true; // an object or an event handler: not a literal's business
}

describe("DocView's WebView props on Android", () => {
  const types = nativeTypes();
  const props = docProps();

  it("reads both files", () => {
    expect(types.get("decelerationRate")).toMatch(/Double/);
    expect(props.has("javaScriptEnabled")).toBe(true);
  });

  it("passes no literal the native view would fail to cast", () => {
    const bad: string[] = [];
    for (const [name, value] of props) {
      if (IOS_ONLY.test(value)) continue;
      const t = types.get(name);
      const kind = literalKind(value);
      if (t === undefined || kind === null) continue;
      // A WithDefault< that wraps onto the next lines: read the whole declaration.
      const full = /^WithDefault<\s*$/.test(t)
        ? spec.slice(spec.indexOf(`  ${name}?: WithDefault<`)).split(">;")[0]
        : t;
      if (!accepts(full, kind)) bad.push(`${name}=${value} (native: ${full.replace(/\s+/g, " ").trim()})`);
    }
    expect(bad).toEqual([]);
  });

  it("would have caught both crashes", () => {
    const t = (n: string) => types.get(n) ?? "";
    const full = spec.slice(spec.indexOf("  dataDetectorTypes?: WithDefault<")).split(">;")[0];
    expect(accepts(t("decelerationRate"), "string")).toBe(false);
    expect(accepts(full, "string")).toBe(false);
  });
});
