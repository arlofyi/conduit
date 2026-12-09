import { useCallback, useState } from "react";
import { useBrowserAvailability } from "@agents/api/queries";
import { Button, Notice, Skeleton } from "@agents/components/ui";
import { DockFrame } from "@agents/features/dock/DockFrame";
import { BrowserDock } from "./BrowserDock";
import { BrowserSetup } from "./BrowserSetup";
import { browserDockShows } from "./setupRows";

/**
 * What the dock holds when the browser is asked for: the browser, or what it still needs
 * on this computer. Conduit ships neither Chrome nor the library that drives it, so the
 * engine is asked which are here, and believed again the moment it refuses a call.
 */
export function BrowserPane({ onClose }: { onClose: () => void }) {
  const { data, error, mutate } = useBrowserAvailability();
  const [refused, setRefused] = useState(false);

  const unavailable = useCallback(() => setRefused(true), []);
  const shows = browserDockShows(data, refused, Boolean(error));
  if (shows === "browser") return <BrowserDock onClose={onClose} onUnavailable={unavailable} />;

  return (
    <DockFrame label="Browser" thing="the browser" onClose={onClose} heading={<span className="tw:truncate tw:text-ui tw:text-mid">Browser</span>}>
      {shows === "loading" ? (
        <div className="tw:flex tw:flex-col tw:gap-3 tw:p-5" aria-hidden>
          <Skeleton className="tw:h-4 tw:w-2/5" />
          <Skeleton className="tw:h-40 tw:w-full" />
        </div>
      ) : shows === "unreachable" ? (
        <div className="tw:p-4">
          <Notice tone="error" actions={<Button onClick={() => void mutate()}>Try again</Button>}>
            The browser could not be reached. {error?.message}
          </Notice>
        </div>
      ) : (
        <BrowserSetup
          // What the engine said before it refused is out of date. Until it answers again, nothing is listed.
          found={refused ? undefined : data}
          onChanged={async () => {
            await mutate();
            setRefused(false);
          }}
        />
      )}
    </DockFrame>
  );
}
