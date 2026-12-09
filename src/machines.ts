// Machines: the other computers an agent may run a command on, through Conduit.
// Pure rules for the Settings page and the ask-first card. The Rust side
// (`src-tauri/src/machines.rs`) is the one that decides; these mirror its checks so the
// form can say what is wrong before a save, and must not fork from it.
//
// Standalone on purpose: `store.ts` cannot be imported under the node-env vitest.

export type MachineSignIn = "own" | "key" | "password";

export interface Machine {
  id: string;
  /** What agents call it: "workshop". Lowercase, no spaces. */
  name: string;
  host: string;
  /** Empty to leave it to ssh. */
  user: string;
  port: number | null;
  signIn: MachineSignIn;
  keyPath: string | null;
  askFirst: boolean;
  /** Every project's sessions may use it, including projects added later. */
  allProjects: boolean;
  /** The projects whose sessions may use it when `allProjects` is off. */
  projectIds: string[];
  createdAt: number;
  /** For `password`: whether one is in the Keychain. The password itself never reaches the app. */
  hasPassword: boolean;
}

export type MachineDraft = Pick<
  Machine,
  "name" | "host" | "user" | "port" | "signIn" | "keyPath" | "askFirst" | "allProjects" | "projectIds"
>;

export type MachineRunState = "waiting" | "running" | "done" | "failed" | "refused";

export interface MachineRun {
  id: string;
  machineId: string;
  machineName: string;
  /** Null when you ran it yourself, to try the connection. */
  sessionId: string | null;
  projectId: string | null;
  command: string;
  state: MachineRunState;
  exitCode: number | null;
  output: string;
  startedAt: number;
  endedAt: number | null;
}

export interface TailnetNode {
  name: string;
  dnsName: string;
  address: string;
  os: string;
  online: boolean;
  tailscaleSsh: boolean;
}

export type Tailnet =
  | { state: "ready"; nodes: TailnetNode[] }
  | { state: "missing" }
  | { state: "stopped" };

export const MACHINE_NAME_MAX_LENGTH = 40;
/** How long a command waits for your yes. Mirrors `machines::ASK_SECS`. */
export const MACHINE_ASK_SECONDS = 300;

/** "My Workshop Mac" becomes "my-workshop-mac": what an agent can type back without quoting. */
export function machineNameFrom(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, MACHINE_NAME_MAX_LENGTH)
    .replace(/-+$/, "");
}

/** A hostname, an address or an ssh config Host. Never anything ssh could take for an option. */
export const isMachineHost = (text: string) => /^[A-Za-z0-9_][A-Za-z0-9._:-]{0,252}$/.test(text);

/** A login name, or empty for ssh's own choice. */
export const isMachineUser = (text: string) => text === "" || /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/.test(text);

export const emptyDraft = (): MachineDraft => ({
  name: "",
  host: "",
  user: "",
  port: null,
  signIn: "own",
  keyPath: null,
  askFirst: true,
  allProjects: true,
  projectIds: [],
});

export const draftOf = (m: Machine): MachineDraft => ({
  name: m.name,
  host: m.host,
  user: m.user,
  port: m.port,
  signIn: m.signIn,
  keyPath: m.keyPath,
  askFirst: m.askFirst,
  allProjects: m.allProjects,
  projectIds: [...m.projectIds],
});

/**
 * A tailnet computer as a draft. Its full name is used, because that works from here
 * wherever you are. One that runs Tailscale SSH needs no key and no password.
 */
export function draftFromNode(node: TailnetNode): MachineDraft {
  return {
    ...emptyDraft(),
    name: machineNameFrom(node.name || node.dnsName.split(".")[0] || node.address),
    host: node.dnsName || node.address,
  };
}

