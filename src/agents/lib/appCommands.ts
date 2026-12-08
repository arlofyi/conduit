import { useEffect, useEffectEvent } from "react";

/**
 * Things asked of the app from outside the component that does them: the
 * menu bar asks for the jump palette, which the sidebar owns, and for a new
 * session, which the project in view owns. The asker says the name. Whoever
 * can do it is listening, and if nobody is, nothing happens.
 */
export type AppCommand = "jump" | "new-session";

const eventName = (command: AppCommand) => `rooms:${command}`;

export function sendCommand(command: AppCommand): void {
  window.dispatchEvent(new CustomEvent(eventName(command)));
}

/** Does `run` whenever the command is asked for, for as long as the component is on screen. */
export function useCommand(command: AppCommand, run: () => void): void {
  const act = useEffectEvent(run);

  useEffect(() => {
    const listen = () => act();
    window.addEventListener(eventName(command), listen);
    return () => window.removeEventListener(eventName(command), listen);
  }, [command]);
}
