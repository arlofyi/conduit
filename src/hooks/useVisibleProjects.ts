import { useMemo } from "react";
import { useStore, WINDOWED, type Project } from "../store";
import { inProfile } from "../profiles";

/**
 * The projects the sidebar shows: those in this window's profile.
 *
 * In window mode a window is pinned to ITS OWN profile, never the global `activeProfileId`
 * (that is main's boot-time value and only main may change it; see stampProfileId in
 * store.ts). In switch mode it is the active profile. This is a filter over what is
 * LISTED only: the workspace keeps the full projects array, so a hidden project's
 * terminals stay mounted.
 *
 * One hook so the sidebar, the Now view and the number beside "Now" cannot disagree
 * about which projects exist.
 */
export function useVisibleProjects(): Project[] {
  const projects = useStore((s) => s.projects);
  const profiles = useStore((s) => s.profiles);
  const activeProfileId = useStore((s) => s.activeProfileId);
  const windowProfile = useStore((s) => s.windowProfile);
  const filterProfileId = WINDOWED ? windowProfile.profileId : activeProfileId;
  const knownProfileIds = useMemo(() => new Set(profiles.map((p) => p.id)), [profiles]);
  return useMemo(
    () => projects.filter((p) => inProfile(p.profileId, filterProfileId, knownProfileIds)),
    [projects, filterProfileId, knownProfileIds],
  );
}
