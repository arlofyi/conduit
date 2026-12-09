import { Fragment } from "react";
import { Button, Kbd, Modal } from "@agents/components/ui";
import { WORK_SHORTCUTS } from "./useWorkKeys";

/** The keys the Work view answers to, on one small sheet. */
export function ShortcutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title="Keyboard">
      <dl className="tw:grid tw:grid-cols-[auto_1fr] tw:items-center tw:gap-x-4 tw:gap-y-2 tw:px-[22px] tw:pb-1 tw:pt-2">
        {WORK_SHORTCUTS.map(({ keys, does }) => (
          <Fragment key={does}>
            <dt className="tw:flex tw:items-center tw:gap-1">
              {keys.map((key) => (
                <Kbd key={key}>{key}</Kbd>
              ))}
            </dt>
            <dd className="tw:text-ui tw:text-mid">{does}</dd>
          </Fragment>
        ))}
      </dl>
      <footer className="tw:flex tw:justify-end tw:px-[22px] tw:pb-[18px] tw:pt-3">
        <Button onClick={onClose}>Done</Button>
      </footer>
    </Modal>
  );
}
