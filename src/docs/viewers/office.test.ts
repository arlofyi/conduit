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
