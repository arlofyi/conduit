/**
 * Whether the welcome has been seen, and whether the first-steps list on Now is put away.
 *
 * Both are per-machine UI memory, so they live in localStorage and never in state.json
 * (an unreadable state.json costs every running session). This file only DECIDES: it is
 * handed a reader and returns the writes it wants, so it runs under the node-env vitest
 * where touching localStorage throws.
 */

/** ISO time the welcome was left, by finishing it or by skipping. Absent = show it. */
export const WELCOMED_KEY = "conduit.welcomedAt";
/** "1" once the first-steps list has been put away. */
export const FIRST_STEPS_HIDDEN_KEY = "conduit.firstStepsHidden";
/** The setup wizard's flag, from before the welcome. Read once, to migrate. */
export const LEGACY_SETUP_KEY = "conduit.agentSetupComplete";

export interface WelcomeState {
  welcomedAt: string | null;
  firstStepsHidden: boolean;
}

export interface WelcomeRead {
  state: WelcomeState;
  /** Keys to persist so the migration is decided once, not on every launch. */
  writes: Array<[string, string]>;
}

const FRESH: WelcomeRead = { state: { welcomedAt: null, firstStepsHidden: false }, writes: [] };

/**
 * A person who finished the old wizard has set Conduit up: they get neither the welcome
 * nor a list of first steps after updating. Anything stored under the new key wins, and
 * is taken as it is (a value that is not a date still means "seen").
 */
export function readWelcomeState(
  get: (key: string) => string | null,
  now: () => string,
): WelcomeRead {
  try {
    const welcomedAt = get(WELCOMED_KEY) || null;
    if (welcomedAt) {
      return {
        state: { welcomedAt, firstStepsHidden: get(FIRST_STEPS_HIDDEN_KEY) === "1" },
        writes: [],
      };
    }
    if (get(LEGACY_SETUP_KEY) === "1") {
      const at = now();
      return {
        state: { welcomedAt: at, firstStepsHidden: true },
        writes: [
          [WELCOMED_KEY, at],
          [FIRST_STEPS_HIDDEN_KEY, "1"],
        ],
      };
    }
    return {
      state: { welcomedAt: null, firstStepsHidden: get(FIRST_STEPS_HIDDEN_KEY) === "1" },
      writes: [],
    };
  } catch {
    return FRESH;
  }
}
