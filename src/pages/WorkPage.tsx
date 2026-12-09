import { WorkPanel } from "../components/WorkPanel";

/** Routes `/work` and `/work/t/<taskId>`: the task tracker, with one task open in front of
 *  it when the address names one. Not keyed by the task: stepping from one task to the
 *  next must not remount the board behind it. */
export function WorkPage({ taskId }: { taskId: string | null }) {
  return <WorkPanel taskId={taskId} />;
}
