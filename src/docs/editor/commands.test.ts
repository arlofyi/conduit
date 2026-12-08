import { describe, expect, it } from "vitest";
import { linkTextFor, pasteAsLink, toggleTask, wrapSelection } from "./commands";

describe("wrapSelection", () => {
  it("wraps the selection and keeps it selected", () => {
    expect(wrapSelection("say hello now", { from: 4, to: 9 }, "**", "**")).toEqual({
      change: { from: 4, to: 9, insert: "**hello**" },
      selection: { from: 6, to: 11 },
    });
  });
  it("unwraps when the marks are already inside the selection", () => {
    expect(wrapSelection("say **hello** now", { from: 4, to: 13 }, "**", "**")).toEqual({
      change: { from: 4, to: 13, insert: "hello" },
      selection: { from: 4, to: 9 },
    });
  });
  it("unwraps when the marks sit just outside it", () => {
    expect(wrapSelection("say **hello** now", { from: 6, to: 11 }, "**", "**")).toEqual({
      change: { from: 4, to: 13, insert: "hello" },
      selection: { from: 4, to: 9 },
    });
  });
  it("puts the cursor between the marks when nothing is selected", () => {
    expect(wrapSelection("ab", { from: 1, to: 1 }, "*", "*")).toEqual({
      change: { from: 1, to: 1, insert: "**" },
      selection: { from: 2, to: 2 },
    });
  });
});

describe("linkTextFor", () => {
  const files = ["a/Note.md", "b/Other.md", "c/note.md", "img/p.png"];
  it("writes a wikilink with the shortest name that is still unambiguous", () => {
    expect(linkTextFor("b/Other.md", files, null)).toBe("[[Other]]");
    expect(linkTextFor("a/Note.md", files, null)).toBe("[[a/Note]]");
    expect(linkTextFor("img/p.png", files, null, { embed: true })).toBe("![[p.png]]");
  });
  it("writes a markdown link when the vault asks for them", () => {
    expect(linkTextFor("b/My Other.md", ["b/My Other.md"], true)).toBe("[My Other](b/My%20Other.md)");
    expect(linkTextFor("img/p.png", files, true, { embed: true })).toBe("![](img/p.png)");
  });
});

describe("pasteAsLink", () => {
  it("makes a link of the selection when one url is pasted over it", () => {
    expect(pasteAsLink("the site", "https://example.com/x")).toBe("[the site](https://example.com/x)");
    expect(pasteAsLink("the site", "  http://a.b \n")).toBe("[the site](http://a.b)");
  });
  it("leaves every other paste alone", () => {
    expect(pasteAsLink("", "https://example.com")).toBeNull();
    expect(pasteAsLink("sel", "not a url")).toBeNull();
    expect(pasteAsLink("sel", "https://a.b and more")).toBeNull();
    expect(pasteAsLink("two\nlines", "https://a.b")).toBeNull();
    expect(pasteAsLink("sel", "javascript:alert(1)")).toBeNull();
  });
});

describe("toggleTask", () => {
  it("flips the one character inside the box", () => {
    expect(toggleTask("- [ ] a", 2)).toEqual({ from: 3, to: 4, insert: "x" });
    expect(toggleTask("- [x] a", 2)).toEqual({ from: 3, to: 4, insert: " " });
    expect(toggleTask("- [X] a", 2)).toEqual({ from: 3, to: 4, insert: " " });
  });
  it("does nothing when there is no box there any more", () => {
    expect(toggleTask("- text", 2)).toBeNull();
  });
});
