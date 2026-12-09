// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REPO_URL } from "./links";

describe("repository links", () => {
  it("Help -> Conduit on GitHub opens the repository the app's own links name", () => {
    const menuRs = readFileSync("src-tauri/src/menu.rs", "utf8");
    const arm = menuRs.slice(menuRs.indexOf('"github" =>'), menuRs.indexOf('"quit" =>'));
    expect(arm).toContain(`open_external("${REPO_URL}"`);
  });

  it("no screen still names the old repository", () => {
    for (const f of ["src/components/AboutPanel.tsx", "src/components/UpdateNotice.tsx"])
      expect(readFileSync(f, "utf8")).not.toContain("uziiuzair");
  });
});
