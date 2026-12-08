import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { newId, slugifyHandle, type Project, type Settings } from "@rooms/shared";
import { SessionNotStartedError } from "../conduit/startSession";
import type { Db } from "../store/db";
import {
  addSession,
  getSession,
  listSessions,
  removeSession,
  renameSession,
  setAgentState,
  setConversation,
  setKeepRunning,
  setStopped,
  type HostedSession,
} from "../store/sessions";
import { agentCli, isPlainName, userShell, type AgentCli, type Launch } from "./agents";
import type { HostFiles } from "./hostFiles";
import { busyTerminals } from "./processes";
import { stateAfter, type AgentReport } from "./reports";
import type { Tmux } from "./tmux";
import { hasTranscript } from "./transcript";

const git = promisify(execFile);

/**
 * The sessions Rooms hosts itself.
 *
 * Starting one means: pick the folder (the repo, or a new worktree of it),
 * open a terminal for it in tmux, and run the agent there with its first
 * message. From then on the session reports what it is doing through the
 * agent's hooks, and tmux keeps it alive whether or not Rooms is open.
 */
export interface HostedSessions {
  /** Every session, with `stopped` brought in line with which terminals are really there. */
  list(): Promise<HostedSession[]>;
  get(sessionId: string): HostedSession | null;
  start(request: StartRequest): Promise<HostedSession>;
  /** Closes a session's terminal. Its conversation is kept and can be resumed. */
  stop(sessionId: string): Promise<void>;
  /** Opens a new terminal for a stopped session and has the agent pick its conversation back up. */
  resume(sessionId: string): Promise<HostedSession>;
  rename(sessionId: string, name: string): void;
  /** Pins a session so it is never stopped for being idle, or unpins it. */
  keepRunning(sessionId: string, keep: boolean): void;
  /** Stops the sessions that finished a while ago and have nothing left running. Does nothing unless Settings asks for it. */
  stopIdle(): Promise<void>;
  /** Stops one project's sessions that are done or idle with nothing left running, now. Says how many. */
  stopIdleIn(projectId: string): Promise<number>;
  /** Stops a session and forgets it. With `removeWorktree`, its worktree goes too. The branch is kept. */
  remove(sessionId: string, options?: { removeWorktree: boolean }): Promise<void>;
  /** Takes in what a session's agent says it is doing. Returns the session when that was news. */
  hear(sessionId: string, report: AgentReport): HostedSession | null;
}

export interface StartRequest {
  project: Project;
  name: string;
  /** The first message the agent is given. Left out, it starts and waits for you. */
  brief?: string;
  /** Which agent to run. Left out, the one chosen in Settings. */
  agent?: string;
  /** True to work on a branch of its own in a separate worktree. Left out, as chosen in Settings. */
  ownBranch?: boolean;
  model?: string | null;
  effort?: string | null;
  /** Which Claude account to sign in with, by its id in Settings. Left out, the default one. */
  accountId?: string | null;
  /** You, or the agent that asked for it. */
  startedBy: string;
}

interface Deps {
  db: Db;
  tmux: Tmux;
  files: HostFiles;
  settings: () => Settings;
  /** The port this sidecar answers on, which a session's tools call back to. */
  port: number;
  /** Called whenever a session appears, goes, or changes state. */
  onChange: () => void;
}

/** How long a terminal is silent before an agent that does not report is taken to have finished. */
const QUIET_AFTER_MS = 6_000;

/** The size a terminal has until someone looks at it. */
const FIRST_SIZE = { cols: "120", rows: "36" };

/**
 * What the session's shell runs. The agent's command arrives as arguments, so
 * no part of it is ever read as shell. The first message arrives as a file,
 * because a long one does not fit on tmux's command line, and is removed the
 * moment it has been read.
 */
