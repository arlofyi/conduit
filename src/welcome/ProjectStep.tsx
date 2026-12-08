import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import { useVisibleProjects } from "../hooks/useVisibleProjects";
import { matchProjectByPath } from "../cliOpen";
import { resolveProjectColor } from "../layout";
import { Btn, Plus, Step, StepFooter } from "./StepParts";

interface ProjectStepProps {
  onBack: () => void;
  onNext: () => void;
  /** Called with the project chosen on this step, so the welcome can end in it. */
  onAdded: (projectId: string) => void;
}

/** How many projects are listed by name before the rest are counted. */
const LISTED = 5;

/**
 * Your projects, and the button that adds one. Adding opens the system's folder window;
 * the folder you choose joins the list and you stay here, free to add another.
 */
export function ProjectStep({ onBack, onNext, onAdded }: ProjectStepProps) {
  const projects = useVisibleProjects();
  const addProject = useStore((s) => s.addProject);
  const autoProjectColors = useStore((s) => s.autoProjectColors);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const none = projects.length === 0;
  const rest = projects.length - LISTED;

  async function add() {
    if (busy) return;
    const dir = await open({ directory: true, multiple: false, title: "Add Project" });
    if (typeof dir !== "string") return;

    // A folder that is already a project is the project to open, not one to add twice:
    // the Rust store does not dedupe by path.
    const here = matchProjectByPath(useStore.getState().projects, dir);
    if (here) {
      setFailed(false);
      return onAdded(here);
    }

    setBusy(true);
    setFailed(false);
    try {
      await addProject(dir);
    } catch {
      /* reported below: no project appeared */
    }
    setBusy(false);

    const added = matchProjectByPath(useStore.getState().projects, dir);
    if (added) onAdded(added);
    else setFailed(true);
  }

  return (
    <Step
      title={none ? "Add your first project" : projects.length === 1 ? "Your project is here" : "Your projects are here"}
      lead={
        none
          ? "A project is a folder with your code in it. Sessions work inside it."
          : "Each is a folder with your code in it. You can add more at any time, from the sidebar."
      }
      footer={
        <StepFooter onBack={onBack}>
          {none ? (
            <Btn variant="ghost" onClick={onNext}>
              Skip for now
            </Btn>
          ) : (
            <Btn variant="primary" autoFocus onClick={onNext}>
              Continue
            </Btn>
          )}
        </StepFooter>
      }
    >
      <ul className="welcome-card">
        {projects.slice(0, LISTED).map((project) => {
          const accent = resolveProjectColor(project.id, project.color, autoProjectColors);
          return (
            <li key={project.id} className="welcome-card-row welcome-rise-in">
              <span
                className="welcome-swatch"
                aria-hidden
                style={accent ? { ["--proj-accent" as string]: accent } : undefined}
              >
                {(project.name.trim()[0] ?? "?").toUpperCase()}
              </span>
              <div className="welcome-card-main">
                <p className="welcome-name">{project.name}</p>
                <p className="welcome-card-path">{project.path}</p>
              </div>
            </li>
          );
        })}
        {rest > 0 && <li className="welcome-card-row more">and {rest} more, in the sidebar</li>}
        <li className="welcome-card-add">
          <button type="button" autoFocus={none} disabled={busy} onClick={() => void add()}>
            <span className="welcome-swatch add" aria-hidden>
              <Plus />
            </span>
            {busy ? "Adding" : "Add project"}
          </button>
        </li>
      </ul>

      {failed && (
        <p className="welcome-note bad" role="alert">
          Conduit could not add that folder. Try again, or add it later from the sidebar.
        </p>
      )}
    </Step>
  );
}
