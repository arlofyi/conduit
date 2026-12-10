import {
  routes,
  settingsRoutes,
  type AccountFolderResponse,
  type AddProjectRequest,
  type AddProjectResponse,
  type ProjectResponse,
  type Settings,
  type SettingsPatch,
  type SettingsResponse,
  type AgentResponse,
  type ConnectRequest,
  type ConnectorResponse,
  type CreateProductRequest,
  type CreateRoomRequest,
  type DraftAgentRequest,
  type DraftAgentResponse,
  type HireAgentRequest,
  type DirectChatResponse,
  type DraftResponse,
  type BriefResponse,
  type PersonaResponse,
  type ProductResponse,
  type Project,
  type Room,
  type RoomResponse,
  type SendMessageResponse,
  type SendSessionMessageRequest,
  type StartSessionRequest,
  type StopIdleSessionsResponse,
  type StartSessionResponse,
  type UpdateAgentRequest,
  type UpdateProductRequest,
  type UpdateProjectRequest,
  type UpdateSessionRequest,
  type UiState,
  type UiStateResponse,
} from "@rooms/shared";
import {
  memoryRoutes,
  scheduleRoutes,
  sessionLiveRoutes,
  type AnswerPromptRequest,
  type SessionLiveResponse,
  type SessionModeId,
  type CreateScheduleRequest,
  type Schedule,
  type ScheduleDraft,
  type ScheduleResponse,
  type UpdateScheduleRequest,
} from "@rooms/shared";
import { useCallback } from "react";
import { useSWRConfig } from "swr";
import useSWRMutation from "swr/mutation";
import { editDirectChat, upsertMessage, upsertRoom } from "./cacheUpdates";
import { sendJson } from "./client";

/** Everything the app asks the sidecar to change. */

/**
 * Sends a message. The reply does not come back from this call: it arrives
 * on the event stream, piece by piece.
 */
export function useSendMessage(conversationId: string) {
  const { mutate } = useSWRConfig();

  return useSWRMutation<SendMessageResponse, Error, string, string>(
    routes.messages(conversationId),
    (path, { arg: body }) => sendJson<SendMessageResponse>("POST", path, { body }),
    {
      // The messages cache is edited in place below. Refetching it would race the stream.
      revalidate: false,
      populateCache: false,
      onSuccess: ({ message }) => upsertMessage(mutate, message),
    },
  );
}

export function useStopReply(conversationId: string) {
  return useSWRMutation<void, Error, string>(routes.stop(conversationId), (path) =>
    sendJson<void>("POST", path),
  );
}

/** Has a message answered again: a message of yours by whoever it is for, a lead's reply by that lead. */
export function useRerunMessage(conversationId: string) {
  return useSWRMutation<void, Error, string, string>(
    `${routes.messages(conversationId)}#rerun`,
    (_key, { arg: messageId }) => sendJson<void>("POST", routes.rerun(conversationId, messageId)),
  );
}

/** Returns a function that stores a draft and keeps the cache in step, without refetching. */
export function useSaveDraft(conversationId: string) {
  const { mutate } = useSWRConfig();

  return useCallback(
    (body: string) =>
      mutate<DraftResponse>(
        routes.draft(conversationId),
        sendJson<DraftResponse>("PUT", routes.draft(conversationId), { body }),
        { revalidate: false },
      ),
    [mutate, conversationId],
  );
}

export function useSaveUiState() {
  const { mutate } = useSWRConfig();

  return useCallback(
    (patch: Partial<UiState>) =>
      mutate<UiStateResponse>(
        routes.uiState(),
        sendJson<UiStateResponse>("PATCH", routes.uiState(), patch),
        {
          revalidate: false,
          optimisticData: (current) => ({ uiState: { lastView: null, ...current?.uiState, ...patch } }),
        },
      ),
    [mutate],
  );
}

/** Returns a function that lists a project room in the sidebar, or takes it off. */
export function useSetRoomAdded() {
  const { mutate } = useSWRConfig();

  return useCallback(
    async (conversationId: string, added: boolean) => {
      const { directChat } = await sendJson<DirectChatResponse>("PATCH", routes.directChat(conversationId), {
        added,
      });
      editDirectChat(mutate, conversationId, directChat);
    },
    [mutate],
  );
}

