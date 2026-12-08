import { describe, expect, it } from "vitest";
import { createDrafts } from "./drafts";

describe("createDrafts", () => {
  it("keeps a saved text and gives it back", () => {
    const d = createDrafts();
    expect(d.get("s1:d0")).toBeUndefined();
    d.save("s1:d0", "edited", { live: true });
    expect(d.get("s1:d0")).toBe("edited");
  });

  it("forgets a text equal to the one it started from", () => {
    const d = createDrafts();
    d.save("k", "edited", { live: true });
    d.save("k", "proposal", { live: true, unchanged: "proposal" });
    expect(d.get("k")).toBeUndefined();
    d.save("c", "", { live: true, unchanged: "" });
    expect(d.get("c")).toBeUndefined();
  });

  it("prunes every key that is no longer live", () => {
    const d = createDrafts();
    d.save("s1:d0", "a", { live: true });
    d.save("s1:d1", "b", { live: true });
    d.save("s2:d0", "c", { live: true });
    d.prune(["s1:d1"]);
    expect(d.get("s1:d0")).toBeUndefined();
    expect(d.get("s1:d1")).toBe("b");
    expect(d.get("s2:d0")).toBeUndefined();
  });

  it("does not let a pruned key come back from a late save", () => {
    // The overlay's unmount saves AFTER its diff was answered and pruned: that save must
    // not resurrect the text for the next diff that reuses the key (ids restart per
    // connection).
    const d = createDrafts();
    d.save("s1:d0", "edited", { live: true });
    d.prune([]);
    d.save("s1:d0", "edited", { live: false });
    expect(d.get("s1:d0")).toBeUndefined();
  });

  it("drops an existing text when a save says the key is no longer live", () => {
    const d = createDrafts();
    d.save("k", "edited", { live: true });
    d.save("k", "edited again", { live: false });
    expect(d.get("k")).toBeUndefined();
  });

  it("forgets one key on request", () => {
    const d = createDrafts();
    d.save("k", "x", { live: true });
    d.forget("k");
    expect(d.get("k")).toBeUndefined();
  });

  it("instances are independent", () => {
    const a = createDrafts();
    const b = createDrafts();
    a.save("k", "x", { live: true });
    expect(b.get("k")).toBeUndefined();
  });
});
