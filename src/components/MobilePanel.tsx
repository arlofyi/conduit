import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openExternal } from "../tell";
import { sayFailure } from "../plainError";
import { listen } from "@tauri-apps/api/event";
import { Button, Notice, SettingRow } from "./ui";
import {
  lastSeenLabel,
  pairCardStep,
  pairCardText,
  qrSvg,
  secondsLeft,
  tailscaleRow,
  type MobileSettings,
  type PairCard as PairCardState,
  type PairRequest,
  type QrPayload,
  type TailscaleState,
} from "../mobilePairing";

const nowSecs = () => Math.floor(Date.now() / 1000);
const PAIR_TTL_SECS = 300;

/** Settings → Mobile: Tailscale status, the access switch, QR pairing and paired phones. */
export function MobilePanel() {
  const [ts, setTs] = useState<TailscaleState | null>(null);
  const [cfg, setCfg] = useState<MobileSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [now, setNow] = useState(nowSecs());

  const refreshCfg = useCallback(() => {
    void invoke<MobileSettings>("mobile_settings")
      .then((c) => {
        setCfg(c);
        setLoadFailed(false);
      })
      // Unread settings left the switch greyed out with nothing saying why.
      .catch(() => setLoadFailed(true));
  }, []);

  useEffect(() => {
    const tick = () => void invoke<TailscaleState>("tailscale_status").then(setTs).catch(() => {});
    tick();
    refreshCfg();
    const t = setInterval(tick, 5000);
    const c = setInterval(refreshCfg, 5000); // keeps "last seen" and new devices fresh
    return () => {
      clearInterval(t);
      clearInterval(c);
    };
  }, [refreshCfg]);

  useEffect(() => {
    const t = setInterval(() => setNow(nowSecs()), 1000);
    return () => clearInterval(t);
  }, []);

  const running = ts?.state === "running";
  const row = ts ? tailscaleRow(ts) : null;

  const setEnabled = (on: boolean) => {
    setError(null);
    invoke("mobile_set_enabled", { on })
      .then(refreshCfg)
      .catch((e) => setError(sayFailure(on ? "turn mobile access on" : "turn mobile access off", e)));
  };

  const setMirroring = (on: boolean) => {
    setError(null);
    invoke("mobile_set_mirroring", { on })
      .then(refreshCfg)
      .catch((e) => setError(sayFailure("change that setting", e)));
  };

  const revoke = (id: string) => {
    setError(null);
    setRevoking(null);
    invoke<boolean>("mobile_revoke_device", { id })
      .then(refreshCfg)
      .catch((e) => setError(sayFailure("remove that phone", e)));
  };

  return (
    <>
      <SettingRow
        id="mobile-tailscale"
        title="Tailscale"
        detail="Conduit reaches your phone over your private Tailscale network. It only reads Tailscale's status; it never changes your Tailscale settings."
        status={row ? row.label : "Checking Tailscale…"}
        control={
          row?.action ? (
            row.action === "install" ? (
              <Button variant="secondary" onClick={() => openExternal("https://tailscale.com/download")}>
                Install Tailscale
              </Button>
            ) : (
              <Button
                variant="secondary"
                onClick={() => {
                  setError(null);
                  // Linux has no Tailscale app; Rust answers with the command to run instead.
                  invoke("tailscale_open_app").catch((e) => setError(sayFailure("open Tailscale", e)));
                }}
              >
                Open Tailscale
              </Button>
            )
          ) : undefined
        }
      />
      <SettingRow
        id="mobile-access"
        title="Mobile access"
        detail="Lets paired phones on your tailnet read and drive your sessions. Off by default; turning it off disconnects every phone and cancels pairing."
        status={!running && !cfg?.enabled ? "Needs Tailscale connected on this computer." : undefined}
        checked={!!cfg?.enabled}
        disabled={!cfg || (!running && !cfg.enabled)}
        onChange={setEnabled}
      />
      {cfg?.enabled && (
        <SettingRow
          id="mobile-mirroring"
          title="Local web apps on your phone"
          detail="Paired phones can open the web apps running on this computer (dev servers, containers, previews) at the same localhost address. Nothing is exposed to your network: each connection goes through this link and needs the phone's pairing. While mirroring is on, other apps and web pages on the phone can also reach the mirrored ports. Debuggers (Chrome, Node, Electron), the Docker daemon and Ollama are never offered."
          checked={cfg.mirroring}
          onChange={setMirroring}
        />
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {!cfg && loadFailed && (
        <Notice tone="error">The mobile settings could not be read. This page tries again every few seconds.</Notice>
      )}
      {cfg?.enabled && <PairCard now={now} running={running} onPaired={refreshCfg} />}
      <div className="mobile-devices">
        <div className="section-label">Paired phones</div>
        {cfg && cfg.devices.length === 0 && <div className="mobile-empty">No phones paired yet.</div>}
        {cfg?.devices.map((d) => (
          <div className="mobile-device" key={d.id}>
            <div className="mobile-device-main">
              <div className="mobile-device-name">{d.name}</div>
              <div className="mobile-device-meta">
                {d.tailscaleLogin ?? "unknown account"} · last seen {lastSeenLabel(d.lastSeen, now)}
              </div>
            </div>
            {revoking === d.id ? (
              <span className="mobile-device-confirm">
                Revoke {d.name}?{" "}
                <Button variant="ghost" size="sm" onClick={() => setRevoking(null)}>
                  Keep
                </Button>{" "}
                <Button variant="danger" size="sm" onClick={() => revoke(d.id)}>
                  Revoke
                </Button>
              </span>
            ) : (
              <Button variant="danger" onClick={() => setRevoking(d.id)}>
                Revoke
              </Button>
            )}
          </div>
        ))}
      </div>
      {cfg?.port != null && <div className="mobile-port">Listening on port {cfg.port}</div>}
    </>
  );
}

function PairCard({ now, running, onPaired }: { now: number; running: boolean; onPaired: () => void }) {
  const [payload, setPayload] = useState<QrPayload | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  // What became of the code once a phone scanned it (mobilePairing.ts `pairCardStep`).
  const [card, setCard] = useState<PairCardState>({ phase: "idle" });

  const start = () => {
    setErr(null);
    invoke<QrPayload>("pair_start")
      .then((p) => {
        setPayload(p);
        setStartedAt(nowSecs());
        setCard((c) => pairCardStep(c, { t: "start" }));
      })
      .catch((e) => setErr(sayFailure("make a pairing code", e)));
  };

  // A scan spends the code on this computer at once, so the picture must go: a second phone
  // scanning it would be refused. The 4-digit prompt (PairPrompt) is the next step.
  const onPairedRef = useRef(onPaired);
  onPairedRef.current = onPaired;
  useEffect(() => {
    let disposed = false;
    const uns: (() => void)[] = [];
    void Promise.all([
      listen<PairRequest>("pair-request", ({ payload: req }) => setCard((c) => pairCardStep(c, { t: "request", req }))),
      listen<{ id: string; how: string }>("pair-resolved", ({ payload: r }) => {
        setCard((c) => pairCardStep(c, { t: "resolved", id: r.id, how: r.how }));
        // the new phone belongs in the list now, not at the next 5 s poll
        if (r.how === "allowed") onPairedRef.current();
      }),
    ])
      .then((ready) => {
        if (disposed) ready.forEach((f) => f());
        else uns.push(...ready);
      })
      .catch(() => {});
    return () => {
      disposed = true;
      uns.forEach((f) => f());
    };
  }, []);
  const spent = card.phase === "scanned" || card.phase === "done";
  useEffect(() => {
    if (spent) setPayload(null);
  }, [spent]);
  const cardText = pairCardText(card);

  // Kill the QR secret on your computer whenever the card stops showing it.
  const secretRef = useRef<string | null>(null);
  const cancelOnMac = () => {
    if (secretRef.current) invoke("pair_cancel", { secret: secretRef.current }).catch(() => {});
  };
  const cancel = () => {
    cancelOnMac();
    setPayload(null);
    setCard((c) => pairCardStep(c, { t: "cancel" }));
  };

  const left = payload ? secondsLeft(startedAt + PAIR_TTL_SECS, now) : 0;
  // The secret is single-use with a 5-minute TTL; once it lapses the QR is dead, so drop it.
  const live = payload && left > 0;
  secretRef.current = payload?.secret ?? null;
  const expired = !!payload && left <= 0;
  useEffect(() => {
    if (expired) cancelOnMac();
  }, [expired]);
  useEffect(
    () => () => {
      cancelOnMac();
    },
    [],
  );

  return (
    <div className="mobile-pair">
      {cardText && (
        <div className="mobile-empty" role="status">
          {cardText}
        </div>
      )}
      {!live && card.phase !== "scanned" && (
        <Button variant="primary" disabled={!running} onClick={start}>
          {card.phase === "done" ? "Pair another phone" : "Pair a phone"}
        </Button>
      )}
      {err && <Notice tone="error">{err}</Notice>}
      {payload && !live && <div className="mobile-empty">That code expired. Start again.</div>}
      {live && payload && (
        <div className="mobile-qr-card">
          <div className="mobile-qr" dangerouslySetInnerHTML={{ __html: qrSvg(JSON.stringify(payload)) }} />
          <div className="mobile-qr-side">
            <div>Scan with the Conduit app on your phone.</div>
            <div className="mobile-device-meta">
              {payload.dnsName || payload.ip}:{payload.port}
            </div>
            <div className="mobile-device-meta">
              Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
            </div>
            <Button variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
