import { describe, expect, it } from "vitest";
import { BrowserRefused, isThisMac, webAddress } from "./browser";

describe("a web address as typed", () => {
  it("is made whole", () => {
    expect(webAddress("example.com/pricing")).toBe("https://example.com/pricing");
    expect(webAddress("  http://example.com ")).toBe("http://example.com/");
  });

  it("is refused when it is not the web", () => {
    for (const typed of ["file:///etc/hosts", "javascript:alert(1)", "chrome://settings", "", "   "]) {
      expect(() => webAddress(typed), typed).toThrow(BrowserRefused);
    }
  });
});

describe("an address an agent may not open", () => {
  it("is anything on this Mac or the network around it", () => {
    for (const address of ["http://localhost:8530/", "http://127.0.0.1/", "http://[::1]/", "http://192.168.1.4/", "http://10.0.0.2/", "http://172.20.1.1/", "http://printer.local/"]) {
      expect(isThisMac(address), address).toBe(true);
    }
  });

  it("is not the open web", () => {
    for (const address of ["https://example.com/", "https://172.217.0.1/", "https://localhost.example.com/"]) {
      expect(isThisMac(address), address).toBe(false);
    }
  });
});
