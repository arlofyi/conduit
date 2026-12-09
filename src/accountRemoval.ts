/**
 * What removing a registered account does, said before it is done. Rust's `remove_account`
 * unpins every session from it and drops it from the defaults; nothing on disk is deleted.
 * The sessions then run on the default account. A Claude session's conversation is copied
 * there (`phone_accounts::carrying_conversations`), so it continues; another agent keeps
 * its history in its own store under the account, so its sessions start fresh.
 *
 * Pure and standalone: `store.ts` cannot be imported under the node-env vitest.
 */
export interface AccountUse {
  /** Sessions pinned to it by hand. */
  pinned: number;
  /** Sessions that reach it through their project's default or the global default. */
  byDefault: number;
  /** Rooms whose history lives in it. */
  rooms: number;
}

type S = { accountId?: string | null; agent: string };
type P = { defaultAccounts?: Record<string, string | undefined> | null; sessions: S[] };

/** Who is using an account now: session pin, else project default, else global default. */
export function accountUse(
  accountId: string,
  projects: P[],
  globalDefaults: Record<string, string | undefined>,
  rooms: { accountId?: string | null }[],
): AccountUse {
  let pinned = 0;
  let byDefault = 0;
  for (const p of projects) {
    for (const s of p.sessions) {
      if (s.accountId === accountId) pinned += 1;
      else if (!s.accountId && (p.defaultAccounts?.[s.agent] ?? globalDefaults[s.agent]) === accountId)
        byDefault += 1;
    }
  }
  return { pinned, byDefault, rooms: rooms.filter((r) => r.accountId === accountId).length };
}

export function accountRemovalPrompt(label: string, use: AccountUse): string {
  const sessions = use.pinned + use.byDefault;
  const lines = [`Remove the account "${label}" from Conduit?`, "", "Its folder and its login are left as they are."];
  if (sessions > 0) {
    lines.push(
      "",
      `${sessions === 1 ? "1 session uses" : `${sessions} sessions use`} it. ${
        sessions === 1 ? "It goes" : "They go"
      } back to the default account. A Claude session's conversation is copied there, so it continues the next time the session starts. A session of another agent starts a new conversation: its old one stays in this account's folder.`,
    );
  }
  if (use.rooms > 0) {
    lines.push(
      "",
      `${use.rooms === 1 ? "1 room keeps" : `${use.rooms} rooms keep`} ${
        use.rooms === 1 ? "its" : "their"
      } history there and will open empty.`,
    );
  }
  return lines.join("\n");
}
