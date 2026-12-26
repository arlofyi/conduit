import { describe, expect, it } from "vitest";
import { AUTOSAVE_MS, afterSave, isDirty, onDiskChange, openBuffer, type Buffer } from "./buffer";

const stat = (mtimeMs: number, size: number) => ({ mtimeMs, size });

function buffer(): Buffer {
  return openBuffer("a.md", "one\r\ntwo", stat(100, 8));
}

describe("buffer", () => {
  it("opens clean, with the editor's text and the file's shape", () => {
    const b = buffer();
    expect(b.savedDoc).toBe("one\ntwo");
    expect(b.shape.eol).toBe("\r\n");
    expect(isDirty(b, "one\ntwo")).toBe(false);
    expect(isDirty(b, "one\ntwo!")).toBe(true);
    expect(b.conflict).toBeNull();
  });

  it("autosaves two seconds after the last edit", () => {
    expect(AUTOSAVE_MS).toBe(2000);
  });

  it("recognises its own save coming back from the watcher", () => {
    const b = afterSave(buffer(), "one\ntwo!", stat(200, 9));
    expect(onDiskChange(b, "one\ntwo!", stat(200, 9))).toBe("ours");
    // Within the clock's grain is still ours.
    expect(onDiskChange(b, "one\ntwo!", stat(200.4, 9))).toBe("ours");
  });

  it("reloads a clean buffer when another app saved", () => {
    expect(onDiskChange(buffer(), "one\ntwo", stat(300, 20))).toBe("reload");
    expect(onDiskChange(buffer(), "one\ntwo", stat(300, 8))).toBe("reload");
  });

  it("raises a conflict when another app saved over unsaved edits", () => {
    expect(onDiskChange(buffer(), "one\ntwo and mine", stat(300, 20))).toBe("conflict");
  });

  it("is clean again after a save, and the conflict is gone", () => {
    const conflicted: Buffer = { ...buffer(), conflict: stat(300, 20) };
    const b = afterSave(conflicted, "mine", stat(400, 4));
    expect(b.conflict).toBeNull();
    expect(b.savedStat).toEqual(stat(400, 4));
    expect(isDirty(b, "mine")).toBe(false);
  });
});

describe("a lone carriage return", () => {
  it("does not make an unopened-and-unedited buffer dirty", () => {
    const b = openBuffer("x.csv", "a\rb", { mtimeMs: 1, size: 3 });
    // CodeMirror splits on a lone CR and gives back "\n".
    expect(isDirty(b, "a\nb")).toBe(false);
  });
});
