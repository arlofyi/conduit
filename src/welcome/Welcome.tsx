import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useVisibleProjects } from "../hooks/useVisibleProjects";
import { projectToOpen, tabTarget } from "./welcomeRules";
import { HelloStep } from "./HelloStep";
import { LookStep } from "./LookStep";
import { MachineStep } from "./MachineStep";
import { ProjectStep } from "./ProjectStep";
import { ReadyStep } from "./ReadyStep";
import { Btn } from "./StepParts";

const STEPS = [
  { id: "hello", name: "Welcome" },
  { id: "machine", name: "This computer" },
  { id: "project", name: "Your project" },
  { id: "look", name: "Look and notifications" },
  { id: "ready", name: "Ready" },
] as const;

const LAST = STEPS.length - 1;

/**
 * What a new copy of Conduit opens on, in place of the app: short steps that end with you
 * in your first project.
 *
 *   hello     what Conduit is
 *   machine   what it needs on this computer, and how to get what is missing
 *   project   your first project
 *   look      a theme, leave to notify you, and the usage-statistics choice
 *   ready     three things worth knowing, and the way in
 *
 * It can be left at any step. Leaving, either way, is remembered (store.leaveWelcome), so
 * it is shown once per copy of Conduit.
 *
 * It COVERS the app; it never wraps it. The workspace and its terminals stay mounted
 * underneath (the keep-alive rule), so showing the welcome again mid-work costs nothing.
 */
export function Welcome() {
  const projects = useVisibleProjects();
  const selectedProjectId = useStore((s) => s.selectedProjectId);
  const leaveWelcome = useStore((s) => s.leaveWelcome);
  const selectProject = useStore((s) => s.selectProject);
  const setSettingsTab = useStore((s) => s.setSettingsTab);
  const setShowSettings = useStore((s) => s.setShowSettings);

  const [at, setAt] = useState(0);
  const [heading, setHeading] = useState<"forward" | "back">("forward");
  const [addedId, setAddedId] = useState<string | null>(null);

  // The project you just added is the one to open. Failing that, the one you were in
  // (the welcome shown again must not move you), then the first one this window shows.
  const openId = projectToOpen(
    addedId,
    selectedProjectId,
    projects.map((p) => p.id),
  );
  const project = projects.find((p) => p.id === openId) ?? null;

  // The app stays mounted underneath, terminals included, so the keyboard is kept here:
  // Tab cycles inside the welcome and never reaches a terminal nobody can see.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !root.current) return;
      const controls = Array.from(
        root.current.querySelectorAll<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])",
        ),
      );
      const to = tabTarget(
        controls.length,
        controls.indexOf(document.activeElement as HTMLElement),
        event.shiftKey,
      );
      if (to === null) return;
      event.preventDefault();
      controls[to]?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const go = (to: number) => {
    setHeading(to > at ? "forward" : "back");
    setAt(to);
  };
  const next = () => go(Math.min(LAST, at + 1));
  const back = () => go(Math.max(0, at - 1));

  /** Puts the welcome away for good. With a project, the app opens in it. */
  const finish = () => {
    // Selecting the project you are already in would be a needless re-select.
    if (project && project.id !== selectedProjectId) selectProject(project.id);
    leaveWelcome();
  };

  /** The full list of agents lives in Settings; the welcome only names what it found. */
  const moreAgents = () => {
    leaveWelcome();
    setSettingsTab("agents");
    setShowSettings(true);
  };

  const step = STEPS[at];

  return (
    <div ref={root} className="welcome" role="dialog" aria-modal="true" aria-label="Welcome to Conduit">
      <div className="welcome-drag" data-tauri-drag-region />

      <div className="welcome-scroll">
        <main className="welcome-column">
          <div className="welcome-top">
            <ol aria-hidden className="welcome-progress">
              {STEPS.map((s, index) => (
                <li
                  key={s.id}
                  className={index === at ? "current" : index < at ? "passed" : undefined}
                />
              ))}
            </ol>
            <p className="welcome-sr" aria-live="polite">
              Step {at + 1} of {STEPS.length}: {step.name}
            </p>
            {at < LAST && (
              <Btn variant="ghost" onClick={leaveWelcome}>
                Skip setup
              </Btn>
            )}
          </div>

          {/* Keyed by step, so each one arrives as itself and takes the keyboard. */}
          <div key={step.id} className={`welcome-step ${heading}`}>
            {step.id === "hello" && <HelloStep onNext={next} />}
            {step.id === "machine" && (
              <MachineStep onBack={back} onNext={next} onMoreAgents={moreAgents} />
            )}
            {step.id === "project" && (
              <ProjectStep onBack={back} onNext={next} onAdded={setAddedId} />
            )}
            {step.id === "look" && <LookStep onBack={back} onNext={next} />}
            {step.id === "ready" && (
              <ReadyStep project={project} onBack={back} onFinish={finish} />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