const LAUNCH_SCRIPT = `
unset npm_config_prefix
if [ -n "$ROOMS_BRIEF_FILE" ] && [ -r "$ROOMS_BRIEF_FILE" ]; then
  brief=$(cat "$ROOMS_BRIEF_FILE")
  rm -f "$ROOMS_BRIEF_FILE"
  exec "$@" "$brief"
fi
exec "$@"
`;

export function createHostedSessions({ db, tmux, files, settings, port, onChange }: Deps): HostedSessions {
  /** The terminals that are open and whose agent has not exited, each with when it last printed. */
  async function liveTerminals(): Promise<Map<string, number>> {
    const panes = await tmux.run(["list-panes", "-a", "-F", "#{session_name} #{pane_dead} #{window_activity}"]).catch(() => "");

    return new Map(
      panes
        .split("\n")
        .map((line) => line.split(" "))
        .filter(([name, dead]) => name && dead === "0")
        .map(([name, , printedAt]) => [name!, Number(printedAt) * 1000]),
    );
  }

  /**
   * An agent that does not report is judged from the outside: printing means
   * working, and going quiet after working means its turn is over.
   */
  function judgeByOutput(session: HostedSession, printedAt: number): boolean {
    if (agentCli(session.agent)?.reports !== false) return false;

    const printing = Date.now() - printedAt < QUIET_AFTER_MS;
    if (printing) return setAgentState(db, session.id, "running");
    return session.agentState === "running" && setAgentState(db, session.id, "done");
  }

  function requireSession(sessionId: string): HostedSession {
    const session = getSession(db, sessionId);
    if (!session) throw new SessionNotStartedError("That session no longer exists.");
    return session;
  }

  function launchOf(session: Pick<HostedSession, "id" | "conversationId">, request: Pick<StartRequest, "model" | "effort">): Launch {
    const chosen = settings().sessions;
    const model = request.model === undefined ? chosen.defaultModel : request.model;
    const effort = request.effort === undefined ? chosen.defaultEffort : request.effort;

    for (const value of [model, effort]) {
      if (value && !isPlainName(value)) throw new SessionNotStartedError(`"${value}" is not a model or effort name.`);
    }

    return {
      conversationId: session.conversationId,
      claudeSettings: files.claudeSettings,
      toolsConfig: files.writeToolsConfig(session.id, port),
      permissionMode: chosen.permissionMode,
      model,
      effort,
    };
  }

  /** Which folder a Claude account signs in from. Null is the machine's own login, and so is an account since removed. */
  function configDirOf(accountId: string | null): string | null {
    return settings().accounts.list.find((account) => account.id === accountId)?.configDir ?? null;
  }

  interface Terminal {
    sessionId: string;
    cwd: string;
    command: string[];
    brief?: string;
    configDir: string | null;
  }

  async function openTerminal({ sessionId, cwd, command, brief, configDir }: Terminal): Promise<void> {
    const env = [`ROOMS_SESSION_ID=${sessionId}`];
    if (configDir) env.push(`CLAUDE_CONFIG_DIR=${configDir}`);

    if (brief) {
      const briefFile = join(files.briefsDir, `${sessionId}.md`);
      await writeFile(briefFile, brief, { mode: 0o600 });
      env.push(`ROOMS_BRIEF_FILE=${briefFile}`);
    }

    try {
      await tmux.run([
        "new-session",
        "-d",
        "-s",
        sessionId,
        "-x",
        FIRST_SIZE.cols,
        "-y",
        FIRST_SIZE.rows,
        "-c",
        cwd,
        ...env.flatMap((pair) => ["-e", pair]),
        // Your own shell, as a login and interactive one: that is what puts nvm and Homebrew on the PATH.
        userShell(),
        "-i",
        "-l",
        "-c",
        LAUNCH_SCRIPT,
        "rooms-session",
        ...command,
      ]);
    } catch (cause) {
      throw new SessionNotStartedError(
        isMissing(cause)
          ? "tmux is not installed. Rooms keeps sessions alive with it: brew install tmux."
          : "The session's terminal could not be opened.",
      );
    }
  }

  /** Stops the ones with nothing left running, and says how many that was. */
  async function stopQuiet(candidates: HostedSession[]): Promise<number> {
    if (candidates.length === 0) return 0;

    // "Done" means the turn ended, not that nothing is running. A dev server or a watcher it started is still work.
    const busy = await busyTerminals(tmux);
    const quiet = candidates.filter((session) => !busy.has(session.id));
    for (const session of quiet) await sessions.stop(session.id);
    return quiet.length;
  }

  const sessions: HostedSessions = {
    async list() {
      const stored = listSessions(db);
      const live = await liveTerminals();

      let changed = false;
      for (const session of stored) {
        const printedAt = live.get(session.id);
        const stopped = printedAt === undefined;

        if (stopped !== session.stopped && setStopped(db, session.id, stopped)) changed = true;
        if (!stopped && judgeByOutput(session, printedAt)) changed = true;
      }

      if (!changed) return stored;
      onChange();
      return listSessions(db);
    },

    get: (sessionId) => getSession(db, sessionId),

    async start(request) {
      const { project, startedBy } = request;
      if (!project.repoPath || !existsSync(project.repoPath)) {
        throw new SessionNotStartedError(`${project.displayName} has no folder on this Mac to work in.`);
      }

      const agent = requireAgent(request.agent ?? settings().sessions.defaultAgent);
      const sessionId = newId("session");
      const conversationId = randomUUID();
      const name = request.name.trim();

      const ownBranch = request.ownBranch ?? settings().sessions.ownBranch;
      const place = ownBranch
        ? await addWorktree(project.repoPath, worktreeSlug(name, sessionId))
        : { cwd: project.repoPath, branch: null };

      const accountId = request.accountId === undefined ? settings().accounts.defaultId : request.accountId;

      try {
        const launch = launchOf({ id: sessionId, conversationId }, request);
        const command = [...agent.fresh(launch), ...(request.brief ? agent.briefFlag : [])];

        await openTerminal({ sessionId, cwd: place.cwd, command, brief: request.brief, configDir: configDirOf(accountId) });
      } catch (cause) {
        // Nothing started, so nothing is left behind: not the worktree made for it, nor its first message.
        if (place.branch) await removeWorktree(project.repoPath, place.cwd, place.branch);
        await rm(join(files.briefsDir, `${sessionId}.md`), { force: true });
        throw cause;
      }

      const session = addSession(db, {
        id: sessionId,
        projectId: project.id,
        name,
        agent: agent.id,
        conversationId,
        cwd: place.cwd,
        branch: place.branch,
        accountId,
        startedBy,
      });

      // A session given work is working from its first moment, before its agent has had time to say so.
      if (request.brief) setAgentState(db, sessionId, "running");
      onChange();
      return getSession(db, session.id)!;
    },

    async stop(sessionId) {
      await tmux.run(["kill-session", "-t", sessionId]).catch(() => undefined);
      if (setStopped(db, sessionId, true)) onChange();
    },

    async resume(sessionId) {
      const session = requireSession(sessionId);
      if ((await liveTerminals()).has(session.id)) return session;

      if (!existsSync(session.cwd)) {
        throw new SessionNotStartedError("The folder this session worked in is gone, so it cannot be resumed.");
      }

      // A terminal that failed to start is kept so its error can be read. It has to go before a new one can take its name.
      await tmux.run(["kill-session", "-t", session.id]).catch(() => undefined);

      const agent = requireAgent(session.agent);
      const launch = launchOf(session, {});
      const resumed = (await hasTranscript(session.conversationId)) ? agent.resume(launch) : null;

      await openTerminal({ sessionId, cwd: session.cwd, command: resumed ?? agent.fresh(launch), configDir: configDirOf(session.accountId) });
      setStopped(db, sessionId, false);
      onChange();
      return getSession(db, sessionId)!;
    },

    rename(sessionId, name) {
      renameSession(db, sessionId, name.trim());
      onChange();
    },

    keepRunning(sessionId, keep) {
      setKeepRunning(db, sessionId, keep);
      onChange();
    },

    async stopIdle() {
      const { idleStop, idleStopMinutes } = settings().sessions;
      if (!idleStop) return;

      const quietSince = Date.now() - idleStopMinutes * 60_000;
      await stopQuiet((await sessions.list()).filter((session) => isIdleSince(session, quietSince)));
    },

    async stopIdleIn(projectId) {
      const idle = (await sessions.list()).filter((session) => session.projectId === projectId && isIdleSince(session, Date.now()));
      return stopQuiet(idle);
    },

    async remove(sessionId, options) {
      const session = requireSession(sessionId);
      await tmux.run(["kill-session", "-t", sessionId]).catch(() => undefined);

      if (options?.removeWorktree && session.branch) await removeWorktree(session.cwd, session.cwd);
      await rm(join(files.briefsDir, `${sessionId}.md`), { force: true });

      removeSession(db, sessionId);
      onChange();
    },

    hear(sessionId, report) {
      const session = getSession(db, sessionId);
      if (!session) return null;

      // The agent names its conversation as it starts. After a /clear that is a new one, and the transcript moves with it.
      if (report.conversationId && report.conversationId !== session.conversationId) {
        setConversation(db, sessionId, report.conversationId);
      }

      const next = stateAfter(session.agentState, report);
      const news = next !== null && setAgentState(db, sessionId, next);
      if (news) onChange();

      return news ? getSession(db, sessionId) : null;
    },
  };

  return sessions;
}

