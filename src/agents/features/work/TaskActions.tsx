import { isClosed, SESSION_STATUS_LABEL, type TaskRef } from "@rooms/shared";
import { useState } from "react";
import { TerminalIcon } from "@agents/components/Icons";
import { HandOffIcon } from "@agents/components/RoomsIcons";
import { Button } from "@agents/components/ui";
import { whyNoSession } from "./conduitWork";
import type { Person } from "./people";
import { SessionMark } from "./TaskSignals";
import { useWork } from "./useWork";

/**
 * The two ways a task gets worked on without you doing it: telling the agent
 * it is with to pick it up, and starting a session on its project with the
 * task as the brief. Each says what it will do before it does it.
 */
export function TaskActions({ task }: { task: TaskRef }) {
  const { people } = useWork();

  const owner = task.assignee ? people.personOf(task.assignee) : null;
  const agent = owner && owner.kind !== "you" && owner.kind !== "gone" ? owner : null;

  if (isClosed(task.status) && !task.sessionId) return null;

  return (
    <section aria-label="Get it worked on" className="tw:flex tw:flex-col tw:gap-3">
      {agent && !isClosed(task.status) && <HandOff key={agent.id} task={task} agent={agent} />}
      {task.sessionId ? <TaskSessionRow task={task} /> : <StartSession task={task} />}
    </section>
  );
}

/** Tells whoever the task is with to take it on, then offers the way to where they answer. */
function HandOff({ task, agent }: { task: TaskRef; agent: Person }) {
  const { act, openChat } = useWork();
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);

  // A project's Lead runs the project's sessions. It has none of the tracker's tools, so
  // the task itself stays yours to move: the words must not promise otherwise.
  const lead = agent.kind === "project";
  const before = lead
    ? `${agent.name} is told now, in its own chat, and can start a session on it. The task stays yours to move.`
    : `${agent.name} is told now, in its own chat, and picks this up.`;

  async function hand() {
    setBusy(true);
    const handed = await act.handOff(task.id);
    setBusy(false);
    if (handed) setTold(true);
  }

  return (
    <div className="tw:flex tw:flex-col tw:items-start tw:gap-1.5">
      <p className="tw:text-label tw:leading-normal tw:text-mid">
        {told ? `${agent.name} has been told and will answer in its chat.` : before}
      </p>
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-1.5">
        <Button loading={busy} disabled={told} onClick={() => void hand()}>
          <HandOffIcon size={11} />
          {told ? "Handed over" : `Hand to ${agent.name}`}
        </Button>
        {told && (
          <Button variant="ghost" onClick={() => openChat(agent)}>
            Open {agent.name}'s chat
          </Button>
        )}
      </div>
    </div>
  );
}

/** The session a task is tied to, as Conduit knows it now: what it is doing and the way to it. */
function TaskSessionRow({ task }: { task: TaskRef }) {
  const { sessionOf, openSession } = useWork();
  const session = sessionOf(task.sessionId);
  if (!session) return null;

  if (session.kind === "gone") {
    return <p className="tw:text-label tw:leading-normal tw:text-dim">The session that worked on this is no longer in Conduit.</p>;
  }

  if (session.kind === "private") {
    return <p className="tw:text-label tw:leading-normal tw:text-mid">A private session is working on this.</p>;
  }

  const quiet = session.status === "idle" || session.status === "stopped";

  return (
    <div className="tw:flex tw:flex-col tw:items-start tw:gap-1.5">
      <p className="tw:flex tw:w-full tw:min-w-0 tw:items-center tw:gap-2 tw:text-label tw:text-mid">
        <span className="tw:truncate" title={`${session.name} (${session.agent})`}>
          {session.name}
        </span>
        <SessionMark task={task} />
        {quiet && <span className="tw:shrink-0 tw:text-dim">{SESSION_STATUS_LABEL[session.status]}</span>}
      </p>
      <Button onClick={() => openSession(session.id)}>
        <TerminalIcon size={11} />
        Open the session
      </Button>
    </div>
  );
}

/** Starts a session on the task's project, or says why one cannot be started. */
function StartSession({ task }: { task: TaskRef }) {
  const { people, act } = useWork();
  const [busy, setBusy] = useState(false);

  if (isClosed(task.status)) return null;

  const refusal = whyNoSession(task, people.projectOf);
  const project = task.projectId ? people.projectOf(task.projectId) : undefined;

  async function start() {
    setBusy(true);
    await act.startSession(task.id);
    setBusy(false);
  }

  return (
    <div className="tw:flex tw:flex-col tw:items-start tw:gap-1.5">
      <p className="tw:text-label tw:leading-normal tw:text-mid">
        {refusal ?? `A session opens on ${project?.displayName} with this task as its brief, and Conduit shows it.`}
      </p>
      <Button loading={busy} disabled={refusal !== null} title={refusal ?? undefined} onClick={() => void start()}>
        <TerminalIcon size={11} />
        Start a session
      </Button>
    </div>
  );
}
