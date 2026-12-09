import { explain } from "../tell";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../store";
import { addRequest, cardHint, cardTitle, mergeSnapshot, passwordMayTakeFocus, removeRequest, type SudoRequest } from "../sudo";

/**
 * A session's `sudo` waiting to be unlocked (Linux: "sudo for sessions", `sudo_relay.rs`).
 * Mounted in App's `.hold-dock`, never inside the terminal tree. Always shown, like the
 * Machines card: nothing else in Conduit asks for this, so a gate would leave it unanswerable.
 *
 * The password lives in this card's state only until it is sent, and the field is cleared
 * the moment it is. Rust passes it once to sudo and zeroes it.
 */
export function SudoDock() {
  const [list, setList] = useState<SudoRequest[]>([]);
  const resolved = useRef(new Set<string>());
  const projects = useStore((s) => s.projects);
  const sessionNames = useMemo(() => {
    const names: Record<string, string> = {};
    for (const p of projects) for (const s of p.sessions) names[s.id] = s.name;
    return names;
  }, [projects]);

  useEffect(() => {
    let alive = true;
    const offs: Array<() => void> = [];
    const refresh = () =>
      invoke<SudoRequest[]>("sudo_pending")
        .then((snap) => alive && setList((l) => mergeSnapshot(l, snap, resolved.current)))
        .catch(() => {});
    // Listeners first, then the catch-up: a request raised in between is not lost.
    void Promise.all([
      listen<SudoRequest>("sudo-request", (e) => setList((l) => addRequest(l, e.payload))),
      listen<{ id: string }>("sudo-resolved", (e) => {
        resolved.current.add(e.payload.id);
        setList((l) => removeRequest(l, e.payload.id));
      }),
      listen("sudo-changed", () => void refresh()),
    ]).then((fns) => {
      if (alive) offs.push(...fns);
      else fns.forEach((f) => f());
      void refresh();
    });
    return () => {
      alive = false;
      offs.forEach((f) => f());
    };
  }, []);

  if (list.length === 0) return null;
  const first = list[0];
  return (
    <div className="perm-dock">
      <SudoCard key={first.id} req={first} sessionName={sessionNames[first.sessionId] || "A session"} />
      {list.length > 1 && <div className="ask-dock-more">+{list.length - 1} more waiting</div>}
    </div>
  );
}

function SudoCard({ req, sessionName }: { req: SudoRequest; sessionName: string }) {
  const [password, setPassword] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const pwRef = useRef<HTMLInputElement | null>(null);

  // Not `autoFocus`: the card appears by itself, and must not take the keyboard from a
  // terminal or a field the person is typing in (sudo.ts passwordMayTakeFocus).
  useEffect(() => {
    const el = document.activeElement as HTMLElement | null;
    const active = el && el !== document.body ? { tag: el.tagName, editable: el.isContentEditable } : null;
    if (passwordMayTakeFocus(active)) pwRef.current?.focus();
  }, []);

  const answer = async (allow: boolean) => {
    if (inFlight.current) return;
    if (allow && req.needsPassword && password.length === 0) {
      setError("Enter your password to unlock sudo.");
      return;
    }
    inFlight.current = true;
    setSending(true);
    setError(null);
    const pw = allow && req.needsPassword ? password : null;
    setPassword("");
    try {
      // On success the card goes when `sudo-resolved` drops it.
      await invoke("sudo_answer", { id: req.id, allow, password: pw });
    } catch (e) {
      setError(explain("send that answer", e, "sudo"));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <div className="ask-card perm-card" role="group" aria-label={`${sessionName} wants to run ${req.command} with sudo`}>
      <p className="ask-card-q">{cardTitle(req)}</p>
      <div className="ask-card-who">
        <span className="ask-card-dot" aria-hidden />
        <span className="ask-card-name">{sessionName}</span>
        <span className="ask-card-sep" aria-hidden>
          ·
        </span>
        <span className="ask-card-t">
          wants to run <span className="perm-card-tool">{req.command || "a command"}</span> as root
        </span>
      </div>
      {req.needsPassword && (
        <input
          type="password"
          className="ui-input sudo-card-pw"
          autoComplete="off"
          ref={pwRef}
          spellCheck={false}
          placeholder="Your password"
          aria-label="Your password for sudo"
          value={password}
          disabled={sending}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void answer(true);
          }}
        />
      )}
      {error && (
        <p className="ask-card-note sudo-card-error" role="alert">
          {error}
        </p>
      )}
      {/* The explanation wraps here: `.ask-card-hint` in the footer is a one-line, nowrap
          label, and two sentences there pushed the buttons out of the card. */}
      <p className="ask-card-note">{cardHint(req)}</p>
      <div className="ask-card-ft">
        <span className="ask-card-hint">Until Conduit quits</span>
        <span className="ask-card-grow" />
        <button type="button" className="perm-card-deny" disabled={sending} onClick={() => void answer(false)}>
          Deny
        </button>
        <button type="button" className="ask-card-send" disabled={sending} onClick={() => void answer(true)}>
          {sending ? "Checking…" : req.needsPassword ? "Unlock" : "Allow"}
        </button>
      </div>
    </div>
  );
}
