// src/accountHealth.ts -- an account whose folder is not on disk, and what is said about
// conversations when sessions change account. Pure and standalone (`store.ts` cannot be
// imported under the node-env vitest).
//
// Rust gives a missing folder no redirect (`claude_profile_env`), so a session set to that
// account runs on the normal login: it spends another plan, and its transcript readers look
// in a folder that is not there. Nothing used to say so; the account was listed and offered
// like any other.

type S = { accountId?: string | null; agent: string };
type P = { defaultAccounts?: Record<string, string | undefined> | null; sessions: S[] };

/** The account a session resolves to: its pin, else the project default, else the global. */
export function accountOf(
  session: S,
  project: Pick<P, "defaultAccounts">,
  globalDefaults: Record<string, string | undefined>,
): string | null {
  return (
    session.accountId ?? project.defaultAccounts?.[session.agent] ?? globalDefaults[session.agent] ?? null
  );
}

/** Ids in `missing` that at least one session resolves to. */
export function missingInUse(
  missing: readonly string[],
  projects: P[],
  globalDefaults: Record<string, string | undefined>,
): string[] {
  if (missing.length === 0) return [];
  const used = new Set<string>();
  for (const p of projects)
    for (const s of p.sessions) {
      const id = accountOf(s, p, globalDefaults);
      if (id && missing.includes(id)) used.add(id);
    }
  return missing.filter((id) => used.has(id));
}

/** The accounts to warn about now: missing, in use, and not already warned about (so a
 *  recheck on every window focus says it once per account, and again only if the folder
 *  came back and went). */
export function newlyMissing(before: readonly string[], inUseNow: readonly string[]): string[] {
  return inUseNow.filter((id) => !before.includes(id));
}

/** The warning for accounts found missing while sessions use them. */
export function missingNotice(labels: string[]): string {
  const names = labels.map((l) => `"${l}"`).join(", ");
  return labels.length === 1
    ? `The folder of the account ${names} was not found. Its sessions run on your normal login until the folder is back. See Settings → Accounts.`
    : `The folders of the accounts ${names} were not found. Their sessions run on your normal login until the folders are back. See Settings → Accounts.`;
}

/** A picker row's label for an account, marked when its folder is missing. */
export function accountOptionLabel(label: string, isMissing: boolean): string {
  return isMissing ? `${label} (folder not found)` : label;
}

/** What to say after a change that moved sessions to another account. `carried` is how
 *  many Claude conversations Rust copied to where those sessions now run; null when the
 *  change failed. Silent when nothing moved. */
export function carriedNotice(carried: number | null): { body: string; kind: "info" | "error" } | null {
  if (carried === null) return { body: "That account change could not be saved.", kind: "error" };
  if (carried <= 0) return null;
  return {
    body:
      carried === 1
        ? "1 conversation was copied to the account its session now uses. It continues there the next time the session starts."
        : `${carried} conversations were copied to the accounts their sessions now use. They continue there the next time those sessions start.`,
    kind: "info",
  };
}
