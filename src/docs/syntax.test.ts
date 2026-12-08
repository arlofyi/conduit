import { describe, expect, it } from "vitest";
import cases from "../../src-tauri/src/vault_syntax_cases.json";
import { findLinks, findTags, resolveLink } from "./syntax";

interface ScanCase {
  name: string;
  text: string;
  links: unknown[];
  tags: string[];
  inlineTags?: string[];
}
interface ResolveCase {
  name: string;
  files: string[];
  from: string;
  target: string;
  expect: string | null;
  aliases?: Record<string, string[]>;
}

// The same file Rust's scanner is tested against (vault_scan.rs, vault_index.rs). If the
// index and the screen ever disagree about what a link is, one of the two suites is red.
describe("shared syntax fixture", () => {
  const scan = cases.scan as ScanCase[];
  const resolve = cases.resolve as ResolveCase[];

  it("has the cases", () => {
    expect(scan.length).toBeGreaterThanOrEqual(30);
    expect(resolve.length).toBeGreaterThanOrEqual(15);
  });

  for (const c of scan) {
    it(`links: ${c.name}`, () => {
      const got = findLinks(c.text).map(({ from: _f, to: _t, ...rest }) => rest);
      expect(got).toEqual(c.links);
    });
    it(`tags: ${c.name}`, () => {
      const seen: string[] = [];
      for (const t of findTags(c.text)) if (!seen.includes(t.tag)) seen.push(t.tag);
      expect(seen).toEqual(c.inlineTags ?? c.tags);
    });
    it(`offsets: ${c.name}`, () => {
      for (const l of findLinks(c.text)) expect(c.text.slice(l.from, l.to)).toBe(l.raw);
      for (const t of findTags(c.text)) expect(c.text.slice(t.from, t.to)).toBe(`#${t.tag}`);
    });
  }

  for (const c of resolve) {
    it(`resolve: ${c.name}`, () => {
      expect(resolveLink(c.target, c.from, c.files, c.aliases ?? {})).toBe(c.expect);
    });
  }
});

describe("findLinks", () => {
  it("never throws on odd input", () => {
    for (const s of ["[[", "[[]]", "![[", "](", "[a](", "[a](<", "---\n", "#", "﻿# T", "<!--", "```", "[".repeat(5000), "`".repeat(5000)]) {
      expect(() => findLinks(s)).not.toThrow();
      expect(() => findTags(s)).not.toThrow();
    }
  });

  it("reports offsets past a BOM and past astral characters", () => {
    const text = "﻿🙂 [[A]] #t";
    const [link] = findLinks(text);
    expect(text.slice(link.from, link.to)).toBe("[[A]]");
    const [tag] = findTags(text);
    expect(text.slice(tag.from, tag.to)).toBe("#t");
  });

  it("leaves an invalid percent escape as written", () => {
    expect(findLinks("[a](100%zz.md)")[0].target).toBe("100%zz.md");
    expect(findLinks("[b](caf%C3%A9.md)")[0].target).toBe("café.md");
  });
});
