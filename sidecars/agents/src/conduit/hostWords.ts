/**
 * The few words that name the program around this one, on a screen or in a browser tab.
 *
 * As Rooms' own sidecar the app is "Conduit Rooms" and a service is signed in to from its
 * row in the sidebar. Inside Conduit (config.ts `embedded`) the app is "Conduit", and a
 * service's chat has no actions: signing in again is in Settings, under MCP servers.
 * A sentence that told the person to go back to an app they do not have, or to a place
 * with no button, was the defect this file exists to stop. Pure; tested.
 */
export interface HostWords {
  /** What the person calls the app they came from. */
  app: string;
  /** Appended to "X needs you to sign in again.": where that is done. */
  signInAgain: string;
}

const ROOMS: HostWords = {
  app: "Conduit Rooms",
  signInAgain: "Open it from the sidebar to do that.",
};

const CONDUIT: HostWords = {
  app: "Conduit",
  signInAgain: "Sign in to it in Conduit's Settings, under MCP servers.",
};

export function hostWords(embedded: boolean): HostWords {
  return embedded ? CONDUIT : ROOMS;
}
