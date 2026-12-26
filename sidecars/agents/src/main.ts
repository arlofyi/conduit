import { join } from "node:path";
import { createChannelService } from "./chat/channelService";
import { createVaultDocs, memoryCaller, readVaultEndpoint } from "./conduit/vaultDocs";
import { setPromptsHost } from "./leads/prompts";
import { createConversationBus } from "./chat/conversationBus";
import { createDirectChatService } from "./chat/directChatService";
import { readConduitProjects } from "./conduit/readProjects";
import { createLeadLinks, createLeadOf } from "./leads/conduitLead";
import { createLeadNewsPoller, fetchNews } from "./leads/leadNews";
import { listDirectChats } from "./store/directChats";
import { getProject } from "./store/projects";
import { createLeadTurns } from "./chat/leadTurns";
import { conduitSessionStarter } from "./conduit/startSession";
import { routes, YOU } from "@rooms/shared";
import { loadConfig } from "./config";
import { openInBrowser } from "./openInBrowser";
import { availabilityHere, browserReady } from "./browser/availability";
import { createInAppBrowser } from "./browser/browser";
import { hostWords } from "./conduit/hostWords";
import { createConnectors } from "./connectors/connectors";
import { loadPassThroughSecret } from "./connectors/passThrough";
import { loadPageSecret } from "./http/routes/artifactPages";
import { createSecrets } from "./connectors/secrets";
import { readTools } from "./connectors/service";
import { createSignIns } from "./connectors/signIn";
import { createDocs } from "./docs/docs";
import { createApp, listen } from "./http/server";
import { createTerminalStreams } from "./http/terminalStreams";
import { createSqliteLedger } from "./ledger/sqliteLedger";
import { createAccessOf, type DeniedIn } from "./leads/access";
import { createAgentSdkRuntime } from "./leads/agentSdkRuntime";
import { createAppTools } from "./leads/appTools";
import { createBriefs } from "./leads/briefs";
import type { Gate } from "./leads/gate";
import { createJevGate } from "./leads/jevGate";
import { createOllamaGate } from "./leads/ollamaGate";
import { createPersonas } from "./leads/personas";
import { newToken, removeRuntimeFile, writeRuntimeFile } from "./runtimeFile";
import { createSettings } from "./settings/settings";
import { createSessionWatcher, type SessionWatcher } from "./sessions/sessionWatch";
import { sessionEnv } from "./sessions/agents";
import { onLedger } from "./conduit/ledgerMemory";
import { createAgentMemory } from "./memory/agentMemory";
import { extractorChat, ollamaEmbed } from "./memory/models";
import { createScheduler } from "./schedules/scheduler";
import { createHostedSessions } from "./sessions/hosted";
import { writeHostFiles } from "./sessions/hostFiles";
import { createLiveTerminals } from "./sessions/liveTerminal";
import { createSessions } from "./sessions/sessions";
import { createTerminals } from "./sessions/terminal";
import { CONDUIT_SOCKET, conduitSessionName, createTmux } from "./sessions/tmux";
import { getConnector } from "./store/connectors";
import { openDb } from "./store/db";
import { getHiredAgent } from "./store/hiredAgents";
import { closeInterruptedMessages } from "./store/messages";
import { createWork, sessionNameOf } from "./work/work";

/**
 * The sidecar: the Node process behind the desktop app. It owns the database,
 * the project ledger and every lead wake. The app only ever talks to it over
 * HTTP, so this file is the whole wiring diagram.
 */
