import { useEffect, useState } from "react";
import { CheckIcon, CopyIcon } from '@agents/components/RoomsIcons';
import { copyText } from "@agents/lib/copyText";
import { IconButton } from "./IconButton";

/** How long the tick stays before the button offers to copy again. */
const COPIED_MS = 1_400;

interface CopyButtonProps {
  /** What it says it copies: "Copy this message". */
  label: string;
  /** Read when it is pressed, so it is never out of date. */
  text: () => string;
  className?: string;
}

/** Copies some text and shows a tick for a moment, so you know it took. */
export function CopyButton({ label, text, className }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <IconButton
      label={copied ? "Copied" : label}
      onClick={() => void copyText(text()).then(() => setCopied(true), () => undefined)}
      className={className}
    >
      {copied ? <CheckIcon size={12} className="tw:animate-pop-in tw:text-good" /> : <CopyIcon size={12} />}
    </IconButton>
  );
}
