import { describe, expect, it } from "vitest";
import { linkAction } from "./proseLink";

describe("linkAction", () => {
  it("opens an http or https address outside the app", () => {
    expect(linkAction("https://example.com/a?b=1&c=2")).toEqual({ kind: "open", url: "https://example.com/a?b=1&c=2" });
    expect(linkAction("http://example.com")).toEqual({ kind: "open", url: "http://example.com/" });
    expect(linkAction("HTTPS://Example.com/x")).toEqual({ kind: "open", url: "https://example.com/x" });
  });

  it("does nothing for an address that would move the app's own window", () => {
    // A hash is the router's: following it would change the page under the chat.
    expect(linkAction("#usage")).toEqual({ kind: "nothing" });
    expect(linkAction("notes/today.md")).toEqual({ kind: "nothing" });
    expect(linkAction("/docs")).toEqual({ kind: "nothing" });
    expect(linkAction("//example.com/x")).toEqual({ kind: "nothing" });
  });

  it("does nothing for any other scheme", () => {
    for (const href of ["javascript:alert(1)", "file:///etc/passwd", "mailto:a@b.c", "tauri://localhost/x", "data:text/html,x"]) {
      expect(linkAction(href)).toEqual({ kind: "nothing" });
    }
  });

  it("does nothing for an empty or missing address", () => {
    expect(linkAction("")).toEqual({ kind: "nothing" });
    expect(linkAction("   ")).toEqual({ kind: "nothing" });
    expect(linkAction(null)).toEqual({ kind: "nothing" });
    expect(linkAction(undefined)).toEqual({ kind: "nothing" });
    expect(linkAction("https://")).toEqual({ kind: "nothing" });
  });
});
