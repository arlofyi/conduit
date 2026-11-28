import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../store";
import { useMachines } from "../hooks/useMachines";
import {
  accessLabel,
  draftFromNode,
  draftOf,
  draftProblem,
  emptyDraft,
  machineNameFrom,
  runOutcome,
  runSender,
  signInLabel,
  whereLabel,
  type Machine,
  type MachineDraft,
  type MachineRun,
  type MachineSignIn,
  type Tailnet,
} from "../machines";
import { Badge, Button, ButtonRow, Notice, Segmented, SettingsSection, Switch } from "./ui";

/** What is open below the list: nothing, a new machine, or one being edited. */
type Open = { kind: "none" } | { kind: "new"; draft: MachineDraft } | { kind: "edit"; id: string };

/**
 * Settings -> Machines: the other computers an agent may run a command on, who may use
 * each one, and what was run there. The rules live in Rust (`machines.rs`); this page only
 * shows them and says what a draft is missing before it is sent.
 */
export function MachinesPanel() {
  const { machines } = useMachines();
  const projects = useStore((s) => s.projects);
  const [open, setOpen] = useState<Open>({ kind: "none" });
  const [picking, setPicking] = useState(false);

  const projectNames = useMemo(() => Object.fromEntries(projects.map((p) => [p.id, p.name])), [projects]);
  const sessionNames = useMemo(() => {
    const names: Record<string, string> = {};
    for (const p of projects) for (const s of p.sessions) names[s.id] = s.name;
    return names;
  }, [projects]);

  const editing = open.kind === "edit" ? machines.find((m) => m.id === open.id) : undefined;

  return (
    <div className="mach-panel">
      <SettingsSection
        title="Your machines"
        description="An agent names a machine and a command. Conduit signs in and hands back what the command printed."
        actions={
          <ButtonRow>
            <Button onClick={() => setPicking((on) => !on)}>{picking ? "Hide tailnet" : "From your tailnet"}</Button>
            <Button variant="primary" onClick={() => setOpen({ kind: "new", draft: emptyDraft() })}>
              Add machine
            </Button>
          </ButtonRow>
        }
        flush
      >
        {picking && (
          <TailnetPicks
            taken={machines.map((m) => m.host)}
            onPick={(draft) => {
              setOpen({ kind: "new", draft });
              setPicking(false);
            }}
          />
        )}
        {machines.length === 0 ? (
          <p className="mach-empty">No machines yet. Add a server, a build box, or a computer on your tailnet.</p>
        ) : (
          <div className="mach-list" role="list">
            {machines.map((m) => (
              <button
                key={m.id}
                type="button"
                role="listitem"
                className={`mach-row${editing?.id === m.id ? " selected" : ""}`}
                onClick={() => setOpen(editing?.id === m.id ? { kind: "none" } : { kind: "edit", id: m.id })}
              >
                <span className="mach-row-name">{m.name}</span>
                <span className="mach-row-where">{whereLabel(m)}</span>
                <span className="mach-row-tags">
                  {m.askFirst && <Badge tone="accent">Asks first</Badge>}
                  <Badge tone={m.signIn === "password" && !m.hasPassword ? "warn" : "neutral"}>{signInLabel(m)}</Badge>
                  <Badge tone={m.projectIds.some((id) => projectNames[id]) ? "neutral" : "muted"}>{accessLabel(m, projectNames)}</Badge>
                </span>
              </button>
            ))}
          </div>
        )}
      </SettingsSection>

      {open.kind === "new" && (
        <MachineEditor
          key="new"
          machine={null}
          initial={open.draft}
          machines={machines}
          onDone={(saved) => setOpen(saved ? { kind: "edit", id: saved.id } : { kind: "none" })}
        />
      )}
      {editing && (
        <>
          <MachineEditor key={editing.id} machine={editing} initial={draftOf(editing)} machines={machines} onDone={() => setOpen({ kind: "none" })} />
          <MachineRuns machine={editing} projectNames={projectNames} sessionNames={sessionNames} />
        </>
      )}

      <p className="mach-foot">
        Tools reach Claude sessions, and Command Code sessions in a worktree Conduit made. A project you add to a machine gets it when its
        next session starts. Private sessions never get a machine.
      </p>
    </div>
  );
}

const SIGN_INS: { value: MachineSignIn; label: string; title: string }[] = [
  { value: "own", label: "As ssh does", title: "Whatever ssh on this computer already does: Tailscale SSH, your ssh-agent, your ssh config." },
  { value: "key", label: "A key file", title: "One private key file, and nothing else." },
  { value: "password", label: "A password", title: "Kept in the macOS Keychain. Agents never see it." },
];

