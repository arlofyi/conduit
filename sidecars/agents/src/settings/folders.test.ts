import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkAccountFolder } from "./folders";

describe("checkAccountFolder", () => {
  it("takes an empty folder, and says nobody has signed in there", async () => {
    const folder = mkdtempSync(join(tmpdir(), "rooms-account-"));
    expect(await checkAccountFolder(folder)).toEqual({ path: folder, problem: null, signedIn: false });
  });

  it("sees a sign-in that is already there", async () => {
    const folder = mkdtempSync(join(tmpdir(), "rooms-account-"));
    writeFileSync(join(folder, ".claude.json"), "{}");

    expect((await checkAccountFolder(`  ${folder}  `)).signedIn).toBe(true);
  });

  it("refuses a path that is not whole, is missing, or is a file", async () => {
    const folder = mkdtempSync(join(tmpdir(), "rooms-account-"));
    const file = join(folder, "notes.txt");
    writeFileSync(file, "");

    expect((await checkAccountFolder("claude-work")).problem).toMatch(/whole path/);
    expect((await checkAccountFolder(join(folder, "missing"))).problem).toMatch(/no folder/);
    expect((await checkAccountFolder(file)).problem).toMatch(/file/);
  });

  it("reads ~ as your home folder, and refuses the Mac's own login", async () => {
    const own = await checkAccountFolder("~/.claude");

    expect(own.path).toBe(join(homedir(), ".claude"));
    expect(own.problem).toMatch(/own login/);
  });
});
