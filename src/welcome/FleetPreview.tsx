import { useEffect, useState, type ReactNode } from "react";
import { AgentGlyph } from "../components/AgentGlyph";
import type { AgentId } from "../agents";

/**
 * How long each beat waits for the one before it: your message, then each speaker
 * thinking and answering in turn.
 */
const BEATS_MS = [450, 700, 1500, 600, 1400, 600, 1400];

function wantsStillness(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Conduit in miniature, played once: you ask for a change that touches two parts of a
 * project, a Conductor hands each part to a session, and the sessions report back. It
 * shows what the app is for faster than a sentence can. Every line keeps its place from
 * the start, so nothing on the page moves as they arrive.
 */
export function FleetPreview() {
  const [beat, setBeat] = useState(() => (wantsStillness() ? BEATS_MS.length : 0));

  useEffect(() => {
    if (beat >= BEATS_MS.length) return;
    const timer = setTimeout(() => setBeat(beat + 1), BEATS_MS[beat]);
    return () => clearTimeout(timer);
  }, [beat]);

  return (
    <figure className="welcome-preview">
      <figcaption className="welcome-sr">
        An example. You ask for a change that touches two parts of a project. A Conductor
        gives each part to a session, on different agents, and each reports back.
      </figcaption>

      <div aria-hidden className="welcome-preview-lines">
        <p className="welcome-preview-place">invites</p>

        <Line name="You" shown={beat >= 1}>
          Add invite-by-email. API and web.
        </Line>
        <Line name="Conductor" agent="claude" shown={beat >= 2} typing={beat === 2}>
          Two sessions. Codex takes the API, Claude takes the form. I will check they agree
          on the call.
        </Line>
        <Line name="api" role="session" agent="codex" shown={beat >= 4} typing={beat === 4}>
          Done. POST /invites takes emails and one role, returns who was invited and who
          was already a member.
        </Line>
        <Line name="web" role="session" agent="claude" shown={beat >= 6} typing={beat === 6}>
          Form sends them in one call and lists anyone skipped. Matches the API.
        </Line>
      </div>
    </figure>
  );
}

interface LineProps {
  name: string;
  /** What kind of speaker, said quietly after the name. */
  role?: string;
  agent?: AgentId;
  shown: boolean;
  /** True while its author is still thinking: dots stand where the words will be. */
  typing?: boolean;
  children: ReactNode;
}

function Line({ name, role, agent, shown, typing = false, children }: LineProps) {
  const classes = ["welcome-line", !shown && "waiting", typing && "typing"]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={classes}>
      <span className="welcome-line-face">
        {agent ? <AgentGlyph id={agent} size={16} /> : name.slice(0, 1)}
      </span>
      <div className="welcome-line-words">
        <p className="welcome-line-name">
          {name}
          {role && <span>{role}</span>}
        </p>
        <div className="welcome-line-said">
          <p>{children}</p>
          {typing && (
            <span className="welcome-dots">
              <span />
              <span />
              <span />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
