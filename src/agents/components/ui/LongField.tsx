import { Textarea } from "@headlessui/react";
import { cn } from '@agents/lib/cn';

interface LongFieldProps {
  label: string;
  hint?: string;
  value: string;
  rows: number;
  maxLength: number;
  placeholder?: string;
  onChange: (value: string) => void;
}

/** A labelled multi-line field with a character count that warns as the limit nears. */
export function LongField({ label, hint, value, rows, maxLength, placeholder, onChange }: LongFieldProps) {
  return (
    <label className="tw:flex tw:flex-col tw:gap-1.5">
      <span className="tw:flex tw:items-baseline tw:text-ui tw:font-medium tw:text-bright">
        {label}
        <span
          className={cn("tw:ml-auto tw:text-label tw:font-normal tw:tabular-nums",
            value.length > maxLength * 0.9 ? "tw:text-warn" : "tw:text-dim",
          )}
        >
          {value.length} / {maxLength}
        </span>
      </span>
      <Textarea
        value={value}
        rows={rows}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="tw:w-full tw:resize-y tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:px-2.5 tw:py-2 tw:text-title tw:leading-[1.55] tw:text-bright tw:outline-none tw:transition-colors tw:duration-[120ms] tw:placeholder:text-dim tw:hover:border-accent-line tw:focus:border-accent"
      />
      {hint && <span className="tw:text-note tw:leading-normal tw:text-mid">{hint}</span>}
    </label>
  );
}
