import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { TaskRef } from "@rooms/shared";
import { memo, useState } from "react";
import { ChevronRightIcon, PlusIcon } from "@agents/components/Icons";
import { IconButton } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import { RevealMore, useReveal } from "@agents/lib/useReveal";
import { useStoredFlag } from "@agents/lib/useStoredFlag";
import { patchForGroup, rankAt, type GroupBy, type TaskGroup } from "./arrange";
import { fieldValue } from "./fields";
import { InlineAdd } from "./InlineAdd";
import { TaskCard } from "./TaskCard";
import { useFocusedPlace } from "./taskFocus";
import { Count } from "./TaskSignals";
import { useWork } from "./useWork";

/** Which tasks are in which column, by id, in order. */
type Columns = Record<string, string[]>;

const columnsOf = (groups: readonly TaskGroup[]): Columns =>
  Object.fromEntries(groups.map((group) => [group.key, group.tasks.map((task) => task.id)]));

/** A column is a drop target too, so a card can land in an empty one. TaskRef ids never start like this. */
const COLUMN_PREFIX = "column:";

function columnHolding(columns: Columns, id: string): string | undefined {
  if (id.startsWith(COLUMN_PREFIX)) return id.slice(COLUMN_PREFIX.length);
  return Object.keys(columns).find((key) => columns[key]!.includes(id));
}

/**
 * The board: one column per group, cards ordered by hand. Dragging a card
 * within a column reorders it. Dropping it in another column changes what
 * that column stands for: its state, its owner, its project or its priority.
 *
 * While a card is in the air the columns are held here, so the others can
 * make room for it. When it lands, one change is sent, and the columns go
 * back to being whatever the tasks say.
 */
export function Board({ groups }: { groups: TaskGroup[] }) {
  const { groupBy, taskOf, act } = useWork();
  const [drag, setDrag] = useState<{ taskId: string; from: string; columns: Columns } | null>(null);

  const sensors = useSensors(
    // A few pixels of travel before a drag starts, so a click is still a click.
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    // Space lifts and drops. Enter is left alone: it opens the task.
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space"] },
    }),
  );

  const columns = drag?.columns ?? columnsOf(groups);

  function onDragStart({ active }: DragStartEvent) {
    const taskId = String(active.id);
    const current = columnsOf(groups);
    const from = columnHolding(current, taskId);
    if (from) setDrag({ taskId, from, columns: current });
  }

  /** The card crossed into another column: move it there, so that column opens a gap for it. */
  function onDragOver({ active, over }: DragOverEvent) {
    if (!drag || !over) return;

    const taskId = String(active.id);
    const overId = String(over.id);
    const source = columnHolding(drag.columns, taskId);
    const target = columnHolding(drag.columns, overId);
    if (!source || !target || source === target) return;

    const targetIds = drag.columns[target]!;
    const overIndex = targetIds.indexOf(overId);
    const index = overIndex === -1 ? targetIds.length : overIndex;

    setDrag({
      ...drag,
      columns: {
        ...drag.columns,
        [source]: drag.columns[source]!.filter((id) => id !== taskId),
        [target]: [...targetIds.slice(0, index), taskId, ...targetIds.slice(index)],
      },
    });
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!drag) return;
    setDrag(null);
    if (!over) return;

    const taskId = String(active.id);
    const column = columnHolding(drag.columns, taskId);
    if (!column) return;

    const ids = drag.columns[column]!;
    const overIndex = ids.indexOf(String(over.id));
    const settled = overIndex === -1 ? ids : arrayMove(ids, ids.indexOf(taskId), overIndex);

    const index = settled.indexOf(taskId);
    const original = columnsOf(groups)[column] ?? [];
    if (column === drag.from && original.indexOf(taskId) === index) return;

    const others = settled.filter((id) => id !== taskId).flatMap((id) => taskOf(id) ?? []);
    void act.update(taskId, {
      ...(column !== drag.from && patchForGroup(groupBy, column)),
      rank: rankAt(others, index),
    });
  }

  const lifted = drag && taskOf(drag.taskId);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDrag(null)}
    >
      <div className="tw:flex tw:min-h-0 tw:flex-1 tw:gap-1 tw:overflow-x-auto tw:px-3 tw:pb-3">
        {groups.map((group) => (
          <Column
            key={group.key}
            groupKey={group.key}
            groupBy={groupBy}
            tasks={(columns[group.key] ?? []).flatMap((id) => taskOf(id) ?? [])}
            dragging={drag !== null}
          />
        ))}
      </div>

      <DragOverlay dropAnimation={{ duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }}>
        {lifted && <TaskCard task={lifted} lifted />}
      </DragOverlay>
    </DndContext>
  );
}

