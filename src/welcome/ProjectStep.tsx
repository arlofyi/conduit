import { useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useStore, type Project } from "../store";
import { matchProjectByPath } from "../cliOpen";
import { resolveProjectColor } from "../layout";
import { Btn, Plus, Step, StepFooter } from "./StepParts";
import { looksAbsolute } from "./welcomeRules";

interface ProjectStepProps {
  onBack: () => void;
  onNext: () => void;
  /** Called with the project chosen on this step, so the welcome can end in it. */
  onAdded: (projectId: string) => void;
}

/**
 * Your first project. With none yet, this is the form that adds one. With some already
 * here, it shows them and offers to add another.
 */
export function ProjectStep({ onBack, onNext, onAdded }: ProjectStepProps) {
  const projects = useStore((s) => s.projects);
  const [adding, setAdding] = useState(projects.length === 0);

  if (adding) {
    return (
      <AddFirst
        first={projects.length === 0}
        onBack={projects.length === 0 ? onBack : () => setAdding(false)}
        onSkip={onNext}
        onAdded={(id) => {
          onAdded(id);
          onNext();
        }}
      />
    );
  }

  return <Listed projects={projects} onBack={onBack} onNext={onNext} onAddAnother={() => setAdding(true)} />;
}

interface AddFirstProps {
  first: boolean;
  onBack: () => void;
  onSkip: () => void;
  onAdded: (projectId: string) => void;
}

function AddFirst({ first, onBack, onSkip, onAdded }: AddFirstProps) {
  const addProject = useStore((s) => s.addProject);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const folder = path.trim();

  async function choose() {
    const dir = await open({ directory: true, multiple: false, title: "Add Project" });
    if (typeof dir === "string") {
      setPath(dir);
      setFailed(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!folder || busy) return;

    // A folder that is already a project is the project to open, not one to add twice:
    // the Rust store does not dedupe by path.
    const here = matchProjectByPath(useStore.getState().projects, folder);
    if (here) return onAdded(here);

    setBusy(true);
    setFailed(false);
    try {
      // The store keeps a path exactly as given and never checks it, so a typo or a
      // "~/code" would become a project that points nowhere. Checked here instead.
      const there = looksAbsolute(folder) && (await invoke<boolean>("dir_exists", { path: folder }));
      if (there) await addProject(folder);
    } catch {
      /* reported below: no project appeared */
    }
    setBusy(false);

    const added = matchProjectByPath(useStore.getState().projects, folder);
    if (added) onAdded(added);
    else setFailed(true);
  }

  return (
    <form className="welcome-form" onSubmit={(event) => void submit(event)}>
      <Step
        title={first ? "Add your first project" : "Add a project"}
        lead="A project is a folder with your code in it. Sessions work inside it."
        footer={
          <StepFooter onBack={onBack}>
            {first && (
              <Btn variant="ghost" onClick={onSkip}>
                Skip for now
              </Btn>
            )}
            <Btn variant="primary" type="submit" disabled={!folder || busy}>
              {busy ? "Adding" : "Add project"}
            </Btn>
          </StepFooter>
        }
      >
        <div className="welcome-field">
          <label htmlFor="welcome-project-path">Folder</label>
          <div className="welcome-field-row">
            <input
              id="welcome-project-path"
              className="welcome-input"
              value={path}
              onChange={(event) => {
                setPath(event.target.value);
                setFailed(false);
              }}
              placeholder="/path/to/your/project"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoFocus
            />
            <Btn onClick={() => void choose()}>Choose folder</Btn>
          </div>
          {failed ? (
            <p className="welcome-note bad" role="alert">
              Conduit could not find that folder. Give its full path, or choose it.
            </p>
          ) : (
            <p className="welcome-note dim">
              To start a new folder or clone a repository, use the + beside Projects in the
              sidebar.
            </p>
          )}
        </div>
      </Step>
    </form>
  );
}

/** How many projects are listed by name before the rest are counted. */
const LISTED = 5;

interface ListedProps {
  projects: Project[];
  onBack: () => void;
  onNext: () => void;
  onAddAnother: () => void;
}

function Listed({ projects, onBack, onNext, onAddAnother }: ListedProps) {
  const autoProjectColors = useStore((s) => s.autoProjectColors);
  const rest = projects.length - LISTED;

  return (
    <Step
      title={projects.length === 1 ? "Your project is here" : "Your projects are here"}
      lead="You can add more at any time, from the sidebar."
      footer={
        <StepFooter onBack={onBack}>
          <Btn onClick={onAddAnother}>
            <Plus />
            Add a folder
          </Btn>
          <Btn variant="primary" autoFocus onClick={onNext}>
            Continue
          </Btn>
        </StepFooter>
      }
    >
      <ul className="welcome-card">
        {projects.slice(0, LISTED).map((project) => {
          const accent = resolveProjectColor(project.id, project.color, autoProjectColors);
          return (
            <li key={project.id} className="welcome-card-row">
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
      </ul>
    </Step>
  );
}
