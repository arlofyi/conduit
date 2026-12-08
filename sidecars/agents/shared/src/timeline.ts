/**
 * The timeline: when each session was working, waiting on you, or idle, over
 * the last few hours. It is what the Now page draws as lanes, one per
 * project, with time running left to right.
 *
 * Nothing here is stored. It is read each time from what the agents
 * themselves wrote down as they worked.
 */

import { API_PREFIX } from "./api";
import type { SessionStatus } from "./entities";
import type { SessionHost } from "./settings";

/** What a session was doing over a stretch of time. */
export type SpanState = "working" | "needs_you" | "idle";

export interface TimelineSpan {
  from: string;
  /** Null while it is still going. */
  to: string | null;
  state: SpanState;
}

export interface TimelineSession {
  id: string;
  host: SessionHost;
  name: string;
  agent: string;
  /** What it is doing right now. */
  status: SessionStatus;
  branch: string | null;
  /** Oldest first, never overlapping, cut to the window that was asked for. */
  spans: TimelineSpan[];
}

export interface ProjectTimeline {
  projectId: string;
  sessions: TimelineSession[];
}

export interface TimelineResponse {
  /** The window the spans are cut to. */
  from: string;
  to: string;
  /** Only projects with something in the window. */
  projects: ProjectTimeline[];
}

export const TIMELINE_HOURS = { min: 1, max: 48, standard: 8 } as const;

export const timelineRoutes = {
  timeline: (hours: number) => `${API_PREFIX}/timeline?hours=${hours}`,
} as const;