interface ColumnProps {
  groupKey: string;
  groupBy: GroupBy;
  tasks: TaskRef[];
  /** A card is in the air somewhere on the board. */
  dragging: boolean;
}

function Column({ groupKey, groupBy, tasks, dragging }: ColumnProps) {
  const { people, startAdding } = useWork();
  const { setNodeRef, isOver } = useDroppable({ id: COLUMN_PREFIX + groupKey });
  // Only the cards near where you are in the column are drawn. The one the keyboard is on always is.
  const reveal = useReveal(tasks.length, useFocusedPlace(tasks));
  const shown = tasks.slice(0, reveal.shown);
  const { label, mark } = fieldValue(groupBy, groupKey, people);

  // Finished work is worth a glance, not a column's width, so Done can be folded to a strip.
  const foldable = groupBy === "status" && groupKey === "done";
  const [folded, setFolded] = useStoredFlag("conduit.work.doneFolded", false);
  const preset = patchForGroup(groupBy, groupKey);

  if (foldable && folded) {
    return (
      <button
        ref={setNodeRef}
        type="button"
        onClick={() => setFolded(false)}
        title="Show Done"
        className={cn(
          "tw:flex tw:w-9 tw:shrink-0 tw:cursor-pointer tw:flex-col tw:items-center tw:gap-2 tw:rounded-panel tw:pt-2 tw:text-mid tw:transition-colors tw:duration-[120ms] tw:hover:bg-hover tw:hover:text-bright",
          isOver && "tw:bg-accent-soft tw:text-bright",
        )}
      >
        {mark}
        <span className="tw:text-label tw:tabular-nums">
          <Count value={tasks.length} />
        </span>
        <span className="tw:text-label tw:[writing-mode:vertical-rl]">{label}</span>
      </button>
    );
  }

  return (
    <section
      aria-label={label}
      className={cn(
        "tw:flex tw:w-[272px] tw:min-w-[236px] tw:shrink tw:grow tw:flex-col tw:rounded-panel tw:transition-colors tw:duration-150",
        isOver && "tw:bg-hover",
      )}
      style={{ maxWidth: 340 }}
    >
      <header className="tw:flex tw:h-8 tw:shrink-0 tw:items-center tw:gap-2 tw:px-2">
        {mark}
        <h3 className="tw:min-w-0 tw:truncate tw:text-ui tw:font-medium tw:text-bright">{label}</h3>
        <span className="tw:text-label tw:text-dim">
          <Count value={tasks.length} />
        </span>

        <span className="tw:ml-auto tw:flex tw:items-center">
          {foldable && (
            <IconButton label="Fold Done away" onClick={() => setFolded(true)}>
              <ChevronRightIcon size={12} />
            </IconButton>
          )}
          <IconButton label={`Add a task to ${label}`} onClick={() => startAdding(preset)}>
            <PlusIcon size={12} />
          </IconButton>
        </span>
      </header>

      <SortableContext items={shown.map((task) => task.id)} strategy={verticalListSortingStrategy}>
        <div ref={setNodeRef} className="tw:flex tw:min-h-0 tw:flex-1 tw:flex-col tw:gap-1.5 tw:overflow-y-auto tw:px-1 tw:pb-1 tw:pt-0.5">
          {shown.map((task) => (
            <SortableCard key={task.id} task={task} />
          ))}
          <RevealMore reveal={reveal} />

          {tasks.length === 0 && dragging && (
            <p className="tw:rounded-card tw:border tw:border-dashed tw:border-line-strong tw:px-2.5 tw:py-4 tw:text-center tw:text-label tw:text-dim">
              Drop here
            </p>
          )}

          {!dragging && <InlineAdd preset={preset} />}
        </div>
      </SortableContext>
    </section>
  );
}

/** Memoised: its column redraws as the keyboard moves through it, and a card that did not change should not. */
const SortableCard = memo(function SortableCard({ task }: { task: TaskRef }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });

  return (
    <TaskCard
      ref={setNodeRef}
      task={task}
      ghost={isDragging}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
    />
  );
});
