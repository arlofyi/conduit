import { execFile } from "node:child_process";

/**
 * Opens a web page in your default browser. The address comes from outside
 * the app, from a service or from something an agent wrote, so only a web
 * address is ever handed to the system: never a file, never another scheme.
 */
export function openInBrowser(page: URL): void {
  if (page.protocol !== "https:" && page.protocol !== "http:") {
    throw new Error(`Refusing to open ${page.protocol}. Only web addresses are opened.`);
  }
  execFile("open", [page.toString()], (error) => {
    if (error) console.error("[sidecar] could not open the browser:", error);
  });
}
