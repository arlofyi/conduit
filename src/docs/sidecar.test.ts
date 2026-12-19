import { describe, expect, it } from "vitest";
import { pageSection, sidecarPath, sidecarTemplate } from "./sidecar";

describe("sidecar", () => {
  it("the_sidecar_sits_beside_the_file", () => {
    expect(sidecarPath("Papers/Study.pdf")).toBe("Papers/Study.pdf (notes).md");
    expect(sidecarPath("Study.pdf")).toBe("Study.pdf (notes).md");
  });

  it("refuses a name a note cannot have", () => {
    for (const p of ["a#b.pdf", "x/y^.pdf", "w|z.pdf", "[x].pdf", "c:d.pdf"]) expect(sidecarPath(p), p).toBeNull();
  });

  it("the_template_links_back_as_a_property", () => {
    const t = sidecarTemplate("Papers/Study.pdf");
    expect(t.startsWith('---\nannotates: "[[Study.pdf]]"\n---\n')).toBe(true);
    expect(t).toContain("# Notes on Study.pdf");
  });

  it("a_page_section_names_the_page", () => {
    expect(pageSection("Papers/Study.pdf", 4)).toBe("\n## Page 4\n\n[[Study.pdf#page=4]]\n\n");
    expect(sidecarTemplate("Study.pdf", 4)).toContain("## Page 4");
  });
});
