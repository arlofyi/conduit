import { explain } from "../tell";
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { desktopOs, revealLabel } from "../platform";
import { useStore } from "../store";
import { ago, writeLine, type AgentWrite } from "../docs/agentAccess";
import { accessSummary, NO_ACCESS, projectAllowed, pruned, readAccess, withAllProjects, withProject, type AccessLevel, type AgentAccess } from "../docs/agentAccess";
import { useDocsStore } from "../docs/docsStore";
import { Notice, Segmented, SettingRow, SettingsSection } from "./ui";
import type { RegisteredVault } from "../docs/types";
// The page borrows the Docs view's button and vault-row styles; without this import they
// exist only after Docs has been opened once.
import "../docs/docs.css";

const LEVELS: { value: AccessLevel; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "read", label: "Read" },
  { value: "write", label: "Read and write" },
];

/** Settings -> Docs -> Agents: which agents may use the vault. Everything starts off. */
function AgentAccessSection() {
  const projects = useStore((s) => s.projects);
  const [access, setAccess] = useState<AgentAccess>(NO_ACCESS);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke("vault_agent_access")
      .then((a) => setAccess(readAccess(a)))
      .catch((e) => setError(explain("read who may use your vault", e, "docs-settings")));
  }, []);

  const ids = projects.map((p) => p.id);
  const save = (next: AgentAccess) => {
    const clean = pruned(next, ids);
    setAccess(clean);
    setError(null);
    invoke("vault_set_agent_access", { access: clean }).catch((e) => setError(explain("save that setting", e, "docs-settings")));
  };

  return (
    <SettingsSection
      title="Agents"
      description={`${accessSummary(access, projects.length)} Agents search and read your notes through the same index Docs uses. This is not a wall around the folder: a coding session has a shell and can read any file you can.`}
    >
      <SettingRow
        title="Sessions in every project"
        detail="Coding sessions (Claude and Command Code) may use your notes, in every project, including ones you add later. Each call still asks you in that session until you allow it there. Private sessions never can. Takes effect when a session next starts."
        checked={access.allProjects}
        onChange={(on) => save(withAllProjects(access, on, ids))}
      />
      {!access.allProjects &&
        projects.map((p) => (
          <SettingRow
            key={p.id}
            title={p.name}
            detail="Sessions in this project may use your notes."
            checked={projectAllowed(access, p.id)}
            onChange={(on) => save(withProject(access, p.id, on))}
          />
        ))}
      <SettingRow
        title="Root chats"
        detail="A root chat cannot ask you before each call, so this switch is the permission. A chat you can reach from your phone only ever reads."
        trailing={<Segmented value={access.rootChat} options={LEVELS} onChange={(rootChat) => save({ ...access, rootChat })} label="Root chats and your notes" />}
      />
      <SettingRow
        title="Hired agents"
        detail="The agents you hire use your notes as their documents: what one writes up is a note you can open in Docs. They run without asking, some on a schedule, so this switch is the permission. Off, they have no document tools at all."
        trailing={<Segmented value={access.hiredAgents} options={LEVELS} onChange={(hiredAgents) => save({ ...access, hiredAgents })} label="Hired agents and your notes" />}
      />
      {error && <Notice tone="error">{error}</Notice>}
      <AgentWrites />
      <EarlierAgentWrites />
    </SettingsSection>
  );
}

/** What agents changed in the vault lives in Docs, "What changed": the ledger keeps all of it. */
function AgentWrites() {
  return (
    <SettingRow
      title="Changed by agents"
      detail="Every note an agent changed, with what it changed and a way to undo it, is under What changed in Docs."
      trailing={
        <button
          className="docs-btn"
          onClick={() => {
            useDocsStore.getState().setWhatChanged(true);
            useStore.getState().openGlobalView("docs");
            useStore.getState().setShowSettings(false);
          }}
        >
          Open What changed
        </button>
      }
    />
  );
}

