import { routes } from "@rooms/shared";
import { useEffect } from "react";
import { sendJson } from '@agents/api/client';
import { COPY_CODE } from "./codeCopy";
import { inTauri } from "./tauri";

/** How long a code block's button says "Copied" before it says "Copy" again. */
const COPIED_MS = 1_400;

/**
 * What a click does inside text an agent wrote. That text is drawn from a
 * string of HTML, so nothing in it can carry a handler of its own. This
 * listens once for the whole window instead. Mount it once, near the root.
 *
 * A link opens in your browser. Left alone, the click would load the page
 * into the app's own window, and the app would be gone until it was reopened.
 *
 * A code block's "Copy" button copies the block.
 */
export function useProseClicks(): void {
  useEffect(() => {
    function onClick(event: MouseEvent) {
      const target = event.target as HTMLElement | null;

      const copy = target?.closest<HTMLButtonElement>(`[${COPY_CODE}]`);
      if (copy) {
        event.preventDefault();
        copyCode(copy);
        return;
      }

      const link = target?.closest<HTMLAnchorElement>("a[href]");
      if (!link || !/^https?:$/.test(link.protocol) || link.origin === window.location.origin) return;

      event.preventDefault();
      openOutside(link.href);
    }

    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
}

function openOutside(url: string): void {
  // The desktop window has no tabs to open one in, so the sidecar asks the system to.
  if (inTauri()) void sendJson<void>("POST", routes.openLink(), { url }).catch(() => undefined);
  else window.open(url, "_blank", "noopener,noreferrer");
}

function copyCode(button: HTMLButtonElement): void {
  const code = button.parentElement?.querySelector("code")?.textContent ?? "";

  void navigator.clipboard.writeText(code.replace(/\n$/, "")).then(() => {
    button.textContent = "Copied";
    button.dataset.copied = "";
    setTimeout(() => {
      button.textContent = "Copy";
      delete button.dataset.copied;
    }, COPIED_MS);
  });
}
