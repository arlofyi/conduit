import type { ReactNode } from "react";

interface EmptyStateProps {
  icon?: ReactNode;
  title?: string;
  children: ReactNode;
  action?: ReactNode;
}

/** Fills an empty panel: one short title, one plain sentence (Conduit's .empty-state). */
export function EmptyState({ icon, title, children, action }: EmptyStateProps) {
  return (
    <div className="tw:flex tw:h-full tw:animate-fade-in tw:flex-col tw:items-center tw:justify-center tw:gap-3 tw:px-6 tw:text-center">
      {icon && <div className="tw:text-accent">{icon}</div>}
      {title && <h2 className="tw:text-heading tw:font-medium tw:text-bright">{title}</h2>}
      <p className="tw:max-w-80 tw:select-text tw:text-title tw:text-mid">{children}</p>
      {action}
    </div>
  );
}
