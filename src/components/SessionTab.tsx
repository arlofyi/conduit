import { useState } from "react";
import { ModelPanel } from "./ModelPanel";
import { AgentPanel } from "./AgentPanel";
import { SubagentsView } from "./SubagentsView";
import {
  SECTION_CAPTIONS,
  SESSION_SECTIONS_KEY,
  readCollapsed,
  type SessionSection,
} from "../rightTabs";

function loadCollapsed(): SessionSection[] {
  try {
    return readCollapsed(localStorage.getItem(SESSION_SECTIONS_KEY));
  } catch {
    return [];
  }
}

/** Model, subagents and agent profile for one session, as collapsible sections. */
export function SessionTab({ sessionId }: { sessionId: string | null }) {
  const [collapsed, setCollapsed] = useState<SessionSection[]>(loadCollapsed);

  if (!sessionId) return <p className="placeholder session-empty">No session selected.</p>;

  const toggle = (s: SessionSection) => {
    const next = collapsed.includes(s) ? collapsed.filter((x) => x !== s) : [...collapsed, s];
    setCollapsed(next);
    try {
      localStorage.setItem(SESSION_SECTIONS_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable: the choice just does not persist */
    }
  };

  const sections: SessionSection[] = ["model", "subagents", "profile"];
  return (
    <div className="panel-scroll session-tab">
      {sections.map((s) => {
        const open = !collapsed.includes(s);
        const { title, caption } = SECTION_CAPTIONS[s];
        return (
          <section className="session-section" key={s}>
            <button
              className="session-section-head"
              aria-expanded={open}
              onClick={() => toggle(s)}
            >
              <span className="session-chevron">{open ? "▾" : "▸"}</span>
              <span className="session-section-title">{title}</span>
              <span className="session-section-caption">{caption}</span>
            </button>
            {open && (
              <div className="session-section-body">
                {s === "model" && <ModelPanel sessionId={sessionId} />}
                {s === "subagents" && <SubagentsView sessionId={sessionId} />}
                {s === "profile" && <AgentPanel sessionId={sessionId} />}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