/** Finished or idle, not pinned, and unchanged since the given moment. */
function isIdleSince(session: HostedSession, since: number): boolean {
  if (session.stopped || session.keepRunning) return false;
  if (session.agentState !== "done" && session.agentState !== "idle") return false;

  return Date.parse(session.stateChangedAt ?? session.createdAt) < since;
}

function requireAgent(id: string): AgentCli {
  const agent = agentCli(id);
  if (!agent) throw new SessionNotStartedError(`Rooms does not know an agent called "${id}".`);
  return agent;
}

const isMissing = (cause: unknown) => (cause as NodeJS.ErrnoException)?.code === "ENOENT";

// ---- Worktrees ----

/**
 * A worktree's folder name: the session's name as a slug, and a few
 * characters of its id so two sessions of the same name never share one.
 * The same shape Conduit uses, and Claude Code's own for `--worktree`.
 */
export function worktreeSlug(name: string, sessionId: string): string {
  return `${slugifyHandle(name).slice(0, 40) || "session"}-${sessionId.slice(-6)}`;
}

/** Makes a worktree on a new branch, off whatever the repo has checked out now. */
async function addWorktree(repoPath: string, slug: string): Promise<{ cwd: string; branch: string }> {
  const cwd = join(repoPath, ".claude", "worktrees", slug);
  const branch = `worktree-${slug}`;

  try {
    await git("git", ["-C", repoPath, "worktree", "add", "-b", branch, cwd]);
  } catch (cause) {
    // Running in the repo itself instead would be the opposite of what was asked for.
    throw new SessionNotStartedError(`git could not make a worktree for this session: ${lastLine(cause)}`);
  }

  return { cwd, branch };
}

/**
 * Removes a worktree's folder. `from` is any folder of the same repo to run git in.
 * With `branch`, the branch goes too: only for a worktree made a moment ago for a session that never started.
 */
async function removeWorktree(from: string, path: string, branch?: string): Promise<void> {
  // --force, because the person has already been told what is in it and chose to remove it.
  await git("git", ["-C", from, "worktree", "remove", "--force", path]).catch(() => undefined);
  if (branch) await git("git", ["-C", from, "branch", "-D", branch]).catch(() => undefined);
}

function lastLine(cause: unknown): string {
  const text = String((cause as { stderr?: string })?.stderr ?? "").trim();
  return text.split("\n").at(-1) || "it gave no reason.";
}
