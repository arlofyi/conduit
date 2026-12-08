import { Button as HeadlessButton, type ButtonProps as HeadlessButtonProps } from "@headlessui/react";
import type { ReactNode } from "react";
import { cn } from '@agents/lib/cn';
import { Spinner } from "./Spinner";

type Variant = "secondary" | "primary" | "ghost" | "danger";
type Size = "sm" | "md";

export interface ButtonProps extends Omit<HeadlessButtonProps, "className" | "children"> {
  variant?: Variant;
  size?: Size;
  /** Shows a spinner and blocks clicks while work is in flight. */
  loading?: boolean;
  className?: string;
  children: ReactNode;
}

// Measurements follow Conduit's .ui-btn: 12px text, 26px or 30px tall, 6px radius.
const BASE =
  "tw:inline-flex tw:shrink-0 tw:items-center tw:justify-center tw:gap-1.5 tw:whitespace-nowrap tw:rounded-control tw:border " +
  // Colors ease on hover, and the button gives a little under a press.
  "tw:leading-none tw:transition-[color,background-color,border-color,scale] tw:duration-[120ms] tw:ease-out " +
  "tw:not-data-disabled:active:scale-[0.97] " +
  "tw:data-disabled:opacity-45 tw:not-data-disabled:cursor-pointer";

const SIZES: Record<Size, string> = {
  sm: "tw:h-[26px] tw:px-2.5 tw:text-ui",
  md: "tw:h-[30px] tw:px-3.5 tw:text-name",
};

const VARIANTS: Record<Variant, string> = {
  secondary:
    "tw:border-line tw:bg-sidebar tw:text-bright tw:not-data-disabled:data-hover:border-accent-edge tw:not-data-disabled:data-hover:bg-accent-wash",
  primary:
    "tw:border-accent tw:bg-accent tw:font-medium tw:text-panel tw:not-data-disabled:data-hover:bg-accent-hover",
  ghost:
    "tw:border-transparent tw:bg-transparent tw:text-mid tw:not-data-disabled:data-hover:bg-selection tw:not-data-disabled:data-hover:text-bright",
  danger:
    "tw:border-transparent tw:bg-transparent tw:text-bad tw:not-data-disabled:data-hover:border-bad/35 tw:not-data-disabled:data-hover:bg-bad/12",
};

/** The one button. Every clickable label in the app is this. */
export function Button({
  variant = "secondary",
  size = "sm",
  loading = false,
  disabled,
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <HeadlessButton
      type="button"
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(BASE, SIZES[size], VARIANTS[variant], className)}
      {...rest}
    >
      {loading && <Spinner size={12} />}
      {children}
    </HeadlessButton>
  );
}