function MachineEditor({
  machine,
  initial,
  machines,
  onDone,
}: {
  machine: Machine | null;
  initial: MachineDraft;
  machines: Machine[];
  onDone: (saved: Machine | null) => void;
}) {
  const projects = useStore((s) => s.projects);
  const [draft, setDraft] = useState<MachineDraft>(initial);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [checked, setChecked] = useState<MachineRun | null>(null);
  const [checking, setChecking] = useState(false);

  const set = (changes: Partial<MachineDraft>) => setDraft((d) => ({ ...d, ...changes }));
  const problem = draftProblem(draft, machines, machine?.id ?? null);
  const typedName = machineNameFrom(draft.name);
  const needsPassword = draft.signIn === "password" && !machine?.hasPassword;

  const act = async (work: () => Promise<Machine | null>) => {
    setBusy(true);
    setError(null);
    try {
      onDone(await work());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    act(async () => {
      const sent = { ...draft, host: draft.host.trim(), user: draft.user.trim(), keyPath: draft.signIn === "key" ? draft.keyPath : null };
      if (!machine) return invoke<Machine>("machine_create", { draft: sent, password: password || null });
      const saved = await invoke<Machine>("machine_update", { id: machine.id, draft: sent });
      // A password typed while editing is saved with the rest, never left in the field.
      if (sent.signIn === "password" && password) return invoke<Machine>("machine_set_password", { id: machine.id, password });
      return saved;
    });

  const check = async () => {
    if (!machine) return;
    setChecking(true);
    setChecked(null);
    try {
      setChecked(await invoke<MachineRun>("machine_check", { id: machine.id }));
    } catch (e) {
      setError(String(e));
    } finally {
      setChecking(false);
    }
  };

  return (
    <SettingsSection title={machine ? machine.name : "New machine"} flush>
      <div className="mach-form">
        <label className="mach-field">
          <span className="mach-label">Name</span>
          <input className="mp-input" value={draft.name} placeholder="workshop" autoFocus={!machine} onChange={(e) => set({ name: e.target.value })} />
          {typedName && typedName !== draft.name && <span className="mp-note">Agents will call it {typedName}.</span>}
        </label>
        <label className="mach-field">
          <span className="mach-label">Where it is</span>
          <input
            className="mp-input"
            value={draft.host}
            placeholder="workshop.tail1234.ts.net"
            spellCheck={false}
            onChange={(e) => set({ host: e.target.value })}
          />
          <span className="mp-note">A tailnet name, a hostname, an address, or a Host from your ssh config.</span>
        </label>
        <div className="mach-pair">
          <label className="mach-field">
            <span className="mach-label">Sign in as</span>
            <input className="mp-input" value={draft.user} placeholder="left to ssh" spellCheck={false} onChange={(e) => set({ user: e.target.value })} />
          </label>
          <label className="mach-field mach-field-port">
            <span className="mach-label">Port</span>
            <input
              className="mp-input"
              value={draft.port ?? ""}
              placeholder="22"
              inputMode="numeric"
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, "");
                set({ port: digits ? Number(digits) : null });
              }}
            />
          </label>
        </div>

        <div className="mach-field">
          <span className="mach-label">How to sign in</span>
          <Segmented value={draft.signIn} options={SIGN_INS} onChange={(signIn) => set({ signIn })} label="How to sign in" />
        </div>
        {draft.signIn === "key" && (
          <label className="mach-field">
            <span className="mach-label">Key file</span>
            <input
              className="mp-input"
              value={draft.keyPath ?? ""}
              placeholder="~/.ssh/id_ed25519"
              spellCheck={false}
              onChange={(e) => set({ keyPath: e.target.value })}
            />
          </label>
        )}
        {draft.signIn === "password" && (
          <label className="mach-field">
            <span className="mach-label">Password</span>
            <input
              className="mp-input"
              type="password"
              value={password}
              autoComplete="off"
              placeholder={machine?.hasPassword ? "saved, type to replace" : "kept in the Keychain"}
              onChange={(e) => setPassword(e.target.value)}
            />
            <span className="mp-note">Goes to the macOS Keychain and is read only when ssh asks for it. It is never shown again, here or to an agent.</span>
          </label>
        )}

        <label className="ui-switch-label">
          <Switch checked={draft.askFirst} onChange={(askFirst) => set({ askFirst })} />
          <span>Ask me before each command</span>
        </label>

        <div className="mach-field">
          <span className="mach-label">Projects that may use it</span>
          {projects.length === 0 ? (
            <span className="mp-note">Open a project first.</span>
          ) : (
            <div className="mach-projects">
              {projects.map((p) => {
                const on = draft.projectIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    className={`mach-project${on ? " on" : ""}`}
                    onClick={() => set({ projectIds: on ? draft.projectIds.filter((id) => id !== p.id) : [...draft.projectIds, p.id] })}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
          )}
          {draft.projectIds.length === 0 && <span className="mp-note">Until you pick one, no agent can use this machine.</span>}
        </div>

        {error && <Notice tone="error">{error}</Notice>}
        {needsPassword && !password && !problem && <Notice tone="warn">No password is saved yet, so commands sent here are turned away.</Notice>}

        <div className="mach-actions">
          {machine &&
            (confirmRemove ? (
              <>
                <span className="mp-note">Forget {machine.name}, its password and its commands?</span>
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await invoke("machine_remove", { id: machine.id });
                      return null;
                    })
                  }
                >
                  Forget it
                </Button>
                <Button onClick={() => setConfirmRemove(false)}>Keep it</Button>
              </>
            ) : (
              <Button variant="ghost" onClick={() => setConfirmRemove(true)}>
                Remove
              </Button>
            ))}
          <span className="mach-grow" />
          {problem && <span className="mp-note">{problem}</span>}
          {machine && (
            <Button disabled={checking || busy} onClick={check}>
              {checking ? "Signing in" : "Try the connection"}
            </Button>
          )}
          <Button onClick={() => onDone(null)}>Cancel</Button>
          <Button variant="primary" disabled={busy || !!problem} onClick={save}>
            {machine ? "Save" : "Add machine"}
          </Button>
        </div>
        {checked && (
          <pre className={`mach-check${checked.state === "done" && checked.exitCode === 0 ? " ok" : " bad"}`} role="status">
            {checked.output || "It printed nothing."}
          </pre>
        )}
      </div>
    </SettingsSection>
  );
}

