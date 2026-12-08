import type { Project } from "@rooms/shared";
import { useEffect } from "react";
import { PaneBody, PaneModal, type PaneNavItem } from '@agents/components/ui';
import { SchedulesPage } from '@agents/features/schedule/SchedulesPage';
import { useStoredChoice } from '@agents/lib/useStoredChoice';
import { InstructionsTab } from "./InstructionsTab";
import { MemoryTab } from "./MemoryTab";
import { NotesTab } from "./NotesTab";
import { PersonaTab } from "./PersonaTab";

/** Sections for a hired agent in Conduit */
export type AgentSection = "persona" | "instructions" | "notes" | "memory" | "schedules";

const ALL_SECTIONS: readonly AgentSection[] = ["persona", "instructions", "notes", "memory", "schedules"];

/** The sections a hired agent has. */
function sectionsOf(): PaneNavItem<AgentSection>[] {
  return [
    { id: "persona", label: "Persona" },
    { id: "instructions", label: "Instructions" },
    { id: "notes", label: "Notes", group: "What it knows" },
    { id: "memory", label: "Memory", group: "What it knows" },
    { id: "schedules", label: "Schedules", group: "What it does" },
  ];
}

interface AgentPaneProps {
  /** The agent to show. Null keeps the pane closed. */
  project: Project | null;
  /** The section to open on. Left out, the one you were last on. */
  section?: AgentSection;
  onClose: () => void;
}

/**
 * Everything about one agent, a section each, in the same pane Settings uses:
 *
 *   Persona       what it is and what to ask it about. The gate reads this. You can edit it.
 *   Brief         for a project or a product: what its lead knows about it. Read-only.
 *   Instructions  for an agent you hired: what you told it to be. You can edit it.
 *   Service       for a service you connected: whether it is reachable, and what it can do.
 *   Notes         for an agent you hired: what it wrote down for itself to know next time. You can edit it.
 *   Memory        for an agent you hired: every fact it has learned, with where it came from. You can mark one wrong.
 *   Schedules     the work it does on its own, on a clock.
 */
export function AgentPane({ project, section, onClose }: AgentPaneProps) {
  const [stored, setCurrent] = useStoredChoice<AgentSection>("conduit.agent.section", "persona", ALL_SECTIONS);

  // Opened on a section by name: "Schedules" in a header goes straight there.
  useEffect(() => {
    if (project && section) setCurrent(section);
  }, [project, section, setCurrent]);

  const sections = project ? sectionsOf() : [];
  // The section is remembered across agents.
  const current = sections.some((entry) => entry.id === stored) ? stored : "persona";

  return (
    <PaneModal
      open={project !== null}
      onClose={onClose}
      title={project?.displayName ?? ""}
      subtitle={project ? `@${project.handle}` : undefined}
      nav={{ label: "About this agent", items: sections, current, onPick: setCurrent }}
    >
      {/* Mounted only while open, so each opening fetches the documents fresh. */}
      {project && (
        <PaneBody pageKey={`${project.id}:${current}`}>
          {current === "persona" && <PersonaTab project={project} />}
          {current === "instructions" && <InstructionsTab agent={project} onDismissed={onClose} />}
          {current === "notes" && <NotesTab agent={project} />}
          {current === "memory" && <MemoryTab agent={project} />}
          {current === "schedules" && <SchedulesPage agent={project} />}
        </PaneBody>
      )}
    </PaneModal>
  );
}
