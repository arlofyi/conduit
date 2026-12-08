import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { listFolders, NotAFolder, resolveFolder } from "./folders";

let root: string;

beforeEach(() => {
  // The real path, because macOS keeps its temp folder behind a symlink.
  root = realpathSync(mkdtempSync(join(tmpdir(), "rooms-folders-")));

  mkdirSync(join(root, "beta"));
  mkdirSync(join(root, "Alpha", ".git"), { recursive: true });
  mkdirSync(join(root, ".hidden"));
  writeFileSync(join(root, "notes.txt"), "not a folder");
});

describe("listFolders", () => {
  it("lists sub-folders by name, without files or hidden folders, and marks the repos", async () => {
    const listing = await listFolders(root);

    expect(listing.folders).toEqual([
      { name: "Alpha", path: join(root, "Alpha"), isRepo: true },
      { name: "beta", path: join(root, "beta"), isRepo: false },
    ]);
    expect(listing).toMatchObject({ path: root, isRepo: false, truncated: false });
  });

  it("names the folder above, and none at the top of the disk", async () => {
    expect((await listFolders(join(root, "beta"))).parent).toBe(root);
    expect((await listFolders("/")).parent).toBeNull();
  });
});

describe("resolveFolder", () => {
  it("gives two spellings of one folder the same path", async () => {
    symlinkSync(join(root, "beta"), join(root, "link"));

    expect(await resolveFolder(join(root, "link"))).toBe(join(root, "beta"));
    expect(await resolveFolder(`${join(root, "beta")}/`)).toBe(join(root, "beta"));
  });

  it("refuses what is not a folder, in words", async () => {
    await expect(resolveFolder("beta")).rejects.toThrow("Give the whole path");
    await expect(resolveFolder(join(root, "missing"))).rejects.toThrow("There is no folder at that path.");
    await expect(resolveFolder(join(root, "notes.txt"))).rejects.toBeInstanceOf(NotAFolder);
  });
});
