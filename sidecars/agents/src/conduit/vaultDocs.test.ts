import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DocsRefused } from "../docs/docs";
import { readVaultEndpoint, statOf, vaultCaller, vaultDocTools, VAULT_ENDPOINT_FILE, type VaultCall } from "./vaultDocs";

const URL = "http://127.0.0.1:8444/mcp?engine=engine&key=abc";

function dataDir(endpoint?: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "vault-docs-"));
  if (endpoint !== undefined) writeFileSync(join(dir, VAULT_ENDPOINT_FILE), typeof endpoint === "string" ? endpoint : JSON.stringify(endpoint));
  return dir;
}

/** A stand-in for Conduit's docs server: remembers what it was asked and answers from a table. */
function recorded(answers: Record<string, string>) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const call: VaultCall = async (tool, args) => {
    calls.push({ tool, args });
    const answer = answers[tool];
    if (answer === undefined) throw new DocsRefused("invalid", `no answer for ${tool}`);
    return answer;
  };
  return { calls, call };
}

const READ = "path: Plans/Launch.md\nmtimeMs: 1796762398868.9822\nsize: 26\n---\n# Launch\n---\n(notice)";

describe("the endpoint file", () => {
  it("is read with its level", () => {
    expect(readVaultEndpoint(dataDir({ url: URL, level: "write" }))).toEqual({ url: URL, level: "write", hiredMemory: "ogm" });
    expect(readVaultEndpoint(dataDir({ url: URL, level: "off", hiredMemory: "ledger" }))?.hiredMemory).toBe("ledger");
    expect(readVaultEndpoint(dataDir({ url: URL, level: "everything" }))?.level).toBe("off");
  });

  it("is nothing when missing, broken, or pointing anywhere but this computer", () => {
    expect(readVaultEndpoint(dataDir())).toBeNull();
    expect(readVaultEndpoint(dataDir("{ not json"))).toBeNull();
    expect(readVaultEndpoint(dataDir({ url: "http://example.com/mcp?engine=engine&key=abc", level: "write" }))).toBeNull();
    expect(readVaultEndpoint(dataDir({ url: "http://127.0.0.1.evil.test:80/mcp?x", level: "write" }))).toBeNull();
    expect(readVaultEndpoint(dataDir({ level: "write" }))).toBeNull();
  });
});

describe("the tools an agent is offered", () => {
  const names = (level: "off" | "read" | "write") => vaultDocTools(level, recorded({}).call).map((tool) => tool.name);

  it("follow what Conduit allows", () => {
    expect(names("off")).toEqual([]);
    expect(names("read")).toEqual(["list_docs", "read_doc"]);
    expect(names("write")).toEqual(["list_docs", "read_doc", "write_doc", "edit_doc", "append_to_doc"]);
  });
});

