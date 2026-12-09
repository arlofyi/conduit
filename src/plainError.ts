// src/plainError.ts -- turns what a failed command said into a sentence for a person.
// Pure and store-free, so vitest runs it in a node env.
//
// Rust commands answer `Err(String)`, and most of those strings are an operating-system
// error with a prefix: "could not rename: Permission denied (os error 13)", "already
// exists: /Users/me/project/src/a.ts". Shown as they are, the person reads an error
// number and a full path. `plainReason` recognises the ordinary causes and says each in
// words; a cause it does not know gets NO reason (never the raw text), and the caller
// keeps the raw text for the local log (`reportError`).

/** The raw text of a thrown value, for matching and for the log. */
export function rawText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "message" in e && typeof (e as { message: unknown }).message === "string") {
    return (e as { message: string }).message;
  }
  return String(e ?? "");
}

// Order matters: the first match wins. "already exists" is tested before "exists" style
// patterns, and the Windows sharing violation before the generic "access is denied".
const REASONS: Array<[RegExp, string]> = [
  [/already exists|os error 17\b|os error 183\b/i, "something with that name is already there. Choose another name"],
  [/being used by another process|os error 32\b/i, "another program is using it. Close it there and try again"],
  [
    /permission denied|operation not permitted|access is denied|os error 13\b|os error 1\b|os error 5\b/i,
    "Conduit is not allowed to change it. Check the folder's permissions",
  ],
  [/read-only file system|os error 30\b/i, "the disk is read-only"],
  [/no space left|disk full|os error 28\b|os error 112\b/i, "the disk is full"],
  [/directory not empty|os error 39\b|os error 66\b|os error 145\b/i, "the folder is not empty"],
  [/name too long|os error 36\b|os error 63\b|os error 206\b/i, "the name is too long"],
  [/contains modified or untracked files/i, "it has changes that are not committed"],
  [/not a git repository/i, "this folder is not a git repository"],
  [
    /no such file|does not exist|cannot find the (file|path)|os error 2\b|os error 3\b/i,
    "it is no longer on disk",
  ],
];

/** The cause in plain words (no capital, no full stop), or null when it is not one this
 *  table knows. Never returns any part of the raw text. */
export function plainReason(e: unknown): string | null {
  const raw = rawText(e);
  for (const [pattern, words] of REASONS) if (pattern.test(raw)) return words;
  return null;
}

/**
 * One sentence saying what did not happen and why: `couldNot("rename that file", e)` is
 * "Could not rename that file: something with that name is already there. Choose another
 * name." With an unknown cause it is "Could not rename that file. Try again; the reason
 * is in Settings, About, Diagnostics."
 */
export function couldNot(what: string, e: unknown): string {
  const reason = plainReason(e);
  if (reason) return `Could not ${what}: ${reason}.`;
  return `Could not ${what}. Try again; the reason is in Settings, About, Diagnostics.`;
}

/** Text that was written by a program for a program: an error number, a parser's
 *  position, a type path, an exit status. A person is not shown it. */
export function looksTechnical(raw: string): boolean {
  return /os error \d+|\bat line \d+|line \d+ column \d+|exit (status|code)|::|\b(Err|Some|None)\(|invalid type|missing field|trailing characters|EOF while|valid UTF-?8|[{}]|\\\\\?\\/i.test(
    raw,
  );
}

/**
 * What to say when a command that sometimes answers with its own sentence failed. Rust
 * writes some refusals for a person ("Mobile access is off", "There is already a file
 * with that name.") and passes others straight from the system (`e.to_string()`). A cause
 * `plainReason` knows is said in its words; a sentence that does not look technical is
 * shown as Rust wrote it; anything else is "Could not <what>" with a pointer to the log.
 */
export function sayFailure(what: string, e: unknown): string {
  const raw = rawText(e).replace(/\s+/g, " ").trim();
  if (plainReason(raw)) return couldNot(what, raw);
  if (raw && !looksTechnical(raw)) return /[.!?]$/.test(raw) ? raw : `${raw}.`;
  return couldNot(what, raw);
}

/** The host of an address, for naming a link without printing all of it (a link may
 *  carry a sign-in code in its query). Empty when the address has no host. */
export function hostOf(url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(url.trim());
  if (!m) return "";
  const host = m[1].replace(/^[^@]*@/, "");
  return host.replace(/:\d+$/, "");
}

/** What to say when the system's browser could not be opened for `url`. */
export function browserFailure(url: string): string {
  const host = hostOf(url);
  return host
    ? `Your browser could not be opened for ${host}. Open that address in a browser yourself.`
    : "Your browser could not be opened. Open that address in a browser yourself.";
}

/** What to say once when a session that starts without its terminal showing gave up.
 *  The name is the person's own text: one line, bounded. */
export function startGaveUp(name: string, attempts: number): string {
  const clean = name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  const shown = clean.length > 60 ? clean.slice(0, 59) + "…" : clean;
  const who = shown ? `"${shown}"` : "A session";
  return `${who} did not start after ${attempts} tries. Open it to see why, or stop it and start it again.`;
}

/** The address a `mailto:` link names (the first one, without its `?subject=` part), or
 *  "" when there is none or it is not decodable. */
export function mailAddress(href: string): string {
  const rest = /^mailto:/i.test(href) ? href.slice(7).split("?")[0] : "";
  try {
    return decodeURIComponent(rest).split(",")[0].trim();
  } catch {
    return "";
  }
}

/** Said when a session was removed but its git worktree could not be. The path is the
 *  person's own folder, and the only way they will find what was left behind. */
export function worktreeLeft(path: string, e: unknown): string {
  const reason = plainReason(e);
  return `The session was removed, but its worktree was not${reason ? `: ${reason}` : ""}. It is still at ${path}.`;
}
