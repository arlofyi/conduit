import { execFileSync } from "node:child_process";
import { platform } from "node:os";

/**
 * Runs the installed `conduit` command as a person's shell would. On Windows it is a `.cmd`
 * file, which Node refuses to start by itself (EINVAL), so cmd.exe does.
 */
export function runShim(shim: string, args: string[], env: NodeJS.ProcessEnv): void {
  if (platform() !== "win32") {
    execFileSync(shim, args, { env });
    return;
  }
  const line = [shim, ...args].map((a) => `"${a}"`).join(" ");
  execFileSync("cmd.exe", ["/d", "/s", "/c", `"${line}"`], { env, windowsVerbatimArguments: true });
}
