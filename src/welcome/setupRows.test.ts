import { describe, expect, it } from "vitest";
import {
  claudeReady,
  countNotReady,
  machineLead,
  machineTitle,
  setupRows,
  type SetupFacts,
} from "./setupRows";

const base: SetupFacts = {
  claude: { installed: true, version: "2.1.312", signIn: "found" },
  tmux: { installed: true, version: "3.5a" },
  git: { installed: true, version: "2.50.1" },
  curl: null,
  otherAgents: [],
  tmuxInstall: "brew install tmux",
  gitInstall: "xcode-select --install",
  platform: "macos",
};

const INSTALL = "curl -fsSL https://claude.ai/install.sh | bash";
const noClaude: SetupFacts = {
  ...base,
  claude: { installed: false, version: null, signIn: "not_found" },
};
const noTmux: SetupFacts = { ...base, tmux: { installed: false, version: null } };

describe("setupRows", () => {
  it("everything present: two needed rows and git, all ready", () => {
    const { needed, optional } = setupRows(base, null);
    expect(needed.map((r) => r.id)).toEqual(["claude", "tmux"]);
    expect(optional.map((r) => r.id)).toEqual(["git"]);
    expect(countNotReady([...needed, ...optional])).toBe(0);
    expect(needed[0].found).toBe("v2.1.312 · signed in");
    expect(needed[0].fix).toEqual([]);
    expect(needed[0].without).toBeNull();
  });

  it("Windows has no tmux row", () => {
    const rows = setupRows({ ...base, tmux: null, platform: "windows" }, null);
    expect(rows.needed.map((r) => r.id)).toEqual(["claude"]);
  });

  it("Linux adds curl to the needed rows", () => {
    const rows = setupRows({ ...base, curl: false, platform: "linux" }, null);
    expect(rows.needed.map((r) => r.id)).toEqual(["claude", "tmux", "curl"]);
    expect(rows.needed[2].state).toBe("missing");
    expect(setupRows({ ...base, curl: true, platform: "linux" }, null).needed[2].state).toBe(
      "ready",
    );
  });

  it("missing Claude offers the installer first, then signing in", () => {
    const row = setupRows(noClaude, INSTALL).needed[0];
    expect(row.state).toBe("missing");
    expect(row.found).toBeNull();
    expect(row.fix[0]).toMatchObject({ install: "claude", command: INSTALL });
    expect(row.fix[1].command).toBe("claude");
    expect(claudeReady(noClaude)).toBe(false);
  });

  it("missing Claude with no known installer still says how to sign in", () => {
    const row = setupRows(noClaude, null).needed[0];
    expect(row.fix[0].install).toBeUndefined();
    expect(row.fix[0].link?.url).toBe("https://claude.com/claude-code");
    expect(row.fix[row.fix.length - 1].command).toBe("claude");
  });

  it("installed but not signed in is partial, with one step", () => {
    const facts = { ...base, claude: { ...base.claude, signIn: "not_found" as const } };
    const row = setupRows(facts, null).needed[0];
    expect(row.state).toBe("partial");
    expect(row.found).toBe("v2.1.312");
    expect(row.fix.map((f) => f.command)).toEqual(["claude"]);
    // Installed is enough to go on: the row says what a reply will look like until then.
    expect(claudeReady(facts)).toBe(true);
  });

  it("an API key reads as such", () => {
    const facts = { ...base, claude: { ...base.claude, signIn: "api_key" as const } };
    expect(setupRows(facts, null).needed[0].found).toBe("v2.1.312 · API key");
  });

  it("an installed tool with no readable version says Found", () => {
    const facts = { ...base, tmux: { installed: true, version: null } };
    expect(setupRows(facts, null).needed[1].found).toBe("Found");
  });

  it("missing tmux carries the line Rust chose, and none when Rust has none", () => {
    expect(setupRows(noTmux, null).needed[1].fix[0].command).toBe("brew install tmux");
    const row = setupRows({ ...noTmux, tmuxInstall: null }, null).needed[1];
    expect(row.fix).toHaveLength(1);
    expect(row.fix[0].command).toBeUndefined();
  });

  it("missing git with no known line links to git-scm.com", () => {
    const facts = { ...base, git: { installed: false, version: null }, gitInstall: null };
    const row = setupRows(facts, null).optional[0];
    expect(row.state).toBe("missing");
    expect(row.fix[0].link?.url).toBe("https://git-scm.com/downloads");
  });

  it("missing git with a known line shows it", () => {
    const facts = { ...base, git: { installed: false, version: null } };
    expect(setupRows(facts, null).optional[0].fix[0].command).toBe("xcode-select --install");
  });

  it("every row that is not ready says what you go without", () => {
    const facts: SetupFacts = {
      ...noClaude,
      tmux: { installed: false, version: null },
      git: { installed: false, version: null },
      curl: false,
      platform: "linux",
    };
    const { needed, optional } = setupRows(facts, INSTALL);
    for (const row of [...needed, ...optional]) {
      expect(row.without, row.id).toBeTruthy();
      expect(row.fix.length, row.id).toBeGreaterThan(0);
    }
  });

  it("no copy mentions leads", () => {
    const facts: SetupFacts = { ...noClaude, tmux: { installed: false, version: null } };
    expect(JSON.stringify(setupRows(facts, INSTALL))).not.toMatch(/\blead/i);
  });
});

