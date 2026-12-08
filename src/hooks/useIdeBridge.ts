// App-level half of the Conduit-as-IDE bridge (the per-pane half is in CodeEditorPane):
//
// 1. Pushes the per-machine diagnostics prefs to Rust at boot (the engine starts with
//    its own defaults, which match, but a user who changed them must not get a run
//    under the wrong ones before the first toggle).
// 2. Draws the checker cache (`ide-diagnostics`) as Monaco markers. The cache is per
//    SESSION DIRECTORY and the editor is per project, so a file is shown with whatever
//    the most recent run that covered it said.
// 3. Moves the live selection when the session the user is looking at changes: claude
//    keeps the last selection it was sent and attaches it to every prompt, so a session
//    that stops being "the one in front" must be told to forget it (route_selection).
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { monaco } from "../monaco/setup";
import { useStore } from "../store";
import { ideTargetSession, toMarkers, type WireDiagnostic } from "../ideBridge";

import { lspOwns } from "../lsp/lspClient";

const OWNER = "conduit-diagnostics";

type DiagFile = { path: string; diagnostics: WireDiagnostic[] };

/** path -> latest diagnostics. Module-level so a model created later (a file opened
 * after the run) still gets its markers. */
const latest = new Map<string, WireDiagnostic[]>();

function apply(path: string) {
  const model = monaco.editor.getModel(monaco.Uri.file(path));
  if (!model) return;
  // One source of errors per file: where a language server runs it supplies them, and
  // these would draw the same error twice. Claude still reads the checker cache.
  if (lspOwns(path)) {
    monaco.editor.setModelMarkers(model, OWNER, []);
    return;
  }
  monaco.editor.setModelMarkers(model, OWNER, toMarkers(latest.get(path) ?? []));
}

function ingest(files: DiagFile[]) {
  for (const f of files) {
    if (f.diagnostics.length === 0) latest.delete(f.path);
    else latest.set(f.path, f.diagnostics);
    apply(f.path);
  }
}

export function useIdeBridge() {
  useEffect(() => {
    void invoke("ide_set_diagnostics_prefs", useStore.getState().ideDiagnostics).catch(() => {});

    const un = listen<{ dir: string; files: DiagFile[] }>("ide-diagnostics", ({ payload }) =>
      ingest(payload.files),
    );
    void invoke<{ dir: string; files: DiagFile[] }[]>("ide_diagnostics_snapshot")
      .then((all) => all.forEach((d) => ingest(d.files)))
      .catch(() => {});
    const created = monaco.editor.onDidCreateModel((m) => {
      if (m.uri.scheme !== "file") return;
      // Compare as URIs, not fsPath: Monaco lower-cases a Windows drive letter.
      const key = m.uri.toString();
      for (const p of latest.keys()) if (monaco.Uri.file(p).toString() === key) apply(p);
    });

    // Selection retargeting: one comparison per project per store change, and an
    // invoke only when a project's target actually moved.
    const targets = new Map<string, string | null>();
    const check = () => {
      const { layouts } = useStore.getState();
      for (const [projectId, layout] of Object.entries(layouts)) {
        const t = ideTargetSession(layout);
        if (targets.has(projectId) && targets.get(projectId) === t) continue;
        const first = !targets.has(projectId);
        targets.set(projectId, t);
        // The first sighting only records: nothing has been routed for it yet.
        if (first) continue;
        void invoke("ide_selection", {
          projectId,
          targetSessionId: t,
          kind: "retarget",
          selection: null,
          path: null,
        }).catch(() => {});
      }
    };
    check();
    const unsub = useStore.subscribe((s, prev) => {
      if (s.layouts !== prev.layouts) check();
    });

    return () => {
      void un.then((f) => f());
      created.dispose();
      unsub();
    };
  }, []);
}
