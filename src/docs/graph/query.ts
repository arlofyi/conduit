// The graph's filter and group queries: `tag:x`, `path:x`, `file:x`, plain words, quoted
// phrases, and a leading `-` to exclude. Every term must hold. Pure.

export interface Term {
  field: "tag" | "path" | "file" | "word";
  /** Lower case. A tag has no leading `#`. */
  value: string;
  negate: boolean;
}

/** What a query is matched against. */
export interface Subject {
  /** Vault path, or null for a node that is not a file (a tag, a note not yet made). */
  path: string | null;
  label: string;
  tags: string[];
}

export function parseQuery(query: string): Term[] {
  const terms: Term[] = [];
  const re = /(-?)(?:(tag|path|file):)?(?:"([^"]*)"|(\S+))/gi;
  for (let m = re.exec(query); m; m = re.exec(query)) {
    let value = (m[3] ?? m[4] ?? "").toLowerCase();
    const field = (m[2]?.toLowerCase() ?? "word") as Term["field"];
    if (field === "tag") value = value.replace(/^#/, "");
    else if (field === "word" && value.startsWith("#") && value.length > 1) {
      // `#idea` typed bare means the tag, as it does in the vault search.
      terms.push({ field: "tag", value: value.slice(1), negate: m[1] === "-" });
      continue;
    }
    if (value !== "") terms.push({ field, value, negate: m[1] === "-" });
  }
  return terms;
}

function holds(term: Term, s: Subject): boolean {
  switch (term.field) {
    case "tag":
      // A tag matches itself and anything nested under it: `tag:work` finds `work/q3`.
      return s.tags.some((t) => {
        const tag = t.toLowerCase();
        return tag === term.value || tag.startsWith(`${term.value}/`);
      });
    case "path":
      return (s.path ?? s.label).toLowerCase().includes(term.value);
    case "file": {
      const path = s.path ?? s.label;
      return path.slice(path.lastIndexOf("/") + 1).toLowerCase().includes(term.value);
    }
    default:
      return (s.path ?? s.label).toLowerCase().includes(term.value);
  }
}

/** An empty query matches everything. */
export function matches(terms: Term[], s: Subject): boolean {
  return terms.every((t) => holds(t, s) !== t.negate);
}
