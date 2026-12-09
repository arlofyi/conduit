import { useEffect, useMemo, useRef, useState } from "react";
import { useTasks } from "@agents/api/queries";
import { PlusIcon } from "@agents/components/Icons";
import { BoardIcon } from "@agents/components/RoomsIcons";
import { Button, EmptyState, ErrorBoundary, Kbd, Notice, Skeleton } from "@agents/components/ui";
import { countFilters, groupTasks, NO_FILTER, visibleTasks } from "./arrange";
import { Board } from "./Board";
import { ShortcutSheet } from "./ShortcutSheet";
import { TaskList } from "./TaskList";
import { TaskModal } from "./TaskModal";
import { tasksInProfile, workGate } from "./conduitWork";
import { useWorkHost } from "./host";
import { useWork } from "./useWork";
import { useWorkKeys } from "./useWorkKeys";
import { WorkProvider } from "./WorkProvider";
import { WorkToolbar } from "./WorkToolbar";

/**
 * Work: every task, yours and your agents', as a board or a list, with one
 * task opened in front of the rest. This file only decides which thing to draw:
 * agents switched off, still loading, could not load, nothing yet, or the work itself
 * (the rule is workGate in conduitWork.ts).
 */
export function WorkView() {
  const { agentsEnabled, openSettings, hiddenProjectIds, addAsked, clearAddAsked } = useWorkHost();
  const tasks = useTasks();
  const all = tasks.data?.tasks;
  // What this window's profile shows: not the tasks about a project it hides.
  const mine = useMemo(() => (all ? tasksInProfile(all, hiddenProjectIds) : undefined), [all, hiddenProjectIds]);

  const gate = workGate({ enabled: agentsEnabled, hasTasks: mine !== undefined, error: tasks.error ? wordsOf(tasks.error) : null });

  // "New task" asked from outside while there is no tracker to add to: dropped, so the box
  // does not open by itself later, when agents are switched on.
  const cannotAdd = gate.show === "off" || gate.show === "failed";
  useEffect(() => {
    if (cannotAdd && addAsked) clearAddAsked();
  }, [cannotAdd, addAsked, clearAddAsked]);

  if (gate.show === "work" && mine) {
    return (
      <WorkProvider tasks={mine}>
        <WorkSurface />
      </WorkProvider>
    );
  }

  return (
    <div className="tw:flex tw:min-h-0 tw:flex-1 tw:flex-col">
      <header className="tw:shrink-0 tw:border-b tw:border-line">
        <div className="tw:drag-region" data-tauri-drag-region />
        <h1 className="tw:px-4 tw:pb-2.5 tw:text-heading tw:font-semibold tw:text-bright">Work</h1>
      </header>

      {gate.show === "off" ? (
        <EmptyState
          title="Agents are switched off"
          action={
            <Button variant="primary" onClick={openSettings}>
              Open Settings
            </Button>
          }
        >
          Work is kept by the agents engine, which is switched off. Your tasks are still there. Turn on Agents in
          Settings, General to see them.
        </EmptyState>
      ) : gate.show === "failed" ? (
        <div className="tw:flex tw:flex-1 tw:items-center tw:justify-center tw:p-6" data-work-state="failed">
          <Notice
            tone="error"
            className="tw:max-w-md"
            actions={
              <Button size="sm" loading={tasks.isValidating} onClick={() => void tasks.mutate()}>
                Try again
              </Button>
            }
          >
            Your tasks could not be loaded. {gate.message}
          </Notice>
        </div>
      ) : (
        <BoardSkeleton />
      )}
    </div>
  );
}

/** An error as a sentence. Conduit's own refusals arrive as plain strings (api/client.ts). */
const wordsOf = (error: unknown) => (error instanceof Error ? error.message : typeof error === "string" ? error : "");

