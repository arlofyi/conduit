// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableIframePageLoading": true, "disableJavaScriptEvaluation": true, "disableCSSFileLoading": true}}
import { describe, expect, it } from "vitest";
import { clickTarget } from "./readerClick";

describe("clickTarget", () => {
  it("a link inside a diagram is a link, never a navigation", () => {
    const div = document.createElement("div");
    div.innerHTML = '<figure class="mermaid-diagram"><svg><a href="https://x.example"><text id="t">A</text></a></svg></figure><figure class="mermaid-diagram"><svg><g id="g"></g></svg></figure>';
    expect(clickTarget(div.querySelector("#t"))).toBe("anchor");
    expect(clickTarget(div.querySelector("#g"))).toBe("diagram");
    expect(clickTarget(div)).toBe(null);
  });
});
