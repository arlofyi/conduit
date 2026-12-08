import { describe, expect, it } from "vitest";
import { sessionEnv } from "./agents";

describe("the environment a session starts from", () => {
  const sidecar = {
    HOME: "/Users/ana",
    USER: "ana",
    SHELL: "/bin/zsh",
    PATH: "/usr/bin:/bin",
    LANG: "en_GB.UTF-8",
    LC_TIME: "en_GB.UTF-8",
    XDG_CONFIG_HOME: "/Users/ana/.config",
    SSH_AUTH_SOCK: "/tmp/agent.sock",
    // What the sidecar may be carrying that is not a session's to have.
    ANTHROPIC_API_KEY: "a key for the leads",
    CONDUIT_SESSION_ID: "another session",
    CONTINUITY_SESSION: "another session",
    ROOMS_SIDECAR_PORT: "8530",
    npm_config_prefix: "/opt/node",
    NODE_OPTIONS: "--inspect",
    SOMETHING_NOBODY_THOUGHT_OF: "1",
  };

  it("passes on who you are, where things are, your language and your SSH agent", () => {
    expect(sessionEnv(sidecar)).toEqual({
      HOME: "/Users/ana",
      USER: "ana",
      SHELL: "/bin/zsh",
      PATH: "/usr/bin:/bin",
      LANG: "en_GB.UTF-8",
      LC_TIME: "en_GB.UTF-8",
      XDG_CONFIG_HOME: "/Users/ana/.config",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    });
  });

  it("holds back a variable nobody listed, which is the point of listing what to pass", () => {
    expect(sessionEnv(sidecar)).not.toHaveProperty("SOMETHING_NOBODY_THOUGHT_OF");
    expect(sessionEnv(sidecar)).not.toHaveProperty("CONDUIT_SESSION_ID");
  });

  it("drops the folders of Rooms' own node_modules from the PATH", () => {
    const path = "/repo/node_modules/.bin:/opt/homebrew/bin:/repo/apps/sidecar/node_modules/.bin:/usr/bin";
    expect(sessionEnv({ PATH: path }).PATH).toBe("/opt/homebrew/bin:/usr/bin");
  });

  it("says a terminal is a color terminal whatever the sidecar was started in", () => {
    expect(sessionEnv({ TERM: "dumb" })).toEqual({ TERM: "xterm-256color", COLORTERM: "truecolor" });
  });
});
