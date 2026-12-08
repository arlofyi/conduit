// The editor's side of language servers, as rules. Pure: no Monaco, no store, no Tauri.
// The host is `lsp_host.rs`; `lspClient.ts` wires these into Monaco.

/** Per machine: may a language server start by itself? */
export type LspPref = "ask" | "on" | "off";
export const LSP_PREFS: LspPref[] = ["ask", "on", "off"];
export const LSP_PREF_LABEL: Record<LspPref, string> = {
  ask: "Ask once for each project",
  on: "Start for every project",
  off: "Never start",
};
/** An unknown stored value reads as "ask": the safe one. */
export function parseLspPref(raw: string | null | undefined): LspPref {
  return raw === "on" || raw === "off" ? raw : "ask";
}

/** The person's answer for one project. */
export type LspChoice = "yes" | "no";
export function parseLspChoices(raw: string | null | undefined): Record<string, LspChoice> {
  try {
    const v: unknown = JSON.parse(raw ?? "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, LspChoice> = {};
    for (const [k, c] of Object.entries(v)) if (c === "yes" || c === "no") out[k] = c;
    return out;
  } catch {
    return {};
  }
}

/**
 * A language server runs code the project names (tsconfig plugins, build scripts), so it
 * starts only when the person said so: for every project ("on"), or for this one.
 * "off" wins over a project's "yes"; a project's "no" wins over "on".
 */
export function lspDecision(pref: LspPref, choice: LspChoice | undefined): "start" | "ask" | "no" {
  if (pref === "off" || choice === "no") return "no";
  if (pref === "on" || choice === "yes") return "start";
  return "ask";
}

/** The editor language ids a server exists for. Mirrors `Kind::of_language` in Rust. */
export const LSP_LANGUAGES = ["typescript", "javascript", "rust"];
export const hasServerFor = (languageId: string): boolean => LSP_LANGUAGES.includes(languageId);

/** What `lsp_open` answers. */
export interface LspStatus {
  state: "running" | "missing" | "failed" | "none";
  server: string | null;
  detail: string | null;
  triggers: string[];
  signatureTriggers: string[];
  pullDiagnostics: boolean;
}

/** The words for the editor's status chip, and what hovering it says. */
export function chipFor(
  decision: "start" | "ask" | "no",
  status: LspStatus | null,
): { label: string; title: string; action: "start" | "none" } | null {
  if (decision === "no") return null;
  if (decision === "ask") {
    return {
      label: "Start language server",
      title: "Completion, hover, go to definition and errors as you type. It runs code this project names, like opening the folder in another editor.",
      action: "start",
    };
  }
  if (!status || status.state === "none") return null;
  if (status.state === "running") {
    return { label: status.server ?? "language server", title: "Language server running", action: "none" };
  }
  if (status.state === "missing") {
    return {
      label: "No language server",
      title: `Not installed. To install: ${status.detail ?? ""}`,
      action: "none",
    };
  }
  return { label: "Language server failed", title: status.detail ?? "It did not start.", action: "none" };
}

// ---- positions and ranges (the protocol counts from 0, the editor from 1) --------------

export interface LspPosition {
  line: number;
  character: number;
}
export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}
export interface EditorRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export const toLspPosition = (p: { lineNumber: number; column: number }): LspPosition => ({
  line: p.lineNumber - 1,
  character: p.column - 1,
});
export const toEditorRange = (r: LspRange): EditorRange => ({
  startLineNumber: r.start.line + 1,
  startColumn: r.start.character + 1,
  endLineNumber: r.end.line + 1,
  endColumn: r.end.character + 1,
});
const isRange = (r: unknown): r is LspRange => {
  const v = r as LspRange | undefined;
  return !!v && typeof v.start?.line === "number" && typeof v.end?.line === "number";
};

// ---- answers ---------------------------------------------------------------------------

/** Hover or documentation, in any of the protocol's four shapes, as markdown strings. */
export function markupText(contents: unknown): string[] {
  if (contents == null) return [];
  if (typeof contents === "string") return contents ? [contents] : [];
  if (Array.isArray(contents)) return contents.flatMap(markupText);
  const c = contents as { kind?: string; language?: string; value?: unknown };
  if (typeof c.value !== "string" || !c.value) return [];
  if (typeof c.language === "string") return ["```" + c.language + "\n" + c.value + "\n```"];
  return [c.value];
}

