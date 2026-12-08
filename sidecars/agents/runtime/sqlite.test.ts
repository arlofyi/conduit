import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";

/**
 * Pins the behaviours the sidecar relies on from `node:sqlite`. Run on Node it checks the
 * real module; run with vitest.bun.config.ts it checks runtime/sqlite.ts, the stand-in
 * the shipped binary uses. The same assertions must hold on both.
 */
describe("sqlite, as the sidecar uses it", () => {
  const open = () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, blob BLOB)");
    return db;
  };

  it("answers undefined, not null, for a row that is not there", () => {
    const db = open();
    expect(db.prepare("SELECT * FROM t WHERE id = ?").get(1)).toBeUndefined();
    db.close();
  });

  it("reports changes and the new row id from run", () => {
    const db = open();
    const made = db.prepare("INSERT INTO t (name) VALUES (?)").run("a");
    expect(Number(made.changes)).toBe(1);
    expect(Number(made.lastInsertRowid)).toBe(1);
    expect(Number(db.prepare("UPDATE t SET name = ? WHERE id = ?").run("b", 99).changes)).toBe(0);
    db.close();
  });

  it("reads rows back as plain values, a null column as null, a blob as bytes", () => {
    const db = open();
    db.prepare("INSERT INTO t (name, blob) VALUES (?, ?)").run(null, new Uint8Array([1, 2, 3]));
    const row = db.prepare("SELECT * FROM t").get() as { id: number; name: null; blob: Uint8Array };
    expect(row.id).toBe(1);
    expect(row.name).toBeNull();
    expect([...row.blob]).toEqual([1, 2, 3]);
    expect(db.prepare("SELECT id FROM t").all()).toEqual([{ id: 1 }]);
    db.close();
  });

  it("reads a pragma through prepare, and rolls a transaction back", () => {
    const db = open();
    expect((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(0);
    db.exec("BEGIN IMMEDIATE");
    db.prepare("INSERT INTO t (name) VALUES (?)").run("x");
    db.exec("ROLLBACK");
    expect(db.prepare("SELECT count(*) AS n FROM t").get()).toEqual({ n: 0 });
    db.close();
  });

  it("says which runtime these ran on", () => {
    // Not an assertion about behaviour: it makes the Bun run provably a Bun run.
    const onBun = typeof (process.versions as Record<string, string>).bun === "string";
    expect(onBun).toBe(process.env.EXPECT_BUN === "1");
  });
});
