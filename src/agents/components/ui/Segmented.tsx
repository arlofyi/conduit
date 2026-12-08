import { Radio, RadioGroup } from "@headlessui/react";
import type { ReactNode } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
}

interface SegmentedProps<T extends string> {
  /** Names the choice for screen readers: "View", "Scope". */
  label: string;
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
}

/** A one-of-N picker (Conduit's .ui-seg): one track, the chosen segment raised inside it. */
export function Segmented<T extends string>({ label, value, options, onChange }: SegmentedProps<T>) {
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onChange={onChange}
      className="tw:inline-flex tw:shrink-0 tw:gap-0.5 tw:self-start tw:rounded-[7px] tw:border tw:border-line tw:bg-panel tw:p-0.5"
    >
      {options.map((option) => (
        <Radio
          key={option.value}
          value={option.value}
          className="tw:inline-flex tw:h-[22px] tw:cursor-pointer tw:items-center tw:gap-1.5 tw:whitespace-nowrap tw:rounded-row tw:px-2.5 tw:text-ui tw:text-mid tw:transition-[color,background-color,box-shadow,scale] tw:duration-[120ms] tw:ease-out tw:active:scale-[0.97] tw:data-checked:bg-selection tw:data-checked:text-bright tw:data-checked:shadow-[inset_0_0_0_1px_var(--accent-edge)] tw:not-data-checked:data-hover:bg-hover tw:not-data-checked:data-hover:text-bright"
        >
          {option.label}
        </Radio>
      ))}
    </RadioGroup>
  );
}
