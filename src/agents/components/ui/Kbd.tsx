import type { ReactNode } from "react";
import { cn } from '@agents/lib/cn';

/** A key you can press, drawn as a key. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn("tw:inline-flex tw:h-[17px] tw:min-w-[17px] tw:items-center tw:justify-center tw:rounded-[4px] tw:border tw:border-line tw:bg-sidebar tw:px-1 tw:font-sans tw:text-badge tw:leading-none tw:text-mid",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
