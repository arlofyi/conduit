import type { ButtonHTMLAttributes, ReactNode } from "react";

interface StepProps {
  title: string;
  /** A sentence or two under the title: what this step is, in plain words. */
  lead?: ReactNode;
  /** The row of buttons the step ends on. Use StepFooter. */
  footer: ReactNode;
  children: ReactNode;
}

/**
 * One step of the welcome: its title, what it is about, its content, and the buttons that
 * leave it. The content scrolls when it has to, so the buttons sit in the same place on
 * every step and never move under the hand.
 */
export function Step({ title, lead, footer, children }: StepProps) {
  return (
    <>
      <header className="welcome-header">
        <h1>{title}</h1>
        {lead && <p className="welcome-lead">{lead}</p>}
      </header>
      <div className="welcome-body">{children}</div>
      {footer}
    </>
  );
}

interface StepFooterProps {
  /** Left out on the first step, which has nothing behind it. */
  onBack?: () => void;
  /** A quiet line beside Back: what happens next, or what a button will not do. */
  note?: ReactNode;
  /** The buttons at the right. The last one is the way forward. */
  children: ReactNode;
}

export function StepFooter({ onBack, note, children }: StepFooterProps) {
  return (
    <footer className="welcome-footer">
      {onBack && (
        <Btn variant="ghost" className="back" onClick={onBack}>
          <ArrowLeft />
          Back
        </Btn>
      )}
      <p className="welcome-footer-note">{note}</p>
      {children}
    </footer>
  );
}

interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "secondary" | "primary" | "ghost";
  small?: boolean;
}

/** The welcome's button: 30px tall, or 26px when small. */
export function Btn({ variant = "secondary", small, className, type, ...rest }: BtnProps) {
  const classes = ["welcome-btn", variant !== "secondary" && variant, small && "sm", className]
    .filter(Boolean)
    .join(" ");
  return <button type={type ?? "button"} className={classes} {...rest} />;
}

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

export function ArrowRight({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden {...stroke}>
      <path d="M2 6h8M6.5 2.5 10 6l-3.5 3.5" />
    </svg>
  );
}

export function ArrowLeft({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden {...stroke}>
      <path d="M10 6H2M5.5 2.5 2 6l3.5 3.5" />
    </svg>
  );
}

export function Check({ size = 10 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden {...stroke}>
      <path d="m2.5 6.5 2.5 2.5 4.5-5.5" />
    </svg>
  );
}

export function External({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden {...stroke}>
      <path d="M5 2.5H2.5v7h7V7M7 2h3v3M10 2 5.5 6.5" />
    </svg>
  );
}

export function Plus({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden {...stroke}>
      <path d="M6 2v8M2 6h8" />
    </svg>
  );
}

export function Close({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden {...stroke}>
      <path d="m3 3 6 6M9 3 3 9" />
    </svg>
  );
}

export function Copy({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden {...stroke}>
      <rect x="4" y="4" width="6" height="6" rx="1.2" />
      <path d="M8 4V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h1" />
    </svg>
  );
}
