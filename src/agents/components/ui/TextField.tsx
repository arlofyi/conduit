import { Description, Field, Input, Label, type InputProps } from "@headlessui/react";
import type { ReactNode } from "react";
import { cn } from '@agents/lib/cn';

interface TextFieldProps extends Omit<InputProps, "className" | "prefix"> {
  label: string;
  /** Shown inside the box before what you type, such as "#". */
  prefix?: ReactNode;
  /** A line of help under the box. Replaced by the error when there is one. */
  hint?: string;
  error?: string | null;
}

/** A labelled single-line input (Conduit's .ui-input), with room for a hint or an error. */
export function TextField({ label, prefix, hint, error, ...input }: TextFieldProps) {
  return (
    <Field className="tw:flex tw:flex-col tw:gap-1.5">
      <Label className="tw:text-ui tw:font-medium tw:text-bright">{label}</Label>

      <div
        className={cn("tw:flex tw:h-[30px] tw:items-center tw:gap-1 tw:rounded-control tw:border tw:bg-sidebar tw:px-2 tw:transition-colors tw:duration-[120ms]",
          "tw:focus-within:border-accent",
          error ? "tw:border-bad/60" : "tw:border-line tw:hover:border-accent-line",
        )}
      >
        {prefix && <span className="tw:text-ui tw:text-dim">{prefix}</span>}
        <Input
          invalid={Boolean(error)}
          className="tw:min-w-0 tw:flex-1 tw:bg-transparent tw:text-ui tw:text-bright tw:outline-none tw:placeholder:text-dim"
          {...input}
        />
      </div>

      {(error || hint) && (
        <Description className={cn("tw:text-note", error ? "tw:text-bad" : "tw:text-mid")}>{error ?? hint}</Description>
      )}
    </Field>
  );
}
