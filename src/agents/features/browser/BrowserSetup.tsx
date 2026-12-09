import type { BrowserAvailability } from "@rooms/shared";
import { useState } from "react";
import { GlobeIcon } from "@agents/components/RoomsIcons";
import { Button, EmptyState, Notice } from "@agents/components/ui";
import { openOutside } from "@agents/lib/openOutside";
import { installBrowserDriver } from "./installer";
import { browserSetupRows, CHROME_DOWNLOAD, type BrowserSetupRow } from "./setupRows";

interface BrowserSetupProps {
  found: BrowserAvailability | undefined;
  /** The engine refused a call just now, whatever it said was here a moment ago. */
  refused: boolean;
  /** Asks again what is here, after an install or when the person says they are done. */
  onChanged: () => Promise<unknown>;
}

/**
 * What the browser's dock shows while the browser cannot be used on this computer: what
 * is missing, and the one thing to press for each. Nothing here is a dead end; when both
 * are in place the dock draws the browser by itself.
 */
export function BrowserSetup({ found, refused, onChanged }: BrowserSetupProps) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const rows = found ? browserSetupRows(found, refused) : [];

  function install() {
    setBusy(true);
    setProblem(null);
    void installBrowserDriver()
      .then(onChanged)
      .catch((cause: unknown) => setProblem(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false));
  }

  return (
    <EmptyState icon={<GlobeIcon size={30} />} title="Set up the browser">
      <span className="tw:block">
        Agents browse in a browser of their own, here beside the chat, where you can watch and take over. It needs two things on this computer.
      </span>

      <ul className="tw:mx-auto tw:mt-4 tw:flex tw:w-full tw:max-w-sm tw:flex-col tw:gap-2 tw:text-left">
        {rows.map((row) => (
          <Row key={row.id} row={row} busy={busy} onInstall={install} />
        ))}
      </ul>

      {problem && (
        <Notice tone="error" className="tw:mx-auto tw:mt-3 tw:max-w-sm tw:text-left">
          {problem}
        </Notice>
      )}

      <span className="tw:mt-4 tw:block">
        <Button variant="ghost" size="sm" onClick={() => void onChanged()}>
          Check again
        </Button>
      </span>
    </EmptyState>
  );
}

function Row({ row, busy, onInstall }: { row: BrowserSetupRow; busy: boolean; onInstall: () => void }) {
  return (
    <li className="tw:flex tw:items-center tw:gap-3 tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:px-3 tw:py-2">
      <span className="tw:min-w-0 tw:flex-1">
        <span className="tw:block tw:text-ui tw:font-medium tw:text-bright">{row.title}</span>
        <span className="tw:block tw:text-note tw:text-mid">{row.line}</span>
      </span>
      {row.action === "download-chrome" ? (
        <Button size="sm" onClick={() => openOutside(CHROME_DOWNLOAD)}>
          Get Chrome
        </Button>
      ) : (
        <Button size="sm" variant="primary" loading={busy} onClick={onInstall}>
          {row.action === "update" ? "Update" : "Install"}
        </Button>
      )}
    </li>
  );
}
