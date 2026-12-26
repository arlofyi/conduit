import { useEffect, useMemo, useState } from "react";
import { memoryReachSentence } from "../memoryAgents";
import { MemorySearch } from "./MemorySearch";
import { invoke } from "@tauri-apps/api/core";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { formatBytes } from "../conversationRepair";
import { patchFor, readerSummary, scopeKind, type Change, type ScopeView } from "../memorySettings";
import { useStore } from "../store";
import { explain, tellCouldNot } from "../tell";
import { Dropdown } from "./Dropdown";
import { Button, Notice, SettingRow, SettingsSection, Switch } from "./ui";

/**
 * Settings → Memory: every scope's switch, folder, readers and size (memory spec 6.2, 6.3).
 * The global scope is your notes (the Docs vault); profiles and projects each have their
 * own. What sessions record stays in the session until you accept it for its project.
 */
export function MemorySettings() {
  const [scopes, setScopes] = useState<ScopeView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const projects = useStore((s) => s.projects);
  const names = useMemo(() => Object.fromEntries(projects.map((p) => [p.id, p.name])), [projects]);

  const load = () =>
    invoke<ScopeView[]>("memory_settings")
      .then(setScopes)
      .catch((e) => setError(explain("read the memory settings", e, "memory-settings")));
  const [reader, setReader] = useState<{ model: string; options: [string, string][] } | null>(null);
  const loadReader = () =>
    invoke<{ model: string; options: [string, string][] }>("memory_reader_model")
      .then(setReader)
      .catch((e) => setError(explain("read the memory settings", e, "memory-settings")));
  useEffect(() => {
    void load();
    void loadReader();
  }, []);

  const chooseReader = (model: string) => {
    setError(null);
    invoke("memory_set_reader_model", { model })
      .then(loadReader)
      .catch((e) => setError(explain("change that setting", e, "memory-settings")));
  };

  const change = (scope: string, c: Change) => {
    setError(null);
    invoke("memory_set_scope", { scope, patch: patchFor(c) })
      .then(load)
      .catch((e) => setError(explain("change that setting", e, "memory-settings")));
  };

  if (scopes === null) return error ? <Notice tone="error">{error}</Notice> : null;
  return (
    <>
      <Notice tone="info">
        Memory is kept out of the agents&rsquo; tools where a scope says so, not out of the files: every agent has a shell
        with your file rights.
      </Notice>
      {error && <Notice tone="error">{error}</Notice>}
      {reader && (
        <SettingsSection title="Reading">
          <SettingRow
            title="Model that reads for memory"
            detail="Reads ended sessions and new documents where you switch that on below, and what your hired agents learn in their chats. It uses your Claude plan; a larger model uses more of it."
            control={
              <Dropdown
                className="dd-settings"
                value={reader.model}
                options={reader.options.map(([value, label]) => ({ value, label }))}
                onChange={chooseReader}
              />
            }
          />
        </SettingsSection>
      )}
      {scopes.map((s) => (
        <ScopeSection key={s.scope} view={s} names={names} projects={projects} onChange={(c) => change(s.scope, c)} />
      ))}
      <MemorySearch />
    </>
  );
}

