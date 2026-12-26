// Whether a text viewer (CSV, Canvas) may edit a file, and if not, why. Pure.

/** The folder of Conduit's generated pages (memory spec 6.9), compared as Windows does. */
function inConduitPages(path: string): boolean {
  const first = path.replace(/^\/+/, "").split("/")[0] ?? "";
  return first.replace(/[. ]+$/, "").toLowerCase() === "_conduit";
}

/** Null when the file may be edited; otherwise the sentence to show above it. */
export function readOnlyReason(path: string, _text: string, f: { faithful: boolean; tooLarge: boolean }): string | null {
  if (inConduitPages(path)) return "Conduit writes this page itself, so it is shown read-only.";
  if (f.tooLarge) return "This file is too large to edit here.";
  if (!f.faithful) return "Conduit can show this file but not edit it without changing its layout.";
  return null;
}
