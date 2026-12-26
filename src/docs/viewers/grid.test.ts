import { describe, expect, it } from "vitest";
import { at, blockName, blockOf, columnName, fromTsv, inView, moveBy, numberIn, offsets, toTsv, totals } from "./gridModel";
import { formatNumber, formatText, general } from "./numFmt";

describe("names", () => {
  it("counts columns as spreadsheets do", () => {
    expect([0, 25, 26, 51, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "AZ", "ZZ", "AAA"]);
    expect(blockName(blockOf({ anchor: { r: 4, c: 2 }, focus: { r: 0, c: 0 } }))).toBe("A1:C5");
  });
});

describe("moving", () => {
  const filled = (_: number, c: number) => c !== 3 && c < 6;
  const go = (key: string, more: { shift?: boolean; mod?: boolean } = {}, from = at(1, 1)) =>
    moveBy(from, { key, shift: false, mod: false, ...more }, { rows: 10, cols: 8 }, 5, filled);
  it("steps, stops at the edge and extends", () => {
    expect(go("ArrowRight")).toEqual(at(1, 2));
    expect(go("ArrowUp", {}, at(0, 0))).toEqual(at(0, 0));
    expect(go("ArrowDown", { shift: true })).toEqual({ anchor: { r: 1, c: 1 }, focus: { r: 2, c: 1 } });
    expect(go("a")).toBeNull();
  });
  it("jumps to the end of a run, then over the gap", () => {
    expect(go("ArrowRight", { mod: true })).toEqual(at(1, 2));
    expect(go("ArrowRight", { mod: true }, at(1, 2))).toEqual(at(1, 4));
    expect(go("ArrowRight", { mod: true }, at(1, 5))).toEqual(at(1, 7));
  });
});

describe("what is in view", () => {
  it("finds it in uneven rows", () => {
    const y = offsets(5, (i) => (i === 1 ? 100 : 20));
    expect(y).toEqual([0, 20, 120, 140, 160, 180]);
    expect(inView(y, 30, 10, 0)).toEqual([1, 1]);
    expect(inView(y, 0, 1000, 3)).toEqual([0, 4]);
  });
});

describe("clipboard", () => {
  it("goes out and comes back", () => {
    const cells = [["a", 'say "hi"'], ["two\nlines", "tab\there"], ["", "x"]];
    const text = toTsv({ r0: 0, c0: 0, r1: 2, c1: 1 }, (r, c) => cells[r][c]);
    expect(fromTsv(text)).toEqual(cells);
  });
  it("reads what other programs write", () => {
    expect(fromTsv("a\tb\r\nc\td\r\n")).toEqual([["a", "b"], ["c", "d"]]);
    expect(fromTsv('6" pipe')).toEqual([['6" pipe']]);
    expect(fromTsv("")).toEqual([[""]]);
  });
});

describe("totals", () => {
  it("adds numbers and counts the rest", () => {
    expect(totals(["1,200", "0.1", 0.2, "x", ""])).toEqual({ count: 4, numbers: 3, sum: 1200.3 });
    expect(numberIn("007")).toBeNull();
    expect(numberIn("2026-12-26")).toBeNull();
  });
});

describe("number formats", () => {
  const show = (n: number, f: string) => formatNumber(n, f).text;
  it("numbers", () => {
    expect(show(1250.5, "#,##0.00")).toBe("1,250.50");
    expect(show(1.005, "0.00")).toBe("1.01");
    expect(show(-1234, "#,##0;(#,##0)")).toBe("(1,234)");
    expect(show(-3, "0.0")).toBe("-3.0");
    expect(show(-0.001, "0.0")).toBe("0.0");
    expect(show(0, '0;-0;"none"')).toBe("none");
    expect(show(0.256, "0.0%")).toBe("25.6%");
    expect(show(12345678, '0.0,,"M"')).toBe("12.3M");
    expect(show(1234.5, "0.00E+00")).toBe("1.23E+03");
    expect(show(5, "000")).toBe("005");
    expect(show(0.5, "#.##")).toBe(".5");
    expect(show(99, '"£"#,##0.00')).toBe("£99.00");
    expect(show(99, "[$€-407]#,##0")).toBe("€99");
    expect(show(7, '_("$"* #,##0_)')).toBe(" $7 ");
    expect(formatNumber(-5, "0;[Red]-0")).toEqual({ text: "-5", color: "#e0433a" });
  });
  it("dates and times", () => {
    expect(show(46382, "yyyy-mm-dd")).toBe("2026-12-26");
    expect(show(46382.75, "d mmm yyyy h:mm AM/PM")).toBe("26 Dec 2026 6:00 PM");
    expect(show(46382, "dddd")).toBe("Saturday");
    expect(show(1.5, "[h]:mm:ss")).toBe("36:00:00");
    expect(show(0.0208333, "mm:ss")).toBe("30:00");
    expect(show(1, "yyyy-mm-dd")).toBe("1900-01-01");
    expect(formatNumber(0, "yyyy-mm-dd", true).text).toBe("1904-01-01");
  });
  it("no format, and formats not drawn", () => {
    expect(general(0.1 + 0.2)).toBe("0.3");
    expect(general(123456789012)).toBe("1.23457E+11");
    expect(show(0.5, "# ?/?")).toBe("0.5");
    expect(show(3, "[>2]0.0;0")).toBe("3");
    expect(formatText("x", '0;0;0;"<"@">"')).toBe("<x>");
    expect(formatText("x", "0.00")).toBe("x");
  });
});