/** The protocol's completion kinds by number, as the names Monaco's enum uses. */
const COMPLETION_KINDS = [
  "Text", "Text", "Method", "Function", "Constructor", "Field", "Variable", "Class", "Interface",
  "Module", "Property", "Unit", "Value", "Enum", "Keyword", "Snippet", "Color", "File",
  "Reference", "Folder", "EnumMember", "Constant", "Struct", "Event", "Operator", "TypeParameter",
] as const;
export type CompletionKindName = (typeof COMPLETION_KINDS)[number];
export const completionKindName = (kind: unknown): CompletionKindName =>
  (typeof kind === "number" && COMPLETION_KINDS[kind]) || "Text";

export interface WireCompletion {
  label: string | { label: string };
  kind?: number;
  detail?: string;
  documentation?: unknown;
  sortText?: string;
  filterText?: string;
  insertText?: string;
  insertTextFormat?: number;
  textEdit?: { newText: string; range?: LspRange; insert?: LspRange; replace?: LspRange };
  additionalTextEdits?: { newText: string; range: LspRange }[];
  commitCharacters?: string[];
  preselect?: boolean;
  data?: unknown;
}

/** A completion answer is a list, or an object holding one. */
export function completionList(result: unknown): { items: WireCompletion[]; incomplete: boolean } {
  if (Array.isArray(result)) return { items: result as WireCompletion[], incomplete: false };
  const r = result as { items?: unknown; isIncomplete?: unknown } | null;
  if (r && Array.isArray(r.items)) return { items: r.items as WireCompletion[], incomplete: r.isIncomplete === true };
  return { items: [], incomplete: false };
}

/** What a completion inserts and where. `range` null means "the word at the cursor". */
export function completionInsert(item: WireCompletion): { text: string; range: EditorRange | null; snippet: boolean } {
  const label = typeof item.label === "string" ? item.label : item.label.label;
  const edit = item.textEdit;
  const lspRange = edit?.range ?? edit?.replace ?? edit?.insert;
  return {
    text: edit?.newText ?? item.insertText ?? label,
    range: isRange(lspRange) ? toEditorRange(lspRange) : null,
    snippet: item.insertTextFormat === 2,
  };
}

export interface Target {
  path: string;
  range: EditorRange;
}

/** Go to definition answers with one location, a list, or a list of links. Only places
 *  that are files on this computer come through (the host adds `path` to those). */
export function definitionTargets(result: unknown): Target[] {
  const list = Array.isArray(result) ? result : result ? [result] : [];
  const out: Target[] = [];
  for (const raw of list) {
    const l = raw as {
      path?: unknown;
      range?: unknown;
      targetPath?: unknown;
      targetSelectionRange?: unknown;
      targetRange?: unknown;
    };
    if (typeof l.targetPath === "string") {
      const r = isRange(l.targetSelectionRange) ? l.targetSelectionRange : l.targetRange;
      if (isRange(r)) out.push({ path: l.targetPath, range: toEditorRange(r) });
    } else if (typeof l.path === "string" && isRange(l.range)) {
      out.push({ path: l.path, range: toEditorRange(l.range) });
    }
  }
  return out;
}

export type SeverityName = "Error" | "Warning" | "Info" | "Hint";
export const severityName = (s: unknown): SeverityName =>
  s === 2 ? "Warning" : s === 3 ? "Info" : s === 4 ? "Hint" : "Error";

export interface WireDiagnostic {
  range: LspRange;
  message: string;
  severity?: number;
  source?: string;
  code?: string | number;
}

/** Diagnostics from a push (`diagnostics`) or a pull (`items`), without the malformed. */
export function diagnosticsOf(result: unknown): WireDiagnostic[] {
  const r = result as { items?: unknown; diagnostics?: unknown } | null;
  const list = Array.isArray(result) ? result : Array.isArray(r?.items) ? r.items : Array.isArray(r?.diagnostics) ? r.diagnostics : [];
  return (list as WireDiagnostic[]).filter((d) => d && isRange(d.range) && typeof d.message === "string");
}

/** How long typing must pause before the server hears about it, and before errors are asked for. */
export const CHANGE_DEBOUNCE_MS = 150;
export const DIAGNOSTICS_DEBOUNCE_MS = 400;
