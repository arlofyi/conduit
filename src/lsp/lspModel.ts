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

/** What `lsp_open` answers. `stopped` is the editor's own: the server that held the file
 *  went away (it crashed or was killed) while the file was open. */
export interface LspStatus {
  state: "running" | "missing" | "failed" | "none" | "stopped";
  server: string | null;
  detail: string | null;
  triggers: string[];
  signatureTriggers: string[];
  pullDiagnostics: boolean;
  /** Which server holds the file, for a running one (absent from an older host). */
  kind?: string | null;
  root?: string | null;
  pid?: number | null;
}

/** The `lsp-stopped` event. `server` is the server's KIND, the `kind` of a status. */
export interface LspStopped {
  root: string;
  server: string;
  pid?: number | null;
}

/**
 * Whether the server that stopped is the one holding a file with this status.
 *
 * By identity, never by path: roots nest (a package with its own tsconfig has its own
 * server under the project's), so "the file is under the stopped root" also matched files
 * of a server that is still running. The root is compared as the exact string Rust sent in
 * both places, so the path separator does not matter. The process id tells a server from
 * its replacement at the same root, whose files a late stop must not forget.
 */
export function stoppedOwns(status: LspStatus, stopped: LspStopped): boolean {
  if (status.state !== "running") return false;
  if (status.root == null || status.kind == null) return false;
  if (status.root !== stopped.root || status.kind !== stopped.server) return false;
  return status.pid == null || stopped.pid == null || status.pid === stopped.pid;
}

/** The status of a file whose server stopped under it. */
export function stoppedStatus(was: LspStatus): LspStatus {
  return { ...was, state: "stopped", detail: null, pid: null };
}

export interface LspChip {
  label: string;
  /** What hovering the chip says. */
  title: string;
  /** `start`: ask to allow servers for the project. `retry`: open the file at its server
   *  again (after a stop, a failure, or installing a missing server). */
  action: "start" | "retry" | "none";
  /** The words on the retry button. */
  actionLabel?: string;
  /** For a missing server: the line that installs it, shown so it can be copied. */
  command?: string;
}

/**
 * The server a file of this language would be opened at, named before one runs. Mirrors
 * `Kind::name` and `find_server` in `lsp_host.rs`: which TypeScript server it is depends
 * on the project's own TypeScript (version 7 is its own server), and only Rust knows that
 * once it looks, so both are named. Null for a language with no server.
 */
export function serverNameFor(languageId: string | null | undefined): string | null {
  if (languageId === "rust") return "rust-analyzer";
  if (languageId === "typescript" || languageId === "javascript") {
    return "the project's own tsc, or typescript-language-server";
  }
  return null;
}

/** The question asked before the first server starts in a project. The yes covers every
 *  language in the project, so it says which server this file needs AND that. */
export function startQuestion(languageId: string | null | undefined): string {
  const server = serverNameFor(languageId);
  return (
    `Start a language server for this project?\n\n` +
    (server ? `This file needs ${server}. ` : "") +
    "It gives completion, hover, go to definition and errors as you type. It is a program from this project or your computer, and it runs code the project names (TypeScript plugins, Rust build scripts), the same as opening the folder in another editor.\n\n" +
    "Saying yes covers TypeScript, JavaScript and Rust files in this project."
  );
}

/** The words for the editor's status chip, and what hovering it says. `languageId` is the
 *  open file's, so the chip can name the server before one runs. */
export function chipFor(
  decision: "start" | "ask" | "no",
  status: LspStatus | null,
  languageId?: string | null,
): LspChip | null {
  if (decision === "no") return null;
  if (decision === "ask") {
    const server = serverNameFor(languageId);
    return {
      label: languageId === "rust" ? "Start rust-analyzer" : server ? "Start TypeScript server" : "Start language server",
      title:
        (server ? `For this file: ${server}. ` : "") +
        "Completion, hover, go to definition and errors as you type. It runs code this project names, like opening the folder in another editor.",
      action: "start",
    };
  }
  if (!status || status.state === "none") return null;
  if (status.state === "running") {
    return { label: status.server ?? "language server", title: "Language server running", action: "none" };
  }
  if (status.state === "stopped") {
    return {
      label: "Language server stopped",
      title: `${status.server ?? "The language server"} stopped while this file was open. Completion, hover and errors as you type are off until it is started again.`,
      action: "retry",
      actionLabel: "Start again",
    };
  }
  if (status.state === "missing") {
    const command = status.detail?.trim() || undefined;
    const name = status.server ?? serverNameFor(languageId);
    const what = name ? `${name[0].toUpperCase()}${name.slice(1)} is not installed.` : "Not installed.";
    return {
      label: status.server ? `No ${status.server}` : "No language server",
      title: command ? `${what} To install: ${command}` : what,
      action: "retry",
      actionLabel: "Check again",
      command,
    };
  }
  return {
    label: status.server ? `${status.server} failed` : "Language server failed",
    title: status.detail ?? "It did not start.",
    action: "retry",
    actionLabel: "Try again",
  };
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
