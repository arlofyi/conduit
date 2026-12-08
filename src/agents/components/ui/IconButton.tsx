import { Button as HeadlessButton, type ButtonProps as HeadlessButtonProps } from "@headlessui/react";
import type { ReactNode } from "react";
import { cn } from '@agents/lib/cn';

export interface IconButtonProps extends Omit<HeadlessButtonProps, "className" | "children" | "title"> {
  /** Names the action. Read by screen readers and shown as the tooltip. */
  label: string;
  className?: string;
  children: ReactNode;
}

/** A button that is only an icon. The label is required because the icon alone says nothing. */
export function IconButton({ label, className, children, ...rest }: IconButtonProps) {
  return (
    <HeadlessButton
      type="button"
      aria-label={label}
      title={label}
      className={cn("tw:inline-flex tw:size-6 tw:shrink-0 tw:items-center tw:justify-center tw:rounded-row tw:text-mid tw:transition-[color,background-color,scale] tw:duration-100",
        "tw:data-disabled:opacity-45 tw:not-data-disabled:cursor-pointer tw:not-data-disabled:data-hover:bg-selection tw:not-data-disabled:data-hover:text-bright tw:not-data-disabled:active:scale-90",
        className,
      )}
      {...rest}
    >
      {children}
    </HeadlessButton>
  );
}
