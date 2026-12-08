import { Check } from "./StepParts";
import type { RowState } from "./setupRows";

interface StateMarkProps {
  state: RowState;
  /** True for something Conduit does little without: its absence is marked in amber, not left quiet. */
  urgent?: boolean;
}

/**
 * The round mark at the head of a row that is either done or not: a tick that lands when
 * it is, an open ring when it is not. It is keyed by state, so a row that turns ready while
 * you watch is redrawn and says so.
 */
export function StateMark({ state, urgent = false }: StateMarkProps) {
  if (state === "ready") {
    return (
      <span key="ready" role="img" aria-label="Ready" className="welcome-mark ready">
        <Check />
      </span>
    );
  }
  if (state === "partial") {
    return (
      <span key="partial" role="img" aria-label="Partly set up" className="welcome-mark partial" />
    );
  }
  return (
    <span
      key="missing"
      role="img"
      aria-label="Not set up"
      className={`welcome-mark open ${urgent ? "urgent" : ""}`}
    />
  );
}
