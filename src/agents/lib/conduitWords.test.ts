import { describe, expect, it } from "vitest";
// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts)
import { readdirSync, readFileSync, statSync } from "node:fs";
// @ts-expect-error same reason as above
import { join } from "node:path";
import { conduitWords, ENGINE_SENTENCES } from "./conduitWords";

/** Every source file of the engine, tests left out. Read from the repository root, where vitest runs. */
function engineSource(dir = "sidecars/agents/src"): string {
  let out = "";
  for (const name of readdirSync(dir) as string[]) {
    const path = join(dir, name) as string;
    if (statSync(path).isDirectory()) out += engineSource(path);
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) out += `${readFileSync(path, "utf8")}\n`;
  }
  return out;
}

describe("conduitWords", () => {
  it("rewords a failed reply for a chat that is not a lead's", () => {
    expect(conduitWords("The lead could not start.")).toBe("The agent could not start.");
    expect(conduitWords("The lead's reply was cut off.")).toBe("The reply was cut off.");
  });

  it("rewords a sentence inside a longer one (the Hire dialog's draft error)", () => {
    expect(conduitWords("The lead could not start. You can write the instructions and persona yourself.")).toBe(
      "The agent could not start. You can write the instructions and persona yourself.",
    );
  });

  it("says this computer, and names no file a person using the app does not have", () => {
    const signIn = conduitWords("Leads are not signed in. Add ANTHROPIC_API_KEY to .env.local, or sign in to Claude Code on this Mac.");
    expect(signIn).toContain("this computer");
    expect(signIn).not.toMatch(/Mac|\.env|Leads/);
  });

  it("calls an agent's own conversation a chat", () => {
    expect(conduitWords("its own room")).toBe("its own chat");
  });

  it("leaves other text alone", () => {
    expect(conduitWords("Sentry answered 503.")).toBe("Sentry answered 503.");
    expect(conduitWords("")).toBe("");
  });

  it("leaves no Rooms word in what it produces", () => {
    for (const [, conduit] of ENGINE_SENTENCES) expect(conduit).not.toMatch(/\blead|\bLeads\b|\broom|Rooms|this Mac/);
  });

  it("only rewords sentences the engine still writes", () => {
    const source = engineSource();
    for (const [engine] of ENGINE_SENTENCES) expect(source, engine).toContain(engine);
  });
});