/**
 * Creates a common room, or changes one when given its id. Either way the
 * sidecar answers with the room as it now stands, which goes into the cache.
 */
export function useSaveRoom(roomId: string | null) {
  const { mutate } = useSWRConfig();

  return useSWRMutation<Room, Error, string, CreateRoomRequest>(
    `${routes.rooms()}#save`,
    async (_key, { arg }) => {
      const { room } = roomId
        ? await sendJson<RoomResponse>("PATCH", routes.room(roomId), arg)
        : await sendJson<RoomResponse>("POST", routes.rooms(), arg);
      return room;
    },
    { onSuccess: (room) => upsertRoom(mutate, room) },
  );
}

/**
 * Sends a message into a Conduit session, as if you had typed it there and
 * pressed Enter. The reply shows up when the session's transcript is next read,
 * so that read is brought forward instead of waiting out the poll.
 */
export function useSendSessionMessage(sessionId: string) {
  const { mutate } = useSWRConfig();

  return useSWRMutation<void, Error, string, SendSessionMessageRequest>(
    routes.sessionMessage(sessionId),
    (path, { arg: message }) => sendJson<void>("POST", path, message),
    {
      onSuccess: () => {
        // Claude writes your message to its transcript a moment after it receives it.
        setTimeout(() => void mutate(routes.sessionTranscript(sessionId)), 600);
      },
    },
  );
}

/** Sends raw keystrokes to a session's terminal. Not a hook: it is called from xterm's key handler. */
export function sendSessionInput(sessionId: string, data: string): Promise<void> {
  return sendJson<void>("POST", routes.sessionInput(sessionId), { data });
}

/** Saves your edit of a persona. From then on it is what the gate reads for that agent. */
export function useSavePersona(projectId: string) {
  return useSWRMutation<PersonaResponse, Error, string, string>(
    routes.persona(projectId),
    (path, { arg: body }) => sendJson<PersonaResponse>("PUT", path, { body }),
    // The answer is the saved persona, so it goes straight into the cache the view reads.
    { populateCache: true, revalidate: false },
  );
}

/**
 * Your edit of a lead's brief, what you tell it beside the brief, and having it written
 * again. Each answers with the brief as it now stands, which goes straight into the cache
 * the brief dialog reads.
 */
export function useSaveBrief(projectId: string) {
  return useSWRMutation<BriefResponse, Error, string, string>(
    routes.brief(projectId),
    (path, { arg: body }) => sendJson<BriefResponse>("PUT", path, { body }),
    { populateCache: true, revalidate: false },
  );
}

export function useSaveBriefNotes(projectId: string) {
  return useSWRMutation<BriefResponse, Error, string, string>(
    routes.brief(projectId),
    (_path, { arg: body }) => sendJson<BriefResponse>("PUT", routes.briefNotes(projectId), { body }),
    { populateCache: true, revalidate: false },
  );
}

export function useRefreshBrief(projectId: string) {
  return useSWRMutation<BriefResponse, Error, string>(
    routes.brief(projectId),
    () => sendJson<BriefResponse>("POST", routes.briefRefresh(projectId)),
    { populateCache: true, revalidate: false },
  );
}

// ---- Hired agents ----

/** Asks for a first draft of a new agent's instructions and persona. Nothing is stored. */
export function useDraftAgent() {
  return useSWRMutation<DraftAgentResponse, Error, string, DraftAgentRequest>(
    routes.agentDraft(),
    (path, { arg }) => sendJson<DraftAgentResponse>("POST", path, arg),
  );
}

/** Everyone you can talk to changed: the list of them, and the rooms they have. */
function useRefreshPeople() {
  const { mutate } = useSWRConfig();
  return useCallback(
    () => Promise.all([mutate(routes.projects()), mutate(routes.directChats()), mutate(routes.rooms())]),
    [mutate],
  );
}

/** Hires an agent. Resolves once the sidebar's lists include it, so it can be opened straight away. */
export function useHireAgent() {
  const refreshPeople = useRefreshPeople();

  return useSWRMutation<AgentResponse, Error, string, HireAgentRequest>(routes.agents(), async (path, { arg }) => {
    const hired = await sendJson<AgentResponse>("POST", path, arg);
    await refreshPeople();
    return hired;
  });
}

