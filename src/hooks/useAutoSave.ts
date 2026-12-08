import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import * as registry from "../monaco/registry";
import { AUTOSAVE_DELAY_MS, createDebouncer, mayAutoSave } from "../autoSave";

/**
 * Autosave (mounted once in App, beside useFileWatch and useHotExit). The rules are
 * `autoSave.ts`; this only listens.
 *
 * `afterDelay` counts from the registry's edit signal, which fires on every change the
 * person makes (the store's `dirty` map moves only on the first). `onFocusChange` saves
 * when an editor or the window loses focus. Every save goes through the store's
 * `saveFile({ auto: true })`, so it is checked against the file on disk like any other and
 * never writes over a file that changed: that raises the banner instead.
 */
export function useAutoSave(): void {
  const mode = useStore((s) => s.autoSave);

  // File → Auto Save shows a tick. Sent on mount and on every change, including the one
  // the menu itself caused: the system flipped the tick already, and this says what the
  // setting really is.
  useEffect(() => {
    void invoke("set_auto_save_menu", { checked: mode !== "off" }).catch(() => {});
  }, [mode]);

  useEffect(() => {
    if (mode === "off") return;

    const save = (path: string) => {
      const st = useStore.getState();
      const entry = registry.model(path);
      if (!entry?.model) return;
      const ok = mayAutoSave({
        dirty: registry.dirtyOf(path),
        readOnly: entry.readOnly,
        conflict: path in st.conflict,
        saving: registry.saving.has(path),
      });
      if (ok) void st.saveFile(path, { auto: true });
    };
    const saveAllDirty = () => {
      for (const path of Object.keys(useStore.getState().dirty)) save(path);
    };

    if (mode === "afterDelay") {
      const wait = createDebouncer(AUTOSAVE_DELAY_MS, save);
      const off = registry.onEdit((path) => wait.touch(path));
      return () => {
        off();
        wait.cancelAll();
      };
    }

    const offBlur = registry.onBlur(save);
    const onHidden = () => {
      if (document.hidden) saveAllDirty();
    };
    window.addEventListener("blur", saveAllDirty);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      offBlur();
      window.removeEventListener("blur", saveAllDirty);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [mode]);
}
