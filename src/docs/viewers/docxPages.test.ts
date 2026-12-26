// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableIframePageLoading": true, "disableJavaScriptEvaluation": true, "disableCSSFileLoading": true}}
import { describe, expect, it } from "vitest";
import { docxPages, safeValue } from "./docxPages";

describe("Word pages", () => {
  it("a_remote_image_in_a_docx_is_parked, and scripts never survive", () => {
    const { html } = docxPages(
      '<p>Hi</p><img src="https://evil.example/x.png?d=1"><script>alert(1)</script><img src="data:image/png;base64,AAAA"><iframe srcdoc="x"></iframe><p onclick="x()">y</p>',
      "",
    );
    expect(html).not.toMatch(/\ssrc="https:/);
    expect(html).toContain("data-remote-src=");
    expect(html).not.toMatch(/<script|<iframe|onclick/);
    expect(html).toContain('src="data:image/png;base64,AAAA"');
  });

  it("keeps what makes a page: sections, classes, widths and merged cells", () => {
    const { html } = docxPages(
      '<div class="docx-wrapper"><section class="docx" style="width: 595pt; padding: 72pt;"><article><p class="docx_heading1"><span style="font-style: italic;">T</span></p><table><tr><td colspan="2" style="border-top: 1px solid black;">w</td></tr></table></article></section></div>',
      ".docx_heading1 { font-weight: bold; }",
    );
    expect(html).toMatch(/^<div class="docx-wrapper"><section class="docx"/);
    expect(html).toMatch(/<span style="font-style: italic;?">T<\/span>/);
    expect(html).toContain("595pt");
    expect(html).toContain('colspan="2"');
    expect(html).toContain('class="docx_heading1"');
  });

  it("drops styles that load something or leave the page", () => {
    const { html, css } = docxPages(
      '<p style="background-image: url(https://evil.example/a.png); color: red;">x</p><p style="position: fixed; color: blue;">y</p>',
      '@import url("https://evil.example/a.css"); .a { background-image: url(https://evil.example/b.png); color: green; } .b { position: fixed; color: teal; }',
    );
    expect(html + css).not.toMatch(/evil|fixed|import/);
    expect(html).toContain("red");
    expect(css).toContain("green");
    expect(css).toContain("teal");
  });

  it("knows an address however it is written", () => {
    for (const bad of ["url(//x/a)", 'url("http://x")', "URL( 'x.png' )", "u\\72l(http://x)", 'image-set("http://x" 1x)', "url(data:image/png;base64,AA), url(http://x)"]) {
      expect(safeValue(bad), bad).toBe(false);
    }
    for (const good of ["url(data:image/png;base64,AA)", "1px solid black", 'counter(a, decimal) ".\\9"', "var(--docx-minor)"]) {
      expect(safeValue(good), good).toBe(true);
    }
  });
});
