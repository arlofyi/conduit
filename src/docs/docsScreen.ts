// Which screen the Docs page shows. Pure.
//
// What changed (proposals, the private compartments, the Record form) belongs to memory, not
// to the attached vault: session and project memory are on by default, so a person with no
// Obsidian vault must still reach it (stage 2 review, I2). The gate offers it and the
// memory folders beside "choose a vault".

export type DocsScreen = "loading" | "gate" | "vault" | "changes";

/** `state`: the vault status's `state`, or null before the first answer. */
export function docsScreen(state: string | null, whatChanged: boolean): DocsScreen {
  if (whatChanged) return "changes";
  if (state === null) return "loading";
  return state === "attached" ? "vault" : "gate";
}
