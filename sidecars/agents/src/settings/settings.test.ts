import { DEFAULT_SETTINGS } from "@rooms/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { openMemoryDb, type Db } from "../store/db";
import { createSettings, InvalidSettings, type SettingsStore } from "./settings";

let db: Db;
let signals: string[];
let settings: SettingsStore;

beforeEach(() => {
  db = openMemoryDb();
  signals = [];
  settings = createSettings({ db, bus: { signal: (type) => signals.push(type) } });
});

const storedGroup = (group: string) => {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(group) as { value: string } | undefined;
  return row ? JSON.parse(row.value) : undefined;
};

describe("settings", () => {
  it("starts as the defaults, with nothing stored", () => {
    expect(settings.read()).toEqual(DEFAULT_SETTINGS);
    expect(storedGroup("sessions")).toBeUndefined();
  });

  it("changes one key and leaves its group's other keys alone", () => {
    const next = settings.update({ sessions: { host: "conduit" } });

    expect(next.sessions).toEqual({ ...DEFAULT_SETTINGS.sessions, host: "conduit" });
    expect(settings.read().sessions.host).toBe("conduit");
    expect(signals).toEqual(["settings.changed"]);
  });

  it("stores only what differs from the defaults", () => {
    settings.update({ sessions: { host: "conduit", terminalFontSize: 14 } });
    settings.update({ sessions: { host: "rooms" } });

    expect(storedGroup("sessions")).toEqual({ terminalFontSize: 14 });
  });

  it("refuses a value that cannot be, in a sentence, and changes nothing", () => {
    expect(() => settings.update({ appearance: { zoom: 400 } })).toThrow(new InvalidSettings("Zoom cannot be set to that."));
    expect(() => settings.update({ sessions: { defaultModel: "opus; rm -rf ~" } })).toThrow(InvalidSettings);
    expect(() => settings.update("nonsense")).toThrow(InvalidSettings);

    expect(settings.read()).toEqual(DEFAULT_SETTINGS);
    expect(signals).toEqual([]);
  });

  it("drops groups and keys it does not know", () => {
    const next = settings.update({ telemetry: { on: true }, general: { restoreLastView: false, colour: "red" } });

    expect(next.general).toEqual({ restoreLastView: false });
    expect(next).not.toHaveProperty("telemetry");
  });

  it("reads past a stored value that no longer passes its check", () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('appearance', ?)").run(
      JSON.stringify({ theme: "neon", zoom: 110 }),
    );
    db.prepare("INSERT INTO settings (key, value) VALUES ('sessions', 'not json')").run();

    expect(settings.read().appearance).toEqual({ ...DEFAULT_SETTINGS.appearance, zoom: 110 });
    expect(settings.read().sessions).toEqual(DEFAULT_SETTINGS.sessions);
  });

  it("forgets a default account once that account is removed", () => {
    const work = { id: "acct_1", label: "Work", configDir: "/Users/me/.claude-work" };
    settings.update({ accounts: { list: [work], defaultId: "acct_1" } });
    expect(settings.read().accounts.defaultId).toBe("acct_1");

    expect(settings.update({ accounts: { list: [] } }).accounts).toEqual({ list: [], defaultId: null });
    expect(settings.read().accounts.defaultId).toBeNull();
  });

  it("does not signal when a patch changes nothing it knows", () => {
    settings.update({ general: {} });
    expect(signals).toEqual([]);
  });
});
