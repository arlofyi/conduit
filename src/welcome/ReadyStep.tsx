import type { ReactNode } from "react";
import { HashIcon, NowIcon } from "../components/Icons";
import { desktopOs } from "../platform";
import type { Project } from "../store";
import { ArrowRight, Btn, Step, StepFooter } from "./StepParts";

interface ReadyStepProps {
  /** The project to open: the one just added, or the first one here. Null with none yet. */
  project: Project | null;
  onBack: () => void;
  onFinish: () => void;
}

const FIND_KEYS = desktopOs(typeof navigator === "undefined" ? "" : navigator.userAgent) === "mac"
  ? "⌘K"
  : "Ctrl K";

/** The last step: three things worth knowing, and the door into the app. */
export function ReadyStep({ project, onBack, onFinish }: ReadyStepProps) {
  return (
    <Step
      title="You are set"
      lead={
        project
          ? `Start by opening ${project.name} and starting a session in it.`
          : "Conduit is ready. Add a project from the sidebar when you have one."
      }
      footer={
        <StepFooter onBack={onBack}>
          <Btn variant="primary" autoFocus onClick={onFinish}>
            {project ? `Open ${project.name}` : "Open Conduit"}
            <ArrowRight />
          </Btn>
        </StepFooter>
      }
    >
      <ul className="welcome-card">
        <Tip mark={<kbd className="welcome-kbd">{FIND_KEYS}</kbd>} title="Find anything">
          Jump to a project, a session, a Room or a command by typing part of its name.
        </Tip>
        <Tip mark={<NowIcon size={14} />} title="Now is home">
          What is waiting on you, what is running, and a short list of first steps.
        </Tip>
        <Tip mark={<HashIcon size={14} />} title="Rooms">
          A chat over all your projects. Ask it what is half done, or to hand work to a
          session.
        </Tip>
      </ul>
    </Step>
  );
}

function Tip({ mark, title, children }: { mark: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="welcome-card-row tip">
      <span className="welcome-tip-mark">{mark}</span>
      <div>
        <h3 className="welcome-name">{title}</h3>
        <p className="welcome-note">{children}</p>
      </div>
    </li>
  );
}
