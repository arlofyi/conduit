import { describe, expect, it } from "vitest";
import { sourceLabel } from "./sourceLabel";

describe("sourceLabel", () => {
  it("shows host and path without scheme, .git or a trailing slash", () => {
    expect(sourceLabel({ url: "https://github.com/owner/repo" })).toBe("From github.com/owner/repo");
    expect(sourceLabel({ url: "https://github.com/owner/repo.git" })).toBe("From github.com/owner/repo");
    expect(sourceLabel({ url: "https://github.com/owner/repo/" })).toBe("From github.com/owner/repo");
    expect(sourceLabel({ url: "https://git.example.com:8443/a/b.git" })).toBe("From git.example.com:8443/a/b");
  });
  it("drops a query and a fragment", () => {
    expect(sourceLabel({ url: "https://github.com/o/r?x=1#y" })).toBe("From github.com/o/r");
  });
  it("tolerates odd input and never throws", () => {
    expect(sourceLabel(null)).toBe("From git");
    expect(sourceLabel(undefined)).toBe("From git");
    expect(sourceLabel({})).toBe("From git");
    expect(sourceLabel({ url: "" })).toBe("From git");
    expect(sourceLabel({ url: 42 })).toBe("From git");
    expect(sourceLabel({ url: "not a url" })).toBe("From not a url");
    expect(sourceLabel({ url: "https://" })).toBe("From https://");
    expect(sourceLabel({ url: "https://github.com" })).toBe("From github.com");
  });
});
