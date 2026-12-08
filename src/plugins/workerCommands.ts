import { register, type CommandEntry } from "../extensions/registry";
import type { CommandContribution } from "./types";
import { usableHotkey } from "./app/hotkeys";

/** The palette entry for a command a sandboxed plugin registered, or null when
 *  the manifest never declared that id. The manifest, not the worker, decides
 *  the title and hotkey; a hotkey Conduit will not bind is dropped, the command kept. */
export function workerCommandEntry(
  pluginId: string,
  declared: CommandContribution[],
  id: string,
  run: () => void,
): CommandEntry | null {
  const d = declared.find((c) => c.id === id);
  if (!d) return null;
  return { id: `${pluginId}:${id}`, label: d.title, hotkey: usableHotkey(d.hotkey), run };
}

/** Host-side bookkeeping for the palette commands one sandboxed plugin owns. */
export class WorkerCommands {
  private disposers = new Map<string, () => void>();
  private stopped = false;

  constructor(
    private pluginId: string,
    private declared: CommandContribution[],
    private send: (id: string) => void,
  ) {}

  register(id: string): void {
    const entry = workerCommandEntry(this.pluginId, this.declared, id, () => this.send(id));
    if (!entry) throw new Error(`command not declared in manifest: ${id}`);
    if (this.disposers.has(id)) throw new Error(`command "${id}" is already registered`);
    if (this.stopped) return;
    this.disposers.set(id, register("commands", entry));
  }

  unregister(id: string): void {
    this.disposers.get(id)?.();
    this.disposers.delete(id);
  }

  stop(): void {
    this.stopped = true;
    for (const dispose of this.disposers.values()) dispose();
    this.disposers.clear();
  }
}
