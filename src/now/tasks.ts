import { createContext } from "react";
import type { NowTask } from "../nowList";

/**
 * The person's own open tasks, as the Now page shows them. Now does not know where tasks
 * come from: whoever mounts the page provides this (the Work page's task list), and with
 * nothing provided the panel and its tally cell are simply not drawn.
 *
 * To connect it, wrap `<NowView />` (src/pages/NowPage.tsx):
 *
 *   <NowTasksContext value={{ tasks, onOpenTask }}>
 *
 * `tasks: null` means "unavailable" (no task list, engine off, still loading): draw
 * nothing. An empty array means "none open": the panel says so.
 */
export interface NowTasks {
  tasks: NowTask[] | null;
  onOpenTask: (id: string) => void;
}

export const NowTasksContext = createContext<NowTasks>({ tasks: null, onOpenTask: () => {} });
