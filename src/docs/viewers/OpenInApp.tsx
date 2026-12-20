import { invoke } from "@tauri-apps/api/core";
import { tellCouldNot } from "../../tell";
import { opensInSystemApp } from "../fileKind";

/** "Open in default app", only for the kinds the allow-list names (`fileKind.ts`). */
export function OpenInApp({ path }: { path: string }) {
  if (!opensInSystemApp(path)) return null;
  return (
    <button
      className="docs-btn"
      onClick={() => invoke("vault_open_in_system_app", { path }).catch((e) => tellCouldNot("open that file", e, "docs-open-app"))}
    >
      Open in default app
    </button>
  );
}
