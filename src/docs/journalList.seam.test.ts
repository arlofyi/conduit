import { describe, expect, it } from "vitest";
// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts)
import { readFileSync } from "node:fs";

// Agent writes made before the memory ledger existed are only in the old journal
// (`docs_journal.rs`). While Rust still keeps it, Settings must still list those writes and
// offer their restore, or an upgrade hides them (stage 1 review, I3).
describe("the old journal stays reachable", () => {
  it("Settings lists the journal and can restore from it", () => {
    const rust = readFileSync("src-tauri/src/vault_commands.rs", "utf8");
    if (!rust.includes("fn vault_agent_log")) return;
    const settings = readFileSync("src/components/DocsSettings.tsx", "utf8");
    expect(settings).toContain('"vault_agent_log"');
    expect(settings).toContain('"vault_agent_restore"');
  });
});
