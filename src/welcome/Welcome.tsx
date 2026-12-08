import { useState } from "react";
import { useStore } from "../store";
import { HelloStep } from "./HelloStep";
import { ReadyStep } from "./ReadyStep";
import { Btn } from "./StepParts";

const STEPS = [
  { id: "hello", name: "Welcome" },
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
  const projects = useStore((s) => s.projects);
  const leaveWelcome = useStore((s) => s.leaveWelcome);
  const selectProject = useStore((s) => s.selectProject);

  const [at, setAt] = useState(0);
  const [heading, setHeading] = useState<"forward" | "back">("forward");
  const [addedId] = useState<string | null>(null);

  // The project you just added is the one to open. Failing that, the first one here.
  const project = projects.find((p) => p.id === addedId) ?? projects[0] ?? null;

  const go = (to: number) => {
    setHeading(to > at ? "forward" : "back");
    setAt(to);
  };
  const next = () => go(Math.min(LAST, at + 1));
  const back = () => go(Math.max(0, at - 1));

  /** Puts the welcome away for good. With a project, the app opens in it. */
  const finish = () => {
    if (project) selectProject(project.id);
    leaveWelcome();
  };

  const step = STEPS[at];

  return (
    <div className="welcome" role="dialog" aria-modal="true" aria-label="Welcome to Conduit">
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
            {step.id === "ready" && (
              <ReadyStep project={project} onBack={back} onFinish={finish} />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
