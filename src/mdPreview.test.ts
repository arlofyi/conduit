import { describe, expect, it, vi } from "vitest";
import { choosePreview, createChoices, previewShown } from "./mdPreview";

describe("a Markdown file's Preview/Source choice", () => {
  it("falls back to the default until the person chooses", () => {
    const c = createChoices();
    expect(previewShown(c, "g1", "/p/README.md", false)).toBe(false);
    expect(previewShown(c, "g1", "/p/README.md", true)).toBe(true);
    expect(previewShown(c, "g1", null, true)).toBe(false);
  });

  it("outlives the pane component: the same pane mounted again reads its choice", () => {
    const c = createChoices();
    choosePreview(c, "g1", "/p/README.md", true);
    expect(previewShown(c, "g1", "/p/README.md", false)).toBe(true);
    expect(previewShown(c, "g1", "/p/OTHER.md", false)).toBe(false);
  });

  it("a new pane (a split, a tab dragged over) takes the file's last choice", () => {
    const c = createChoices();
    choosePreview(c, "g1", "/p/README.md", true);
    expect(previewShown(c, "g2", "/p/README.md", false)).toBe(true);
  });

  it("two panes on one file can still differ: source beside its preview", () => {
    const c = createChoices();
    choosePreview(c, "g1", "/p/README.md", true);
    choosePreview(c, "g2", "/p/README.md", false);
    expect(previewShown(c, "g1", "/p/README.md", false)).toBe(true);
    expect(previewShown(c, "g2", "/p/README.md", true)).toBe(false);
  });

  it("tells subscribers about a change, and only a change", () => {
    const c = createChoices();
    const heard = vi.fn();
    const off = c.subscribe(heard);
    c.set("/a.md", true);
    c.set("/a.md", true);
    expect(heard).toHaveBeenCalledTimes(1);
    off();
    c.set("/a.md", false);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("is bounded: the choice made longest ago goes first", () => {
    const c = createChoices(2);
    c.set("/a.md", true);
    c.set("/b.md", true);
    c.set("/a.md", false); // touched again: now the newest
    c.set("/c.md", true);
    expect(c.size()).toBe(2);
    expect(c.get("/b.md")).toBeUndefined();
    expect(c.get("/a.md")).toBe(false);
  });
});
