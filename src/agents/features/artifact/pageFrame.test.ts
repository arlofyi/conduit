import { describe, expect, it } from "vitest";
import { frameSrc } from "./pageFrame";

describe("where a page's frame may load from", () => {
  it("takes the engine's page address as given", () => {
    const url = "http://127.0.0.1:8559/api/artifact-pages/a?key=k";
    expect(frameSrc(url)).toBe(url);
  });

  it("takes nothing that is not the engine's page route on this computer", () => {
    expect(frameSrc("https://evil.example/api/artifact-pages/a")).toBeNull();
    expect(frameSrc("http://127.0.0.1.evil.example/api/artifact-pages/a")).toBeNull();
    expect(frameSrc("http://127.0.0.1:8559/api/other")).toBeNull();
    expect(frameSrc("http://127.0.0.1:8559@evil.example/api/artifact-pages/a")).toBeNull();
    expect(frameSrc("javascript:alert(1)//http://127.0.0.1:1/api/artifact-pages/a")).toBeNull();
    expect(frameSrc("not an address")).toBeNull();
    expect(frameSrc(undefined)).toBeNull();
  });
});