function ScopeSection({
  view,
  names,
  projects,
  onChange,
}: {
  view: ScopeView;
  names: Record<string, string>;
  projects: { id: string; name: string }[];
  onChange: (c: Change) => void;
}) {
  const kind = scopeKind(view.scope);
  const [showReaders, setShowReaders] = useState(false);
  const attached = view.vaultPath !== null && !view.created;
  return (
    <SettingsSection title={view.label} description={`${formatBytes(view.bytes)} on this computer`}>
      <SettingRow
        title="Keep memory here"
        detail={
          kind === "project"
            ? "What this project's sessions agreed on, their decisions and documents."
            : kind === "global"
              ? "Your notes, read by the projects you choose below."
              : "Shared by the projects in this profile that you choose below."
        }
        checked={view.on}
        onChange={(on) => onChange({ kind: "on", value: on })}
      />
      {view.on && (
        <SettingRow
          title="Folder"
          detail={view.vaultPath ?? "Conduit's own folder for it."}
          trailing={
            <>
              <Button
                onClick={async () => {
                  const picked = await pickFolder({ directory: true, multiple: false, title: "Choose a folder" });
                  if (typeof picked === "string") onChange({ kind: "folder", path: picked });
                }}
              >
                Choose…
              </Button>
              {view.vaultPath !== null && kind !== "global" && (
                <Button onClick={() => onChange({ kind: "folder", path: null })}>Use Conduit&rsquo;s folder</Button>
              )}
            </>
          }
        />
      )}
      {view.on && view.vaultPath !== null && (
        <p className="settings-intro">Conduit does not move files: move them yourself first if you want them in the new folder.</p>
      )}
      {view.on && attached && (
        <SettingRow
          title="Write Conduit's pages into this folder"
          detail="Pages go in a _conduit folder. Until this is on, Conduit keeps them in its own folder."
          checked={view.writePages}
          onChange={(on) => onChange({ kind: "pages", value: on })}
        />
      )}
      {view.on && kind === "project" && <p className="settings-intro">{memoryReachSentence()}</p>}
      {view.on && kind === "project" && (
        <SettingRow
          title="Read ended sessions for what is worth keeping"
          detail="When a session ends, Conduit asks Claude, with no tools, to pick out its decisions, facts, open questions and preferences from its transcript, each citing the lines it came from. They wait for you under What changed in Docs. Never for a private session. Uses your Claude plan: up to three calls each time a session ends. Not on Windows yet."
          checked={view.consolidate}
          onChange={(on) => onChange({ kind: "consolidate", value: on })}
        />
      )}
      {view.on && (
        <SettingRow
          title="Read the documents in this folder"
          detail="Conduit reads PDF, Word and spreadsheet files here, on this computer, and keeps their text so memory search can find them by page. Agents that may read this memory see what search finds. A file kept only in the cloud may be downloaded to be read. Turning this off stops reading; what was already read stays until you purge it."
          checked={view.documents}
          onChange={(on) => onChange({ kind: "documents", value: on })}
        />
      )}
      {view.on && view.documents && (
        <SettingRow
          title="Send new documents to Claude"
          detail="Documents added to this folder after you turn this on are also sent, the first 120,000 characters of each, to Claude with no tools, on this computer's Claude sign-in, to pick out decisions, facts and questions with their pages. A few model calls every five minutes at most. What it finds waits for you under What changed in Docs. Not on Windows yet."
          checked={view.enrich}
          onChange={(on) => onChange({ kind: "enrich", value: on })}
        />
      )}
      {view.on && kind === "project" && (
        <SettingRow
          title="Accept routine proposals without asking"
          detail="A session's records reach the project when it ends. Off, you accept or reject them under What changed in Docs."
          checked={view.autoAccept}
          onChange={(on) => onChange({ kind: "autoAccept", value: on })}
        />
      )}
      {view.on && kind !== "project" && (
        <SettingRow
          title="Which projects may read it"
          detail={readerSummary(view.readers, names)}
          trailing={<Button onClick={() => setShowReaders(!showReaders)}>{showReaders ? "Done" : "Choose"}</Button>}
        />
      )}
      {view.on && kind !== "project" && showReaders &&
        projects.map((p) => (
          <SettingRow
            key={p.id}
            title={p.name}
            control={
              <Switch
                checked={view.readers.allProjects || view.readers.projectIds.includes(p.id)}
                disabled={view.readers.allProjects}
                label={`${p.name} may read it`}
                onChange={(on) => onChange({ kind: "reader", readers: view.readers, projectId: p.id, on })}
              />
            }
          />
        ))}
      {view.on && view.pagesFolder && (
        <SettingRow
          title="Pages"
          detail={`${view.pagesFolder}/_conduit`}
          trailing={
            <Button
              onClick={() =>
                invoke("memory_render", { scope: view.scope }).catch((e) => tellCouldNot("write the pages", e))
              }
            >
              Write them now
            </Button>
          }
        />
      )}
    </SettingsSection>
  );
}
