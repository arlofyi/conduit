import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Machine, MachineRun } from "../machines";

/**
 * The machines and the commands waiting on you, kept current by `machines-changed`.
 * Event-driven like the Jobs list: nothing is polled.
 */
export function useMachines(): { machines: Machine[]; waiting: MachineRun[]; refresh: () => void } {
  const [machines, setMachines] = useState<Machine[]>([]);
  const [waiting, setWaiting] = useState<MachineRun[]>([]);

  const refresh = useCallback(() => {
    invoke<Machine[]>("machines_list").then(setMachines).catch(() => {});
    invoke<MachineRun[]>("machines_waiting").then(setWaiting).catch(() => {});
  }, []);

  useEffect(() => {
    // Listen first, then fetch: a change between the two is not missed.
    const unlisten = listen("machines-changed", refresh);
    refresh();
    return () => {
      unlisten.then((off) => off());
    };
  }, [refresh]);

  return { machines, waiting, refresh };
}

/** Only the commands waiting on you, for the ask-first card. */
export function useWaitingMachineRuns(): MachineRun[] {
  const [waiting, setWaiting] = useState<MachineRun[]>([]);

  useEffect(() => {
    const refresh = () => {
      invoke<MachineRun[]>("machines_waiting").then(setWaiting).catch(() => {});
    };
    const unlisten = listen("machines-changed", refresh);
    refresh();
    return () => {
      unlisten.then((off) => off());
    };
  }, []);

  return waiting;
}
