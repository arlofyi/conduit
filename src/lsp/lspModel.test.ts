import { describe, expect, it } from "vitest";
import {
  chipFor,
  completionInsert,
  completionKindName,
  completionList,
  definitionTargets,
  diagnosticsOf,
  hasServerFor,
  lspDecision,
  markupText,
  parseLspChoices,
  parseLspPref,
  severityName,
  toEditorRange,
  toLspPosition,
  type LspStatus,
} from "./lspModel";

const range = (sl: number, sc: number, el: number, ec: number) => ({
  start: { line: sl, character: sc },
  end: { line: el, character: ec },
});
const status = (state: LspStatus["state"], detail: string | null = null): LspStatus => ({
  state,
  server: "tsc --lsp",
  detail,
  triggers: [],
  signatureTriggers: [],
  pullDiagnostics: false,
});

describe("when a server may start", () => {
  it("reads stored values safely", () => {
    expect(parseLspPref("on")).toBe("on");
    expect(parseLspPref("always")).toBe("ask");
    expect(parseLspPref(null)).toBe("ask");
    expect(parseLspChoices('{"a":"yes","b":"no","c":"maybe","d":1}')).toEqual({ a: "yes", b: "no" });
    expect(parseLspChoices("[1]")).toEqual({});
    expect(parseLspChoices("{broken")).toEqual({});
  });
  it("never starts without a yes, and a no always wins", () => {
    expect(lspDecision("ask", undefined)).toBe("ask");
    expect(lspDecision("ask", "yes")).toBe("start");
    expect(lspDecision("ask", "no")).toBe("no");
    expect(lspDecision("on", undefined)).toBe("start");
    expect(lspDecision("on", "no")).toBe("no");
    expect(lspDecision("off", "yes")).toBe("no");
    expect(lspDecision("off", undefined)).toBe("no");
  });
  it("knows which languages have a server", () => {
    expect(hasServerFor("typescript")).toBe(true);
    expect(hasServerFor("rust")).toBe(true);
    expect(hasServerFor("python")).toBe(false);
  });
  it("words the status chip", () => {
    expect(chipFor("no", null)).toBeNull();
    expect(chipFor("ask", null)?.action).toBe("start");
    expect(chipFor("start", null)).toBeNull();
    expect(chipFor("start", status("running"))?.label).toBe("tsc --lsp");
    expect(chipFor("start", status("missing", "npm install -g x"))?.title).toContain("npm install -g x");
    expect(chipFor("start", status("failed", "boom"))?.title).toBe("boom");
    expect(chipFor("start", status("none"))).toBeNull();
  });
});

describe("positions", () => {
  it("counts from 0 for the server and from 1 for the editor", () => {
    expect(toLspPosition({ lineNumber: 3, column: 5 })).toEqual({ line: 2, character: 4 });
    expect(toEditorRange(range(0, 0, 2, 7))).toEqual({
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 3,
      endColumn: 8,
    });
  });
});

describe("answers", () => {
  it("reads hover text in each of its shapes", () => {
    expect(markupText("plain")).toEqual(["plain"]);
    expect(markupText({ kind: "markdown", value: "**b**" })).toEqual(["**b**"]);
    expect(markupText({ language: "ts", value: "let x" })).toEqual(["```ts\nlet x\n```"]);
    expect(markupText(["a", { language: "rs", value: "fn" }, ""])).toEqual(["a", "```rs\nfn\n```"]);
    expect(markupText(null)).toEqual([]);
    expect(markupText({ kind: "markdown" })).toEqual([]);
  });
  it("names completion kinds, and an unknown one is text", () => {
    expect(completionKindName(3)).toBe("Function");
    expect(completionKindName(7)).toBe("Class");
    expect(completionKindName(25)).toBe("TypeParameter");
    expect(completionKindName(99)).toBe("Text");
    expect(completionKindName(undefined)).toBe("Text");
  });
  it("takes a completion list in both shapes", () => {
    expect(completionList([{ label: "a" }]).items).toHaveLength(1);
    expect(completionList({ isIncomplete: true, items: [{ label: "a" }] })).toEqual({
      items: [{ label: "a" }],
      incomplete: true,
    });
    expect(completionList(null)).toEqual({ items: [], incomplete: false });
  });
  it("decides what a completion inserts", () => {
    expect(completionInsert({ label: "add" })).toEqual({ text: "add", range: null, snippet: false });
    expect(completionInsert({ label: { label: "x" }, insertText: "x()", insertTextFormat: 2 })).toEqual({
      text: "x()",
      range: null,
      snippet: true,
    });
    expect(completionInsert({ label: "a", textEdit: { newText: "abc", range: range(1, 2, 1, 4) } }).range).toEqual({
      startLineNumber: 2,
      startColumn: 3,
      endLineNumber: 2,
      endColumn: 5,
    });
    expect(
      completionInsert({ label: "a", textEdit: { newText: "abc", insert: range(0, 0, 0, 1), replace: range(0, 0, 0, 3) } })
        .range?.endColumn,
    ).toBe(4);
  });
  it("finds definition targets in each shape and drops what is not a local file", () => {
    expect(definitionTargets({ uri: "file:///a.ts", path: "/a.ts", range: range(1, 0, 1, 3) })).toEqual([
      { path: "/a.ts", range: toEditorRange(range(1, 0, 1, 3)) },
    ]);
    expect(
      definitionTargets([
        { targetUri: "file:///b.ts", targetPath: "/b.ts", targetRange: range(0, 0, 9, 0), targetSelectionRange: range(2, 4, 2, 7) },
        { uri: "untitled:1", range: range(0, 0, 0, 0) },
      ]),
    ).toEqual([{ path: "/b.ts", range: toEditorRange(range(2, 4, 2, 7)) }]);
    expect(definitionTargets(null)).toEqual([]);
  });
  it("reads diagnostics from a push or a pull and names severities", () => {
    const d = { range: range(0, 0, 0, 1), message: "bad", severity: 1 };
    expect(diagnosticsOf({ kind: "full", items: [d] })).toEqual([d]);
    expect(diagnosticsOf({ diagnostics: [d, { message: "no range" }] })).toEqual([d]);
    expect(diagnosticsOf([d])).toEqual([d]);
    expect(diagnosticsOf(null)).toEqual([]);
    expect([1, 2, 3, 4, undefined].map(severityName)).toEqual(["Error", "Warning", "Info", "Hint", "Error"]);
  });
});
