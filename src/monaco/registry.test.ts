import { describe, it, expect, beforeEach } from "vitest";
import * as registry from "./registry";
import {
  acquire,
  release,
  ensureModel,
  model,
  dirtyOf,
  setSaved,
  disposeIfUnreferenced,
  setModelFactory,
  saving,
  type RegistryModel,
  type ModelFactory,
} from "./registry";

// A fake ITextModel: version id bumps on every edit; jumpTo walks it back (undo-to-saved).
class FakeModel implements RegistryModel {
  version = 1;
  value = "";
  disposed = false;
  private listeners = new Set<() => void>();
  getValue() {
    return this.value;
  }
  getAlternativeVersionId() {
    return this.version;
  }
  onDidChangeContent(listener: () => void) {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }
  dispose() {
    this.disposed = true;
  }
  edit() {
    this.version += 1;
    this.value += "x";
    this.listeners.forEach((l) => l());
  }
  jumpTo(v: number) {
    this.version = v;
    this.listeners.forEach((l) => l());
  }
}

let last: FakeModel;
let created = 0;
const fakeFactory: ModelFactory = () => {
  last = new FakeModel();
  created += 1;
  return last;
};

const B = { mtimeMs: 1, size: 1 };
function init() {
  return { value: "seed", languageId: "plaintext", readOnly: false, baseline: B };
}

beforeEach(() => {
  setModelFactory(fakeFactory);
  saving.clear();
  created = 0;
});

describe("registry ref-counting", () => {
  it("acquire/release track the count and only dispose at zero", () => {
    expect(acquire("/a")).toBe(1);
    expect(acquire("/a")).toBe(2);
    ensureModel("/a", init());
    expect(release("/a")).toBe(1);
    expect(disposeIfUnreferenced("/a")).toBe(false); // still referenced
    expect(model("/a")).toBeDefined();
    expect(release("/a")).toBe(0);
    expect(disposeIfUnreferenced("/a")).toBe(true); // now reclaimed
    expect(last.disposed).toBe(true);
    expect(model("/a")).toBeUndefined();
  });
});

describe("registry dirty logic (version-id idiom)", () => {
  it("is clean at load, dirty after an edit, clean again after undo-to-saved", () => {
    acquire("/b");
    ensureModel("/b", init());
    expect(dirtyOf("/b")).toBe(false);
    last.edit();
    expect(dirtyOf("/b")).toBe(true);
    last.jumpTo(1); // undo back to the saved version id
    expect(dirtyOf("/b")).toBe(false);
  });

  it("setSaved marks the current version as clean", () => {
    acquire("/c");
    ensureModel("/c", init());
    last.edit();
    expect(dirtyOf("/c")).toBe(true);
    setSaved("/c", { mtimeMs: 2, size: 2 });
    expect(dirtyOf("/c")).toBe(false);
  });

  it("dirtyOf is false when there is no loaded model", () => {
    acquire("/d"); // refCount only, no ensureModel
    expect(dirtyOf("/d")).toBe(false);
  });
});

describe("registry model reuse", () => {
  it("ensureModel is a no-op when a model already exists (no double read)", () => {
    acquire("/e");
    const m1 = ensureModel("/e", init()).model;
    const m2 = ensureModel("/e", init()).model;
    expect(m2).toBe(m1);
    expect(created).toBe(1);
  });
});

describe("registry edit and blur signals", () => {
  it("reports each of the person's edits with the path, and none made inside a save", () => {
    const seen: string[] = [];
    const off = registry.onEdit((p) => seen.push(p));
    registry.acquire("/sig/a.ts");
    registry.ensureModel("/sig/a.ts", init());
    last.edit();
    last.edit();
    expect(seen).toEqual(["/sig/a.ts", "/sig/a.ts"]);
    saving.add("/sig/a.ts");
    last.edit();
    saving.delete("/sig/a.ts");
    expect(seen).toHaveLength(2);
    off();
    last.edit();
    expect(seen).toHaveLength(2);
    registry.release("/sig/a.ts");
    registry.disposeIfUnreferenced("/sig/a.ts");
  });

  it("passes a blur on to its listeners until they leave", () => {
    const seen: string[] = [];
    const off = registry.onBlur((p) => seen.push(p));
    registry.notifyBlur("/sig/b.ts");
    off();
    registry.notifyBlur("/sig/b.ts");
    expect(seen).toEqual(["/sig/b.ts"]);
  });
});

describe("the same file in two panes", () => {
  it("shares one model, one dirty state and one saved point; closing one keeps the other's", () => {
    const path = "/two/a.ts";
    registry.acquire(path);
    const first = registry.ensureModel(path, init()).model;
    registry.acquire(path);
    expect(registry.ensureModel(path, init()).model).toBe(first);
    expect(created).toBe(1);
    last.edit();
    expect(registry.dirtyOf(path)).toBe(true);
    // A save from either pane is THE save.
    registry.setSaved(path, { mtimeMs: 2, size: 2 });
    expect(registry.dirtyOf(path)).toBe(false);
    expect(registry.baseline(path)).toEqual({ mtimeMs: 2, size: 2 });
    // One pane closes its tab.
    registry.release(path);
    expect(registry.disposeIfUnreferenced(path)).toBe(false);
    expect(last.disposed).toBe(false);
    expect(registry.model(path)?.model).toBe(first);
    // The other closes too.
    registry.release(path);
    expect(registry.disposeIfUnreferenced(path)).toBe(true);
    expect(last.disposed).toBe(true);
  });
});
