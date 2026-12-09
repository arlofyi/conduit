import { describe, expect, it } from "vitest";
import {
  browserFailure,
  couldNot,
  hostOf,
  looksTechnical,
  mailAddress,
  plainReason,
  rawText,
  sayFailure,
  startGaveUp,
  worktreeLeft,
} from "./plainError";

describe("plainReason", () => {
  it("names the ordinary causes fsops.rs reports", () => {
    expect(plainReason("already exists: /Users/me/p/src/a.ts")).toMatch(/already there/);
    expect(plainReason("destination already exists: /Users/me/p/b.ts")).toMatch(/already there/);
    expect(plainReason("could not rename: Permission denied (os error 13)")).toMatch(/not allowed/);
    expect(plainReason("could not stat: No such file or directory (os error 2)")).toMatch(/no longer on disk/);
    expect(plainReason("path does not exist")).toMatch(/no longer on disk/);
    expect(plainReason("could not delete folder: Directory not empty (os error 66)")).toMatch(/not empty/);
    expect(plainReason("could not create file: No space left on device (os error 28)")).toMatch(/full/);
  });

  it("reads Windows' wording too", () => {
    expect(
      plainReason("could not delete: The process cannot access the file because it is being used by another process. (os error 32)"),
    ).toMatch(/another program/);
    expect(plainReason("could not rename: Access is denied. (os error 5)")).toMatch(/not allowed/);
    expect(plainReason("could not stat: The system cannot find the file specified. (os error 2)")).toMatch(/no longer on disk/);
  });

  it("does not take os error 13 for os error 1, or 2 for 28", () => {
    expect(plainReason("x (os error 28)")).toMatch(/full/);
    expect(plainReason("x (os error 132)")).toBeNull();
  });

  it("knows git's refusal to remove a worktree with changes", () => {
    expect(plainReason("fatal: '/x/wt' contains modified or untracked files, use --force to delete it")).toMatch(
      /not committed/,
    );
  });

  it("gives no reason for a cause it does not know", () => {
    expect(plainReason("opener exited with exit status: 1")).toBeNull();
    expect(plainReason(undefined)).toBeNull();
  });
});

describe("couldNot", () => {
  it("is one sentence with the cause", () => {
    expect(couldNot("create that file", "already exists: /Users/me/secret/path.ts")).toBe(
      "Could not create that file: something with that name is already there. Choose another name.",
    );
  });

  it("never prints the raw text, a path or an error number", () => {
    for (const raw of [
      "already exists: /Users/me/secret/path.ts",
      "could not rename: Permission denied (os error 13)",
      "opener exited with exit status: 1",
      "failed to build window: token=abc123",
    ]) {
      const said = couldNot("do that", raw);
      expect(said).not.toMatch(/os error|\/Users|exit status|abc123/);
      expect(said.startsWith("Could not do that")).toBe(true);
      expect(said.endsWith(".")).toBe(true);
    }
  });

  it("points at the log when the cause is unknown", () => {
    expect(couldNot("open that window", new Error("webview2 failed"))).toMatch(/Diagnostics/);
  });
});

describe("rawText", () => {
  it("reads strings, errors and error-shaped objects", () => {
    expect(rawText("a")).toBe("a");
    expect(rawText(new Error("b"))).toBe("b");
    expect(rawText({ message: "c" })).toBe("c");
    expect(rawText(null)).toBe("");
  });
});

describe("hostOf / browserFailure", () => {
  it("keeps the host and drops everything that could carry a secret", () => {
    expect(hostOf("https://tailscale.com/download")).toBe("tailscale.com");
    expect(hostOf("https://user:pw@example.com:8443/cb?code=SECRET#x")).toBe("example.com");
    expect(hostOf("not an address")).toBe("");
  });

  it("names the host only", () => {
    const said = browserFailure("https://example.com/cb?code=SECRET");
    expect(said).toMatch(/example\.com/);
    expect(said).not.toMatch(/SECRET|code=/);
    expect(browserFailure("")).toMatch(/could not be opened\./);
  });
});

describe("startGaveUp", () => {
  it("names the session on one bounded line", () => {
    expect(startGaveUp("Fix login", 3)).toBe(
      '"Fix login" did not start after 3 tries. Open it to see why, or stop it and start it again.',
    );
    expect(startGaveUp("a\nb", 3)).toMatch(/^"a b"/);
    expect(startGaveUp("x".repeat(200), 3).length).toBeLessThan(170);
    expect(startGaveUp("", 3)).toMatch(/^A session did not start/);
  });
});

describe("mailAddress", () => {
  it("takes the address out of a mailto link", () => {
    expect(mailAddress("mailto:a@b.co")).toBe("a@b.co");
    expect(mailAddress("MAILTO:a%40b.co?subject=Hi")).toBe("a@b.co");
    expect(mailAddress("mailto:a@b.co,c@d.co")).toBe("a@b.co");
    expect(mailAddress("mailto:%E0%A4%A")).toBe("");
    expect(mailAddress("https://x.y")).toBe("");
  });
});

describe("sayFailure", () => {
  it("keeps a sentence Rust wrote for a person", () => {
    expect(sayFailure("turn that on", "Mobile access is off")).toBe("Mobile access is off.");
    expect(sayFailure("make the vault", "There is already a file with that name.")).toBe(
      "There is already a file with that name.",
    );
  });

  it("says a known cause in its own words", () => {
    expect(sayFailure("save that setting", "Permission denied (os error 13)")).toBe(
      "Could not save that setting: Conduit is not allowed to change it. Check the folder's permissions.",
    );
  });

  it("never shows text written for a program", () => {
    for (const raw of [
      "Input/output error (os error 5000)",
      "expected value at line 1 column 1",
      "missing field `port` at line 3 column 1",
      "opener exited with exit status: 1",
      "tauri::Error(WebView)",
      "",
    ]) {
      expect(looksTechnical(raw) || raw === "").toBe(true);
      const said = sayFailure("do that", raw);
      expect(said).toMatch(/^Could not do that\. Try again/);
    }
  });
});

describe("worktreeLeft", () => {
  it("says the session went, the folder stayed, and where it is", () => {
    expect(worktreeLeft("/p/.claude/worktrees/x", "fatal: '/p/x' contains modified or untracked files, use --force")).toBe(
      "The session was removed, but its worktree was not: it has changes that are not committed. It is still at /p/.claude/worktrees/x.",
    );
    expect(worktreeLeft("/p/wt", "boom (os error 9999)")).toBe(
      "The session was removed, but its worktree was not. It is still at /p/wt.",
    );
  });
});
