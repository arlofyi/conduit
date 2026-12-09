// src/fleetLimits.ts -- the limits the fleet server enforces today, as Settings shows them.
// Pure. The numbers come from Rust (`fleet_limits`: `fleet::MAX_WORKERS` and friends), never
// from a copy here, so the page cannot show a limit other than the one in force.
//
// Before this, the only place the worker cap surfaced was the error an orchestrator got
// back (`worker-cap-reached`); a person watching a Conductor stop spawning had no number to
// explain it, and the "Fleet total" row on the same page is a planned setting nothing reads.

export interface FleetLimits {
  /** Sessions a project may hold besides its Conductor before `fleet_spawn` is refused. */
  maxWorkers: number;
  /** Sessions one orchestrator may start per minute. */
  spawnsPerMinute: number;
  /** Seconds a stop request waits for the person's answer. */
  stopConfirmSecs: number;
}

/** Sessions that count toward the cap: every session of the project that is not its
 *  Conductor, whoever started it (Rust's `fleet::worker_count`). */
export function workerCount(sessions: readonly { role?: string | null }[]): number {
  return sessions.filter((s) => s.role !== "conductor").length;
}

export interface CapReading {
  count: number;
  max: number;
  /** No further `fleet_spawn` is accepted for this project. */
  full: boolean;
  /** "5 of 8", or "8 of 8, full". */
  text: string;
}

export function capReading(count: number, max: number): CapReading {
  const full = count >= max;
  return { count, max, full, text: full ? `${count} of ${max}, full` : `${count} of ${max}` };
}

/** Coerce what the command answered; null for anything that is not three positive numbers
 *  (an older build has no such command, and the page then says it cannot read the limits). */
export function readFleetLimits(raw: unknown): FleetLimits | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  const maxWorkers = n(r.maxWorkers);
  const spawnsPerMinute = n(r.spawnsPerMinute);
  const stopConfirmSecs = n(r.stopConfirmSecs);
  if (maxWorkers === null || spawnsPerMinute === null || stopConfirmSecs === null) return null;
  return { maxWorkers, spawnsPerMinute, stopConfirmSecs };
}
