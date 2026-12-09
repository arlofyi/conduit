// Language servers in the editor: Monaco's providers forward to `lsp_host.rs`.
//
// A file is opened at the server when the editor first shows it (`attach`, called only
// after the person allowed servers for the project) and closed when its model is
// disposed. Every request sends pending edits first, and an answer for an older version
// of the text is dropped.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { monaco } from "../monaco/setup";
import { useStore } from "../store";
import {
  CHANGE_DEBOUNCE_MS,
  DIAGNOSTICS_DEBOUNCE_MS,
  LSP_LANGUAGES,
  completionInsert,
  completionKindName,
  completionList,
  definitionTargets,
  diagnosticsOf,
  markupText,
  severityName,
  stoppedOwns,
  stoppedStatus,
  toEditorRange,
  toLspPosition,
  type LspStatus,
  type LspStopped,
  type WireCompletion,
  type WireDiagnostic,
} from "./lspModel";

const OWNER = "conduit-lsp";

interface Doc {
  path: string;
  projectId: string;
  model: monaco.editor.ITextModel;
  status: LspStatus;
  version: number;
  changeTimer: number | undefined;
  diagTimer: number | undefined;
  listeners: monaco.IDisposable[];
}

const docs = new Map<string, Doc>();
const byModel = new WeakMap<monaco.editor.ITextModel, Doc>();
/** A start in flight, so two panes showing one file ask once. */
const opening = new Map<string, Promise<LspStatus>>();
let wired = false;
const stopListeners = new Set<(path: string, status: LspStatus) => void>();

/**
 * Hear about a file whose language server stopped while the file was open (a crash or a
 * kill; closing the file is not that). `status` is what the file's chip should now say.
 * Returns the unsubscribe.
 */
export function onLspStopped(fn: (path: string, status: LspStatus) => void): () => void {
  stopListeners.add(fn);
  return () => {
    stopListeners.delete(fn);
  };
}

/** A server is supplying this file's errors: the checker cache's are not drawn over it. */
export function lspOwns(path: string): boolean {
  return docs.get(path)?.status.state === "running";
}

const running = (model: monaco.editor.ITextModel): Doc | null => {
  const d = byModel.get(model);
  return d && d.status.state === "running" ? d : null;
};

async function flush(doc: Doc): Promise<void> {
  if (doc.changeTimer === undefined) return;
  window.clearTimeout(doc.changeTimer);
  doc.changeTimer = undefined;
  doc.version += 1;
  await invoke("lsp_change", { path: doc.path, version: doc.version, text: doc.model.getValue() }).catch(
    () => {},
  );
}

async function ask<T>(doc: Doc, method: string, params: object): Promise<T | null> {
  await flush(doc);
  const at = doc.model.getVersionId();
  try {
    const reply = await invoke<T>("lsp_request", { path: doc.path, method, params });
    // The text moved on while the server was thinking: its positions are about old text.
    return doc.model.isDisposed() || doc.model.getVersionId() !== at ? null : reply;
  } catch {
    return null;
  }
}

function draw(doc: Doc, list: WireDiagnostic[]): void {
  if (doc.model.isDisposed()) return;
  monaco.editor.setModelMarkers(
    doc.model,
    OWNER,
    list.map((d) => ({
      ...toEditorRange(d.range),
      message: d.message,
      severity: monaco.MarkerSeverity[severityName(d.severity)],
      source: d.source,
      code: d.code === undefined ? undefined : String(d.code),
    })),
  );
}

/** Some servers only answer when asked for errors (TypeScript 7's own). */
function pullSoon(doc: Doc): void {
  if (!doc.status.pullDiagnostics) return;
  window.clearTimeout(doc.diagTimer);
  doc.diagTimer = window.setTimeout(() => {
    void ask<unknown>(doc, "textDocument/diagnostic", {}).then((r) => {
      if (r !== null) draw(doc, diagnosticsOf(r));
    });
  }, DIAGNOSTICS_DEBOUNCE_MS);
}

