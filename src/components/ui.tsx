import { useId, type ButtonHTMLAttributes, type ReactNode } from "react";

/**
 * The settings vocabulary. Every Settings page draws its controls from here so a button,
 * a toggle or a scope picker looks and behaves the same on every page. Before this file
 * there were a dozen one-off button classes (`mp-btn`, `route-btn`, `agent-rescan`,
 * `account-remove`, `oc-detect`, ...), three pill-selector styles and bare
 * `<label><input type="checkbox"/> Enabled</label>` rows at browser font size.
 *
 * Rule of thumb: a setting that is ON or OFF is a `Switch` (macOS System Settings
 * convention); a checkbox is for picking items out of a list (the MCP matrix, a
 * multi-select). One-of-N is a `Segmented` control.
 */

type ButtonVariant = "secondary" | "primary" | "ghost" | "danger";

export function Button({
  variant = "secondary",
  size = "sm",
  className = "",
  type = "button",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: "sm" | "md";
}) {
  return (
    <button
      type={type}
      className={`ui-btn ui-btn-${variant} ui-btn-${size}${className ? ` ${className}` : ""}`}
      {...rest}
    >
      {children}
    </button>
  );
}

/** A row of buttons, right-aligned by default (form actions), or start-aligned. */
export function ButtonRow({
  children,
  align = "end",
}: {
  children: ReactNode;
  align?: "start" | "end";
}) {
  return <div className={`ui-btn-row ui-btn-row-${align}`}>{children}</div>;
}

/**
 * An on/off switch. A real `<button role="switch">`, so a `<label htmlFor>` pointing at
 * it toggles it (buttons are labelable) and Space/Enter work without extra handlers.
 */
export function Switch({
  checked,
  onChange,
  disabled,
  id,
  label,
  describedBy,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  id?: string;
  /** Id of the text that explains the switch, read after its name. */
  describedBy?: string;
  /** Accessible name when no visible `<label htmlFor>` points at the switch. */
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      className={`ui-switch${checked ? " on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="ui-switch-thumb" />
    </button>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  title?: string;
}

/** One-of-N picker: scope (Global / project), preset, mode. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className="ui-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={o.disabled}
          title={o.title}
          className={`ui-seg-item${value === o.value ? " on" : ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Small status label: where a value came from, a phase, a state. */
export function Badge({
  tone = "neutral",
  children,
  title,
}: {
  tone?: "neutral" | "accent" | "muted" | "good" | "warn" | "bad";
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className={`ui-badge ui-badge-${tone}`} title={title}>
      {children}
    </span>
  );
}

/**
 * A titled group of rows. The section is the unit a page is scanned by: heading, one line
 * of what it governs, then its rows inside one quiet surface.
 */
export function SettingsSection({
  title,
  description,
  actions,
  children,
  flush = false,
}: {
  title?: ReactNode;
  description?: ReactNode;
  /** Right side of the heading line (a Reset all, an Add). */
  actions?: ReactNode;
  children: ReactNode;
  /** Render children directly instead of inside the grouped surface. */
  flush?: boolean;
}) {
  return (
    <section className="ui-section">
      {(title || actions) && (
        <div className="ui-section-head">
          {title && <h3 className="ui-section-title">{title}</h3>}
          {actions && <div className="ui-section-actions">{actions}</div>}
        </div>
      )}
      {description && <p className="ui-section-desc">{description}</p>}
      {flush ? children : <div className="ui-section-body">{children}</div>}
    </section>
  );
}

/** Inline notice: an error, a warning, or a neutral note. */
export function Notice({
  tone = "info",
  children,
}: {
  tone?: "info" | "warn" | "error";
  children: ReactNode;
}) {
  return (
    <div className={`ui-notice ui-notice-${tone}`} role={tone === "error" ? "alert" : undefined}>
      {children}
    </div>
  );
}

/** Inline `code` in a row's copy: mono, a touch smaller, on a faint chip. */
const ROW_CODE =
  "tw:[&_code]:rounded-[3px] tw:[&_code]:bg-hover tw:[&_code]:px-[3px] tw:[&_code]:font-mono tw:[&_code]:text-label";

/**
 * One settings row: what it is called, what it does, and the control that changes it.
 * The explanation is always on show (it used to sit behind an (i) disclosure): a setting
 * nobody understands is not a choice. `status` is a fact about right now (a restart note,
 * a missing dependency, an install path). Rows stack with a hairline between them and no
 * boxes, so a page reads as a list.
 *
 * Controls: `checked`/`onChange` draws a Switch at the row's right edge; `trailing` puts
 * any other compact control there (a number, a dropdown, a Reset); `control` renders
 * full-width under the text for controls too wide for the line (a path picker).
 *
 * Written in Tailwind (`tw:` prefix, see tailwind.css). `setting-row` itself carries no
 * style: theme.css uses it to pad a row that sits inside a boxed section.
 */
export function SettingRow({
  id,
  title,
  badge,
  detail,
  status,
  checked,
  disabled,
  onChange,
  trailing,
  control,
}: {
  id?: string;
  title: ReactNode;
  badge?: ReactNode;
  detail?: ReactNode;
  status?: ReactNode;
  checked?: boolean;
  disabled?: boolean;
  onChange?: (on: boolean) => void;
  trailing?: ReactNode;
  control?: ReactNode;
}) {
  const auto = useId();
  const base = id ?? auto;
  const detailId = `setting-detail-${base}`;
  const switchId = `setting-switch-${base}`;
  const titleClass = `tw:text-name tw:font-medium tw:leading-snug tw:text-bright ${ROW_CODE}`;
  return (
    <div className="setting-row tw:border-line/70 tw:py-3 tw:not-first:border-t">
      <div className="tw:flex tw:items-start tw:gap-4">
        <div className={"tw:min-w-0 tw:flex-1 tw:transition-opacity tw:duration-150" + (disabled ? " tw:opacity-50" : "")}>
          <div className="tw:flex tw:min-h-[18px] tw:items-center tw:gap-1.5">
            {onChange ? (
              <label
                className={`${titleClass} ${disabled ? "tw:cursor-not-allowed" : "tw:cursor-pointer"}`}
                htmlFor={switchId}
              >
                {title}
              </label>
            ) : (
              <span className={titleClass}>{title}</span>
            )}
            {badge}
          </div>
          {detail && (
            <p
              id={detailId}
              className={`tw:mt-0.5 tw:max-w-[62ch] tw:select-text tw:text-note tw:leading-relaxed tw:text-mid ${ROW_CODE}`}
            >
              {detail}
            </p>
          )}
          {status && (
            <div
              className={`tw:mt-1 tw:max-w-[62ch] tw:select-text tw:text-note tw:leading-relaxed tw:text-mid ${ROW_CODE}`}
            >
              {status}
            </div>
          )}
        </div>
        {(trailing || onChange) && (
          <div className="tw:flex tw:shrink-0 tw:items-center tw:gap-2 tw:pt-px">
            {trailing}
            {onChange && (
              <Switch
                id={switchId}
                checked={Boolean(checked)}
                disabled={disabled}
                onChange={onChange}
                describedBy={detail ? detailId : undefined}
              />
            )}
          </div>
        )}
      </div>
      {control && <div className="tw:mt-2.5">{control}</div>}
    </div>
  );
}
