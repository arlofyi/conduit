import { execFile } from "node:child_process";

/**
 * Opens a web page in your default browser. The address comes from outside
 * the app, from a service or from something an agent wrote, so only a web
 * address is ever handed to the system: never a file, never another scheme.
 */
/**
 * The program that opens a web address on each system, and its arguments. The address is
 * always ONE argument to a program run directly, never part of a line a shell reads: a
 * sign-in address carries `&`, which `cmd /c start` would take for "and then run this".
 * So Windows gets the shell's own URL handler, which parses nothing. Exported for tests.
 */
export function browserCommand(platform: string, url: string): { file: string; args: string[] } {
  if (platform === "darwin") return { file: "open", args: [url] };
  if (platform === "win32") return { file: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  return { file: "xdg-open", args: [url] };
}

export function openInBrowser(page: URL): void {
  if (page.protocol !== "https:" && page.protocol !== "http:") {
    throw new Error(`Refusing to open ${page.protocol}. Only web addresses are opened.`);
  }
  const { file, args } = browserCommand(process.platform, page.toString());
  execFile(file, args, (error) => {
    if (error) console.error("[sidecar] could not open the browser:", error);
  });
}
