import { couldNot, looksTechnical, plainReason } from "../plainError";

/**
 * Words for Settings, Plugins. Pure, so what the person is told before a plugin's files
 * are deleted is tested.
 */

/**
 * Asked before Remove. Remove deletes the plugin's whole folder, which for a plugin being
 * written in place (developer mode) is its only source. The question names the folder so
 * the person can see what goes.
 */
export function removeQuestion(plugin: { id: string; name?: string | null; dev?: boolean }, pluginsDir: string | null): string {
  const name = oneLine(plugin.name) || plugin.id;
  const where = pluginsDir ? `${pluginsDir.replace(/[\\/]+$/, "")}${sep(pluginsDir)}${plugin.id}` : `its folder, ${plugin.id}, in the plugins folder`;
  const dev = plugin.dev ? " It is in developer mode: if you are writing it there, that folder is its source." : "";
  return `Remove ${name}? This deletes ${where} and everything in it. It cannot be undone.${dev}`;
}

/** What went wrong, for the notice on the page. `what` reads after "Could not". */
export function failureLine(what: string, error: unknown): string {
  const reason = oneLine(error instanceof Error ? error.message : String(error ?? ""));
  if (!reason) return `Could not ${what}.`;
  // The system's own text (an error number, a path) is said in words or not at all.
  if (plainReason(reason) || looksTechnical(reason)) return couldNot(what, reason);
  return `Could not ${what}: ${reason}`;
}

function sep(dir: string): string {
  return dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
}

function oneLine(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}