/** Replaces what a hired agent has written down for itself. */
export function useSaveNotes(agentId: string) {
  return useSWRMutation<AgentResponse, Error, string, string>(
    routes.agent(agentId),
    (path, { arg: notes }) => sendJson<AgentResponse>("PATCH", path, { notes } satisfies UpdateAgentRequest),
    { populateCache: true, revalidate: false },
  );
}

export function useSaveInstructions(agentId: string) {
  return useSWRMutation<AgentResponse, Error, string, string>(
    routes.agent(agentId),
    (path, { arg: instructions }) => sendJson<AgentResponse>("PATCH", path, { instructions }),
    { populateCache: true, revalidate: false },
  );
}

/** Lets an agent go. It leaves the sidebar and every room. Its messages stay. */
export function useDismissAgent(agentId: string) {
  const refreshPeople = useRefreshPeople();

  return useSWRMutation<void, Error, string>(`${routes.agent(agentId)}#dismiss`, async () => {
    await sendJson<void>("DELETE", routes.agent(agentId));
    await refreshPeople();
  });
}

// ---- Connectors ----

/**
 * Connects a service. Resolves once the sidebar's lists include it. It may
 * still be waiting for you to sign in: your browser has been opened for that.
 */
export function useConnect() {
  const refreshPeople = useRefreshPeople();
  const { mutate } = useSWRConfig();

  return useSWRMutation<ConnectorResponse, Error, string, ConnectRequest>(routes.connectors() + "#connect", async (_key, { arg }) => {
    const connected = await sendJson<ConnectorResponse>("POST", routes.connectors(), arg);
    await Promise.all([refreshPeople(), mutate(routes.connectors())]);
    return connected;
  });
}

/** Opens, in your browser, the page where a service's token is made. The app's own window cannot open links. */
export function openTokenPage(catalogId: string): Promise<void> {
  return sendJson<void>("POST", routes.connectorTokenPage(catalogId));
}

/** One thing done to a connector that changes how it stands: signing in again, or asking it what it can do. */
function useConnectorAction(path: string) {
  const { mutate } = useSWRConfig();

  return useSWRMutation<ConnectorResponse, Error, string>(path, async (key) => {
    const result = await sendJson<ConnectorResponse>("POST", key);
    await mutate(routes.connectors());
    return result;
  });
}

/** Opens the service's sign-in page in your browser again. */
export const useSignIn = (connectorId: string) => useConnectorAction(routes.connectorSignIn(connectorId));

/** Asks the service again what it can do. */
export const useCheckConnector = (connectorId: string) => useConnectorAction(routes.connectorCheck(connectorId));

/** Disconnects a service. It leaves the sidebar and every room, and its sign-in is forgotten. What it said stays. */
export function useDisconnect(connectorId: string) {
  const refreshPeople = useRefreshPeople();
  const { mutate } = useSWRConfig();

  return useSWRMutation<void, Error, string>(`${routes.connector(connectorId)}#disconnect`, async () => {
    await sendJson<void>("DELETE", routes.connector(connectorId));
    await Promise.all([refreshPeople(), mutate(routes.connectors())]);
  });
}

// ---- Products ----

/**
 * Makes a product, or changes one when given its id. Resolves once the
 * sidebar's lists include the change, so the product can be opened straight away.
 */
export function useSaveProduct(productId: string | null) {
  const refreshPeople = useRefreshPeople();

  return useSWRMutation<Project, Error, string, CreateProductRequest>(
    `${routes.products()}#save`,
    async (_key, { arg }) => {
      const { product } = productId
        ? await sendJson<ProductResponse>("PATCH", routes.product(productId), { name: arg.name, repoIds: arg.repoIds })
        : await sendJson<ProductResponse>("POST", routes.products(), arg);

      await refreshPeople();
      return product;
    },
  );
}

/** Gives a product another color. */
export function useRecolorProduct(productId: string) {
  const refreshPeople = useRefreshPeople();

  return useSWRMutation<void, Error, string, string>(`${routes.product(productId)}#recolor`, async (_key, { arg: color }) => {
    await sendJson<ProductResponse>("PATCH", routes.product(productId), { color } satisfies UpdateProductRequest);
    await refreshPeople();
  });
}

