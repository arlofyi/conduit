import { describe, expect, it } from "vitest";
import { browserCommand } from "./openInBrowser";

const page = "https://example.com/authorize?state=a&code=b%20c";

describe("how a web page is opened on each system", () => {
  it("uses the system's own opener, with the address as one argument", () => {
    expect(browserCommand("darwin", page)).toEqual({ file: "open", args: [page] });
    expect(browserCommand("linux", page)).toEqual({ file: "xdg-open", args: [page] });
  });

  it("on Windows asks the shell's URL handler directly, so no command line is parsed", () => {
    // `cmd /c start` would read `&` in a sign-in address as "and then run this".
    expect(browserCommand("win32", page)).toEqual({
      file: "rundll32",
      args: ["url.dll,FileProtocolHandler", page],
    });
  });

  it("falls back to xdg-open on any other system", () => {
    expect(browserCommand("freebsd", page).file).toBe("xdg-open");
  });
});
