import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * One tmux server, named by its socket. Conduit keeps its sessions on the
 * server called "conduit". Rooms keeps the ones it hosts on a server of its
 * own, so neither can touch the other's by accident.
 *
 * Sessions live in tmux so they outlive the sidecar. Rooms can restart, or
 * be quit, and every agent keeps working. Rooms finds them again by name.
 */
export interface Tmux {
  /** Runs one tmux command and returns what it printed. Rejects when tmux refuses. */
  run(args: readonly string[]): Promise<string>;
  /** Runs one tmux command with text on its standard input, so the text never touches a shell. */
  runWithInput(args: readonly string[], input: string): Promise<void>;
  /** Opens a control client: a long-lived tmux that reports what a session prints, line by line. */
  control(target: string): ChildProcessWithoutNullStreams;
}

export interface TmuxOptions {
  /** A settings file for the server, read when it starts. Without one tmux reads your own ~/.tmux.conf. */
  config?: string;
  /** What a server started by one of these commands, and so every session in it, inherits. */
  env?: NodeJS.ProcessEnv;
}

export function createTmux(socket: string, { config, env }: TmuxOptions = {}): Tmux {
  const withSocket = (args: readonly string[]) => [...(config ? ["-f", config] : []), "-L", socket, ...args];

  return {
    async run(args) {
      const { stdout } = await run("tmux", withSocket(args), { env, maxBuffer: 16 * 1024 * 1024 });
      return stdout;
    },

    runWithInput(args, input) {
      return new Promise((resolve, reject) => {
        const child = spawn("tmux", withSocket(args), { env, stdio: ["pipe", "ignore", "ignore"] });

        child.once("error", reject);
        child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`tmux exited with ${code}`))));
        child.stdin.end(input);
      });
    },

    control(target) {
      // -C speaks the control protocol over plain pipes, so no terminal has to be faked for it.
      return spawn("tmux", withSocket(["-C", "attach-session", "-t", target]), { env, stdio: "pipe" });
    },
  };
}

/** The server Conduit runs its sessions on, and how it names them (conduit src-tauri/src/tmux.rs). */
export const CONDUIT_SOCKET = "conduit";
export const conduitSessionName = (sessionId: string) => `cdt-${sessionId.replace(/[^A-Za-z0-9_-]/g, "_")}`;

/** Turns bytes into the hex words `send-keys -H` takes, which carry control characters that have no name in tmux. */
export function hexBytes(data: string): string[] {
  return [...Buffer.from(data, "utf8")].map((byte) => byte.toString(16).padStart(2, "0"));
}
