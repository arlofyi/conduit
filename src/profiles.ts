// Profiles pure logic (MVP, 2026-08-27): named sidebar workspaces. The active profile
// filters which projects and root chats the SIDEBAR shows — it is a visibility filter,
// never an isolation boundary. The pages and RightColumn must keep the full projects
// array (filtering there would unmount TerminalViews on the page in front).

/** Mirrors the Rust serde struct (camelCase). */
export interface Profile {
  id: string;
  name: string;
}

/** This OS window's own profile identity. Mirrors the Rust `WindowProfileInfo` serde
 *  struct (camelCase) returned by the `window_profile` command. `isMain` is `label ===
 *  "main"`; every other window is permanently pinned to `profileId` for its lifetime. */
export interface WindowProfile {
  label: string;
  profileId: string | null;
  isMain: boolean;
}

/**
 * Resolve an item's stored profile id against the known profiles. A dangling id (its
 * profile was removed, or state was hand-edited) normalizes to the Default profile
 * (null) so nothing can be filtered out of existence.
 */
export function normalizeProfileId(
  profileId: string | null | undefined,
  knownIds: ReadonlySet<string>,
): string | null {
  return profileId && knownIds.has(profileId) ? profileId : null;
}

/** Whether an item tagged `itemProfileId` is visible under `activeProfileId`. */
export function inProfile(
  itemProfileId: string | null | undefined,
  activeProfileId: string | null,
  knownIds: ReadonlySet<string>,
): boolean {
  return (
    normalizeProfileId(itemProfileId, knownIds) === normalizeProfileId(activeProfileId, knownIds)
  );
}

/**
 * Whether an item tagged `itemProfileId` belongs in a window pinned to
 * `windowProfileId` (multi-window profiles mode). Delegates to `inProfile` today — it
 * exists as its own name so window-mode call sites read as "does this event belong in
 * THIS window" rather than "is this visible under the active profile", and so a future
 * divergence between the two questions has one home to change instead of every call
 * site. The test pins the semantics, not the delegation.
 */
export function eventInWindow(
  itemProfileId: string | null | undefined,
  windowProfileId: string | null,
  knownIds: ReadonlySet<string>,
): boolean {
  return inProfile(itemProfileId, windowProfileId, knownIds);
}

/**
 * Whether a project's terminals MAY be mounted in this OS window. It is a gate the pages
 * apply to the sessions they would mount, not a visibility filter, and it never mounts
 * anything by itself: only the page in front mounts terminals, for its own sessions. In
 * switch mode (`windowed=false`) every project passes, matching the one shared window that
 * existed before multi-window profiles. In window mode (`windowed=true`) a window passes
 * only its own pinned profile's projects (a borrowed tab from another profile gets a
 * placeholder instead) — a dangling `project.profileId` normalizes to Default via
 * `inProfile`, so a removed profile's projects surface in the Default window rather than
 * nowhere.
 *
 * `windowed` and `windowProfileId` are both boot-stable for the life of a window (see
 * `WINDOWED`/`windowProfile` in store.ts — a project's profile never changes at runtime),
 * so this answer never changes under a mounted terminal.
 */
export function mountedInWindow(
  project: { profileId?: string | null },
  windowed: boolean,
  windowProfileId: string | null,
  knownIds: ReadonlySet<string>,
): boolean {
  return !windowed || inProfile(project.profileId, windowProfileId, knownIds);
}

/**
 * Whether a per-window event listener guard (App.tsx: `hook`, `fleet-spawn`,
 * `bridge-open-session`, `conductor-confirm`, `root-chat-*`, `pending-decision`,
 * `session-stale`, `cli-open`) should act on an item tagged `itemProfileId` in a window
 * pinned to `windowProfileId`. Takes `windowed` as a parameter (rather than reading the
 * module-level `WINDOWED` constant) purely so it's testable without a live store; every
 * call site passes `WINDOWED` from store.ts.
 *
 * Switch mode (`windowed=false`) always returns `true` regardless of the ids, which is
 * exactly the invariant those listeners need: every guard must collapse to today's
 * (pre-multi-window) behavior with the preference off, not just "usually match."
 */
export function eventInThisWindow(
  windowed: boolean,
  itemProfileId: string | null | undefined,
  windowProfileId: string | null,
  knownIds: ReadonlySet<string>,
): boolean {
  return !windowed || eventInWindow(itemProfileId, windowProfileId, knownIds);
}

/** How many of something, in words a confirm can use ("1 project", "3 rooms"). */
function count(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

/**
 * What the person is told before a profile is deleted. It says only what Rust does
 * (`remove_profile`): the profile's projects and rooms are kept and fall back to Default,
 * no session is stopped, and a second window open on it is closed.
 *
 * The delete is always asked from a window showing the profile. `here` is which kind:
 * "switch" (one window, profiles switched in place: it goes back to Default), "main" (the
 * main window in window mode: it stays, and a second window on the profile closes) or
 * "own" (a window opened for this profile, which closes).
 */
export function profileRemovalPrompt(
  name: string,
  projects: number,
  rooms: number,
  here: "switch" | "main" | "own",
): string {
  const kept =
    projects + rooms === 0
      ? "It has no projects or rooms."
      : `Its ${[
          projects > 0 ? count(projects, "project", "projects") : "",
          rooms > 0 ? count(rooms, "room", "rooms") : "",
        ]
          .filter(Boolean)
          .join(" and ")} ${projects + rooms === 1 ? "is" : "are"} kept and ${
          projects + rooms === 1 ? "moves" : "move"
        } to Default.`;
  const windows =
    here === "own"
      ? "This window shows it and will close."
      : here === "main"
        ? "This window goes back to Default. A second window open on it closes."
        : "This window goes back to Default.";
  return `Delete the profile "${name}"?\n\n${kept} No session is stopped.\n\n${windows}`;
}

/** A profile name as stored: trimmed, and never one already taken (case ignored). Null =
 *  not a usable name, with the reason for the person. */
export function profileNameProblem(
  name: string,
  profiles: Profile[],
  selfId: string | null,
): string | null {
  const clean = name.trim();
  if (!clean) return "A profile needs a name.";
  if (clean.toLowerCase() === "default") return '"Default" is the built-in profile.';
  if (profiles.some((p) => p.id !== selfId && p.name.trim().toLowerCase() === clean.toLowerCase()))
    return `There is already a profile called "${clean}".`;
  return null;
}