/** Takes a product apart. Its repos stand on their own again. What was said in its room stays. */
export function useRemoveProduct(productId: string) {
  const refreshPeople = useRefreshPeople();

  return useSWRMutation<void, Error, string>(`${routes.product(productId)}#remove`, async () => {
    await sendJson<void>("DELETE", routes.product(productId));
    await refreshPeople();
  });
}

// ---- Settings ----

/** Lays a patch over settings the way the sidecar will, so the screen can show the change before it is saved. */
function patched(settings: Settings, patch: SettingsPatch): Settings {
  const next = { ...settings } as Record<string, object>;
  for (const [group, change] of Object.entries(patch)) next[group] = { ...next[group], ...change };
  return next as unknown as Settings;
}

/**
 * Changes some settings. The change shows at once and is undone if the
 * sidecar refuses it, in which case the returned promise rejects with why.
 */
export function useSaveSettings() {
  const { mutate } = useSWRConfig();

  return useCallback(
    async (patch: SettingsPatch): Promise<void> => {
      await mutate<SettingsResponse>(
        settingsRoutes.settings(),
        sendJson<SettingsResponse>("PATCH", settingsRoutes.settings(), patch),
        {
          revalidate: false,
          rollbackOnError: true,
          optimisticData: (current) => (current ? { settings: patched(current.settings, patch) } : (current as never)),
        },
      );
    },
    [mutate],
  );
}

/** Asks the sidecar what a typed folder is, before an account is saved with it. */
export function checkAccountFolder(path: string): Promise<AccountFolderResponse> {
  return sendJson<AccountFolderResponse>("POST", settingsRoutes.accountFolder(), { path });
}

/** Opens Rooms' data folder in Finder. */
export function revealDataFolder(): Promise<void> {
  return sendJson<void>("POST", settingsRoutes.revealDataFolder());
}

// ---- Sessions ----

/** Starts a session on a project. It shows up in the project's list a moment later, by a live event. */
export const startSession = (session: StartSessionRequest) =>
  sendJson<StartSessionResponse>("POST", routes.sessions(), session);

/** Closes a session's terminal. Its conversation is kept, and it can be resumed. */
export const stopSession = (sessionId: string) => sendJson<void>("POST", routes.sessionStop(sessionId));

export const resumeSession = (sessionId: string) => sendJson<void>("POST", routes.sessionResume(sessionId));

/** Renames a session, or pins it so it is never stopped for being idle. */
export const updateSession = (sessionId: string, changes: UpdateSessionRequest) =>
  sendJson<void>("PATCH", routes.session(sessionId), changes);

/** Stops a session and forgets it. With `removeWorktree`, the folder it worked in goes too. Its branch is kept. */
export const removeSession = (sessionId: string, removeWorktree: boolean) =>
  sendJson<void>("DELETE", `${routes.session(sessionId)}${removeWorktree ? "?worktree=remove" : ""}`);

// ---- Projects you add here ----

/** Adds a folder on this Mac as a project. Its room is in the sidebar by the time this resolves. */
export function useAddProject() {
  const refreshPeople = useRefreshPeople();

  return useSWRMutation<AddProjectResponse, Error, string, AddProjectRequest>(
    `${routes.projects()}#add`,
    async (_key, { arg }) => {
      const added = await sendJson<AddProjectResponse>("POST", routes.projects(), arg);
      await refreshPeople();
      return added;
    },
  );
}

/**
 * Renames or recolors a project. One mirrored from Conduit keeps the change
 * here and is left as it was in Conduit.
 */
export function useUpdateProject(projectId: string) {
  const refreshPeople = useRefreshPeople();

  return useSWRMutation<void, Error, string, UpdateProjectRequest>(`${routes.project(projectId)}#update`, async (_key, { arg }) => {
    await sendJson<ProjectResponse>("PATCH", routes.project(projectId), arg);
    await refreshPeople();
  });
}

/** Stops a project's sessions that are done or idle with nothing left running. Resolves to how many. */
export const stopIdleSessions = async (projectId: string) =>
  (await sendJson<StopIdleSessionsResponse>("POST", routes.projectStopIdle(projectId))).stopped;

