// A note's text as it is on disk, and as the editor holds it.
//
// CodeMirror keeps a document with "\n" line breaks and no byte-order mark. A vault file
// may have CRLF endings and a BOM, and Conduit must write back what it found: only the
// user's edits may change bytes. So the shape is read on the way in and put back on the
// way out. (A buffer that was never edited is never written at all; see buffer.ts.)

export interface TextShape {
  bom: boolean;
  eol: "\n" | "\r\n";
}

/** File text -> editor text, plus what was taken off so `encodeText` can put it back. */
export function decodeText(fileText: string): { doc: string; shape: TextShape } {
  const bom = fileText.startsWith("﻿");
  const body = bom ? fileText.slice(1) : fileText;
  const crlf = (body.match(/\r\n/g) ?? []).length;
  const lf = (body.match(/\n/g) ?? []).length - crlf;
  // The dominant ending; a tie goes to CRLF, since something that writes CRLF made it.
  const eol = crlf > 0 && crlf >= lf ? "\r\n" : "\n";
  return { doc: body.replace(/\r\n/g, "\n"), shape: { bom, eol } };
}

/** Editor text -> file text. A file with mixed endings settles on its dominant one. */
export function encodeText(doc: string, shape: TextShape): string {
  const body = shape.eol === "\r\n" ? doc.replace(/\n/g, "\r\n") : doc;
  return (shape.bom ? "﻿" : "") + body;
}
