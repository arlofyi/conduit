import {
  ACCOUNT_LABEL_MAX_LENGTH,
  ACCOUNTS_MAX,
  DEFAULT_SETTINGS,
  SETTING_LIMITS,
  type Settings,
  type SettingsGroup,
  type SettingsPatch,
} from "@rooms/shared";
import { z } from "zod";
import type { ConversationBus } from "../chat/conversationBus";
import { transaction, type Db } from "../store/db";

/**
 * What you chose in Settings, kept in the database so the sidecar can act
 * on it: where a session starts, which account it signs in with, whether
 * Conduit's projects are mirrored.
 *
 * Each group of settings is one row. Only what you changed is stored, and it
 * is laid over the defaults on every read, so a setting added in a later
 * version of Rooms has its default without a migration.
 */
export interface SettingsStore {
  read(): Settings;
  /** Changes some settings and returns them all. Throws InvalidSettings for a value that cannot be. */
  update(patch: unknown): Settings;
}

/** A change that was refused. Its message is a sentence fit for the screen. */
export class InvalidSettings extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSettings";
  }
}

const within = ({ min, max }: { min: number; max: number }) => z.number().int().min(min).max(max);

/** A model or effort name goes onto an agent's command line. Nothing but the plain characters a name is made of. */
const flagValue = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9._:/@\-[\]]+$/)
  .nullable();

const account = z.object({
  id: z.string().min(1).max(40),
  label: z.string().trim().min(1).max(ACCOUNT_LABEL_MAX_LENGTH),
  configDir: z.string().min(1).max(1_000).startsWith("/"),
});

/**
 * One schema per group. Each is the whole group, and a patch is checked
 * against its partial. Keys a schema does not name are dropped, which is how
 * a stored row written by a newer or older Rooms stays readable.
 */
const GROUPS = {
  general: z.object({ restoreLastView: z.boolean() }),
  appearance: z.object({
    theme: z.enum(["auto", "warm-near-black", "warm-dim", "warm-light"]),
    zoom: within(SETTING_LIMITS.zoom),
    motion: z.enum(["system", "reduced"]),
  }),
  sessions: z.object({
    host: z.enum(["rooms", "conduit"]),
    defaultAgent: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
    permissionMode: z.enum(["default", "acceptEdits", "plan", "bypassPermissions"]),
    defaultModel: flagValue,
    defaultEffort: flagValue,
    ownBranch: z.boolean(),
    idleStop: z.boolean(),
    idleStopMinutes: within(SETTING_LIMITS.idleStopMinutes),
    view: z.enum(["chat", "terminal"]),
    terminalFontSize: within(SETTING_LIMITS.terminalFontSize),
  }),
  accounts: z.object({
    list: z.array(account).max(ACCOUNTS_MAX),
    defaultId: z.string().nullable(),
  }),
  conduit: z.object({ importProjects: z.boolean() }),
  notifications: z.object({ needsYou: z.boolean(), finished: z.boolean() }),
} satisfies { [Group in SettingsGroup]: z.ZodType<Settings[Group]> };

const GROUP_NAMES = Object.keys(GROUPS) as SettingsGroup[];

/** What a refused value is called on screen, for the sentence that says why. */
const NAMES: Record<string, string> = {
  "appearance.zoom": "Zoom",
  "sessions.defaultModel": "The model",
  "sessions.defaultEffort": "The effort",
  "sessions.defaultAgent": "The agent",
  "sessions.idleStopMinutes": "The idle time",
  "sessions.terminalFontSize": "The terminal text size",
  "accounts.list": "The list of accounts",
};

interface Deps {
  db: Db;
  bus: Pick<ConversationBus, "signal">;
}

export function createSettings({ db, bus }: Deps): SettingsStore {
  function read(): Settings {
    const rows = db.prepare("SELECT key, value FROM settings").all() as unknown as Array<{ key: string; value: string }>;
    const stored = new Map(rows.map((row) => [row.key, row.value]));

    const settings = structuredClone(DEFAULT_SETTINGS) as unknown as Record<SettingsGroup, object>;
    for (const group of GROUP_NAMES) {
      settings[group] = { ...DEFAULT_SETTINGS[group], ...readGroup(group, stored.get(group)) };
    }
    return settings as unknown as Settings;
  }

  return {
    read,

    update(patch) {
      const changes = checked(patch);
      const next = { ...read() } as unknown as Record<SettingsGroup, object>;

      for (const [group, change] of changes) next[group] = { ...next[group], ...change };
      const settings = withKnownDefaultAccount(next as unknown as Settings);

      const save = db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      );
      transaction(db, () => {
        for (const [group] of changes) save.run(group, JSON.stringify(changedFromDefault(group, settings[group])));
      });

      if (changes.length > 0) bus.signal("settings.changed");
      return settings;
    },
  };
}

/** A stored group, with anything that no longer passes its check left out so the default shows through. */
function readGroup(group: SettingsGroup, raw: string | undefined): object {
  if (!raw) return {};

  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof stored !== "object" || stored === null) return {};

  const shape = GROUPS[group].shape as Record<string, z.ZodType>;
  const kept: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(stored)) {
    const parsed = shape[key]?.safeParse(value);
    if (parsed?.success) kept[key] = parsed.data;
  }
  return kept;
}

/** The groups a patch changes, each checked. Groups and keys Rooms does not know are dropped. */
function checked(patch: unknown): Array<[SettingsGroup, object]> {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
    throw new InvalidSettings("Settings are sent as groups of values.");
  }

  return GROUP_NAMES.flatMap((group): Array<[SettingsGroup, object]> => {
    const change = (patch as Record<string, unknown>)[group];
    if (change === undefined) return [];

    const parsed = GROUPS[group].partial().safeParse(change);
    if (!parsed.success) throw new InvalidSettings(refusal(group, parsed.error));

    return Object.keys(parsed.data).length > 0 ? [[group, parsed.data]] : [];
  });
}

function refusal(group: SettingsGroup, error: z.ZodError): string {
  const key = String(error.issues[0]?.path[0] ?? "");
  const name = NAMES[`${group}.${key}`] ?? "That setting";
  return `${name} cannot be set to that.`;
}

/** A default that points at an account you removed would start every session with a sign-in that is gone. */
function withKnownDefaultAccount(settings: Settings): Settings {
  const { list, defaultId } = settings.accounts;
  const known = list.some((entry) => entry.id === defaultId);
  return known ? settings : { ...settings, accounts: { list, defaultId: null } };
}

/** Only the keys that differ from their defaults, so the rest keep following the defaults as they change. */
function changedFromDefault(group: SettingsGroup, values: object): object {
  const defaults = DEFAULT_SETTINGS[group] as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(values).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(defaults[key])),
  );
}