/** The latest commands sent to one machine, newest first. Click a row for what it printed. */
function MachineRuns({
  machine,
  projectNames,
  sessionNames,
}: {
  machine: Machine;
  projectNames: Record<string, string>;
  sessionNames: Record<string, string>;
}) {
  const [runs, setRuns] = useState<MachineRun[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => {
      invoke<MachineRun[]>("machine_runs", { id: machine.id }).then(setRuns).catch(() => {});
    };
    const unlisten = listen("machines-changed", refresh);
    refresh();
    return () => {
      unlisten.then((off) => off());
    };
  }, [machine.id]);

  return (
    <SettingsSection title="Recent commands" description="Every command sent to this machine, by an agent or by you." flush>
      {runs.length === 0 ? (
        <p className="mach-empty">Nothing has been run here yet.</p>
      ) : (
        <div className="mach-runs">
          {runs.map((run) => {
            const outcome = runOutcome(run);
            const isOpen = openId === run.id;
            return (
              <div key={run.id} className="mach-run">
                <button type="button" className="mach-run-head" aria-expanded={isOpen} onClick={() => setOpenId(isOpen ? null : run.id)}>
                  <span className="mach-run-when">{new Date(run.startedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                  <span className="mach-run-who">{runSender(run, projectNames, sessionNames)}</span>
                  <code className="mach-run-cmd">{run.command}</code>
                  <span className={`mach-run-end ${outcome.tone}`}>{outcome.label}</span>
                </button>
                {isOpen && <pre className="mach-run-out">{run.output || "It printed nothing."}</pre>}
              </div>
            );
          })}
        </div>
      )}
    </SettingsSection>
  );
}

/** The computers on your tailnet, to start a machine from. Read from the Tailscale already here. */
function TailnetPicks({ taken, onPick }: { taken: string[]; onPick: (draft: MachineDraft) => void }) {
  const [tailnet, setTailnet] = useState<Tailnet | null>(null);

  useEffect(() => {
    let live = true;
    invoke<Tailnet>("machines_tailnet")
      .then((t) => live && setTailnet(t))
      .catch(() => live && setTailnet({ state: "stopped" }));
    return () => {
      live = false;
    };
  }, []);

  if (!tailnet) return <p className="mach-empty">Reading your tailnet.</p>;
  if (tailnet.state === "missing") return <p className="mach-empty">Tailscale is not installed on this computer.</p>;
  if (tailnet.state === "stopped") return <p className="mach-empty">Tailscale is not connected. Connect it, then open this again.</p>;

  // Phones and tablets take no SSH; what is left is listed with the ones already added dimmed.
  const nodes = tailnet.nodes.filter((n) => !/^(ios|android|tvos)$/i.test(n.os));
  if (nodes.length === 0) return <p className="mach-empty">No other computers on your tailnet.</p>;

  return (
    <div className="mach-tailnet" role="list">
      {nodes.map((node) => {
        const added = taken.includes(node.dnsName) || taken.includes(node.address);
        return (
          <button key={node.dnsName || node.address} type="button" role="listitem" className="mach-node" disabled={added} onClick={() => onPick(draftFromNode(node))}>
            <span className={`mach-dot${node.online ? " on" : ""}`} aria-hidden />
            <span className="mach-node-name">{node.name || node.dnsName}</span>
            <span className="mach-node-os">{node.os}</span>
            {node.tailscaleSsh && <Badge tone="good" title="Signs you in by who you are on the tailnet: no key, no password.">Tailscale SSH</Badge>}
            <span className="mach-node-state">{added ? "Added" : node.online ? "Online" : "Offline"}</span>
          </button>
        );
      })}
    </div>
  );
}