/** Agent writes from before the memory ledger, from the old journal, each with its restore. */
function EarlierAgentWrites() {
  const [writes, setWrites] = useState<AgentWrite[]>([]);
  const [shown, setShown] = useState(8);
  const [note, setNote] = useState<string | null>(null);
  const lastDiff = useDocsStore((s) => s.lastDiff);

  const load = () =>
    invoke<AgentWrite[]>("vault_agent_log")
      .then(setWrites)
      .catch(() => setWrites([]));
  // Again whenever the vault changes: a write that just happened belongs in the list.
  useEffect(() => {
    void load();
  }, [lastDiff]);
  // `lastDiff` only moves while the Docs page is open (it is fed by that page's listener).
  // This page is usually opened from somewhere else, so it hears the write itself.
  useEffect(() => {
    const un = listen("docs-agent-wrote", () => void load());
    return () => {
      void un.then((off) => off());
    };
  }, []);

  if (writes.length === 0) return null;
  const now = Date.now();
  return (
    <div className="docs-writes">
      <div className="docs-settings-label">Earlier agent changes</div>
      {writes.slice(0, shown).map((w) => (
        <div className="docs-write" key={w.id}>
          <div className="docs-write-text">
            <span className="docs-write-line">{writeLine(w)}</span>
            <span className="docs-write-meta" title={w.path}>
              {ago(w.atMs, now)} · {w.path}
            </span>
          </div>
          <button
            className="docs-btn"
            onClick={() => {
              useDocsStore.getState().open(w.path);
              useStore.getState().openGlobalView("docs");
              useStore.getState().setShowSettings(false);
            }}
          >
            Open
          </button>
          {w.hasCopy && (
            <button
              className="docs-btn"
              title="Put back the text this note had before this change"
              onClick={() =>
                invoke<string>("vault_agent_restore", { id: w.id })
                  .then(() => (setNote(`Put back the earlier text of ${w.path}.`), load()))
                  .catch((e) => setNote(explain("bring that note back", e, "docs-restore")))
              }
            >
              Restore the text from before
            </button>
          )}
        </div>
      ))}
      {writes.length > shown && (
        <button className="docs-btn" onClick={() => setShown(shown + 20)}>
          Show more
        </button>
      )}
      {note && <Notice tone="info">{note}</Notice>}
    </div>
  );
}

/** Settings -> Docs: which vault the Docs view opens. */

/** Settings -> Docs: which vault the Docs view opens. */
export function DocsSettings() {
  const status = useDocsStore((s) => s.status);
  const load = useDocsStore((s) => s.load);
  const attach = useDocsStore((s) => s.attach);
  const [registered, setRegistered] = useState<RegisteredVault[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void load();
    invoke<RegisteredVault[]>("vault_registered")
      .then(setRegistered)
      .catch(() => setRegistered([]));
  }, [load]);

  const use = async (path: string) => {
    setError(null);
    try {
      await attach(path);
    } catch (e) {
      setError(explain("open that vault", e, "docs-settings"));
    }
  };

  const current = status?.state === "attached" || status?.state === "unreadable" ? status.path : null;
  const others = registered.filter((v) => v.path !== current);

  return (
    <div className="docs-settings">
      <div className="docs-settings-current">
        <div className="docs-settings-label">Vault</div>
        {current ? (
          <>
            <code>{current}</code>
            {status?.state === "unreadable" && <p className="docs-gate-error">Conduit can’t read this folder: {status.reason}</p>}
            <div className="docs-gate-actions">
              <button
                className="docs-btn"
                onClick={() => invoke("reveal_path", { path: current }).catch((e) => setError(explain("show that folder", e, "reveal")))}
              >
                {revealLabel(desktopOs(navigator.userAgent))}
              </button>
            </div>
          </>
        ) : (
          <p className="settings-intro">No vault yet. Open Docs to choose or create one.</p>
        )}
      </div>

      <div className="docs-settings-label">Use a different vault</div>
      {others.map((v) => (
        <button key={v.id} className="docs-gate-vault" onClick={() => void use(v.path)}>
          <span className="docs-gate-vault-name">{v.name}</span>
          <span className="docs-gate-vault-path">{v.path}</span>
        </button>
      ))}
      <div className="docs-gate-actions">
        <button
          className="docs-btn"
          onClick={async () => {
            const picked = await pickFolder({ directory: true, multiple: false, title: "Choose a vault folder" });
            if (typeof picked === "string") await use(picked);
          }}
        >
          Choose another folder…
        </button>
      </div>
      {error && <p className="docs-gate-error">{error}</p>}
      <p className="settings-intro">
        Any folder of markdown files can be a vault. Conduit reads Obsidian’s settings for the vault and never changes
        them.
      </p>
      {current && <AgentAccessSection />}
    </div>
  );
}