/** Why a draft cannot be saved yet, or null when it can. The first thing wrong, in the form's order. */
export function draftProblem(draft: MachineDraft, others: Pick<Machine, "id" | "name">[], ownId: string | null): string | null {
  const name = machineNameFrom(draft.name);
  if (!name) return "Name needs a letter or number.";
  if (others.some((m) => m.name === name && m.id !== ownId)) return `${name} already exists.`;
  if (!draft.host.trim()) return "Address needed.";
  if (!isMachineHost(draft.host.trim())) return "Address has a character ssh cannot take.";
  if (!isMachineUser(draft.user.trim())) return "User has a character ssh cannot take.";
  if (draft.port !== null && (!Number.isInteger(draft.port) || draft.port < 1 || draft.port > 65_535)) {
    return "Port must be 1 to 65535.";
  }
  if (draft.signIn === "key" && !draft.keyPath?.trim()) return "Key file path needed.";
  return null;
}

/** "deploy at 10.0.4.12, port 2222": where a machine is, as one line. */
export function whereLabel(m: Pick<Machine, "host" | "user" | "port">): string {
  const who = m.user ? `${m.user} at ` : "";
  const port = m.port ? `, port ${m.port}` : "";
  return `${who}${m.host}${port}`;
}

export function signInLabel(m: Pick<Machine, "signIn" | "hasPassword">): string {
  if (m.signIn === "key") return "Key file";
  if (m.signIn === "password") return m.hasPassword ? "Password" : "No password saved";
  return "ssh default";
}

/** Who may use a machine, in a few words. */
export function accessLabel(m: Pick<Machine, "allProjects" | "projectIds">, projectNames: Record<string, string>): string {
  if (m.allProjects) return "All projects";
  const known = m.projectIds.filter((id) => projectNames[id]);
  if (known.length === 0) return "No projects";
  if (known.length === 1) return projectNames[known[0]];
  return `${known.length} projects`;
}

/**
 * Whether anyone can use the machine: the badge is dimmed only when no project can.
 * A machine open to every project has an empty `projectIds` and must not read as unused.
 */
export function accessIsEmpty(m: Pick<Machine, "allProjects" | "projectIds">, projectNames: Record<string, string>): boolean {
  return !m.allProjects && !m.projectIds.some((id) => projectNames[id]);
}

/** How a command ended, as the log's short label and whether it went wrong. */
export function runOutcome(run: Pick<MachineRun, "state" | "exitCode">): { label: string; tone: "ok" | "bad" | "wait" } {
  switch (run.state) {
    case "waiting":
      return { label: "Waiting for you", tone: "wait" };
    case "running":
      return { label: "Running", tone: "wait" };
    case "refused":
      return { label: "Not run", tone: "bad" };
    case "failed":
      return { label: "Did not finish", tone: "bad" };
    default:
      return run.exitCode === 0 ? { label: "Exit 0", tone: "ok" } : { label: `Exit ${run.exitCode ?? "?"}`, tone: "bad" };
  }
}

/** Who sent a command: "conduit / fix-login", or "You" for a connection you tried. */
export function runSender(
  run: Pick<MachineRun, "sessionId" | "projectId">,
  projectNames: Record<string, string>,
  sessionNames: Record<string, string>,
): string {
  if (!run.sessionId) return "You";
  const project = run.projectId ? projectNames[run.projectId] : undefined;
  const session = sessionNames[run.sessionId] ?? "a closed session";
  return project ? `${project} / ${session}` : session;
}

/** Seconds left before a waiting command is dropped. Never below zero. */
export function askSecondsLeft(run: Pick<MachineRun, "startedAt">, now: number): number {
  return Math.max(0, MACHINE_ASK_SECONDS - Math.floor((now - run.startedAt) / 1000));
}

/** "4:07" */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/**
 * The projects a search offers: not yet picked, name containing what was typed (any case),
 * names that start with it first. Capped, because the list sits inside a dialog.
 */
export function projectMatches<P extends { id: string; name: string }>(projects: P[], picked: string[], typed: string, limit = 8): P[] {
  const want = typed.trim().toLowerCase();
  const rank = (p: P) => (p.name.toLowerCase().startsWith(want) ? 0 : 1);
  return projects
    .filter((p) => !picked.includes(p.id) && p.name.toLowerCase().includes(want))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, limit);
}
