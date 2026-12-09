// Pure text helpers for a plugin installed from git. No store, no Tauri.

/** "From github.com/owner/repo" for a plugin's source address. Tolerant: an address that is
 *  not a URL is shown as it is, a missing one as a plain "From git". Never throws. */
export function sourceLabel(source: { url?: unknown } | null | undefined): string {
  const raw = typeof source?.url === "string" ? source.url.trim() : "";
  if (raw === "") return "From git";
  let host = "";
  let path = "";
  try {
    const u = new URL(raw);
    host = u.host;
    path = u.pathname;
  } catch {
    return `From ${raw}`;
  }
  path = path.replace(/\/+$/, "").replace(/\.git$/, "");
  if (host === "") return `From ${raw}`;
  return `From ${host}${path}`;
}
