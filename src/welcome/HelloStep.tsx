// The app's own icon, as the Dock shows it.
import appIcon from "../../src-tauri/icons/128x128@2x.png";
import { FleetPreview } from "./FleetPreview";
import { ArrowRight, Btn, StepFooter } from "./StepParts";

/** The first thing a new person sees: what Conduit is, shown and said once. */
export function HelloStep({ onNext }: { onNext: () => void }) {
  return (
    <>
      <header className="welcome-header hero">
        <img src={appIcon} alt="" width={44} height={44} draggable={false} />
        <h1>Welcome to Conduit</h1>
        <p className="welcome-lead">
          Run many coding agents side by side, each in its own session. Put a Conductor over
          them, talk it through in a Room, or hire an agent that works on a schedule.
        </p>
      </header>

      <div className="welcome-hero-body">
        <FleetPreview />
      </div>

      <StepFooter note="Setting up takes about two minutes.">
        <Btn variant="primary" autoFocus onClick={onNext}>
          Get started
          <ArrowRight />
        </Btn>
      </StepFooter>
    </>
  );
}
