import type { LeadStatus } from "@rooms/shared";
import type { ReactNode } from "react";
import { Pulse, Spinner } from '@agents/components/ui';
import { cn } from '@agents/lib/cn';

interface ConversationHeaderProps {
  title: string;
  status: LeadStatus;
  /** Buttons at the right edge. */
  actions?: ReactNode;
}

/** The bar above a conversation: who it is with, what they are doing, and its actions. */
export function ConversationHeader({ title, status, actions }: ConversationHeaderProps) {
  return (
    <header className="tw:shrink-0 tw:border-b tw:border-line/60">
      <div className="tw:drag-region" data-tauri-drag-region />
      <div className="tw:flex tw:items-center tw:gap-2.5 tw:px-5 tw:pb-2.5">
        <h1 className="tw:truncate tw:text-title tw:font-semibold tw:text-soft">{title}</h1>
        <LeadStatusWord status={status} />
        {actions && <div className="tw:ml-auto tw:flex tw:shrink-0 tw:items-center tw:gap-2">{actions}</div>}
      </div>
    </header>
  );
}

const STATUS_WORD: Record<LeadStatus, string> = {
  listening: "listening",
  joining: "joining",
  speaking: "speaking",
  error: "unavailable",
};

/**
 * The one word that says what a lead is doing. The word is always there as
 * text: the indicator beside it is decoration, never the only signal (R-UI-63).
 */
export function LeadStatusWord({ status }: { status: LeadStatus }) {
  return (
    <span
      role="status"
      className={cn("tw:flex tw:items-center tw:gap-1.5 tw:text-note", status === "error" ? "tw:text-bad" : "tw:text-mid")}
    >
      {status === "joining" && <Spinner size={11} />}
      {status === "speaking" && <Pulse />}
      {STATUS_WORD[status]}
    </span>
  );
}
