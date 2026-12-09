import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { Dropdown } from "./Dropdown";
import { Switch } from "./ui";
import {
  chatAgentName,
  chatAgentOf,
  chipLabel,
  effortChoices,
  emptyScope,
  mcpRows,
  modelChoices,
  offersMcps,
  projectsInScope,
  scopeIsEverything,
  scopeLabel,
  toggleMcp,
  toggleScopeProfile,
  toggleScopeProject,
  type ChatOptionLists,
} from "../rootChatOptions";

/**
 * The composer chip, as a button: it names the room's real agent and opens what the room
 * can be set to. Until this existed a room's agent, model, effort, research, MCP servers
 * and scope could only be set from a phone, and the chip said "claude" whatever ran it.
 */
export function RoomOptionsChip({ chatId, empty }: { chatId: string; empty: boolean }) {
  const chat = useStore((s) => s.rootChats.find((c) => c.id === chatId));
  const [open, setOpen] = useState(false);
  if (!chat) return null;
  return (
    <>
      <button
        type="button"
        className="hq-chip hq-chip-btn"
        title="Room options: agent, model, effort, research, MCP servers, projects"
        onClick={() => setOpen(true)}
      >
        {chipLabel(chat)}
      </button>
      {open && <RoomOptionsDialog chatId={chatId} empty={empty} onClose={() => setOpen(false)} />}
    </>
  );
}