async function main(): Promise<void> {
  const config = loadConfig();

  const db = openDb(config.dataDir);
  const interrupted = closeInterruptedMessages(db);
  if (interrupted > 0) console.log(`[sidecar] closed ${interrupted} unfinished replies left by the last quit`);

  const ledger = createSqliteLedger(db);
  const runtime = createAgentSdkRuntime({ claudePath: config.claudePath });
  const bus = createConversationBus();
  const settings = createSettings({ db, bus });
  // Inside Conduit a private session's worktree is read by nobody here: not for a reply,
  // an answer to another agent, a brief or a persona (leads/access.ts). Asked afresh
  // each time, because a session can be made private between two messages.
  const deniedIn: DeniedIn | undefined = config.embedded
    ? async (repo) => {
        const projects = await readConduitProjects(config.conduitDataDir).catch(() => null);
        if (!projects) return null;
        return projects.find((candidate) => candidate.id === repo.id)?.deniedPaths ?? [];
      }
    : undefined;
  const briefs = createBriefs({ db, ledger, runtime, deniedIn });

  const secrets = createSecrets(config.dataDir);
  const signIns = createSignIns({
    secrets,
    // A service sends your browser back here once you have signed in. It never leaves this Mac.
    redirectUrl: `http://127.0.0.1:${config.port}${routes.connectorSignedIn()}`,
    connectorOf: (connectorId) => getConnector(db, connectorId),
    appName: hostWords(config.embedded).app,
  });
  // What agents are told follows where they run (leads/prompts.ts).
  setPromptsHost(config.embedded);
  const connectors = createConnectors({ db, ledger, secrets, signIns, readTools, openInBrowser, words: hostWords(config.embedded) });
  const accessOf = createAccessOf(db, connectors, deniedIn);

  // The watcher needs the turns, and the turns need the tools that arm the watcher. So the tools are
  // handed a way to reach it, and it is made once the turns exist.
  let watcher: SessionWatcher | undefined;

  // Sessions: the ones Rooms hosts in its own tmux server, and the ones it reads from Conduit's.
  const hostFiles = writeHostFiles(config.dataDir);
  const roomsTmux = createTmux(config.tmuxSocket, { config: hostFiles.tmuxConfig, env: sessionEnv() });
  const ownName = (sessionId: string) => sessionId;
  const hosted = createHostedSessions({
    db,
    tmux: roomsTmux,
    files: hostFiles,
    settings: settings.read,
    port: config.port,
    onChange: () => bus.signal("sessions.changed"),
  });
  const live = createLiveTerminals(roomsTmux, ownName);
  const sessions = createSessions({
    hosted,
    conduitDataDir: config.conduitDataDir,
    startInConduit: conduitSessionStarter(config.conduitDataDir),
    terminals: {
      rooms: createTerminals(roomsTmux, ownName),
      conduit: createTerminals(createTmux(CONDUIT_SOCKET), conduitSessionName),
    },
    settings: settings.read,
  });

  // Inside Conduit a project's chat is its Lead's once Conduit has handed over that
  // project's addresses (POST /leads/open). Outside it there are none, so this is never one.
  const leadLinks = createLeadLinks();
  const leadOf = config.embedded
    ? createLeadOf({ links: leadLinks, conduitProjects: () => readConduitProjects(config.conduitDataDir).catch(() => []) })
    : undefined;

  // The tracker hands tasks to agents through the turns, which are made further down.
  const work = createWork({
    db,
    bus,
    turns: { run: (turn) => turns.run(turn), isBusy: (conversationId) => turns.isBusy(conversationId) },
    // A task's session works on a branch of its own. Started in Conduit it gives back no id, and the task is not tied to one.
    startTaskSession: async (task, project, brief) => {
      const started = await sessions.start({
        project,
        name: sessionNameOf(task),
        brief,
        ownBranch: true,
        startedBy: YOU,
      });
      return started.id;
    },
    // Inside Conduit a task handed to a project goes to its Lead, through Conduit's fleet server.
    conduitLead: leadOf ? { linked: (projectId) => leadLinks.get(projectId) !== null, of: leadOf } : undefined,
  });

  const docs = createDocs({ db, bus });

  // Inside Conduit, hired agents' memory moves onto Conduit's ledger once Conduit has
  // imported it (README: "Hired agents' memory").
  const onConduitLedger = () => config.embedded && readVaultEndpoint(config.conduitDataDir)?.hiredMemory === "ledger";
  const door = memoryCaller(config.conduitDataDir);
  const ogmMemory = createAgentMemory({
    db,
    bus,
    dataDir: config.dataDir,
    chat: extractorChat(runtime),
    embed: ollamaEmbed(config.memory),
    embedModel: config.memory.embedModel,
    elsewhere: config.embedded
      ? {
          on: onConduitLedger,
          ingest: (agent, sources) => {
            door(agent.id, "memory_ingest", { sources }).catch((error) =>
              console.error(`[sidecar] ${agent.handle} did not remember an exchange:`, error),
            );
          },
        }
      : undefined,
  });
  const memory = config.embedded ? onLedger(ogmMemory, door, onConduitLedger) : ogmMemory;
  const stopRemembering = memory.start();

  // Making it starts nothing; a browser only opens when a tool or a route asks, and
  // neither does unless Chrome and its driver library are both on this computer.
  const browserLibDir = join(config.dataDir, "browser-lib");
  // Where the compiled engine loads the library from (runtime/browserLib.ts).
  process.env.CONDUIT_BROWSER_LIB ??= browserLibDir;
  const browserAvailability = () => availabilityHere(browserLibDir);
  const browser = createInAppBrowser({ dataDir: config.dataDir, notice: bus.notice });

  const appTools = createAppTools({
    db,
    ledger,
    runtime,
    briefs,
    accessOf,
    bus,
    sessions,
    watchSession: (watch) => watcher?.watch(watch),
    work,
    docs,
    memory,
    browser,
    browserAvailable: () => browserReady(browserAvailability()),
    embedded: config.embedded,
    vault: config.embedded ? createVaultDocs(config.conduitDataDir) : undefined,
  });
  const turns = createLeadTurns({ db, ledger, runtime, briefs, accessOf, appTools, bus });
  watcher = createSessionWatcher({ db, turns, sessions });
  // Inside Conduit nothing here hosts or watches a session (config.ts `embedded`), so
  // neither timer runs: no tool can arm the watcher, and there are no sessions to idle.
  const stopWatching = config.embedded ? () => undefined : watcher.start();

  const idleCheck = config.embedded
    ? undefined
    : setInterval(() => {
        hosted.stopIdle().catch((error) => console.error("[sidecar] could not check for idle sessions:", error));
      }, IDLE_CHECK_MS);

  const scheduler = createScheduler({ db, bus, turns });
  const stopSchedules = scheduler.start();

  const directChats = createDirectChatService({ db, bus, turns, leadOf });

  // News of the sessions a Lead is driving, asked of Conduit (leads/leadNews.ts).
  const leadChat = (projectId: string) => {
    const project = getProject(db, projectId);
    const chat = listDirectChats(db).find((candidate) => candidate.projectId === projectId);
    return project && chat ? { project, chat } : null;
  };
  const leadNews = createLeadNewsPoller({
    links: leadLinks,
    fetchNews,
    isBusy: (projectId) => {
      const lead = leadChat(projectId);
      return lead ? directChats.isBusy(lead.chat) : false;
    },
    wake: async (projectId, items) => {
      const lead = leadChat(projectId);
      if (lead) await directChats.report(lead.chat, lead.project, items);
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  const personas = createPersonas({
    db,
    ledger,
    runtime,
    briefs,
    instructionsOf: (projectId) => getHiredAgent(db, projectId)?.instructions ?? null,
    deniedIn,
  });

  // Jev when its key is set: built for classifying, and faster. Otherwise the local model.
  const gate = config.gate.jevKey ? createJevGate(config.gate.jevKey) : createOllamaGate(config.gate);
  const gateName = config.gate.jevKey ? "Jev" : config.gate.model;
  const channels = createChannelService({ db, ledger, bus, turns, gate, personas });
  // The gate serves rooms with several leads, which Conduit does not show. Its warm-up
  // calls Ollama at boot, so inside Conduit it is skipped.
  if (!config.embedded) void warmGate(gate, gateName);

  const token = newToken();
  const app = createApp({ passThroughSecret: loadPassThroughSecret(config.dataDir), pageSecret: loadPageSecret(config.dataDir), config, db, ledger, runtime, bus, directChats, channels, personas, briefs, connectors, work, docs, scheduler, memory, browser, browserAvailability, settings, sessions, hosted, live, terminalStreams: createTerminalStreams(live), leadLinks, watchLeadNews: (projectId) => leadNews.watch(projectId), token, toolsToken: hostFiles.toolsToken });
  const server = await listen(app, config.port);

  writeRuntimeFile(config.dataDir, { port: config.port, token, pid: process.pid });
  console.log(`[sidecar] listening on 127.0.0.1:${config.port}, leads sign in with ${config.leadAuth}`);

  const shutdown = () => {
    stopWatching();
    stopSchedules();
    leadNews.stop();
    stopRemembering();
    void browser.stop();
    clearInterval(idleCheck);
    clearInterval(parentCheck);
    removeRuntimeFile(config.dataDir);
    server.close();
    db.close();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  // Conduit stops this when it quits. This is the second, independent path: if Conduit
  // is killed and never gets to, the sidecar notices its parent is gone and stops itself,
  // so an agent never keeps running on a schedule behind an app that is not there.
  const parentPid = config.parentPid;
  const parentCheck =
    parentPid === null
      ? undefined
      : setInterval(() => {
          if (!isAlive(parentPid)) {
            console.log("[sidecar] Conduit is gone, stopping");
            shutdown();
          }
        }, PARENT_CHECK_MS);
}

/** How often an embedded sidecar looks for the app that started it. */
const PARENT_CHECK_MS = 2_000;

/** Signal 0 sends nothing; it only says whether the process is there to be signalled. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, and is someone else's. Only "no such process" means gone.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** How often sessions are looked at for having sat idle too long. */
const IDLE_CHECK_MS = 60_000;

/**
 * Loads the gate's model into memory at boot. The first call to a cold model
 * takes several seconds, and that wait should not land on your first message.
 */
async function warmGate(gate: Gate, name: string): Promise<void> {
  const project = { id: "warm", kind: "project" as const, handle: "warm", displayName: "Warm", repoPath: "/", productId: null, color: "" };
  const { unavailable, reason, latencyMs } = await gate.decide({
    roomName: "warm-up",
    members: [{ project, persona: null }],
    recent: [],
    message: "hello",
  });

  console.log(
    unavailable
      ? `[sidecar] gate (${name}) is not reachable: ${reason}. Untagged messages will ask you to use @.`
      : `[sidecar] gate (${name}) is ready, warmed in ${latencyMs}ms`,
  );
}

main().catch((error) => {
  console.error("[sidecar] failed to start:", error);
  process.exit(1);
});
