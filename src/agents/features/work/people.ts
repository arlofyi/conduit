import type { ParticipantKind, Project } from "@rooms/shared";
import { useEffect, useMemo, useRef } from "react";
import { useProjects } from "@agents/api/queries";
import { missesProject, peopleFrom } from "./conduitWork";
import { useWorkHost } from "./host";

/** Someone a task can be with or made by: you, one of your agents, or an agent that has since gone. */
export interface Person {
  id: string;
  name: string;
  /** What you type after "@". Null for an agent that no longer exists. */
  handle: string | null;
  color: string | null;
  kind: "you" | ParticipantKind | "gone";
}

export interface People {
  personOf: (id: string) => Person;
  /** Everyone a task can be given to: you first, then the agents you hired, then each project's Lead. */
  owners: Person[];
  /** What a task can be about: products, then projects. */
  projects: Project[];
  projectOf: (id: string) => Project | undefined;
}

/**
 * The people and projects tasks refer to. Not Rooms' version, which reads the workspace's
 * contacts: inside Conduit those list only hired agents and services, on purpose (the
 * sidebar's two sections are drawn from them). Work reads the engine's whole list itself
 * and dresses Conduit's projects as Conduit shows them. The rules are conduitWork.ts.
 */
export function usePeople(): People {
  const { projects: shown, hiddenProjectIds } = useWorkHost();
  const { data, mutate } = useProjects();
  const engine = data?.projects;

  // The engine mirrors Conduit's projects when its list is read. One added in Conduit since
  // the last read is missing from it, so read again: once for each such state, never in a loop.
  const asked = useRef("");
  useEffect(() => {
    if (!engine || !missesProject(engine, shown)) return;
    const state = shown.map((project) => project.id).join(" ");
    if (asked.current === state) return;
    asked.current = state;
    void mutate();
  }, [engine, shown, mutate]);

  return useMemo(() => peopleFrom(engine ?? [], shown, hiddenProjectIds), [engine, shown, hiddenProjectIds]);
}
