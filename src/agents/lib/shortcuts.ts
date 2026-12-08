/**
 * The keys the app answers to, as data. Settings lists them all on one page,
 * and a view can show its own on a sheet, from the same lists. A shortcut is
 * added here, or beside the view that owns it in this shape, and nowhere else.
 */
export interface Shortcut {
  /** The keys pressed together, as drawn on a key each: ["⌘", "K"]. */
  keys: string[];
  does: string;
}

const onMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** The key that goes with a letter for a command: Command on a Mac, Control everywhere else. */
export const MOD_KEY = onMac ? "⌘" : "Ctrl";

export const APP_SHORTCUTS: Shortcut[] = [
  { keys: [MOD_KEY, "K"], does: "Find or jump to a room, a project, an agent, a session or a task" },
  { keys: [MOD_KEY, "1"], does: "Go to Now" },
  { keys: [MOD_KEY, "2"], does: "Go to Work" },
  { keys: [MOD_KEY, "3"], does: "Go to Docs" },
  { keys: [MOD_KEY, "⇧", "B"], does: "Open or close the browser beside what you are doing" },
  { keys: [MOD_KEY, ","], does: "Open Settings" },
  { keys: ["Esc"], does: "Close what is open: a dialog, a menu" },
];

export const WRITING_SHORTCUTS: Shortcut[] = [
  { keys: ["Enter"], does: "Send the message" },
  { keys: ["Shift", "Enter"], does: "Start a new line" },
  { keys: ["↑"], does: "In an empty box, bring back the message you last sent there" },
  { keys: ["Esc"], does: "Leave the message box. Typing anywhere takes you back to it" },
  { keys: ["@"], does: "Tag a lead, an agent or a service" },
  { keys: [MOD_KEY, "V"], does: "Paste a picture into a message for a session" },
];

/** Now, the view of what every agent is doing. The keys work while nothing is being typed into. */
export const NOW_SHORTCUTS: Shortcut[] = [
  { keys: ["J", "K"], does: "On the overview: next and previous card, what needs you first (arrows work too)" },
  { keys: ["↑", "↓"], does: "On the timeline: previous and next project's lane" },
  { keys: ["←", "→"], does: "On the timeline: earlier and later session on a lane" },
  { keys: ["↵"], does: "Look into the session: what it said, its terminal, a place to answer" },
  { keys: ["Esc"], does: "Close it again" },
];

/** Docs: the list of every doc, and the page you write on. */
export const DOCS_SHORTCUTS: Shortcut[] = [
  { keys: ["N"], does: "New doc, from the list of docs" },
  { keys: ["/"], does: "Find in docs from the list. On a page, open the list of blocks" },
  { keys: ["↵"], does: "From the title, go to the text" },
  { keys: [MOD_KEY, "B"], does: "Bold. Italic is I" },
  { keys: [MOD_KEY, "S"], does: "Save now. Docs save themselves, so this only confirms it" },
  { keys: [MOD_KEY, "Z"], does: "Undo" },
];

export const SETTINGS_SHORTCUTS: Shortcut[] = [
  { keys: ["/"], does: "Search every setting" },
  { keys: ["↑", "↓"], does: "Move between sections" },
];
