import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { THEMES, type ThemeId, type ThemePref } from "../themes";
import { autoThemeLabel, desktopOs } from "../platform";
import { TelemetryToggle } from "../components/TelemetryToggle";
import { Btn, Check, Step, StepFooter } from "./StepParts";
import {
  PERMISSION_SAYS,
  askPermission,
  readPermission,
  type NotifyApi,
  type NotifyPermission,
} from "./notifyPermission";

interface LookStepProps {
  onBack: () => void;
  onNext: () => void;
}

const ORDER: ThemeId[] = ["warm-light", "warm-dim", "warm-near-black"];

/**
 * The system's own calls. The notification plugin puts `Notification` on the window and
 * answers `is_permission_granted` from Rust; these are the same two calls its JS package
 * makes, without taking the package on for them.
 */
const notifyApi: NotifyApi = {
  isGranted: () => invoke<boolean | null>("plugin:notification|is_permission_granted").then(Boolean),
  request: () => window.Notification.requestPermission(),
  current: () => window.Notification.permission,
};

/** The choices worth making before you start: how Conduit looks, whether it may reach you, and what it may count. */
export function LookStep({ onBack, onNext }: LookStepProps) {
  const themePref = useStore((s) => s.themePref);
  const setThemePref = useStore((s) => s.setThemePref);
  // Not known until the system has been asked, which takes a moment. Until then nothing is claimed either way.
  const [permission, setPermission] = useState<NotifyPermission>("default");

  useEffect(() => {
    let alive = true;
    void readPermission(notifyApi).then((p) => alive && setPermission(p));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <Step
      title="Make it yours"
      lead="All of it can be changed later, in Settings."
      footer={
        <StepFooter onBack={onBack}>
          <Btn variant="primary" autoFocus onClick={onNext}>
            Continue
          </Btn>
        </StepFooter>
      }
    >
      <section className="welcome-section" aria-label="Theme">
        <h2 className="welcome-name">Theme</h2>
        <p className="welcome-note">Pick one by looking. The window changes as you do.</p>
        <div className="welcome-themes" role="radiogroup" aria-label="Theme">
          {ORDER.map((id) => (
            <ThemeCard key={id} pref={id} label={THEMES[id].label} chosen={themePref === id} onPick={setThemePref} />
          ))}
          <ThemeCard
            pref="auto"
            label={autoThemeLabel(desktopOs(navigator.userAgent))}
            chosen={themePref === "auto"}
            onPick={setThemePref}
          />
        </div>
      </section>

      <section className="welcome-section split" aria-label="Notifications">
        <div>
          <h2 className="welcome-name">Notifications</h2>
          <p className="welcome-note">{PERMISSION_SAYS[permission]}</p>
        </div>
        {permission === "default" && (
          <Btn onClick={() => void askPermission(notifyApi).then(setPermission)}>Allow notifications</Btn>
        )}
        {permission === "granted" && (
          <p className="welcome-allowed">
            <Check size={12} />
            Allowed
          </p>
        )}
      </section>

      <section className="welcome-section" aria-label="Usage statistics">
        <TelemetryToggle />
        <p className="welcome-note">
          Conduit collects <strong>anonymous</strong> usage stats (app version, OS, a random
          ID) to gauge how many people use it — never code, prompts, paths, or personal data.
          You can change this anytime under Settings ▸ Privacy.
        </p>
      </section>
    </Step>
  );
}

interface ThemeCardProps {
  /** Welcome offers the built-ins only; a plugin theme is picked from the theme switcher. */
  pref: ThemeId | "auto";
  label: string;
  chosen: boolean;
  onPick: (pref: ThemePref) => void;
}

/** A theme drawn as the window it makes: a sidebar, a panel, a mark in its accent. */
function ThemeCard({ pref, label, chosen, onPick }: ThemeCardProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={chosen}
      className={`welcome-theme ${chosen ? "chosen" : ""}`}
      onClick={() => onPick(pref)}
    >
      {pref === "auto" ? (
        // Follows the system: light on one half, dark on the other.
        <span className="welcome-theme-window auto" aria-hidden>
          <Mini id="warm-light" half />
          <Mini id="warm-near-black" half />
        </span>
      ) : (
        <span className="welcome-theme-window" aria-hidden>
          <Mini id={pref} />
        </span>
      )}
      <span className="welcome-theme-label">{label}</span>
    </button>
  );
}

function Mini({ id, half = false }: { id: ThemeId; half?: boolean }) {
  const v = THEMES[id].cssVars;
  const side = (
    <span className="welcome-theme-side" style={{ background: v["--sidebar-bg"] }}>
      <i style={{ background: v["--text-mid"], width: "70%" }} />
      <i style={{ background: v["--text-dim"], width: "90%" }} />
      <i style={{ background: v["--text-dim"], width: "55%" }} />
    </span>
  );
  const main = (
    <span className="welcome-theme-main" style={{ background: v["--panel-bg"] }}>
      <i style={{ background: v["--accent"], width: "45%" }} />
      <i style={{ background: v["--text-mid"], width: "80%" }} />
      <i style={{ background: v["--text-dim"], width: "60%" }} />
    </span>
  );
  if (half) return <div>{id === "warm-light" ? side : main}</div>;
  return (
    <>
      {side}
      {main}
    </>
  );
}
