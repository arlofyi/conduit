/**
 * What a click on a link inside agent-written text should do. Pure, so the rule is tested
 * without a window (lib/useProseClicks.ts applies it).
 *
 * The one thing that must never happen is the app's own window going somewhere:
 *   - an http(s) address would replace the app with a web page;
 *   - a relative address would load a page that does not exist;
 *   - a "#heading" address would change the hash, and Conduit's router reads the hash,
 *     so the page under the chat would change to home.
 * So every link click is stopped, and only an http(s) address is handed to the system's
 * browser. Anything else does nothing.
 */
export type LinkAction = { kind: "open"; url: string } | { kind: "nothing" };

export function linkAction(href: string | null | undefined): LinkAction {
  const raw = (href ?? "").trim();
  if (!raw) return { kind: "nothing" };
  // Control and space characters are ignored by browsers inside a scheme ("ht\ntps:").
  const compact = raw.replace(/[\u0000- ]+/g, "");
  if (!/^https?:\/\//i.test(compact)) return { kind: "nothing" };
  try {
    const url = new URL(compact);
    if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "nothing" };
    if (!url.hostname) return { kind: "nothing" };
    return { kind: "open", url: url.href };
  } catch {
    return { kind: "nothing" };
  }
}
