import { Popover, PopoverButton, PopoverPanel } from "@headlessui/react";
import type { ReactNode } from "react";
import { cn } from '@agents/lib/cn';
import { POPOVER_SURFACE } from "./Picker";

export interface DayChoice {
  label: string;
  /** A calendar day, YYYY-MM-DD. */
  day: string;
  /** Dimmed at the right: the weekday it falls on. */
  hint?: string;
}

interface DayPickerProps {
  /** Names the control for screen readers and as its tooltip. */
  label: string;
  /** The chosen day, YYYY-MM-DD, or null for none. */
  value: string | null;
  onChange: (day: string | null) => void;
  /** The days most often wanted, offered above the calendar field: today, tomorrow, next week. */
  choices: DayChoice[];
  className?: string;
  /** What the control shows while closed. */
  children: ReactNode;
}

const CHOICE =
  "tw:flex tw:w-full tw:cursor-pointer tw:items-center tw:justify-between tw:gap-4 tw:rounded-row tw:px-1.5 tw:py-[5px] tw:text-left tw:text-ui tw:text-mid tw:hover:bg-selection tw:hover:text-bright";

/** Picks a calendar day: a few likely ones by name, any other from the system's own date field. */
export function DayPicker({ label, value, onChange, choices, className, children }: DayPickerProps) {
  return (
    <Popover className="tw:relative tw:min-w-0">
      <PopoverButton aria-label={label} title={label} className={cn("tw:cursor-pointer tw:outline-none", className)}>
        {children}
      </PopoverButton>

      <PopoverPanel anchor={{ to: "bottom start", gap: 4 }} transition className={cn(POPOVER_SURFACE, "tw:w-52 tw:p-1")}>
        {({ close }) => {
          const choose = (day: string | null) => {
            onChange(day);
            close();
          };

          return (
            <>
              {choices.map((choice) => (
                <button key={choice.label} type="button" onClick={() => choose(choice.day)} className={CHOICE}>
                  <span className={cn(choice.day === value && "tw:text-accent")}>{choice.label}</span>
                  {choice.hint && <span className="tw:text-label tw:text-dim">{choice.hint}</span>}
                </button>
              ))}

              <input
                type="date"
                value={value ?? ""}
                aria-label="Another day"
                onChange={(event) => event.target.value && choose(event.target.value)}
                className="tw:mt-1 tw:h-[26px] tw:w-full tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:px-2 tw:text-ui tw:text-bright tw:outline-none tw:focus:border-accent"
              />

              {value && (
                <button type="button" onClick={() => choose(null)} className={cn(CHOICE, "tw:mt-1 tw:text-dim")}>
                  No due date
                </button>
              )}
            </>
          );
        }}
      </PopoverPanel>
    </Popover>
  );
}
