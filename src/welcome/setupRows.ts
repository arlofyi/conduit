import { CHROME_PAGE, type BrowserFact } from "../browserSetup";
import type { DesktopOs } from "../platform";

/**
 * What the welcome says about each program Conduit runs on. Rust reports facts
 * (`setup_facts.rs`). This file turns them into a row a person can act on: what the thing
 * is for, whether it is there, and the exact steps that put it right when it is not.
 *
 * Importable without `store.ts`, so the wording is held in place by `setupRows.test.ts`.
 */

/** Mirrors the Rust `SetupFacts` (serde camelCase). */
export interface SetupFacts {
  claude: {
    installed: boolean;
    version: string | null;
    /** "found" is about a login existing here; one that has expired still reads as found. */
    signIn: "api_key" | "found" | "not_found";
  };
  /** Null on Windows, where Conduit asks for no tmux. */
  tmux: { installed: boolean; version: string | null } | null;
  git: { installed: boolean; version: string | null };
  /** Non-null on Linux only. */
  curl: boolean | null;
  /** Installed agents other than Claude. */
  otherAgents: Array<{ id: string; label: string }>;
  /** The line that installs tmux here, chosen by Rust for this platform. */
  tmuxInstall: string | null;
  gitInstall: string | null;
  platform: "macos" | "windows" | "linux";
  /** What the in-app browser needs. Absent from a build that does not report it. */
  browser?: BrowserFact;
}

export type RowState = "ready" | "partial" | "missing";

export interface FixStep {
  say: string;
  /** Something to paste into a terminal. */
  command?: string;
  /** A page to open, where the thing is downloaded. */
  link?: { label: string; url: string };
  /** Conduit can run this step itself: the row draws an Install button for it. */
  install?: "claude" | "browser";
}

export interface SetupRow {
  id: "claude" | "tmux" | "git" | "curl" | "browser";
  name: string;
  /** What Conduit uses it for, in a sentence. */
  purpose: string;
  state: RowState;
  /** What was found, said briefly at the row's right: a version, "signed in". */
  found: string | null;
  /** How to put it right, in order. Empty when it is ready. */
  fix: FixStep[];
  /** What you go without until then. Null when it is ready. */
  without: string | null;
}

export interface SetupRows {
  /** Conduit does little without these. */
  needed: SetupRow[];
  /** Each adds something, and Conduit says so where it is missed. */
  optional: SetupRow[];
}

const CLAUDE_PAGE = { label: "Get Claude Code", url: "https://claude.com/claude-code" };
const GIT_PAGE = { label: "Get Git", url: "https://git-scm.com/downloads" };

const version = (found: string | null) => (found ? `v${found}` : "Found");

/**
 * `claudeInstall` is Claude's one-click install line (`AgentInfo.installCommand`), or null
 * when Conduit knows of none for this platform.
 */
export function setupRows(facts: SetupFacts, claudeInstall: string | null): SetupRows {
  const needed = [claudeRow(facts.claude, claudeInstall)];
  if (facts.tmux) needed.push(tmuxRow(facts.tmux, facts.tmuxInstall));
  if (facts.curl !== null) needed.push(curlRow(facts.curl));
  const optional = [gitRow(facts.git, facts.gitInstall)];
  if (facts.browser) optional.push(browserRow(facts.browser));
  return { needed, optional };
}

/**
 * True when there is a Claude Code to run, which is the one thing nothing else makes up
 * for. Not being signed in does not count against it: the row says so, and the first
 * reply will too.
 */
export const claudeReady = (facts: SetupFacts) => facts.claude.installed;

function claudeRow(claude: SetupFacts["claude"], install: string | null): SetupRow {
  const row = {
    id: "claude",
    name: "Claude Code",
    purpose: "Most sessions, the Conductor and Rooms run on it.",
  } as const;
  const signInStep: FixStep = { say: "Then start it once and sign in:", command: "claude" };

  if (!claude.installed) {
    const get: FixStep = install
      ? { say: "Install it here, or paste this into a terminal:", command: install, install: "claude" }
      : { say: "Install it from its page.", link: CLAUDE_PAGE };
    return {
      ...row,
      state: "missing",
      found: null,
      fix: [get, signInStep],
      without: "Without it no Room can answer. Sessions on other agents still start.",
    };
  }

  if (claude.signIn === "not_found") {
    return {
      ...row,
      state: "partial",
      found: version(claude.version),
      fix: [
        {
          say: "It is installed, but Conduit found no sign-in on this computer. Start it once in a terminal and sign in:",
          command: "claude",
        },
      ],
      without: "Until it is signed in, a session will stop to ask you to.",
    };
  }

  const signedIn = claude.signIn === "api_key" ? "API key" : "signed in";
  return {
    ...row,
    state: "ready",
    found: `${version(claude.version)} · ${signedIn}`,
    fix: [],
    without: null,
  };
}

