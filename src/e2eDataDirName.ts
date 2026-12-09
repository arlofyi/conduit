// The e2e data folder name, checked WHOLE: `onPrepare` deletes this folder, so a value such
// as `ConduitTauri-e2e/../ConduitTauri` must never get through. Pure, so vitest can test it.
export const DEFAULT_E2E_DATA_DIR = "ConduitTauri-e2e";

export function e2eDataDirName(raw: string | undefined): string {
  if (!raw) return DEFAULT_E2E_DATA_DIR;
  if (!/^ConduitTauri-e2e[-\w]*$/.test(raw)) {
    throw new Error(`CONDUIT_E2E_DATA_DIR_NAME must match /^ConduitTauri-e2e[-\\w]*$/ (no path separators or dots), got ${JSON.stringify(raw)}`);
  }
  return raw;
}
