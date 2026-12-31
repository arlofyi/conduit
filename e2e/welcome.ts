import { WELCOMED_KEY } from "../src/welcome/welcomeState";

/**
 * Leaves the welcome, which covers a fresh app: while it does, Conduit's menus and keys do
 * nothing (`App.tsx`), so a spec that opens the palette or presses a key finds nothing. The
 * window remembers it, so only a run's first file sees the welcome at all.
 */
export async function leaveWelcome(): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await browser.execute((key: string) => {
        if (localStorage.getItem(key)) return true;
        Array.from(document.querySelectorAll<HTMLElement>("button"))
          .find((b) => (b.textContent ?? "").includes("Skip setup"))
          ?.click();
        return false;
      }, WELCOMED_KEY)) as boolean,
    { timeout: 30_000, interval: 200, timeoutMsg: "the welcome could not be left" },
  );
}
