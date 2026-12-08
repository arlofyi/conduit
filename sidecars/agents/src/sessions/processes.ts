import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Tmux } from "./tmux";

const run = promisify(execFile);

/**
 * Which sessions still have something running under their agent: a dev
 * server, a test watcher, a build. Such a session is not idle even when its
 * agent has finished its turn, and stopping it would kill that work.
 *
 * The rule is Conduit's (src-tauri/src/agent_activity.rs): a process two or
 * more steps below the terminal counts. One step below is the agent's own
 * helpers, such as the tool servers it starts, which are always there.
 */
export async function busyTerminals(tmux: Tmux): Promise<Set<string>> {
  const [panes, processes] = await Promise.all([
    tmux.run(["list-panes", "-a", "-F", "#{session_name} #{pane_pid}"]).catch(() => ""),
    run("ps", ["-axo", "pid=,ppid="]).then(({ stdout }) => stdout, () => ""),
  ]);

  const childrenOf = parentsToChildren(processes);
  const busy = new Set<string>();

  for (const line of panes.split("\n")) {
    const [name, pid] = line.split(" ");
    if (name && pid && hasGrandchild(childrenOf, Number(pid))) busy.add(name);
  }
  return busy;
}

/** Reads `ps` output of "pid ppid" lines into each parent's children. */
export function parentsToChildren(processes: string): Map<number, number[]> {
  const childrenOf = new Map<number, number[]>();

  for (const line of processes.split("\n")) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (!pid || !parent) continue;
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), pid]);
  }
  return childrenOf;
}

export function hasGrandchild(childrenOf: Map<number, number[]>, pid: number): boolean {
  return (childrenOf.get(pid) ?? []).some((child) => (childrenOf.get(child) ?? []).length > 0);
}
