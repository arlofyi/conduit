// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableIframePageLoading": true, "disableJavaScriptEvaluation": true, "disableCSSFileLoading": true}}
import { describe, expect, it } from "vitest";
import { docxHtml, sheetRows } from "./office";

describe("office", () => {
  it("a_remote_image_in_a_docx_is_parked, and scripts never survive", () => {
    const out = docxHtml('<p>Hi</p><img src="https://evil.example/x.png?d=1"><script>alert(1)</script><img src="data:image/png;base64,AAAA">');
    expect(out).not.toMatch(/\ssrc="https:/);
    expect(out).toContain("data-remote-src=");
    expect(out).not.toContain("<script");
    expect(out).toContain('src="data:image/png;base64,AAAA"');
  });

  it("cells_become_text_and_are_capped", () => {
    const rows = sheetRows(
      [
        ["name", 3, true, null, new Date(Date.UTC(2026, 11, 19))],
        ...Array.from({ length: 10 }, (_, i) => [`r${i}`]),
      ],
      5,
      3,
    );
    expect(rows[0]).toEqual(["name", "3", "TRUE"]);
    expect(rows.length).toBe(5);
    const dates = sheetRows([[new Date(Date.UTC(2026, 11, 19))]]);
    expect(dates[0][0]).toBe("2026-12-19");
  });
});

describe("Word structure", () => {
  it("keeps headings, emphasis, lists and merged cells", () => {
    const raw =
      '<p class="docx_Heading1">Terms</p>' +
      '<p><span style="font-weight: bold">Bold</span> <span style="font-style: italic">it</span> <span style="text-decoration: underline">u</span></p>' +
      '<p class="docx docx-num-1-0">first</p><p class="docx-num-1-0">second</p>' +
      '<p class="docx-num-2-0">dot</p>' +
      '<table><tr><td colspan="2">wide</td></tr></table>';
    const style = 'p.docx-num-1-0:before { content: counter(docx-num-1-0, decimal)"."; }\np.docx-num-2-0:before { content: "•"; }';
    const out = docxHtml(raw, style);
    expect(out).toContain("<h1>Terms</h1>");
    expect(out).toContain("<strong>Bold</strong>");
    expect(out).toContain("<em>it</em>");
    expect(out).toContain("<u>u</u>");
    expect(out).toContain("<ol><li>first</li><li>second</li></ol>");
    expect(out).toContain("<ul><li>dot</li></ul>");
    expect(out).toContain('colspan="2"');
  });
});