/** Takes a project out of Rooms. Nothing in its folder is touched, and what was said stays. */
export function useRemoveProject(projectId: string) {
  const refreshPeople = useRefreshPeople();

  return useSWRMutation<void, Error, string>(`${routes.project(projectId)}#remove`, async () => {
    await sendJson<void>("DELETE", routes.project(projectId));
    await refreshPeople();
  });
}

/** Stops the turn a session's agent is on, as Escape does in its terminal. The session stays open. */
export const interruptSession = (sessionId: string) => sendJson<void>("POST", routes.sessionInterrupt(sessionId));

// ---- Schedules ----
// Every change is announced by the sidecar ("schedules.changed"), and the lists read again on that.

/** Makes a schedule for an agent, or with `scheduleId` changes that one. */
export function useSaveSchedule(agentId: string, scheduleId: string | null) {
  return useSWRMutation<Schedule, Error, string, ScheduleDraft>(`${scheduleRoutes.allSchedules()}#save`, async (_key, { arg }) => {
    const { schedule } = scheduleId
      ? await sendJson<ScheduleResponse>("PATCH", scheduleRoutes.schedule(scheduleId), arg satisfies UpdateScheduleRequest)
      : await sendJson<ScheduleResponse>("POST", scheduleRoutes.allSchedules(), { agentId, ...arg } satisfies CreateScheduleRequest);
    return schedule;
  });
}

export function useRemoveSchedule(scheduleId: string) {
  return useSWRMutation<void, Error, string>(`${scheduleRoutes.schedule(scheduleId)}#remove`, () =>
    sendJson<void>("DELETE", scheduleRoutes.schedule(scheduleId)),
  );
}

/** Pauses a schedule, or brings it back. Back, it counts from now. */
export function usePauseSchedule(scheduleId: string) {
  return useSWRMutation<ScheduleResponse, Error, string, boolean>(`${scheduleRoutes.schedule(scheduleId)}#pause`, (_key, { arg: enabled }) =>
    sendJson<ScheduleResponse>("PATCH", scheduleRoutes.schedule(scheduleId), { enabled } satisfies UpdateScheduleRequest),
  );
}

/** Runs a schedule now. Resolves once the agent has been woken, not once it has finished. */
export function useRunSchedule(scheduleId: string) {
  return useSWRMutation<ScheduleResponse, Error, string>(scheduleRoutes.scheduleRun(scheduleId), (path) =>
    sendJson<ScheduleResponse>("POST", path),
  );
}

/** Marks one thing an agent holds true as wrong. It stays on record as once believed. */
export function useRetractClaim(agentId: string, claimId: string) {
  const { mutate } = useSWRConfig();

  return useSWRMutation<void, Error, string>(memoryRoutes.agentMemoryRetract(agentId, claimId), async (path) => {
    await sendJson<void>("POST", path);
    // Read again here too, so the claim leaves the list even if the event stream is down.
    await mutate(memoryRoutes.agentMemory(agentId));
  });
}

// ---- A session's prompt and mode ----

/**
 * Answers the prompt a session has stopped on, then reads its screen again
 * so the prompt leaves at once instead of at the next poll.
 */
export function useAnswerPrompt(sessionId: string) {
  const { mutate } = useSWRConfig();

  return useSWRMutation<void, Error, string, AnswerPromptRequest>(sessionLiveRoutes.sessionAnswer(sessionId), async (path, { arg }) => {
    await sendJson<void>("POST", path, arg);
    await mutate(sessionLiveRoutes.sessionLive(sessionId));
  });
}

/** Switches the mode a session is in. The new mode goes straight into the cache the picker reads. */
export function useSetSessionMode(sessionId: string) {
  const { mutate } = useSWRConfig();

  return useSWRMutation<void, Error, string, SessionModeId>(sessionLiveRoutes.sessionMode(sessionId), async (path, { arg: mode }) => {
    const settled = await sendJson<SessionLiveResponse>("POST", path, { mode });
    await mutate(sessionLiveRoutes.sessionLive(sessionId), settled, { revalidate: false });
  });
}
