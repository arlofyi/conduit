import { useEffect, useState } from "react";
import { cn } from '@agents/lib/cn';

interface CommitFieldProps {
  /** Names the field for screen readers. */
  label: string;
  value: string;
  placeholder?: string;
  /** Called with the trimmed text when you leave the box or press Enter, if it changed. */
  onCommit: (value: string) => void;
  mono?: boolean;
  className?: string;
}

/**
 * A one-line box for a value that is saved as a whole and not letter by
 * letter: a model name, a path. Enter or leaving the box keeps what you
 * typed, Escape puts back what was there.
 */
export function CommitField({ label, value, placeholder, onCommit, mono = false, className }: CommitFieldProps) {
  const [typed, setTyped] = useState(value);

  // The value can change from outside: a reset, or another window.
  useEffect(() => setTyped(value), [value]);

  function commit() {
    const next = typed.trim();
    setTyped(next);
    if (next !== value) onCommit(next);
  }

  return (
    <input
      aria-label={label}
      value={typed}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(event) => setTyped(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape" && typed !== value) {
          // Escape would also close the dialog this sits in. Here it only undoes the typing.
          event.stopPropagation();
          setTyped(value);
        }
      }}
      className={cn("tw:h-[26px] tw:w-44 tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:px-2 tw:text-ui tw:text-bright tw:outline-none tw:transition-colors tw:duration-[120ms] tw:placeholder:text-dim tw:hover:border-accent-line tw:focus:border-accent",
        mono && "tw:font-mono tw:text-label",
        className,
      )}
    />
  );
}
