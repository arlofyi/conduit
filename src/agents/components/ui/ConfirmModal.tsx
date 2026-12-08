import type { ReactNode } from "react";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { Notice } from "./Notice";

interface ConfirmModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** What goes and what stays, in plain words. */
  children: ReactNode;
  /** The word on the button that does it: "Let go", "Disconnect". */
  confirmLabel: string;
  /** Does it. The dialog closes when this resolves, and stays open with the reason when it rejects. */
  onConfirm: () => Promise<unknown>;
  busy: boolean;
  error?: Error | null;
}

/** Asks before something that cannot be taken back from where you are. */
export function ConfirmModal({ open, onClose, title, children, confirmLabel, onConfirm, busy, error }: ConfirmModalProps) {
  // Named so it cannot be mistaken for window.confirm (src/confirm.seam.test.ts).
  async function carryOut() {
    try {
      await onConfirm();
      onClose();
    } catch {
      // The reason is on screen above the buttons.
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={title}>
      <div className="tw:flex tw:flex-col tw:gap-3 tw:px-[22px] tw:text-ui tw:leading-relaxed tw:text-mid">
        {children}
        {error && <Notice tone="error">{error.message}</Notice>}
      </div>

      <footer className="tw:flex tw:justify-end tw:gap-2 tw:px-[22px] tw:py-4">
        <Button size="md" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="md" variant="danger" loading={busy} onClick={() => void carryOut()}>
          {confirmLabel}
        </Button>
      </footer>
    </Modal>
  );
}
