// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableIframePageLoading": true, "disableJavaScriptEvaluation": true, "disableCSSFileLoading": true}}
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { cellKey, openWorkbook, parseRef } from "./xlsx";

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (list: [string, string, string][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
    .map(([id, type, to]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${to}"/>`)
    .join("")}</Relationships>`;

function book(sheet: string, more: Record<string, string> = {}): Uint8Array {
  const files: Record<string, string> = {
    "_rels/.rels": rels([["r1", "officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": `<workbook ${NS} xmlns:r="${REL}"><sheets><sheet name="One" sheetId="1" r:id="rId1"/><sheet name="Gone" sheetId="2" state="hidden" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": rels([["rId1", "worksheet", "worksheets/sheet1.xml"], ["rId2", "sharedStrings", "sharedStrings.xml"], ["rId3", "styles", "styles.xml"]]),
    "xl/worksheets/sheet1.xml": `<worksheet ${NS}>${sheet}</worksheet>`,
    "xl/sharedStrings.xml": `<sst ${NS}><si><t>Item</t></si><si><r><t>Bold </t></r><r><t>part</t></r><rPh><t>no</t></rPh></si></sst>`,
    "xl/styles.xml":
      `<styleSheet ${NS}><numFmts><numFmt numFmtId="170" formatCode="&quot;£&quot;#,##0.00"/></numFmts>` +
      `<fonts><font><sz val="11"/></font><font><b/><sz val="14"/><color rgb="FFFF0000"/></font></fonts>` +
      `<fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.5"/></patternFill></fill></fills>` +
      `<borders><border/><border><bottom style="thin"><color auto="1"/></bottom></border></borders>` +
      `<cellXfs><xf numFmtId="0"/><xf numFmtId="170" fontId="1" fillId="1" borderId="1"><alignment horizontal="center" wrapText="1"/></xf></cellXfs></styleSheet>`,
    ...more,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

describe("workbooks", () => {
  it("reads values, formats, styles, widths, merges and frozen panes", () => {
    const b = openWorkbook(
      book(
        `<sheetViews><sheetView showGridLines="0"><pane ySplit="1" state="frozen"/></sheetView></sheetViews><cols><col min="2" max="2" width="20"/><col min="3" max="3" hidden="1" width="9"/></cols>` +
          `<sheetData><row r="1" ht="30"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>` +
          `<row r="3"><c r="B3" s="1"><f>SUM(B1:B2)</f><v>1250.5</v></c><c r="C3" t="b"><v>1</v></c><c r="D3" t="e"><v>#DIV/0!</v></c></row></sheetData>` +
          `<mergeCells><mergeCell ref="A5:C6"/></mergeCells>`,
      ),
    );
    expect(b.sheets).toEqual(["One"]);
    const s = b.read(0);
    expect(s.cells.get(cellKey(0, 0))?.text).toBe("Item");
    expect(s.cells.get(cellKey(0, 1))?.text).toBe("Bold part");
    const sum = s.cells.get(cellKey(2, 1))!;
    expect(sum).toMatchObject({ text: "£1,250.50", value: 1250.5, formula: "=SUM(B1:B2)", kind: "number" });
    expect(sum.look).toMatchObject({ bold: true, size: 14, color: "#ff0000", align: "center", wrap: true });
    expect(sum.look?.fill).toBe("#a2b9e2");
    expect(sum.look?.border).toEqual([undefined, undefined, "currentColor", undefined]);
    expect(s.cells.get(cellKey(2, 2))?.text).toBe("TRUE");
    expect(s.cells.get(cellKey(2, 3))?.text).toBe("#DIV/0!");
    expect([s.widths.get(1), s.widths.get(2), s.heights.get(0)]).toEqual([145, 0, 40]);
    expect(s.merges).toEqual([{ r0: 4, c0: 0, r1: 5, c1: 2 }]);
    expect([s.rows, s.cols, s.frozenRows, s.gridlines]).toEqual([6, 4, 1, false]);
  });

  it("follows cells that leave their place out", () => {
    const s = openWorkbook(book("<sheetData><row><c><v>1</v></c><c><v>2</v></c></row><row><c><v>3</v></c></row></sheetData>")).read(0);
    expect([cellKey(0, 0), cellKey(0, 1), cellKey(1, 0)].map((k) => s.cells.get(k)?.text)).toEqual(["1", "2", "3"]);
  });

  it("says no to what is not a workbook", () => {
    expect(() => openWorkbook(strToU8("hello"))).toThrow();
    expect(() => openWorkbook(zipSync({ "a.xml": strToU8("<a/>") }))).toThrow();
  });

  it("reads cell names", () => {
    expect(parseRef("AA10")).toEqual({ r: 9, c: 26 });
    expect(parseRef("10")).toBeNull();
  });
});
