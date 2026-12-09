import { explain } from "../tell";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../store";
import { desktopOs } from "../platform";
import { useMachines } from "../hooks/useMachines";
import {
  accessIsEmpty,
  accessLabel,
  draftFromNode,
  draftOf,
  draftProblem,
  emptyDraft,
  machineNameFrom,
  projectMatches,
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

/** The dialog on top: nothing, a new machine, or one being edited. */
type Open = { kind: "none" } | { kind: "new"; draft: MachineDraft } | { kind: "edit"; id: string };

/**
 * A dialog over Settings. Rendered into the body so no ancestor can clip it, and it takes
 * Escape before Settings does: Escape closes the top dialog, not the whole window under it.
 */
function MachineDialog({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal mach-dialog${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Settings -> Machines: the other computers an agent may run a command on, who may use
 * each one, and what was run there. The rules live in Rust (`machines.rs`); this page only
 * shows them and says what a draft is missing before it is sent.
 *
 * The page is the list and nothing else. The tailnet list and the form are dialogs: a
 * tailnet computer listed on the page read as a machine agents could already use.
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
  const close = () => setOpen({ kind: "none" });

  return (
    <div className="mach-panel">
      <SettingsSection
        title="Your machines"
        actions={
          <ButtonRow>
            <Button onClick={() => setPicking(true)}>Add from tailnet</Button>
            <Button variant="primary" onClick={() => setOpen({ kind: "new", draft: emptyDraft() })}>
              Add machine
            </Button>
          </ButtonRow>
        }
        flush
      >
        {machines.length === 0 ? (
          <p className="mach-empty">No machines yet.</p>
        ) : (
          <div className="mach-list" role="list">
            {machines.map((m) => (
              <button key={m.id} type="button" role="listitem" className="mach-row" onClick={() => setOpen({ kind: "edit", id: m.id })}>
                <span className="mach-row-name">{m.name}</span>
                <span className="mach-row-where">{whereLabel(m)}</span>
                <span className="mach-row-tags">
                  {m.askFirst && <Badge tone="accent">Asks first</Badge>}
                  <Badge tone={m.signIn === "password" && !m.hasPassword ? "warn" : "neutral"}>{signInLabel(m)}</Badge>
                  <Badge tone={accessIsEmpty(m, projectNames) ? "muted" : "neutral"}>{accessLabel(m, projectNames)}</Badge>
                </span>
              </button>
            ))}
          </div>
        )}
      </SettingsSection>

      <p className="mach-foot">Works in Claude and Command Code sessions, from their next start. Never in private sessions.</p>

      {/* The tailnet list stays open under the form, so Cancel returns to it. */}
      {picking && (
        <MachineDialog title="Add from your tailnet" onClose={() => setPicking(false)}>
          <p className="settings-intro">Pick a computer to set it up. Nothing is added until you save it.</p>
          <TailnetPicks taken={machines.map((m) => m.host)} onPick={(draft) => setOpen({ kind: "new", draft })} />
          <div className="mach-actions">
            <span className="mach-grow" />
            <Button onClick={() => setPicking(false)}>Done</Button>
          </div>
        </MachineDialog>
      )}
      {open.kind === "new" && (
        <MachineDialog title="New machine" onClose={close}>
          <MachineEditor key="new" machine={null} initial={open.draft} machines={machines} onDone={close} />
        </MachineDialog>
      )}
      {editing && (
        <MachineDialog title={editing.name} wide onClose={close}>
          <MachineEditor key={editing.id} machine={editing} initial={draftOf(editing)} machines={machines} onDone={close} />
          <MachineRuns machine={editing} projectNames={projectNames} sessionNames={sessionNames} />
        </MachineDialog>
      )}
    </div>
  );
}

const SIGN_INS: { value: MachineSignIn; label: string; title: string }[] = [
  { value: "own", label: "ssh default", title: "Whatever ssh on this computer already does: Tailscale SSH, your ssh-agent, your ssh config." },
  { value: "key", label: "Key file", title: "One private key file, and nothing else." },
  { value: "password", label: "Password", title: "Kept in the macOS Keychain. Agents never see it." },
];

/** Passwords live in the macOS Keychain, so Windows and Linux are not offered one: the Rust
 *  side refuses to save it there (`machines::NO_PASSWORDS_HERE`). A machine already set to
 *  password keeps the option, so its form still shows what it is. */
function signInsFor(current: MachineSignIn): typeof SIGN_INS {
  if (desktopOs(navigator.userAgent) === "mac" || current === "password") return SIGN_INS;
  return SIGN_INS.filter((s) => s.value !== "password");
}

const ACCESS: { value: "all" | "some"; label: string; title: string }[] = [
  { value: "all", label: "All projects", title: "Every project, including ones you add later. Private sessions still never." },
  { value: "some", label: "Only some", title: "Only the projects you pick." },
];

/** Search and add: a row of chips does not hold twenty projects. */
function ProjectPicker({ projects, picked, onChange }: { projects: { id: string; name: string }[]; picked: string[]; onChange: (ids: string[]) => void }) {
  const [typed, setTyped] = useState("");
  const [focused, setFocused] = useState(false);
  const matches = projectMatches(projects, picked, typed);
  const chosen = projects.filter((p) => picked.includes(p.id));
  const add = (id: string) => {
    onChange([...picked, id]);
    setTyped("");
  };

  return (
    <div className="mach-pick">
      {chosen.length > 0 && (
        <div className="mach-projects">
          {chosen.map((p) => (
            <span key={p.id} className="mach-project on">
              {p.name}
              <button type="button" className="mach-project-x" aria-label={`Remove ${p.name}`} onClick={() => onChange(picked.filter((id) => id !== p.id))}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        className="mp-input"
        value={typed}
        placeholder={projects.length === 0 ? "Open a project first" : "Search projects to add"}
        disabled={projects.length === 0}
        spellCheck={false}
        onChange={(e) => setTyped(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && matches[0]) {
            e.preventDefault();
            add(matches[0].id);
          }
        }}
      />
      {focused && projects.length > 0 && (
        <div className="mach-pick-list" role="listbox">
          {matches.length === 0 ? (
            <span className="mach-pick-none">{typed.trim() ? "No match" : "All added"}</span>
          ) : (
            matches.map((p) => (
              // Mouse down, not click: the input's blur would close the list first.
              <button key={p.id} type="button" role="option" aria-selected={false} className="mach-pick-item" onMouseDown={(e) => { e.preventDefault(); add(p.id); }}>
                {p.name}
              </button>
            ))
          )}
        </div>
      )}
      {chosen.length === 0 && <span className="mp-note">None picked: no agent can use it.</span>}
    </div>
  );
}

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
  const [confirmForget, setConfirmForget] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [forgot, setForgot] = useState(false);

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
      setError(explain("do that", e, "machines"));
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

  // Forgetting acts at once, like saving a password does, and leaves the form open. The
  // window only ever knows `hasPassword`: the answer comes back from Rust, and the list this
  // form is drawn from is refreshed by Rust's own change event.
  const forgetPassword = async () => {
    if (!machine || forgetting) return;
    setForgetting(true);
    setError(null);
    try {
      const after = await invoke<Machine>("machine_forget_password", { id: machine.id });
      setConfirmForget(false);
      if (after.hasPassword) setError("The password is still in the Keychain. It could not be removed.");
      else {
        setPassword("");
        setForgot(true);
      }
    } catch (e) {
      setError(`The password was not forgotten. ${String(e)}`);
    } finally {
      setForgetting(false);
    }
  };

  const check = async () => {
    if (!machine) return;
    setChecking(true);
    setChecked(null);
    try {
      setChecked(await invoke<MachineRun>("machine_check", { id: machine.id }));
    } catch (e) {
      setError(explain("do that", e, "machines"));
    } finally {
      setChecking(false);
    }
  };

  return (
      <div className="mach-form">
        <label className="mach-field">
          <span className="mach-label">Name</span>
          <input className="mp-input" value={draft.name} placeholder="workshop" autoFocus={!machine} onChange={(e) => set({ name: e.target.value })} />
          {typedName && typedName !== draft.name && <span className="mp-note">Agents will call it {typedName}.</span>}
        </label>
        <label className="mach-field">
          <span className="mach-label">Address</span>
          <input
            className="mp-input"
            value={draft.host}
            placeholder="workshop.tail1234.ts.net"
            spellCheck={false}
            onChange={(e) => set({ host: e.target.value })}
          />
        </label>
        <div className="mach-pair">
          <label className="mach-field">
            <span className="mach-label">User</span>
            <input className="mp-input" value={draft.user} placeholder="default" spellCheck={false} onChange={(e) => set({ user: e.target.value })} />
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
          <span className="mach-label">Sign in</span>
          <Segmented value={draft.signIn} options={signInsFor(draft.signIn)} onChange={(signIn) => set({ signIn })} label="How to sign in" />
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
              onChange={(e) => {
                setPassword(e.target.value);
                setForgot(false);
              }}
            />
          </label>
        )}
        {draft.signIn === "password" && machine?.hasPassword && (
          <div className="mach-actions">
            {confirmForget ? (
              <>
                <span className="mp-note">
                  Remove the saved password from the Keychain? Commands on {machine.name} cannot sign in until you save a new one.
                </span>
                <Button variant="danger" disabled={forgetting || busy} onClick={forgetPassword}>
                  {forgetting ? "Forgetting" : "Forget it"}
                </Button>
                <Button disabled={forgetting} onClick={() => setConfirmForget(false)}>Keep it</Button>
              </>
            ) : (
              <>
                <span className="mp-note">A password is saved in the Keychain.</span>
                <Button variant="ghost" disabled={busy} onClick={() => setConfirmForget(true)}>
                  Forget password
                </Button>
              </>
            )}
          </div>
        )}

        <label className="ui-switch-label">
          <Switch checked={draft.askFirst} onChange={(askFirst) => set({ askFirst })} />
          <span>Ask before each command</span>
        </label>

        <div className="mach-field">
          <span className="mach-label">Projects</span>
          <Segmented
            value={draft.allProjects ? "all" : "some"}
            options={ACCESS}
            onChange={(v) => set({ allProjects: v === "all" })}
            label="Which projects may use it"
          />
          {!draft.allProjects && <ProjectPicker projects={projects} picked={draft.projectIds} onChange={(projectIds) => set({ projectIds })} />}
        </div>

        {error && <Notice tone="error">{error}</Notice>}
        {needsPassword && !password && !problem && (
          <Notice tone="warn">
            {forgot ? "The saved password was removed. Type a new one and save, or choose another way to sign in." : "No password saved yet."}
          </Notice>
        )}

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
              {checking ? "Signing in" : "Test"}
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
    <SettingsSection title="Recent commands" flush>
      {runs.length === 0 ? (
        <p className="mach-empty">None yet.</p>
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
  if (tailnet.state === "stopped") return <p className="mach-empty">Tailscale is not connected.</p>;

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