function tmuxRow(tmux: NonNullable<SetupFacts["tmux"]>, install: string | null): SetupRow {
  const row = {
    id: "tmux",
    name: "tmux",
    purpose: "Keeps a session running after you close Conduit.",
  } as const;

  if (tmux.installed) {
    return { ...row, state: "ready", found: version(tmux.version), fix: [], without: null };
  }
  return {
    ...row,
    state: "missing",
    found: null,
    fix: [
      install
        ? { say: "Paste this into a terminal:", command: install }
        : { say: "Install it with your system's package manager." },
    ],
    without: "Without it sessions end when Conduit quits.",
  };
}

function curlRow(installed: boolean): SetupRow {
  const row = {
    id: "curl",
    name: "curl",
    purpose: "Sessions report their status through it.",
  } as const;

  if (installed) return { ...row, state: "ready", found: "Found", fix: [], without: null };
  return {
    ...row,
    state: "missing",
    found: null,
    fix: [{ say: "Install it with your system's package manager. On Ubuntu:", command: "sudo apt-get install -y curl" }],
    without: "Without it there are no status dots, questions or notifications.",
  };
}

function gitRow(git: SetupFacts["git"], install: string | null): SetupRow {
  const row = {
    id: "git",
    name: "Git",
    purpose: "Shows what a session changed, and gives it a worktree of its own.",
  } as const;

  if (git.installed) {
    return { ...row, state: "ready", found: version(git.version), fix: [], without: null };
  }
  return {
    ...row,
    state: "missing",
    found: null,
    fix: [
      install
        ? { say: "Paste this into a terminal:", command: install }
        : { say: "Install it from its page.", link: GIT_PAGE },
    ],
    without: "Without it a session works straight in your folder.",
  };
}

function browserRow(browser: BrowserFact): SetupRow {
  const row = {
    id: "browser",
    name: "In-app browser",
    purpose: "Agents browse the web beside their chat, where you can watch and take over.",
  } as const;

  if (browser.chrome && browser.library) {
    return { ...row, state: "ready", found: "Ready", fix: [], without: null };
  }

  const fix: FixStep[] = [];
  if (!browser.library) {
    fix.push({
      say:
        browser.libraryVersion === null
          ? "Conduit downloads a small driver that runs Chrome for your agents."
          : "The driver here is older than this version of Conduit needs. Install the new one:",
      install: "browser",
    });
  }
  if (!browser.chrome) {
    fix.push({ say: "It uses the Google Chrome on this computer, and found none.", link: CHROME_PAGE });
  }

  return {
    ...row,
    // Part done once a driver of any version is here. Chrome alone is not a step taken toward this.
    state: browser.libraryVersion !== null ? "partial" : "missing",
    found: null,
    fix,
    without: "Without it agents cannot browse the web beside their chat.",
  };
}

/** How many rows are not ready, for the line that sums the page up. */
export function countNotReady(rows: readonly SetupRow[]): number {
  return rows.filter((row) => row.state !== "ready").length;
}

export function machineTitle(os: DesktopOs): string {
  return os === "mac" ? "Getting this Mac ready" : "Getting this computer ready";
}

const RUNS_ON = "Conduit runs on a few programs you install yourself.";

/** The sentence under the title. Without facts yet, it says it is looking. */
export function machineLead(facts: SetupFacts | undefined): string {
  if (!facts) return `${RUNS_ON} Looking for them now.`;

  const { needed, optional } = setupRows(facts, null);
  const missing = countNotReady(needed) + countNotReady(optional);

  if (missing === 0) return `${RUNS_ON} All of them are here.`;
  return `${RUNS_ON} ${missing === 1 ? "One is" : `${missing} are`} not set up yet. Each says how.`;
}
