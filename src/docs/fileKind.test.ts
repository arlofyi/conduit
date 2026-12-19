import { describe, expect, it } from "vitest";
import { fileKind, opensInSystemApp } from "./fileKind";

describe("fileKind", () => {
  it("routes each extension, in any case", () => {
    const cases: [string, string][] = [
      ["a.md", "note"], ["A.MD", "note"],
      ["p.png", "image"], ["p.JPEG", "image"], ["p.svg", "image"], ["p.avif", "image"],
      ["t.csv", "csv"], ["t.TSV", "csv"],
      ["b.canvas", "canvas"],
      ["d.pdf", "pdf"], ["d.PDF", "pdf"],
      ["w.docx", "docx"], ["x.xlsx", "xlsx"],
      ["s.mp3", "audio"], ["s.FLAC", "audio"], ["s.m4a", "audio"],
      ["v.mp4", "video"], ["v.webm", "video"], ["v.mov", "video"],
      ["old.doc", "office"], ["deck.pptx", "office"], ["sheet.ods", "office"], ["r.rtf", "office"],
      ["archive.tar.gz", "other"], ["Makefile", "other"], ["run.sh", "other"], ["x.desktop", "other"],
    ];
    for (const [path, kind] of cases) expect(fileKind(path), path).toBe(kind);
  });

  it("offers the system app only for kinds Docs knows and Office files", () => {
    for (const p of ["d.pdf", "w.docx", "deck.pptx", "v.mp4", "t.csv", "b.canvas", "p.png"]) {
      expect(opensInSystemApp(p), p).toBe(true);
    }
    for (const p of ["run.sh", "x.desktop", "page.html", "a.command", "tool.jar", "Makefile", "a.md"]) {
      expect(opensInSystemApp(p), p).toBe(false);
    }
  });
});
