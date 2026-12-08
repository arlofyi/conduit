import { useEffect, useState } from "react";
import { cn } from '@agents/lib/cn';

interface StepperProps {
  /** Names the number for screen readers. */
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Written after the number: "%", "min", "px". */
  unit?: string;
  onChange: (value: number) => void;
  disabled?: boolean;
}

/**
 * A number with a minus and a plus beside it. You can also type one: it is
 * taken when you leave the box or press Enter, and pulled back into range.
 */
export function Stepper({ label, value, min, max, step = 1, unit, onChange, disabled }: StepperProps) {
  const [typed, setTyped] = useState(String(value));

  // The number can change from outside: a reset, or another window.
  useEffect(() => setTyped(String(value)), [value]);

  function commit(raw: string) {
    const parsed = Number.parseInt(raw, 10);
    const next = Number.isNaN(parsed) ? value : Math.min(max, Math.max(min, parsed));

    setTyped(String(next));
    if (next !== value) onChange(next);
  }

  return (
    <div
      role="group"
      aria-label={label}
      className={cn("tw:inline-flex tw:h-[26px] tw:shrink-0 tw:items-stretch tw:overflow-hidden tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:transition-colors tw:duration-[120ms] tw:focus-within:border-accent",
        disabled && "tw:opacity-45",
      )}
    >
      <StepButton label={`Less ${label.toLowerCase()}`} disabled={disabled || value <= min} onPress={() => commit(String(value - step))}>
        −
      </StepButton>

      <label className="tw:flex tw:items-center tw:gap-0.5 tw:border-x tw:border-line tw:px-1.5 tw:text-ui tw:text-bright">
        <input
          aria-label={label}
          inputMode="numeric"
          value={typed}
          disabled={disabled}
          onChange={(event) => setTyped(event.target.value.replace(/[^\d]/g, ""))}
          onBlur={(event) => commit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit(event.currentTarget.value);
            if (event.key === "ArrowUp") (event.preventDefault(), commit(String(value + step)));
            if (event.key === "ArrowDown") (event.preventDefault(), commit(String(value - step)));
          }}
          // Sized to the widest number it can hold, so the control never changes width as you step.
          style={{ width: `${String(max).length}ch` }}
          className="tw:bg-transparent tw:text-right tw:tabular-nums tw:outline-none"
        />
        {unit && <span className="tw:text-mid">{unit}</span>}
      </label>

      <StepButton label={`More ${label.toLowerCase()}`} disabled={disabled || value >= max} onPress={() => commit(String(value + step))}>
        +
      </StepButton>
    </div>
  );
}

interface StepButtonProps {
  label: string;
  disabled?: boolean;
  onPress: () => void;
  children: string;
}

function StepButton({ label, disabled, onPress, children }: StepButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onPress}
      className="tw:w-6 tw:text-name tw:leading-none tw:text-mid tw:transition-colors tw:duration-100 tw:enabled:cursor-pointer tw:enabled:hover:bg-selection tw:enabled:hover:text-bright tw:enabled:active:bg-accent-soft tw:disabled:opacity-40"
    >
      {children}
    </button>
  );
}
