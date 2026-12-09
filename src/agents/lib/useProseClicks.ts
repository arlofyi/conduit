import { useEffect } from "react";
import { COPY_CODE } from "./codeCopy";
import { copyText } from "./copyText";
import { linkAction } from "./proseLink";
import { inTauri } from "./tauri";

/** How long a code block's button says "Copied" before it says "Copy" again. */
const COPIED_MS = 1_400;

/**
 * What a click does inside text an agent wrote. That text is drawn from a
 * string of HTML, so nothing in it can carry a handler of its own. This
 * listens once for the whole window instead. Mount it once, near the root
 * (Conduit: AgentsProvider, which is always mounted).
 *
 * A link opens in your browser and never in the app's own window: left alone, the
 * click would load the page over the app, and a "#heading" link would change the
 * hash Conduit's router reads. Every link under `.agents-root` is stopped, and
 * lib/proseLink.ts decides which are opened. Conduit's own opener is used
 * (`open_external`, which checks the address again in Rust), as its other views do.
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

      // Only the agent screens: every other view in Conduit handles its own links.
      const link = target?.closest<HTMLAnchorElement>(".agents-root a[href]");
      if (!link) return;

      event.preventDefault();
      const action = linkAction(link.getAttribute("href"));
      if (action.kind === "open") openOutside(action.url);
    }

    document.addEventListener("click", onClick);
    // A middle click opens a link in a new window in WebKit; it is the same link.
    document.addEventListener("auxclick", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("auxclick", onClick);
    };
  }, []);
}

function openOutside(url: string): void {
  if (inTauri()) {
    void import("@tauri-apps/api/core").then(({ invoke }) => invoke("open_external", { url })).catch(() => undefined);
  } else window.open(url, "_blank", "noopener,noreferrer");
}

function copyCode(button: HTMLButtonElement): void {
  const code = button.parentElement?.querySelector("code")?.textContent ?? "";

  void copyText(code.replace(/\n$/, "")).then(
    () => say(button, "Copied", "copied"),
    () => say(button, "Could not copy", "failed"),
  );
}

/** The button's own word for a moment, then "Copy" again. */
function say(button: HTMLButtonElement, word: string, mark: "copied" | "failed"): void {
  button.textContent = word;
  button.dataset[mark] = "";
  setTimeout(() => {
    button.textContent = "Copy";
    delete button.dataset[mark];
  }, COPIED_MS);
}
