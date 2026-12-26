// Open (or make) the note beside a file. The note is made with its template only when it
// does not exist (never replacing one); a section for a PDF page or a moment in a
// recording is added through the note's own
// tab and save, never by writing the file here.

import { invoke } from "@tauri-apps/api/core";
import { tellCouldNot, tellError } from "../tell";
import { useDocsStore } from "./docsStore";
import { pageSection, sidecarPath, sidecarTemplate, timeSection } from "./sidecar";
import { clock } from "./viewers/audio";

export async function openSidecar(path: string, at?: { page: number } | { time: number }): Promise<void> {
  const section = at && ("page" in at ? pageSection(path, at.page) : timeSection(path, at.time, clock(at.time)));
  const sp = sidecarPath(path);
  if (!sp) {
    tellError("This file's name cannot have a note beside it.");
    return;
  }
  const docs = useDocsStore.getState();
  const exists = docs.index?.notes.some((n) => n.path.toLowerCase() === sp.toLowerCase()) ?? false;
  try {
    if (!exists) {
      await invoke<string>("vault_create_note_with", { path: sp, text: sidecarTemplate(path, section) });
      await useDocsStore.getState().refreshIndex();
    } else if (section) {
      useDocsStore.setState({ pendingInsert: { path: sp, text: section } });
    }
    useDocsStore.getState().open(sp, null, { newTab: true });
  } catch (e) {
    tellCouldNot("make the note beside that file", e, "docs-sidecar");
  }
}
