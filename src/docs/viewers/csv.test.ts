import { describe, expect, it } from "vitest";
import { addColumn, addRow, canEdit, deleteColumns, deleteRows, insertColumns, insertRows, parseCsv, serializeCsv, setCell, setCells } from "./csv";

const tricky = '\uFEFFname,note,n\r\n"Smith, J","said ""hi""\r\nthen left",3\r\n,,\r\nplain,x,4';

describe("csv", () => {
  it("round_trips_byte_for_byte", () => {
    for (const text of [tricky, "a,b\nc,d\n", "a,b\nc,d", "", "one\n", '"a"\n"b"\n', "a,,b\n,,\n"]) {
      expect(serializeCsv(parseCsv(text)), JSON.stringify(text)).toBe(text);
      expect(canEdit(text)).toBe(true);
    }
  });

  it("reads quoted cells, doubled quotes and line breaks inside quotes", () => {
    const c = parseCsv(tricky);
    expect(c.bom).toBe(true);
    expect(c.eol).toBe("\r\n");
    expect(c.rows[1]).toEqual(["Smith, J", 'said "hi"\r\nthen left', "3"]);
    expect(c.rows[2]).toEqual(["", "", ""]);
  });

  it("editing_one_cell_changes_only_that_cell", () => {
    const c = setCell(parseCsv(tricky), 3, 1, "y");
    expect(serializeCsv(c)).toBe(tricky.replace("plain,x,4", "plain,y,4"));
    const q = setCell(parseCsv("a,b\n"), 0, 1, "has, comma");
    expect(serializeCsv(q)).toBe('a,"has, comma"\n');
  });

  it("semicolon_files_are_sniffed and tsv_uses_tabs", () => {
    expect(parseCsv("a;b;c\n1;2;3\n").rows[1]).toEqual(["1", "2", "3"]);
    expect(parseCsv("a\tb\n1\t2\n", "\t").rows[1]).toEqual(["1", "2"]);
  });

  it("a file that would change shape is not editable", () => {
    for (const text of ['a,"b"c\n', 'a,"unterminated\n', "a,b\r\nc,d\n"]) {
      expect(canEdit(text), JSON.stringify(text)).toBe(false);
    }
  });

  it("adds rows and columns as wide as the widest row", () => {
    const c = addColumn(addRow(parseCsv("a,b\nc\n")));
    expect(c.rows).toEqual([
      ["a", "b", ""],
      ["c", ""],
      ["", "", ""],
    ].map((r, i) => (i === 1 ? ["c", "", ""] : r)));
    expect(serializeCsv(c)).toBe("a,b,\nc,,\n,,\n");
  });
});

describe("block edits", () => {
  const start = parseCsv('a,"b"\nc,d\n');
  it("writes a block and leaves the rest as it was written", () => {
    expect(serializeCsv(setCells(start, 1, 0, [["x", "d"]]))).toBe('a,"b"\nx,d\n');
    // The same text again changes nothing at all.
    expect(setCells(start, 0, 1, [["b"]])).toBe(start);
  });
  it("grows to hold what is typed past the end, but not to hold nothing", () => {
    expect(serializeCsv(setCells(start, 2, 1, [["e"]]))).toBe('a,"b"\nc,d\n,e\n');
    expect(serializeCsv(setCells(start, 0, 2, [["e"]]))).toBe('a,"b",e\nc,d,\n');
    expect(setCells(start, 2, 0, [["", ""]])).toBe(start);
    expect(setCells(start, 0, 2, [[""]])).toBe(start);
    expect(serializeCsv(setCells(parseCsv(""), 0, 0, [["a", "b"]]))).toBe("a,b\n");
  });
  it("puts rows and columns in and takes them out", () => {
    expect(serializeCsv(insertRows(start, 1, 1))).toBe('a,"b"\n,\nc,d\n');
    expect(serializeCsv(deleteRows(start, 0, 1))).toBe("c,d\n");
    expect(serializeCsv(insertColumns(start, 1, 1))).toBe('a,,"b"\nc,,d\n');
    expect(serializeCsv(deleteColumns(start, 0, 1))).toBe('"b"\nd\n');
    expect(serializeCsv(insertColumns(parseCsv("a,b,c\nd\n"), 2, 1))).toBe("a,b,,c\nd\n");
  });
});
