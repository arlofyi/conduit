import { describe, expect, it } from "vitest";
import { decodeText, encodeText } from "./textCodec";

describe("text codec", () => {
  it("round-trips files with uniform line endings byte for byte", () => {
    for (const t of ["", "one", "a\nb\n", "a\r\nb\r\n", "a\r\nb", "﻿a\r\nb\r\n", "﻿# T\n", "\n\n", "\r\n"]) {
      const { doc, shape } = decodeText(t);
      expect(doc.includes("\r")).toBe(false);
      expect(doc.startsWith("﻿")).toBe(false);
      expect(encodeText(doc, shape)).toBe(t);
    }
  });

  it("reads the shape", () => {
    expect(decodeText("a\nb").shape).toEqual({ bom: false, eol: "\n" });
    expect(decodeText("a\r\nb").shape).toEqual({ bom: false, eol: "\r\n" });
    expect(decodeText("﻿a").shape).toEqual({ bom: true, eol: "\n" });
    expect(decodeText("no newline at all").shape.eol).toBe("\n");
  });

  it("gives the editor only line feeds", () => {
    expect(decodeText("﻿a\r\nb\r\n").doc).toBe("a\nb\n");
  });

  it("settles a mixed file on its dominant ending when it is saved", () => {
    const mostlyCrlf = decodeText("a\r\nb\r\nc\nd");
    expect(mostlyCrlf.shape.eol).toBe("\r\n");
    expect(encodeText(mostlyCrlf.doc, mostlyCrlf.shape)).toBe("a\r\nb\r\nc\r\nd");
    const mostlyLf = decodeText("a\nb\nc\r\nd");
    expect(mostlyLf.shape.eol).toBe("\n");
    expect(encodeText(mostlyLf.doc, mostlyLf.shape)).toBe("a\nb\nc\nd");
    // A tie goes to CRLF: the file plainly came from somewhere that writes it.
    expect(decodeText("a\r\nb\nc").shape.eol).toBe("\r\n");
  });

  it("keeps a lone carriage return out of the line count but not out of the text", () => {
    // An old-Mac "\r" is not a line ending Conduit writes; it is dropped from the
    // editor's view only as part of "\r\n".
    expect(decodeText("a\rb").doc).toBe("a\rb");
  });
});
