import { describe, expect, it } from "vitest";
import { enclosing, symbolsOf } from "./symbols";

const names = (text: string, lang: string) =>
  symbolsOf(text, lang).map((s) => `${"  ".repeat(s.depth)}${s.kind} ${s.name} ${s.line}-${s.endLine}`);

describe("symbolsOf", () => {
  it("reads TypeScript declarations and nests methods in their class", () => {
    const text = [
      "export const LIMIT = 3;",
      "export function top(a: number) {",
      "  if (a) {",
      "    run(a);",
      "  }",
      "}",
      "export class Box<T> {",
      "  private items: T[] = [];",
      "  add(item: T): void {",
      "    this.items.push(item);",
      "  }",
      "  async load() {",
      "  }",
      "}",
      "const pick = (x: number) => x;",
      "export interface Shape { a: number }",
      "run(1) {",
    ].join("\n");
    expect(names(text, "typescript")).toEqual([
      "const LIMIT 1-1",
      "function top 2-6",
      "class Box 7-14",
      "  method add 9-11",
      "  method load 12-14",
      "function pick 15-15",
      "type Shape 16-17",
    ]);
  });
  it("reads Rust items and nests functions in an impl", () => {
    const text = [
      "pub struct Store {",
      "}",
      "impl<T> Reader for Store {",
      "    pub(crate) async fn read(&self) {",
      "    }",
      "    fn close(self) {}",
      "}",
      "const MAX_BYTES: usize = 4;",
      "#[cfg(test)]",
      "mod tests {",
      "    fn helper() {}",
      "}",
    ].join("\n");
    expect(names(text, "rust")).toEqual([
      "type Store 1-2",
      "class Reader for Store 3-7",
      "  function read 4-5",
      "  function close 6-7",
      "const MAX_BYTES 8-9",
      "module tests 10-12",
      "  function helper 11-12",
    ]);
  });
  it("reads Python, Go and PHP", () => {
    expect(names("class A:\n    def run(self):\n        pass\nasync def main():\n    pass", "python")).toEqual([
      "class A 1-3",
      "  function run 2-3",
      "function main 4-5",
    ]);
    expect(names("type T struct{}\nfunc (t *T) Run() {}\nfunc main() {}", "go")).toEqual([
      "type T 1-1",
      "method Run 2-2",
      "function main 3-3",
    ]);
    expect(names("<?php\nfinal class A {\n  public static function make() {}\n}", "php")).toEqual([
      "class A 2-4",
      "  function make 3-4",
    ]);
  });
  it("reads Markdown headings by level and skips code fences", () => {
    expect(names("# One\ntext\n## Two\n```\n# not a heading\n```\n# Three", "markdown")).toEqual([
      "heading One 1-6",
      "  heading Two 3-6",
      "heading Three 7-7",
    ]);
  });
  it("offers nothing for a language it does not know, or a comment", () => {
    expect(symbolsOf("function a() {}", "plaintext")).toEqual([]);
    expect(symbolsOf("// function a() {}\n * class B", "typescript")).toEqual([]);
  });
});

describe("enclosing", () => {
  const syms = symbolsOf("class A {\n  one() {\n  }\n  two() {\n  }\n}\nfunction b() {\n}", "typescript");
  it("names the symbols around a line, outermost first", () => {
    expect(enclosing(syms, 2).map((s) => s.name)).toEqual(["A", "one"]);
    expect(enclosing(syms, 5).map((s) => s.name)).toEqual(["A", "two"]);
    expect(enclosing(syms, 6).map((s) => s.name)).toEqual(["A", "two"]);
    expect(enclosing(syms, 8).map((s) => s.name)).toEqual(["b"]);
    expect(enclosing([], 3)).toEqual([]);
  });
});
