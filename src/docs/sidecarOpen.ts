// Open (or make) the note beside a file. The note is made with its template only when it
// does not exist (never replacing one); a PDF page's section is added through the note's own
// tab and save, never by writing the file here.

import { invoke } from "@tauri-apps/api/core";
import { tellCouldNot, tellError } from "../tell";
import { useDocsStore } from "./docsStore";
import { pageSection, sidecarPath, sidecarTemplate } from "./sidecar";

export async function openSidecar(path: string, page?: number): Promise<void> {
  const sp = sidecarPath(path);
  if (!sp) {
    tellError("This file's name cannot have a note beside it.");
    return;
  }
  const docs = useDocsStore.getState();
  const exists = docs.index?.notes.some((n) => n.path.toLowerCase() === sp.toLowerCase()) ?? false;
  try {
    if (!exists) {
      await invoke<string>("vault_create_note_with", { path: sp, text: sidecarTemplate(path, page) });
      await useDocsStore.getState().refreshIndex();
    } else if (page) {
      useDocsStore.setState({ pendingInsert: { path: sp, text: pageSection(path, page) } });
    }
    useDocsStore.getState().open(sp, null, { newTab: true });
  } catch (e) {
    tellCouldNot("make the note beside that file", e, "docs-sidecar");
  }
}
