/**
 * The address a page's frame may load: the engine's page route, on this computer, as the
 * engine itself gave it. Anything else is not loaded. The window's policy would allow any
 * port of this computer in a frame; this keeps the one frame to the one route.
 */
export function frameSrc(pageUrl: string | undefined): string | null {
  if (!pageUrl) return null;

  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }

  const here = url.protocol === "http:" && url.hostname === "127.0.0.1" && url.username === "" && url.password === "";
  return here && url.pathname.startsWith("/api/artifact-pages/") ? pageUrl : null;
}
