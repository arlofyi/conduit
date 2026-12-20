// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableIframePageLoading": true, "disableJavaScriptEvaluation": true, "disableCSSFileLoading": true}}

import { describe, expect, it } from "vitest";
import { renderMarkdown, splitInsights } from "./markdown";

const RULE = "─".repeat(40);

describe("splitInsights", () => {
  it("lifts an Insight block out of the text around it, without its rules", () => {
    const source = `Done.\n\n\`★ Insight ${RULE}\`\n- First point.\n- Second point.\n\`${RULE}\`\n\nNext steps follow.`;

    expect(splitInsights(source)).toEqual([
      { kind: "md", text: "Done." },
      { kind: "insight", text: "- First point.\n- Second point." },
      { kind: "md", text: "Next steps follow." },
    ]);
  });

  it("finds a block whose closing rule runs on after the last point, with no backticks", () => {
    const source = `★ Insight ${RULE}\n\nSteps could hold one paragraph.\nTitles got 18. ${RULE}`;

    expect(splitInsights(source)).toEqual([
      { kind: "insight", text: "Steps could hold one paragraph.\nTitles got 18." },
    ]);
  });

  it("finds every block in a message", () => {
    const block = (text: string) => `\`★ Insight ${RULE}\`\n${text}\n\`${RULE}\``;
    const kinds = splitInsights(`${block("One.")}\n\nBetween.\n\n${block("Two.")}`).map((segment) => segment.kind);

    expect(kinds).toEqual(["insight", "md", "insight"]);
  });

  it("leaves text with no block, or with only a short dash, as it is", () => {
    expect(splitInsights("Plain ── text.")).toEqual([{ kind: "md", text: "Plain ── text." }]);
  });
});

describe("remote images", () => {
  it("parks one, markdown or raw HTML, and keeps an inline data image", () => {
    for (const src of ["![a](https://example.com/p.png)", '<img src="HTTPS://example.com/p.png">']) {
      const out = renderMarkdown(src);
      expect(out).not.toMatch(/\ssrc=/);
      expect(out).toMatch(/data-remote-src="(https|HTTPS):\/\/example\.com\/p\.png"/);
    }
    expect(renderMarkdown("![d](data:image/png;base64,AAAA)")).toContain('src="data:image/png;base64,AAAA"');
  });
});

describe("remote images the browser would clean up", () => {
  const BYPASS = ['<img src="ht&#9;tps://example.com/p.png">', '<img src="https&#10;://example.com/p.png">',
    '<img src="&#1;https://example.com/p.png">', '<img src="&#31;https://example.com/p.png">'];
  it("parks every spelling", () => {
    for (const src of BYPASS) {
      const out = renderMarkdown(src);
      expect(out, src).not.toMatch(/\ssrc=/);
      expect(out, src).toContain("data-remote-src=");
    }
  });
});
