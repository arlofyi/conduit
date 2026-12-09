import { useMemo } from "react";
import { useStore } from "../store";
import { useVisibleProjects } from "../hooks/useVisibleProjects";
import { useHiredAgents, useLeadsAvailable } from "../agents/index";
import { projectToOpen } from "./welcomeRules";
import { StateMark } from "./StateMark";
import { Btn, Close } from "./StepParts";
import {
  WAITING_ON,
  firstSteps,
  nextStep,
  type FirstStep,
  type FirstStepId,
  type StartProgress,
} from "./stepList";

/**
 * The first things worth doing in Conduit, at the top of Now until you put them away. Each
 * is ticked when what it asks for exists, however you came to make it, and the one to do
 * next is the one that is lit.
 *
 * It draws nothing until the store has loaded: a list that showed every step undone for a
 * moment would be telling you something untrue.
 */
export function FirstSteps() {
  const hidden = useStore((s) => s.firstStepsHidden);
  const loaded = useStore((s) => s.stateLoaded);
  const projects = useVisibleProjects();
  const rooms = useStore((s) => s.rootChats.length);
  const setHidden = useStore((s) => s.setFirstStepsHidden);
  // Null with no engine to hire on (not built in, switched off, not answering): the step
  // is then left out, never drawn with a button that cannot work.
  const hired = useHiredAgents();
  // Where a project's Lead can be opened, the New Session dialog does not offer a
  // Conductor (`offersConductor`), so the list does not send anyone there for one.
  const leadsAvailable = useLeadsAvailable();
  const act = useStepActions(projects.map((p) => p.id), hired?.hire ?? null);
  const agents = hired ? hired.count : null;

  const progress = useMemo<StartProgress>(() => {
    const sessions = projects.flatMap((p) => p.sessions);
    return {
      projects: projects.length,
      sessions: sessions.length,
      rooms,
      conductors: sessions.filter((s) => s.role === "conductor").length,
      agents,
      conductorNotOffered: leadsAvailable,
    };
  }, [projects, rooms, agents, leadsAvailable]);

  if (hidden || !loaded) return null;

  const steps = firstSteps(progress);
  const done = steps.filter((step) => step.done).length;
  const next = nextStep(steps);
  const putAway = () => setHidden(true);

  return (
    <section aria-label="First steps" className="first-steps">
      <header className="first-steps-head">
        <h3>First steps</h3>
        <span className="first-steps-count">
          {done} of {steps.length}
        </span>
        <span
          role="progressbar"
          aria-label="First steps done"
          aria-valuemin={0}
          aria-valuemax={steps.length}
          aria-valuenow={done}
          className="first-steps-bar"
        >
          <span style={{ transform: `scaleX(${done / steps.length})` }} />
        </span>
        <button
          type="button"
          className="welcome-btn icon"
          aria-label="Put the first steps away"
          title="Put the first steps away"
          onClick={putAway}
        >
          <Close />
        </button>
      </header>

      {next ? (
        <ol className="first-steps-list">
          {steps.map((step) => (
            <StepRow key={step.id} step={step} next={step.id === next.id} onAct={() => act(step.id)} />
          ))}
        </ol>
      ) : (
        <div className="first-steps-all">
          <StateMark state="ready" />
          <p>That is all of them. Conduit is yours.</p>
          <Btn small onClick={putAway}>
            Put this away
          </Btn>
        </div>
      )}
    </section>
  );
}

interface StepRowProps {
  step: FirstStep;
  /** True for the one to do next, which is lit and carries the filled button. */
  next: boolean;
  onAct: () => void;
}

/** One step on one line: whether it is done, what it is, why, and the button that does it. */
function StepRow({ step, next, onAct }: StepRowProps) {
  const classes = ["first-steps-row", next && "next", step.done && "done"].filter(Boolean).join(" ");

  return (
    <li aria-current={next ? "step" : undefined} className={classes}>
      <StateMark state={step.done ? "ready" : "missing"} urgent={next} />
      <h4>{step.title}</h4>
      <p className="first-steps-why">{step.why}</p>

      <div className="first-steps-end">
        {step.done ? (
          <span className="done">Done</span>
        ) : step.waiting ? (
          <span>{WAITING_ON[step.id]}</span>
        ) : (
          <Btn small variant={next ? "primary" : "secondary"} onClick={onAct}>
            {step.action}
          </Btn>
        )}
      </div>
    </li>
  );
}

/** What each step's button does. Dialogs belong to the sidebar, which is asked for them by name. */
function useStepActions(
  visibleIds: string[],
  hire: (() => void) | null,
): (id: FirstStepId) => void {
  const sendCommand = useStore((s) => s.sendCommand);
  const addRootChat = useStore((s) => s.addRootChat);
  const selectProject = useStore((s) => s.selectProject);

  return (id) => {
    const state = useStore.getState();
    // The sidebar owns both dialogs, so it has to be there to open them.
    if (state.sidebarCollapsed && id !== "room" && id !== "agent") state.toggleSidebar();
    // The project you are in, else the first this window shows: its row is one the
    // sidebar can draw, which is what opens the dialog.
    const projectId = projectToOpen(null, state.selectedProjectId, visibleIds);

    switch (id) {
      case "project":
        return sendCommand({ kind: "add-project" });
      case "session":
      case "conductor":
        if (!projectId) return;
        // Selecting it first is what guarantees its row is drawn: a selected project is
        // never folded into Quiet.
        selectProject(projectId);
        sendCommand({ kind: "new-session", projectId, conductor: id === "conductor" });
        // A row that is still not drawn (inside a closed product) never takes the command.
        // It is dropped then, so it cannot open a dialog later, out of nowhere.
        setTimeout(() => {
          const pending = useStore.getState().pendingCommand;
          if (pending?.kind === "new-session" && pending.projectId === projectId) {
            useStore.getState().clearCommand();
          }
        }, 500);
        return;
      case "room":
        return void addRootChat();
      case "agent":
        // The Hire dialog is the agents provider's own. The step is listed only while
        // there is an engine, which is exactly when `hire` is a function.
        return hire?.();
    }
  };
}