function WorkSurface() {
  const { tasks, people, layout, groupBy, sortBy, filter, setFilter, openId, openTask, taskOf, startAdding } = useWork();
  // The address names a task that is not here: deleted since, or never this window's.
  const missing = openId !== null && !taskOf(openId);
  const searchRef = useRef<HTMLInputElement>(null);
  const [showingShortcuts, setShowingShortcuts] = useState(false);

  const groups = useMemo(
    () =>
      groupTasks(visibleTasks(tasks, filter, groupBy), groupBy, layout === "board" ? "manual" : sortBy, {
        projects: people.projects.map((project) => project.id),
        owners: people.owners.map((person) => person.id),
        showCancelled: filter.closed,
      }),
    [tasks, filter, groupBy, sortBy, layout, people],
  );

  // The tasks on screen, in reading order. The board reads down each column, the list is one column.
  const order = useMemo(() => groups.flatMap((group) => group.tasks.map((task) => task.id)), [groups]);

  useWorkKeys({
    columns: layout === "board" ? groups.map((group) => group.tasks.map((task) => task.id)) : [order],
    onSearch: () => searchRef.current?.focus(),
    onShowShortcuts: () => setShowingShortcuts(true),
  });

  const shown = groups.reduce((count, group) => count + group.tasks.length, 0);
  const narrowed = countFilters(filter) > 0 || filter.text.trim() !== "";

  return (
    <div className="tw:@container tw:relative tw:flex tw:min-h-0 tw:flex-1">
      <div className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col">
        <WorkToolbar searchRef={searchRef} onShowShortcuts={() => setShowingShortcuts(true)} />

        {missing && (
          <Notice
            className="tw:mx-4 tw:mt-2"
            actions={
              <Button size="sm" variant="ghost" onClick={() => openTask(null)}>
                Dismiss
              </Button>
            }
          >
            That task is no longer here. It may have been deleted.
          </Notice>
        )}

        {tasks.length === 0 ? (
          <FirstTask onAdd={() => startAdding()} />
        ) : shown === 0 && narrowed ? (
          <EmptyState
            title="Nothing matches"
            action={<Button onClick={() => setFilter(NO_FILTER)}>Clear the filters</Button>}
          >
            No task passes the filters you have on.
          </EmptyState>
        ) : (
          <ErrorBoundary name="your tasks" resetKey={`${layout}:${groupBy}`}>
            <div className="tw:flex tw:min-h-0 tw:flex-1 tw:flex-col tw:pt-2">
              {layout === "board" ? <Board groups={groups} /> : <TaskList groups={groups} />}
            </div>
          </ErrorBoundary>
        )}
      </div>

      <ErrorBoundary name="this task" resetKey={openId ?? "closed"}>
        <TaskModal order={order} />
      </ErrorBoundary>

      <ShortcutSheet open={showingShortcuts} onClose={() => setShowingShortcuts(false)} />
    </div>
  );
}

/** Before there is any work: what this place is for, and the fastest way to put something in it. */
function FirstTask({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="tw:flex tw:flex-1 tw:animate-fade-in tw:flex-col tw:items-center tw:justify-center tw:gap-5 tw:px-6 tw:text-center">
      <BoardIcon size={30} className="tw:text-accent" />
      <div className="tw:flex tw:flex-col tw:gap-2">
        <h2 className="tw:text-heading tw:font-medium tw:text-bright">Nothing to do yet</h2>
        <p className="tw:max-w-[420px] tw:select-text tw:text-title tw:leading-relaxed tw:text-mid">
          Tasks are the work you and your agents share. Write one, give it to an agent or keep it, and watch it move.
          Agents add their own as they break a request down.
        </p>
      </div>

      <Button variant="primary" size="md" onClick={onAdd}>
        <PlusIcon size={12} />
        Write the first task
      </Button>

      <p className="tw:flex tw:max-w-[460px] tw:flex-wrap tw:items-center tw:justify-center tw:gap-x-1.5 tw:gap-y-1 tw:text-label tw:text-dim">
        Press <Kbd>C</Kbd> anywhere here, then say it in one line:
        <span className="tw:select-text tw:rounded-row tw:border tw:border-line tw:px-2 tw:py-1 tw:font-mono tw:text-mid">
          Fix login redirect !high @me due:fri
        </span>
      </p>
    </div>
  );
}

const SKELETON_COLUMNS = [3, 2, 4, 1];

/** The board's shape while the tasks load, so the view does not jump when they arrive. */
function BoardSkeleton() {
  return (
    <div className="tw:flex tw:min-h-0 tw:flex-1 tw:gap-3 tw:overflow-hidden tw:px-4 tw:pt-4" aria-busy aria-label="Loading your tasks">
      {SKELETON_COLUMNS.map((cards, column) => (
        <div key={column} className="tw:flex tw:w-[272px] tw:shrink-0 tw:flex-col tw:gap-2">
          <Skeleton className="tw:mb-1 tw:h-3 tw:w-24" />
          {Array.from({ length: cards }, (_, card) => (
            <div key={card} className="tw:flex tw:flex-col tw:gap-2 tw:rounded-card tw:border tw:border-line tw:bg-sidebar tw:p-2.5">
              <Skeleton className="tw:h-2.5" style={{ width: `${82 - ((card + column) % 3) * 16}%` }} />
              <Skeleton className="tw:h-2 tw:w-1/3" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
