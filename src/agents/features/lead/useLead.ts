import { routes, type OpenLeadRequest, type OpenLeadResponse } from "@rooms/shared";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSWRConfig } from "swr";
import { sendJson } from "@agents/api/client";
import { useWorkspace } from "@agents/features/workspace/useWorkspace";
import { failureWords, LEAD_OPEN_ROUTE, leadPhase, PENDING, shouldReopen, type LeadPhase, type Step } from "./leadState";

/** What Conduit answers for `lead_endpoint` (src-tauri/src/lib.rs `LeadEndpoint`). */
interface LeadAddresses {
  fleetUrl: string;
  newsUrl: string;
}

/**
 * Opens a project's Lead: asks Conduit for the Lead's two addresses, then hands them to
 * the agents engine, which answers with the conversation to show.
 *
 * The addresses carry the Lead's key. They pass through this function and are kept
 * nowhere: not in state, not in a cache, not in a log. What is remembered is only that
 * they were given.
 *
 * The engine holds its links to Conduit in memory, so one that restarted has lost them.
 * The event stream coming back is the sign of that, and the Lead is opened again then,
 * without clearing the chat on screen.
 */
export function useLead(projectId: string, projectExists: boolean): { phase: LeadPhase; retry: () => void } {
  const { connection } = useWorkspace();
  const { mutate } = useSWRConfig();
  const [addresses, setAddresses] = useState<Step<unknown>>(PENDING);
  const [opened, setOpened] = useState<Step<string>>(PENDING);
  /** Bumped to ask again: by Try again, and when the engine comes back. */
  const [round, setRound] = useState(0);

  const was = useRef(connection);
  useEffect(() => {
    const before = was.current;
    was.current = connection;
    if (shouldReopen(before, connection)) setRound((n) => n + 1);
  }, [connection]);

  useEffect(() => {
    if (!projectExists) return;
    let stale = false;

    void (async () => {
      let given: LeadAddresses;
      try {
        given = await invoke<LeadAddresses>("lead_endpoint", { projectId });
      } catch (cause) {
        if (!stale) setAddresses({ state: "failed", message: failureWords(cause) });
        return;
      }
      if (stale) return;
      setAddresses({ state: "ok", value: true });

      try {
        const body: OpenLeadRequest = { projectId, fleetUrl: given.fleetUrl, newsUrl: given.newsUrl };
        const { conversationId } = await sendJson<OpenLeadResponse>("POST", LEAD_OPEN_ROUTE, body);
        if (stale) return;
        setOpened({ state: "ok", value: conversationId });
        // Opening may have been the engine's first sight of this project and its chat.
        void mutate(routes.projects());
        void mutate(routes.directChats());
      } catch (cause) {
        if (!stale) setOpened({ state: "failed", message: failureWords(cause) });
      }
    })();

    return () => {
      stale = true;
    };
  }, [projectId, projectExists, round, mutate]);

  const retry = useCallback(() => {
    setAddresses(PENDING);
    setOpened(PENDING);
    setRound((n) => n + 1);
  }, []);

  return { phase: leadPhase({ projectExists, addresses, opened }), retry };
}

/**
 * Hands the engine a project's Lead addresses once, outside the Lead's own page: the Work
 * view does this before it hands a task to a Lead, since the engine can only run a Lead's
 * turn after it. The same two calls as the hook above, and the addresses are kept nowhere.
 * Rejects with words fit for the screen.
 */
export async function openLeadLink(projectId: string): Promise<void> {
  try {
    const given = await invoke<LeadAddresses>("lead_endpoint", { projectId });
    const body: OpenLeadRequest = { projectId, fleetUrl: given.fleetUrl, newsUrl: given.newsUrl };
    await sendJson<OpenLeadResponse>("POST", LEAD_OPEN_ROUTE, body);
  } catch (cause) {
    throw new Error(failureWords(cause));
  }
}
