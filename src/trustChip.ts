// Which trust badge a session row shows. Pure, so it is tested without the store.
//
// A silo applies whether or not private mode is on (stage 0), so its lock always shows.
// Clearance levels are the one thing private mode still switches, so their tag shows only
// while it is on.

export type TrustChipKind = "silo" | "conf" | "internal";

export function trustChipOf(
  session: { silo?: boolean; clearance?: string | null },
  privateMode: boolean,
): TrustChipKind | null {
  if (session.silo) return "silo";
  if (!privateMode) return null;
  if (session.clearance === "confidential") return "conf";
  if (session.clearance === "internal") return "internal";
  return null;
}