function RoomOptionsDialog({
  chatId,
  empty,
  onClose,
}: {
  chatId: string;
  empty: boolean;
  onClose: () => void;
}) {
  const chat = useStore((s) => s.rootChats.find((c) => c.id === chatId));
  const projects = useStore((s) => s.projects);
  const profiles = useStore((s) => s.profiles);
  const agents = useStore((s) => s.agents);
  const setSettings = useStore((s) => s.setRootChatSettings);
  const setScope = useStore((s) => s.setRootChatScope);
  const addRootChat = useStore((s) => s.addRootChat);
  const removeRootChat = useStore((s) => s.removeRootChat);

  // null = still reading; "failed" = Rust did not answer. Either way the room's own values
  // still show, and a value already set keeps its row (`modelChoices`).
  const [lists, setLists] = useState<ChatOptionLists | null | "failed">(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    invoke<ChatOptionLists>("root_chat_options_list", { chatId })
      .then((l) => live && setLists(l))
      .catch(() => live && setLists("failed"));
    return () => {
      live = false;
    };
  }, [chatId]);

  if (!chat) return null;
  const agent = chatAgentOf(chat);
  const known = lists && lists !== "failed" ? lists : null;
  const knownProfileIds = new Set(profiles.map((p) => p.id));
  const inScope = projectsInScope(chat.scope, projects, knownProfileIds);

  const apply = async (patch: Parameters<typeof setSettings>[1]) => {
    setError(await setSettings(chatId, patch));
  };
  const applyScope = async (scope: Parameters<typeof setScope>[1]) => {
    setError((await setScope(chatId, scope)) ? null : "The room's projects could not be saved.");
  };

  // The agent is fixed when a room is made (its history lives in that agent's own store).
  // An empty room has no history to orphan, so it is replaced by a fresh one instead.
  const agyFound = agents?.find((a) => a.id === "antigravity")?.found ?? false;
  const changeAgent = async (next: string) => {
    if (next === agent) return;
    onClose();
    await addRootChat(next);
    await removeRootChat(chatId);
  };

  const servers = mcpRows(known, chat.mcps);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog product-dialog room-options"
        role="dialog"
        aria-modal="true"
        aria-label="Room options"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <div className="dialog-title">Room options</div>

        <div className="dialog-label">Agent</div>
        {empty ? (
          <Dropdown
            className="dd-fill"
            value={agent}
            options={[
              { value: "claude", label: "Claude" },
              {
                value: "antigravity",
                label: agyFound ? "Antigravity" : "Antigravity (not installed)",
                disabled: !agyFound && agent !== "antigravity",
              },
            ]}
            onChange={(v) => void changeAgent(v)}
          />
        ) : (
          <div className="product-dialog-empty">
            {chatAgentName(chat)}. A room keeps the agent it started with; make a new room to use
            another.
          </div>
        )}

        <div className="dialog-label product-dialog-list-label">Model</div>
        <Dropdown
          className="dd-fill"
          value={chat.model ?? ""}
          options={modelChoices(known, agent, chat.model)}
          onChange={(v) => void apply({ model: v })}
        />

        <div className="dialog-label product-dialog-list-label">Effort</div>
        <Dropdown
          className="dd-fill"
          value={chat.effort ?? ""}
          options={effortChoices(known, agent, chat.effort)}
          onChange={(v) => void apply({ effort: v })}
        />

        <label className="product-dialog-row" htmlFor="room-research">
          <Switch
            id="room-research"
            checked={!!chat.research}
            onChange={(on) => void apply({ research: on })}
          />
          <span className="name">Deep research</span>
          <span className="product-dialog-other">effort at least high</span>
        </label>

        {offersMcps(agent) && (
          <>
            <div className="dialog-label product-dialog-list-label">Your MCP servers</div>
            {lists === null ? (
              <div className="product-dialog-empty">Reading your servers</div>
            ) : lists === "failed" ? (
              <div className="product-dialog-empty">Your servers could not be read.</div>
            ) : servers.length === 0 ? (
              <div className="product-dialog-empty">
                None. A room can use the servers added to Claude for every project.
              </div>
            ) : (
              <div className="product-dialog-list">
                {servers.map((m) => (
                  <label key={m.name} className="product-dialog-row">
                    <input
                      type="checkbox"
                      checked={m.on}
                      onChange={() => void apply({ mcps: toggleMcp(known, chat.mcps, m.name) })}
                    />
                    <span className="name">{m.name}</span>
                    {!m.known && <span className="product-dialog-other">no longer installed</span>}
                  </label>
                ))}
              </div>
            )}
          </>
        )}

        <div className="dialog-label product-dialog-list-label">Projects it can see</div>
        <Dropdown
          className="dd-fill"
          value={scopeIsEverything(chat.scope) ? "all" : "chosen"}
          options={[
            { value: "all", label: "Every project" },
            { value: "chosen", label: `Chosen (${scopeLabel(chat.scope ?? emptyScope(), inScope)})` },
          ]}
          onChange={(v) => void applyScope(v === "all" ? null : (chat.scope ?? emptyScope()))}
        />
        {!scopeIsEverything(chat.scope) && chat.scope && (
          <div className="product-dialog-list">
            {[{ id: null as string | null, name: "Default profile" }, ...profiles.map((p) => ({ id: p.id as string | null, name: `${p.name} profile` }))]
              .map((p) => (
                <label key={p.id ?? "default"} className="product-dialog-row">
                  <input
                    type="checkbox"
                    checked={chat.scope!.profiles.includes(p.id)}
                    onChange={() => void applyScope(toggleScopeProfile(chat.scope!, p.id))}
                  />
                  <span className="name">{p.name}</span>
                  <span className="product-dialog-other">all its projects</span>
                </label>
              ))}
            {projects.map((p) => (
              <label key={p.id} className="product-dialog-row">
                <input
                  type="checkbox"
                  checked={chat.scope!.projects.includes(p.id)}
                  onChange={() => void applyScope(toggleScopeProject(chat.scope!, p.id))}
                />
                <span className="name">{p.name}</span>
              </label>
            ))}
          </div>
        )}
        {!scopeIsEverything(chat.scope) && inScope === 0 && (
          <div className="product-dialog-empty">Nothing is ticked, so this room sees no project.</div>
        )}

        {error && (
          <div className="product-dialog-empty" role="alert">
            Not saved: {error}
          </div>
        )}
        <div className="product-dialog-empty">Changes apply from the next message.</div>
        <div className="dialog-actions">
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
