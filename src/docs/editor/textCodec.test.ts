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

  it("reads a lone carriage return as the line break CodeMirror makes of it", () => {
    // CodeMirror splits on an old-Mac "\r" and gives back "\n". Keeping "\r" here made an
    // unedited buffer differ from the editor's text, so it was written on the next flush.
    // Such a file is not one a text viewer edits (`survivesEditor`).
    expect(decodeText("a\rb").doc).toBe("a\nb");
  });
});

import { survivesEditor } from "./textCodec";

describe("survivesEditor", () => {
  it("a file whose line endings the editor would change does not survive it", () => {
    expect(survivesEditor("a\nb\n")).toBe(true);
    expect(survivesEditor("\uFEFFa\r\nb\r\n")).toBe(true);
    expect(survivesEditor("a\rb")).toBe(false);
    expect(survivesEditor('a,"x\ny"\r\nb,c\r\n')).toBe(false);
  });
});