describe("the tools, against the docs server", () => {
  const run = (answers: Record<string, string>, name: string, input: Record<string, unknown>) => {
    const server = recorded(answers);
    const tool = vaultDocTools("write", server.call).find((entry) => entry.name === name)!;
    return { server, done: tool.run(input) };
  };

  it("list_docs searches when given words and lists a folder otherwise", async () => {
    const searched = run({ vault_search: "found" }, "list_docs", { text: " launch " });
    expect(await searched.done).toBe("found");
    expect(searched.server.calls).toEqual([{ tool: "vault_search", args: { query: "launch" } }]);

    const listed = run({ vault_list: "Notes:\nA.md" }, "list_docs", { folder: "Plans" });
    await listed.done;
    expect(listed.server.calls).toEqual([{ tool: "vault_list", args: { folder: "Plans" } }]);

    const top = run({ vault_list: "x" }, "list_docs", {});
    await top.done;
    expect(top.server.calls[0]!.args).toEqual({});
  });

  it("write_doc makes a new note from a title", async () => {
    const { server, done } = run({ vault_create: "Created Plans/Launch.md." }, "write_doc", { title: "Plans/Launch", body: "# Launch" });
    expect(await done).toBe("Created Plans/Launch.md.");
    expect(server.calls).toEqual([{ tool: "vault_create", args: { path: "Plans/Launch", text: "# Launch" } }]);
  });

  it("write_doc replaces a note only with the stat of a fresh read", async () => {
    const { server, done } = run({ vault_read: READ, vault_write: "Saved Plans/Launch.md." }, "write_doc", { doc: "Plans/Launch.md", body: "new" });
    expect(await done).toBe("Saved Plans/Launch.md.");
    expect(server.calls.map((call) => call.tool)).toEqual(["vault_read", "vault_write"]);
    expect(server.calls[1]!.args).toEqual({ path: "Plans/Launch.md", text: "new", mtimeMs: 1796762398868.9822, size: 26 });
  });

  it("write_doc refuses to replace a note it could only read in part, and needs a title for a new one", async () => {
    const cut = run({ vault_read: READ.replace("---\n", "truncated: true (only the first part)\n---\n") }, "write_doc", { doc: "Long.md", body: "x" });
    await expect(cut.done).rejects.toBeInstanceOf(DocsRefused);
    expect(cut.server.calls.map((call) => call.tool)).toEqual(["vault_read"]);
    await expect(run({}, "write_doc", { body: "x" }).done).rejects.toBeInstanceOf(DocsRefused);
  });

  it("edit_doc and append_to_doc hand the change to the server whole", async () => {
    const edited = run({ vault_edit: "Edited A.md." }, "edit_doc", { doc: "A.md", find: "old $1", replace: "" });
    await edited.done;
    expect(edited.server.calls).toEqual([{ tool: "vault_edit", args: { path: "A.md", find: "old $1", replace: "" } }]);

    const added = run({ vault_append: "Added to A.md." }, "append_to_doc", { doc: "A.md", text: "more" });
    await added.done;
    expect(added.server.calls).toEqual([{ tool: "vault_append", args: { path: "A.md", text: "more" } }]);
  });

  it("a refusal from the server comes back as a refusal", async () => {
    await expect(run({}, "read_doc", { doc: "A.md" }).done).rejects.toBeInstanceOf(DocsRefused);
  });

  it("reads the stat a rewrite needs", () => {
    expect(statOf(READ)).toEqual({ mtimeMs: 1796762398868.9822, size: 26 });
    expect(statOf("no header")).toBeNull();
  });
});

describe("calling Conduit", () => {
  const reply = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

  it("posts the tool call to the published address, with the agent's name", async () => {
    let asked: { url: string; body: unknown } | null = null;
    const fetcher = (async (url: string, init: { body: string }) => {
      asked = { url, body: JSON.parse(init.body) };
      return { ok: true, json: async () => ({ result: { content: [{ text: "ok" }], isError: false } }) };
    }) as unknown as typeof fetch;

    const call = vaultCaller(dataDir({ url: URL, level: "write" }), "Head of Plans", fetcher);
    expect(await call("vault_tags", {})).toBe("ok");
    expect(asked!.url).toBe(`${URL}&agent=Head%20of%20Plans`);
    expect(asked!.body).toMatchObject({ method: "tools/call", params: { name: "vault_tags", arguments: {} } });
  });

  it("turns the server's error into a refusal with its words", async () => {
    const call = vaultCaller(dataDir({ url: URL, level: "write" }), "A", reply({ result: { content: [{ text: "That note changed." }], isError: true } }));
    await expect(call("vault_write", {})).rejects.toThrow("That note changed.");
  });

  it("refuses without calling when Conduit published nothing, or switched the notes off", async () => {
    let called = false;
    const fetcher = (async () => ((called = true), { ok: true, json: async () => ({}) })) as unknown as typeof fetch;
    await expect(vaultCaller(dataDir(), "A", fetcher)("vault_tags", {})).rejects.toBeInstanceOf(DocsRefused);
    await expect(vaultCaller(dataDir({ url: URL, level: "off" }), "A", fetcher)("vault_tags", {})).rejects.toBeInstanceOf(DocsRefused);
    expect(called).toBe(false);
  });

  it("refuses when the server cannot be reached or answers nonsense", async () => {
    const dir = dataDir({ url: URL, level: "read" });
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    await expect(vaultCaller(dir, "A", down)("vault_tags", {})).rejects.toBeInstanceOf(DocsRefused);
    await expect(vaultCaller(dir, "A", reply({}, false))("vault_tags", {})).rejects.toBeInstanceOf(DocsRefused);
    await expect(vaultCaller(dir, "A", reply({ result: {} }))("vault_tags", {})).rejects.toBeInstanceOf(DocsRefused);
  });
});