function wire(): void {
  if (wired) return;
  wired = true;

  void listen<{ path: string; diagnostics: unknown }>("lsp-diagnostics", ({ payload }) => {
    const doc = docs.get(payload.path);
    if (doc) draw(doc, diagnosticsOf(payload.diagnostics));
  });
  // The server went away (it crashed, or its last file closed): forget what it knew, for
  // the files THAT server held (`stoppedOwns`), and tell whoever shows one of them.
  void listen<LspStopped>("lsp-stopped", ({ payload }) => {
    for (const doc of [...docs.values()]) {
      if (!stoppedOwns(doc.status, payload)) continue;
      forget(doc);
      const status = stoppedStatus(doc.status);
      for (const fn of [...stopListeners]) fn(doc.path, status);
    }
  });
  monaco.editor.onWillDisposeModel((model) => {
    const doc = byModel.get(model);
    if (!doc) return;
    forget(doc);
    void invoke("lsp_close", { path: doc.path }).catch(() => {});
  });

  // Go to definition in ANOTHER file: Monaco has no model for it, so Conduit opens it.
  monaco.editor.registerEditorOpener({
    openCodeEditor(source, resource, where) {
      const from = source.getModel();
      const doc = from ? byModel.get(from) : undefined;
      if (!doc) return false;
      const line = !where ? 1 : "startLineNumber" in where ? where.startLineNumber : where.lineNumber;
      const col = !where ? 1 : "startColumn" in where ? where.startColumn : where.column;
      useStore.getState().openFile(doc.projectId, resource.fsPath, { reveal: { line, col } });
      return true;
    },
  });

  monaco.languages.registerCompletionItemProvider(LSP_LANGUAGES, {
    // Every server's trigger characters differ; asking after any of the common ones is
    // harmless, and a server that has nothing to say answers with nothing.
    triggerCharacters: [".", ":", '"', "'", "/", "@", "<", "#"],
    async provideCompletionItems(model, position, context) {
      const doc = running(model);
      if (!doc) return null;
      const reply = await ask<unknown>(doc, "textDocument/completion", {
        position: toLspPosition(position),
        context: {
          triggerKind: context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter ? 2 : 1,
          triggerCharacter: context.triggerCharacter,
        },
      });
      if (reply === null) return null;
      const word = model.getWordUntilPosition(position);
      const wordRange = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      const { items, incomplete } = completionList(reply);
      return {
        incomplete,
        suggestions: items.map((item) => {
          const insert = completionInsert(item);
          const label = typeof item.label === "string" ? item.label : item.label.label;
          return {
            label,
            kind: monaco.languages.CompletionItemKind[completionKindName(item.kind)],
            detail: item.detail,
            documentation: docOf(item.documentation),
            sortText: item.sortText,
            filterText: item.filterText,
            preselect: item.preselect,
            commitCharacters: item.commitCharacters,
            insertText: insert.text,
            insertTextRules: insert.snippet
              ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
              : undefined,
            range: insert.range ?? wordRange,
            additionalTextEdits: item.additionalTextEdits?.map((e) => ({
              range: toEditorRange(e.range),
              text: e.newText,
            })),
            // Kept for `resolve`: the server wants its own item back, and it must go to
            // the server that made it (a Rust and a TypeScript server can both be running).
            wire: item,
            wirePath: doc.path,
          } as monaco.languages.CompletionItem & { wire: WireCompletion; wirePath: string };
        }),
      };
    },
    async resolveCompletionItem(item) {
      const { wire, wirePath } = item as monaco.languages.CompletionItem & {
        wire?: WireCompletion;
        wirePath?: string;
      };
      const doc = wirePath ? docs.get(wirePath) : undefined;
      if (!wire || !doc || doc.status.state !== "running") return item;
      try {
        const full = await invoke<WireCompletion>("lsp_request", {
          path: doc.path,
          method: "completionItem/resolve",
          params: wire,
        });
        return { ...item, detail: full.detail ?? item.detail, documentation: docOf(full.documentation) ?? item.documentation };
      } catch {
        return item;
      }
    },
  });

  monaco.languages.registerHoverProvider(LSP_LANGUAGES, {
    async provideHover(model, position) {
      const doc = running(model);
      if (!doc) return null;
      const reply = await ask<{ contents?: unknown; range?: Parameters<typeof toEditorRange>[0] }>(
        doc,
        "textDocument/hover",
        { position: toLspPosition(position) },
      );
      const text = markupText(reply?.contents);
      if (!reply || text.length === 0) return null;
      return {
        contents: text.map((value) => ({ value })),
        range: reply.range ? toEditorRange(reply.range) : undefined,
      };
    },
  });

  monaco.languages.registerDefinitionProvider(LSP_LANGUAGES, {
    async provideDefinition(model, position) {
      const doc = running(model);
      if (!doc) return null;
      const reply = await ask<unknown>(doc, "textDocument/definition", { position: toLspPosition(position) });
      return definitionTargets(reply).map((t) => ({ uri: monaco.Uri.file(t.path), range: t.range }));
    },
  });

  monaco.languages.registerSignatureHelpProvider(LSP_LANGUAGES, {
    signatureHelpTriggerCharacters: ["(", ","],
    signatureHelpRetriggerCharacters: [")"],
    async provideSignatureHelp(model, position) {
      const doc = running(model);
      if (!doc) return null;
      const reply = await ask<{
        signatures?: { label: string; documentation?: unknown; parameters?: { label: string | [number, number]; documentation?: unknown }[] }[];
        activeSignature?: number;
        activeParameter?: number;
      }>(doc, "textDocument/signatureHelp", { position: toLspPosition(position) });
      if (!reply?.signatures?.length) return null;
      return {
        value: {
          signatures: reply.signatures.map((s) => ({
            label: s.label,
            documentation: docOf(s.documentation),
            parameters: (s.parameters ?? []).map((p) => ({ label: p.label, documentation: docOf(p.documentation) })),
          })),
          activeSignature: reply.activeSignature ?? 0,
          activeParameter: reply.activeParameter ?? 0,
        },
        dispose() {},
      };
    },
  });
}

