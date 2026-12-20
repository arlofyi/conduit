// Which viewer draws a vault file, by its extension. Pure.
//
// `file_kinds.json` is shared with Rust (`vault_commands::opens_in_system_app`), so the
// window and the command agree on which files may be handed to the system's own app: only
// the kinds Docs knows plus Office files, never a script, a launcher or a web page (an agent
// can write into this folder; a program there must not be one click from running).

import kinds from "../../src-tauri/src/file_kinds.json";

export type FileKind = "note" | "image" | "csv" | "canvas" | "pdf" | "docx" | "xlsx" | "audio" | "video" | "office" | "other";

function extOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function fileKind(path: string): FileKind {
  const ext = extOf(path);
  for (const [kind, exts] of Object.entries(kinds as Record<string, string[]>)) {
    if (exts.includes(ext)) return kind as FileKind;
  }
  return "other";
}

/** Whether "Open in default app" is offered. Notes open in Obsidian instead. */
export function opensInSystemApp(path: string): boolean {
  const k = fileKind(path);
  return k !== "other" && k !== "note";
}

/** What the reader draws for a file. A CSV or canvas reaches the reader only when the editor
 *  could not open it as text (not UTF-8, too large, in iCloud), and then it is "other": a
 *  sentence and "Open in default app", never a blank pane. */
export function readerView(path: string): "note" | "image" | "pdf" | "docx" | "xlsx" | "media" | "other" {
  const k = fileKind(path);
  if (k === "note" || k === "image" || k === "pdf" || k === "docx" || k === "xlsx") return k;
  if (k === "audio" || k === "video") return "media";
  return "other";
}
