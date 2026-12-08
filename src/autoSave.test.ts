// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AUTO_SAVE_LABEL,
  AUTO_SAVE_MODES,
  LARGE_FILE_BYTES,
  LARGE_FILE_LINES,
  SAVE_CONFLICT,
  SAVE_MISSING,
  createDebouncer,
  isLargeFile,
  mayAutoSave,
  parseAutoSaveMode,
  saveRefusal,
  type Timers,
} from "./autoSave";

function fakeTimers() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    set: (fn, ms) => {
      due.set(next, { at: now + ms, fn });
      return next++;
    },
    clear: (h) => void due.delete(h as number),
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...due]) {
      if (t.at <= now) {
        due.delete(id);
        t.fn();
      }
    }
  };
  return { timers, advance };
}

describe("parseAutoSaveMode", () => {
  it("reads the three modes and turns anything else off", () => {
    for (const m of AUTO_SAVE_MODES) expect(parseAutoSaveMode(m)).toBe(m);
    for (const bad of [null, undefined, "", "always", "AFTERDELAY", "1"]) {
      expect(parseAutoSaveMode(bad)).toBe("off");
    }
  });
  it("has a label for every mode", () => {
    for (const m of AUTO_SAVE_MODES) expect(AUTO_SAVE_LABEL[m]).toBeTruthy();
  });
});

describe("mayAutoSave", () => {
  const ok = { dirty: true, readOnly: false, conflict: false, saving: false };
  it("saves a dirty, writable, unconflicted, idle buffer", () => {
    expect(mayAutoSave(ok)).toBe(true);
  });
  it("never saves over a conflict, a read-only buffer, a clean one or a save in flight", () => {
    expect(mayAutoSave({ ...ok, conflict: true })).toBe(false);
    expect(mayAutoSave({ ...ok, readOnly: true })).toBe(false);
    expect(mayAutoSave({ ...ok, dirty: false })).toBe(false);
    expect(mayAutoSave({ ...ok, saving: true })).toBe(false);
  });
});

describe("createDebouncer", () => {
  it("fires once, after the last touch", () => {
    const { timers, advance } = fakeTimers();
    const ran: string[] = [];
    const d = createDebouncer(1000, (p) => ran.push(p), timers);
    d.touch("a");
    advance(600);
    d.touch("a");
    advance(600);
    expect(ran).toEqual([]);
    advance(400);
    expect(ran).toEqual(["a"]);
    advance(5000);
    expect(ran).toEqual(["a"]);
    expect(d.pending()).toEqual([]);
  });
  it("keeps one wait per path", () => {
    const { timers, advance } = fakeTimers();
    const ran: string[] = [];
    const d = createDebouncer(1000, (p) => ran.push(p), timers);
    d.touch("a");
    advance(500);
    d.touch("b");
    expect(d.pending().sort()).toEqual(["a", "b"]);
    advance(500);
    expect(ran).toEqual(["a"]);
    advance(500);
    expect(ran).toEqual(["a", "b"]);
  });
  it("cancels one path or all of them", () => {
    const { timers, advance } = fakeTimers();
    const ran: string[] = [];
    const d = createDebouncer(1000, (p) => ran.push(p), timers);
    d.touch("a");
    d.touch("b");
    d.cancel("a");
    advance(1000);
    expect(ran).toEqual(["b"]);
    d.touch("a");
    d.touch("b");
    d.cancelAll();
    advance(1000);
    expect(ran).toEqual(["b"]);
  });
});

describe("saveRefusal", () => {
  it("reads Rust's two refusals out of an error, and nothing else", () => {
    expect(saveRefusal(SAVE_CONFLICT)).toBe("conflict");
    expect(saveRefusal(new Error(SAVE_MISSING))).toBe("missing");
    expect(saveRefusal("atomic rename failed: denied")).toBeNull();
    expect(saveRefusal(undefined)).toBeNull();
  });
});

describe("isLargeFile", () => {
  it("is large past either limit", () => {
    expect(isLargeFile(LARGE_FILE_BYTES, LARGE_FILE_LINES)).toBe(false);
    expect(isLargeFile(LARGE_FILE_BYTES + 1, 10)).toBe(true);
    expect(isLargeFile(10, LARGE_FILE_LINES + 1)).toBe(true);
  });
});

describe("the refusal strings", () => {
  it("are the ones Rust sends", () => {
    const rust = readFileSync("src-tauri/src/fsops.rs", "utf8");
    expect(rust).toContain(`pub const SAVE_CONFLICT: &str = "${SAVE_CONFLICT}";`);
    expect(rust).toContain(`pub const SAVE_MISSING: &str = "${SAVE_MISSING}";`);
  });
});