describe("the step's title and lead", () => {
  it("names the right machine", () => {
    expect(machineTitle("mac")).toBe("Getting this Mac ready");
    expect(machineTitle("linux")).toBe("Getting this computer ready");
    expect(machineTitle("windows")).toBe("Getting this computer ready");
  });

  it("sums the page up", () => {
    expect(machineLead(base)).toBe(
      "Conduit runs on a few programs you install yourself. All of them are here.",
    );
    expect(machineLead(noTmux)).toBe(
      "Conduit runs on a few programs you install yourself. One is not set up yet. Each says how.",
    );
    expect(machineLead({ ...noTmux, git: { installed: false, version: null } })).toBe(
      "Conduit runs on a few programs you install yourself. 2 are not set up yet. Each says how.",
    );
    expect(machineLead(undefined)).toBe(
      "Conduit runs on a few programs you install yourself. Looking for them now.",
    );
  });
});

describe("the in-app browser's row", () => {
  const browser = (chrome: boolean, libraryVersion: string | null) => ({
    chrome,
    library: libraryVersion === "2",
    libraryVersion,
    wantedVersion: "2",
  });
  const rowFor = (b: ReturnType<typeof browser> | undefined) =>
    setupRows({ ...base, browser: b }, null).optional.find((r) => r.id === "browser");

  it("is left out when Conduit did not say (an older build's facts)", () => {
    expect(rowFor(undefined)).toBeUndefined();
  });

  it("is optional, and ready with Chrome and the driver", () => {
    expect(setupRows({ ...base, browser: browser(true, "2") }, null).needed.map((r) => r.id)).not.toContain("browser");
    expect(rowFor(browser(true, "2"))).toMatchObject({ state: "ready", found: "Ready", fix: [], without: null });
  });

  it("offers Conduit's own install for the driver, with no line to paste", () => {
    const row = rowFor(browser(true, null))!;
    expect(row.state).toBe("missing");
    expect(row.fix).toEqual([{ say: "Conduit downloads a small driver that runs Chrome for your agents.", install: "browser" }]);
    expect(row.without).toBe("Without it agents cannot browse the web beside their chat.");
  });

  it("says an older driver needs an update", () => {
    const row = rowFor(browser(true, "1"))!;
    expect(row.state).toBe("partial");
    expect(row.fix[0]).toEqual({ say: "The driver here is older than this version of Conduit needs. Install the new one:", install: "browser" });
  });

  it("sends you to Chrome's page when Chrome is missing", () => {
    const row = rowFor(browser(false, "2"))!;
    expect(row.state).toBe("partial");
    expect(row.fix).toEqual([{ say: "It uses the Google Chrome on this computer, and found none.", link: { label: "Get Chrome", url: "https://www.google.com/chrome/" } }]);

    expect(rowFor(browser(false, null))!.fix.map((s) => s.install ?? s.link?.label)).toEqual(["browser", "Get Chrome"]);
  });
});
