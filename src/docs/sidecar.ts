// A note beside any file, for annotating it (memory spec D10: PDFs are annotated in a note
// beside the file). Pure.
//
// `<file name> (notes).md` in the same folder; its frontmatter links back to the file as a
// property (`annotates: "[[file]]"`, which the index reads as a link, stage 1), so the file's
// backlinks show its notes. A file whose name a note cannot carry (`# ^ | [ ] :`, which
// break links or are refused) gets no sidecar.

const BAD = /[#^|[\]:\\]/;

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function sidecarPath(path: string): string | null {
  const name = nameOf(path);
  if (!name || BAD.test(name)) return null;
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
  return `${folder}${name} (notes).md`;
}

export function pageSection(path: string, page: number): string {
  return `\n## Page ${page}\n\n[[${nameOf(path)}#page=${page}]]\n\n`;
}

export function sidecarTemplate(path: string, page?: number): string {
  const name = nameOf(path);
  return `---\nannotates: "[[${name}]]"\n---\n# Notes on ${name}\n${page ? pageSection(path, page) : "\n"}`;
}
