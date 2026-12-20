// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLOUD_CONSENT_NEEDED, consentQuestion, isCloudConsentError } from "./cloudConsent";

describe("the private start question", () => {
  it("is refused with the sentence Rust sends", () => {
    const rust = readFileSync("src-tauri/src/store.rs", "utf8");
    expect(rust).toContain(`pub const CLOUD_CONSENT_NEEDED: &str = "${CLOUD_CONSENT_NEEDED}";`);
  });

  it("recognises the refusal however it arrives", () => {
    expect(isCloudConsentError(CLOUD_CONSENT_NEEDED)).toBe(true);
    expect(isCloudConsentError(new Error(CLOUD_CONSENT_NEEDED))).toBe(true);
    expect(isCloudConsentError("worktree setup failed: x")).toBe(false);
    expect(isCloudConsentError(undefined)).toBe(false);
    expect(isCloudConsentError({})).toBe(false);
  });

  it("names the session and the agent, one sentence per reason", () => {
    const q = consentQuestion("Payroll fix", "Codex CLI", ["cloudModel"]);
    expect(q.title).toContain("Payroll fix");
    expect(q.body).toContain("Codex CLI");
    expect(q.body).not.toContain("Claude");
    expect(q.body).toContain("local model");
    expect(q.body).not.toContain("memory of its own");
    const both = consentQuestion("S", "Hermes Agent", ["cloudModel", "ownMemory"]);
    expect(both.body).toContain("local model");
    expect(both.body).toContain("memory of its own");
    expect(consentQuestion("S", "A", ["ownMemory"]).body).not.toContain("local model");
    expect(q.allow).toBe("Start anyway");
    expect(q.later).toBe("Not now");
  });
});