function docOf(documentation: unknown): monaco.IMarkdownString | undefined {
  const text = markupText(documentation);
  return text.length ? { value: text.join("\n\n") } : undefined;
}

function forget(doc: Doc): void {
  window.clearTimeout(doc.changeTimer);
  window.clearTimeout(doc.diagTimer);
  doc.listeners.forEach((l) => l.dispose());
  docs.delete(doc.path);
  byModel.delete(doc.model);
  if (!doc.model.isDisposed()) monaco.editor.setModelMarkers(doc.model, OWNER, []);
}

/**
 * Open `path` at its language server, starting the server if this is its first file.
 * The caller has already decided the person allowed it (`lspDecision`).
 */
export function attach(
  project: { id: string; path: string },
  path: string,
  model: monaco.editor.ITextModel,
): Promise<LspStatus> {
  wire();
  const have = docs.get(path);
  if (have && have.model === model) return Promise.resolve(have.status);
  const inFlight = opening.get(path);
  if (inFlight) return inFlight;
  const started = invoke<LspStatus>("lsp_open", {
    project: project.path,
    path,
    language: model.getLanguageId(),
    text: model.getValue(),
  })
    .then((status) => {
      if (model.isDisposed()) {
        if (status.state === "running") void invoke("lsp_close", { path }).catch(() => {});
        return status;
      }
      const doc: Doc = {
        path,
        projectId: project.id,
        model,
        status,
        version: 1,
        changeTimer: undefined,
        diagTimer: undefined,
        listeners: [],
      };
      if (status.state !== "running") return status;
      docs.set(path, doc);
      byModel.set(model, doc);
      doc.listeners.push(
        model.onDidChangeContent(() => {
          window.clearTimeout(doc.changeTimer);
          doc.changeTimer = window.setTimeout(() => {
            void flush(doc);
          }, CHANGE_DEBOUNCE_MS);
          pullSoon(doc);
        }),
      );
      // The checker cache's markers for this file give way to the server's.
      monaco.editor.setModelMarkers(model, "conduit-diagnostics", []);
      pullSoon(doc);
      return status;
    })
    .catch(
      (e): LspStatus => ({
        state: "failed",
        server: null,
        detail: String(e),
        triggers: [],
        signatureTriggers: [],
        pullDiagnostics: false,
      }),
    )
    .finally(() => opening.delete(path));
  opening.set(path, started);
  return started;
}
