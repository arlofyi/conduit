# Changelog

All notable changes to Conduit are documented here. This project uses
[semantic versioning](https://semver.org/).

## Unreleased

## 0.65.0 — 2026-12-31

- **Changed — a message sent from the phone is never lost.** It is saved on the phone the moment
  you press Send, and goes to your computer when it can be reached, once, in the order you sent
  them. That holds if the network drops, the app is closed or Conduit restarts. Files go the
  same way.
- **Added — you can see how far each message got:** on this phone, on your computer, waiting for
  something (and for what), or with the agent. If Conduit cannot tell whether one arrived it says
  so and lets you choose, instead of sending it twice.
- **Added — write while you are offline.** Messages, new sessions and general chats wait on the
  phone and say "Will send when connected". What you were typing is kept too, per chat.
- **Added — copy part of a chat message.** Hold a message, then "Select text".
- **Added — a bar for an approval you cannot see.** When a permission or a question is waiting
  further down the chat, "Show" takes you to it.
- **Fixed — a message sent while Claude was working now shows in the phone's chat.** Claude keeps
  those in another form, which Conduit did not read.
- **Fixed — a crashed agent is not given the session's first message again.** Conduit brought the
  agent back by running its start command once more, first message included (macOS and Linux).
- **Fixed — text typed for you just after Conduit restarts is sent.** Its Enter could arrive as a
  new line, and the text joined the next message. This also held for a Conductor's messages.
- **Fixed — a first message that starts with a dash, or is one word, starts the session.** Claude's
  command line read "mcp" or "update" as one of its own commands and ran that instead.
- **Fixed — closing a shell that had already ended closes only that one.** With several shells beside
  a session, it could close another (macOS and Linux).
- **Fixed — Escape closes Settings and "Review last turn" when a terminal had the keyboard.** It
  went to the agent behind them, where it can interrupt a turn, and so did anything you typed.
- **Changed — an idle session you have open on the phone is not stopped.** Opening a stopped
  session on the phone shows its chat without starting it.
- **Fixed — phone alerts sound and vibrate (Android).** Alerts never asked the phone to vibrate.
  "Agent needs you", "Agent failed" and "Agent finished" are now three kinds of alert, each with
  its own sound and vibration in Android's settings. If you had changed how the old ones sound,
  set it again.
- **Changed — the phone tells you when an agent finishes, without being asked to.** "A session
  finishes" is on by default, and is switched on once for phones already set up. Your computer
  now decides when an agent is finished: its turn is over and no command or helper it started is
  still running. If something keeps running (a dev server), you are told after two minutes, and
  the alert says so. The alert shows the agent's last words.
- **Added — "Send a test alert" in the phone's Settings,** and a line that says why the phone
  would stay quiet: silent mode, Do Not Disturb, or a kind of alert that is muted.
- **Changed — the phone's permanent notification says what your agents are doing** ("2 working ·
  1 needs you") instead of promising to notify you.
- **Changed — a question you left unanswered stays in the phone's notifications** when you put
  the app away, without a second sound. A banner inside the app now also vibrates.

## 0.64.1 — 2026-12-28

- **Fixed — sessions that would not start with many projects.** With around 40 projects or
  more, Conduit could run out of files it was allowed to open soon after launch. Sessions and
  terminals then failed with "Too many open files", and changes might not be saved. Memory now
  keeps only the projects it is using open, and Conduit asks macOS for a higher limit.

## 0.64.0 — 2026-12-26

- **Added — a real canvas for `.canvas` files.** Sticky notes, text, 31 shapes, sections and
  connectors from a toolbar; drag from a card's side to join two cards, or click the dot there
  for the next one. Snap, resize, tidy up, duplicate, undo. Notes and images show their
  contents on the board. The file stays a standard JSON Canvas that opens in Obsidian; shapes
  and bent lines are Conduit's own additions, which other apps draw plainly. "New canvas" is
  in the Files menu.
- **Added — a spreadsheet grid for CSV and Excel files.** Column letters, frozen headings, a
  formula bar, copy, and the sum of what you select. CSV is edited in place, with paste, undo
  and adding or deleting rows and columns. Excel keeps its number formats, colours, widths and
  merged cells, and is read-only.
- **Added — Word files look like Word files.** White pages with their margins, fonts, tables,
  headers and lists, with zoom and fit to width. Read-only.
- **Added — an audio player.** A waveform to seek on, ten-second skips, playback speed, and
  "Add a note at" the moment you are listening to.
- **Changed — Conduit asks before reading documents in your own notes folder.** PDF, Word and
  spreadsheet files in a folder you attached are read into memory only once you switch that
  on in Settings, Memory. Folders Conduit made are read as before.
- **Fixed — a document added just after switching on "Send new documents to Claude" is sent.** It was counted as
  already there and skipped for good.
- **Changed — "What changed" in Docs is a row with an icon.** It looked like a search field.
- **Added — documents in a vault are remembered.** PDF, Word and spreadsheet files you put
  in a memory vault are read in page by page, so memory search finds them and names the
  page. Each gets a page under `_conduit/Sources/` saying where it is now, or that it has
  left the vault; a file you edit becomes a new version that replaces the old one.
- **Added — read new documents for what matters (off by default).** Per memory, in
  Settings → Memory: Claude, with no tools, picks out each new document's decisions,
  facts and questions, citing its pages. They wait for you under What changed.
- **Added — choose the model that reads for memory.** Haiku, Sonnet, Opus or Fable, in
  Settings, Memory, for ended sessions, new documents and what hired agents learn.
- **Added — memory search.** Sessions get a `memory_search` tool over what they may read,
  best first; a decision that was replaced is listed last and says so.
- **Added — conflicting decisions are flagged.** A proposed decision that may conflict with
  one in force says so under What changed in Docs and is never accepted by itself; accepting
  it can replace the old one.
- **Added — read ended sessions for what is worth keeping (off by default).** When a shared
  session ends, Claude, with no tools, picks out its decisions, facts, open questions and
  preferences from Conduit's own copy of the transcript, each citing its lines; they wait for
  you to accept them. Never for a private session. A switch per project in Settings, Memory.
- **Added — find and purge.** Settings, Memory can search everything Conduit remembers and
  purge a record for good, with every copy Conduit made of it.
- **Changed — hired agents remember in Conduit's memory.** An agent you hired now keeps its
  memory in Conduit's ledger, imported once from where it was kept before (the old store is
  left untouched), so search, review, privacy and purge reach it. Its `recall` and `history`
  answer by keyword search instead of embeddings.
- **Added — isolated sessions.** A session can be isolated, from the New Session dialog or
  the session menu. It reads nothing but its own work: no other session, no project, profile
  or global memory, no vault, and none of app control, machines, connected services, plugin
  tools or your own MCP servers. It always runs in its own worktree. Isolation is separate from
  "sensitive", which says who may read the session. It is not a sandbox: it keeps the session
  out of Conduit's tools and out of Claude's file tools, not out of the files themselves. For
  agents other than Claude it is only what Conduit withholds. It takes effect at the
  session's next start. A session started after it is not on its list of refused folders
  until its own next start, and the project folder cannot be refused to it.
- **Added — a private Conductor can run private workers.** A sensitive Conductor now reads
  the results, terminal and memory of the sensitive workers it started, and hears when one
  finishes or needs you. Nothing outside that group reads inside it, and the workers do not
  read each other. Such a Conductor stays sensitive, however the group formed: clearing the mark is
  refused.
- **Fixed — a Conductor no longer hears of private sessions it may not read.** News that a
  session finished or needs input reached the project's Conductor for every session,
  sensitive ones included.
- **Changed — memory beyond Claude is marked experimental.** Settings, Memory now says that
  memory and privacy for Codex, OpenCode, Hermes, Command Code and the other agents are
  experimental: they were tested with stand-ins, not yet with each agent's own program.
- **Fixed — a private session's terminal snapshot stays private.** The copy of its screen
  Conduit keeps for a cold restart is now readable by you alone, and other Claude sessions'
  file tools, and every room's, are refused the folder of snapshots, as they are its
  transcript and worktree.
- **Fixed — a session's hook key is no longer on the session's own command line.** Other
  accounts on the computer could read it there for the session's whole life; it now reaches
  the agent in a private file that is removed once read. Each status post still names it to
  `curl` for the moment the post takes.
- **Fixed — correcting a decision replaces it.** When you change a decision on a memory page
  and accept the correction, the old decision moves to Replaced and only yours stays in force
  and in the brief. Deleting a decision's line withdraws it. Your ruling reads as the words you
  wrote, without link syntax or a cut-off word.
- **Fixed — a private session is told the truth about its records.** `memory_record` now says
  a private session's records stay sealed unless you promote one by hand.
- **Fixed — memory's databases stay small.** Each ledger's log is now cut back regularly
  instead of keeping a few megabytes per project.
- **Fixed — memory pages inside Conduit's data folder are private.** They are now readable by
  you alone, like the rest of that folder.
- **Fixed — stopping a session records its end once.** A session's page no longer shows two
  "ended" lines for one stop.
- **Fixed — the private start question answers "Not now" by default.** A stray Enter or Space,
  or a key pressed as the question opens, can no longer start a private session.
- **Fixed — a status post carrying another session's key is refused.** It used to be kept as
  an unconfirmed claim.
- **Added — memory reaches more agents.** Codex, OpenCode, Hermes and Command Code sessions
  (Command Code in its own worktree) can now read and record memory as Claude sessions do.
  Settings, Memory says which agents are reached and which are not yet.
- **Added — a short memory brief at the start of a session.** A session that can read its
  project's memory starts with the decisions in force and what changed since it last ran,
  and can ask for the brief again at any time.
- **Added — Conduit records what every agent edits.** Files an agent changes are recorded
  for every agent, not only Claude, by looking at the session's folder when a turn ends.
- **Changed — a private session asks before it starts when its agent cannot keep it
  private.** If a session is marked local only but its agent has no local model, or its
  agent keeps a memory Conduit cannot switch off, Conduit asks once for that session before
  starting it.
- **Changed — Claude sessions cannot read other memory or other private sessions' files.**
  Their file tools are kept out of memory they may not read, other private sessions'
  folders and conversations, and Conduit's copies of chats. The shell can still read files;
  this keeps them out of the tools.
- **Changed — a private Codex session has Codex's own memory switched off.**
- **Fixed — per-session settings for OpenCode and Hermes now reach every session.** With
  sessions kept alive, a later session could get the first session's endpoint settings or
  none. Keys no longer appear in the session's command line.
- **Removed — the unused "seed memory" field on sessions.** No screen set it and nothing
  read it.

- **Added — PDF, Word and Excel files open in Docs.** Read them in place; "Open in default
  app" hands them to your own app. Nothing in them is fetched from the internet.
- **Added — CSV files open as a grid you can edit.** Only the cells you change are written,
  and a file Conduit could not write back exactly as it was opens read-only.
- **Added — audio and video play in Docs, and diagrams draw in Reading mode.**
- **Added — a note beside any file.** "Notes on this file" makes `<file> (notes).md` next to
  it, linked back to the file; in a PDF, "Add a note for this page" adds a section for the
  page you are on.
- **Added — agents record what is worth keeping.** A coding session can record a decision,
  a fact, an open question, a log line or a preference, and file a document. It stays in that
  session's own memory until you accept it for the project.
- **Added — a session's records reach its project as one proposal.** When a session ends or
  you stop it, what it recorded waits under What changed in Docs; accept or reject it there.
  Each project can accept routine proposals without asking (Settings → Memory).
- **Added — Conduit writes pages of what each scope remembers.** A `_conduit` folder holds a
  Home page, the decisions in force and those replaced, a timeline, sessions and documents,
  each line linked to where it came from. Editing one of those pages asks you to keep your
  change instead of being overwritten.
- **Added — Settings → Memory.** Switch memory on or off per project, profile and your notes,
  choose its folder and which projects may read it, and see how much space it takes.
- **Added — promoting from a private session by hand.** What a sensitive or local-only
  session recorded stays with it; under What changed you can share one of its records with
  its project, in your own words.
- **Added — Docs opens any memory folder.** The vault's name in Docs is a menu of the memory
  folders you can browse, without changing which vault is yours.
- **Changed — agents propose changes to your notes instead of making them.** A change an
  agent asks for waits under What changed until you accept it, and is not made if the note
  changed in the meantime. Conduit's own pages under `_conduit` are never an agent's to edit.
- **Changed — a private session can read your notes.** It still cannot change them.
- **Added — Conduit keeps a record of the work in each project.** Each session's start and
  end, the files it edits and the commits it makes are recorded per project on this
  computer, by Conduit itself. A sensitive or local-only session's work is kept in its own
  private record; its project learns only when it worked, not what it did.
- **Added — "What changed" in Docs.** Every note an agent changed is listed with what it
  changed, line by line. Keep it, undo it (only while the note still holds what the agent
  left), or open the note. Changes that replaced your own text are listed first, and the
  Docs sidebar counts the ones you have not seen.
- **Added — agents can ask for a file's history.** A coding session can ask Conduit which
  sessions edited a file and which commits changed it, newest first.
- **Changed — the list of agent writes moved from Settings into Docs** and no longer drops
  old entries.
- **Changed — links stored as note properties count as links.** A property such as
  `related: "[[Plan]]"` shows in the linked note's backlinks, and renaming the note updates
  it.
- **Fixed — private sessions no longer get Continuity.** A session marked sensitive or local
  only starts without the Continuity plugin, so nothing it does lands in the database other
  sessions read.
- **Fixed — a chat that has read a private session can no longer write to the vault.** Once
  a root chat has read a sensitive or local-only session, it can still read your notes but
  not change them, whatever the chat's vault setting says.
- **Fixed — remote images in notes and chats wait for a click.** An image from the web shows
  which site it would load from, and loads only when you click it. Opening a note or a chat
  no longer contacts that site by itself. A diagram whose node shows an image from another
  site is left as text, with a line saying why.
- **Fixed — a worker inherits its Conductor's privacy.** A worker started by a sensitive or
  local-only Conductor is sensitive or local only too, and Conduit records which session
  started it. A sensitive Conductor cannot read its sensitive workers' output either: each
  one is siloed from every other session, the one that started it included.
- **Changed — "sensitive" and "local only" now apply whether or not private mode is on.** A
  sensitive session is never read by other agents and never streamed to your phone, and a
  local-only session always needs a local model endpoint. Private mode now switches only
  the clearance levels.
- **Fixed — a private Claude session no longer shares Claude's own project memory.** A
  sensitive or local-only Claude session runs with Claude's auto memory off, so it neither
  reads nor adds to the memory other sessions in the same repository share. Not yet checked
  in a running session.

## 0.63.2 — 2026-12-14

- **Fixed — a sidebar that reordered itself on every turn.** Projects no longer jump up
  and down as their sessions move between working and done, and a busy repo no longer moves
  up among your products. Products stay above the line and repos below it, each in your
  order; the status shows on the row.

## 0.63.1 — 2026-12-11

- **Changed — quiet sessions fold away inside a project.** Stopped and not-yet-started
  sessions collapse under an "N quiet sessions" row at the end of their project, as quiet
  projects already do. The session you are looking at never folds away.

## 0.63.0 — 2026-12-10

- **Added — read and edit a Lead's brief.** A Brief button in a project's Lead chat shows
  what the Lead knows about the project before it looks at the code. You can edit the
  Lead's brief, and write your own "From you" notes beside it: the Lead reads them on every
  reply and trusts them over the brief and the code where they disagree. Rewriting the brief
  never touches your notes. "Rewrite from the repo" has the Lead write it again now.
- **Added — briefs that keep up with the code.** Once ten commits have landed since a
  project's brief was written, the Lead writes it again in the background, keeping your
  edits unless the code shows they no longer hold. Before, a brief was written once and
  never again.
- **Fixed — a scheduled agent that said it could not reach the Leads.** An agent you hired,
  run on a schedule, now knows it can ask a project's Lead, read its brief, and have missing
  or out-of-date briefs written.

## 0.62.0 — 2026-12-09

- **Fixed — a Windows build that did not compile.** 0.61.0 shipped no Windows update; this release does.
- **Added — the Work page.** Work in the sidebar is now a task tracker for you and your
  agents: a board you drag cards across or a list, grouped by state, project, owner or
  priority, with search, filters, subtasks, labels, due dates, comments and each task's
  history. Press C (or use "Work: new task" in the command palette) and write a task in
  one line, for example `Fix login redirect !high @me due:fri +auth`. Press ? on the page
  for its keys. An open task has its own address, so Back, Forward and a reload keep it.
  The page needs Agents switched on (Settings → General) and says so when they are off.
- **Added — tasks your agents can see and make.** A hired agent or a project's Lead can be
  given a task, and the tasks agents make while they work appear on the page as they are
  made. "Hand to" tells the agent or Lead the task is with to take it on now, and offers
  its chat. A Lead can start sessions for the task; the task itself stays yours to move.
- **Added — start a session on a task.** A task on a project has "Start a session": Conduit
  opens a new session in that project with the task as its brief. The card then shows what
  that session is doing (working, needs you, done), the task opens the session, and when
  the session's turn ends the task moves to In review with a note. A private session is
  shown only as "a private session".
- **Added — a count beside Work.** The sidebar shows how many open tasks are with you.
- **Added — a Now page you can work from.** Now shows what is waiting on you, what is running and what finished, across the projects this window shows, with a summary line and a count for each. A session that needs you says how long it has waited and what for.
- **Added — answer from Now.** A question or a tool permission Conduit is holding is answered on the session's own card on Now, with the same choices as before. While Now is showing, that item is drawn there and not also in the corner of the window. Work a room proposes to start is listed there too.
- **Added — reply to a session without opening it.** A waiting, finished or idle session has a message box on Now. A stopped Claude session is started with your message as its first prompt; when a message cannot be delivered, the page says why and keeps your text.
- **Added — peek at a conversation.** Peek opens the end of a Claude session's conversation in a panel over Now, with a reply box, without opening its terminal.
- **Added — more on Now.** Working sessions show what they are doing, for how long, how full their context is and their running jobs. Finished sessions show the agent's last words, a failed turn says what failed, and "Mark seen" clears one without opening it. A side column shows the account limits closest to running out, running jobs, the next scheduled runs of hired agents, and Claude's service status when there is a problem. Idle, stopped and not yet started sessions are under "Earlier".
- **Added — keyboard on Now.** J and K (or the arrows) move between cards, Enter opens the session, P peeks, R replies, 1 to 9 answer a held question, E marks a finished session seen.
- **Changed — the number beside Now.** It now also counts a session whose question or permission Conduit is holding, from the moment it is held, so it always equals the session cards under "Needs you".
- **Added — a hired agent can ask a project's Lead, and have project briefs written.** A
  hired agent used to know your projects by name only, and had no way to learn more. It can
  now put a question to a project's Lead, which reads the code to answer; read a project's
  whole brief; and have the Leads of projects with no brief write theirs. It still cannot
  open a file, run a command, or reach a session itself.
- **Added — a project's Lead can use the Work page's tasks.** It can list, read, create,
  update and comment on tasks, so a task handed to a Lead is moved and commented on by the
  Lead that took it.
- **Fixed — a project brief or a persona could read a private session's worktree.** Only the
  Lead's own replies kept out of them. Every read of a repo by an agent now leaves private
  sessions' worktrees out, and reads nothing when Conduit cannot say which they are.
- **Fixed — an agent's letter sat at the corner of its avatar.** The letter is now drawn in
  the middle of the box, and is no smaller than 8px, so a sidebar avatar can be read.
- **Fixed — a task could only be dragged into a column that already held one.** On the Work
  board an empty column never took the drop: the card went to the nearest card in the column
  beside it. The column under the pointer now decides.
- **Fixed — small things that looked wrong on screen.** The empty canvas's two hint lines
  ran into each other and under the "Needs you" rail; they now sit one under the other,
  centred in the visible board. On Work, the Sort button no longer wraps onto two lines in a
  narrow window. Settings, Routing called the third choice "3th". Settings, MCP servers drew
  each agent's name under the next agent's mark; a heading is now the mark over the name. In
  a narrow pane the agent pill no longer draws over the first view button. Now no longer
  shows a "Needs you 0" heading under "All quiet". About describes Conduit as it is today.
- **Fixed — running the end-to-end tests could change the installed app's own settings.** The
  test build had the same app identifier as the real one, and the web view keeps per-window
  settings (the last project, the canvas, the Work layout) by identifier, so a test run wrote
  into the installed app's. The test build now has its own identifier. Two checkouts running
  the tests at the same time also no longer share a data folder or drive each other's window.
- **Fixed — a file that could not be created, renamed, moved or deleted said nothing in the window.**
  The reason went out as a system notification, which is not shown when notifications are
  off or a Focus mode is on. It is now a message in the window, in plain words ("something
  with that name is already there"), and the name you typed stays in the row so you can
  change it. Discarding changes, showing the diff, "Reveal in Finder", "Open in VS Code"
  and a worktree that could not be removed say theirs the same way; the last one says
  where the folder still is.
- **Fixed — error messages showed the system's raw text.** Lines such as "Permission denied
  (os error 13)" or a full path are replaced by a sentence saying what did not happen and
  what to do, in the file tree, Settings (Mobile, Docs, Plugins, Command Code,
  Orchestration, Machines), Docs, the task board, Now and a pane that could not start. The
  original text is kept in Settings → About → Diagnostics.
- **Fixed — "Copy Path" and "Copy Relative Path" on a file tab could copy nothing.** They
  now copy every time and say "Path copied". Copying the diagnostics report, the tmux
  install line and the orchestration rules is fixed the same way.
- **Fixed — a link that could not be opened in the browser did nothing.** Conduit now says
  so and names the site. A mail link in a document copies the address, where it used to
  do nothing at all.
- **Fixed — "Open that window" and the profile menu did nothing when the window could not be opened.**
  They now say it could not be opened.
- **Fixed — pasting a picture into a terminal could do nothing.** When the picture cannot
  be saved for the agent to read, Conduit says so.
- **Fixed — a session that never started in the background was only noted in the log.**
  After its third failed try Conduit names the session and says to open it or stop and
  start it again.
- **Fixed — a service that refused to sign in showed only a "Sign in" button.** The reason
  the service gave ("could not be reached", "did not accept that token") is shown under
  the service, and the "finish signing in" notice turns into the reason with "Try again".
  The list of services says why it could not be loaded.
- **Fixed — "Hire an agent" and "Connect a service" opened forms that could not work.** In a
  build without the agents engine, or when it did not start, both "+" buttons are off and
  their tooltip says why, instead of taking a name and a brief first.
- **Changed — the starter schedules for a hired agent.** "Morning review", "Drift check" and
  "Weekly summary" now ask for the tasks in Work, the agent's notes and your docs. They
  used to ask it to go through every project's sessions and to ask a lead, which a hired
  agent cannot do in Conduit.
- **Fixed — after "Restart without plugins" the Plugins page had no way back.** Its restart
  button offered "Restart without plugins" again. It now reads "Restart with plugins", and
  the notice says how plugins come back.
- **Fixed — a Markdown file forgot whether it showed Preview or Source.** Splitting the pane,
  dragging the tab to another pane, or visiting another page and coming back reset it to
  the default. The choice is now kept for the run; two panes on the same file can still
  show source in one and the preview in the other.
- **Changed — the canvas is called the canvas.** Its setting, its tooltips and "Remove from
  canvas" no longer call it a board, which is the name of the task board.
- **Changed — the language-server chip names the server.** "Start rust-analyzer" or "Start
  TypeScript server", with the server in the tooltip and in the question asked before it
  starts; a missing or failed server is named in the chip too.
- **Fixed — the agents engine could be asked for every session's last words.** Two of its
  addresses (for another app's Now page and timeline) read each session's conversation,
  private sessions included. No Conduit screen used them; inside Conduit they are now
  closed.
- **Fixed — opening a room while its reply was arriving could drop the lines already shown.**
  A running turn's lines are kept until the saved conversation has caught up with them.
- **Fixed — a room opened in a second window while its turn ran showed no activity mark and no Stop.**
  The window now asks whether a turn is running when the room is opened.
- **Fixed — approving a dispatch for a project in another profile jumped to a project the sidebar did not list.**
  The work still starts; the message says which profile the project is in instead of
  moving you there.
- **Fixed — quitting ended running `conduit run` jobs without asking.**
  The quit question now counts running jobs and says they will be stopped.
- **Fixed — what a session reported back to its orchestrator could only be read by agents.**
  The Activity tab has a Fleet section once a session has reported: the brief each
  started session was given, the result it handed back with its outcome and files (click
  a file to open it, click the name to open the session), and the notes between sharing
  sessions. It is kept for the current run of Conduit and says so.
- **Fixed — "Share in project" did not say when it takes hold or which sessions share.**
  The menu item says it applies on the next start, a message after the change offers to
  restart a session that is between turns, and a sharing session carries a "shared" mark
  on its sidebar row.
- **Fixed — a Lead or Conductor could not give more work to a session that had been stopped.**
  A finished session is stopped after a few minutes, and a follow-up to it was refused
  with no way to start it. Sending to a stopped session now starts it again with its
  conversation and tells the orchestrator to send once it is up.
- **Fixed — the limit on how many sessions an orchestrator may start was shown nowhere.**
  Settings → Orchestration has a "Limits in force" section: sessions per project, new
  sessions per minute, the time to answer a stop request, and how many of the limit each
  project is using. It says plainly that the Planned settings do not change these. The
  page's scope can be set to any project, not only the one open behind Settings.
- **Fixed — removing an account, or choosing another default account, made its Claude sessions start over.**
  The conversation of every Claude session that moves is now copied to the account it
  moves to, as it already was when you moved one session by hand, and a message says how
  many were copied.
- **Fixed — an account whose folder had been moved or deleted was still shown and offered as usable.**
  Its sessions were quietly running on your normal login. Settings → Accounts now marks it
  "folder not found", the session's account chip turns amber and says where the session
  really runs, the account can no longer be newly chosen, and a message says so once when
  it is found missing.
- **Fixed — a room that started another room gave it access to every project.** The new
  room keeps its parent's projects, agent, model and other settings, and a message says
  which room started it.
- **Fixed — ticking Agent Teams or Conductor after a route picked another agent sent that agent's model to Claude.**
  The model a route picks is now used only while the session is that route's agent. The
  note under "What is this session for?" says when you have chosen a different agent.
- **Fixed — a "Start it" card showed only the first 220 characters of the work it would start.**
  "Show all" opens the whole brief. The card also says which room asked (click it to open
  that room) and how long ago, and the session it starts is named from the brief instead
  of "Dispatched".
- **Fixed — a "Start it" card did not follow a routing change.** A card that said no agent
  was available now updates as soon as a route is saved in Settings → Routing, and it says
  which agents are missing instead of one fixed sentence.
- **Fixed — a card for a request that had expired came back every time "Start it" failed.**
  It is removed, with a message that nothing was started.
- **Fixed — Settings → Routing showed every agent in a list as usable.** Each row is marked
  "not installed" or "low on quota" when session creation would skip it, and each kind of
  work says which agent it would use right now. The lists can be set for any project from
  the page, not only the one open behind Settings. A route that fails to save says so.
- **Fixed — a stop you allowed for an orchestrator destroyed the session's scrollback and left it looking alive.**
  Allowing a Conductor's or a Lead's request to stop a session now does exactly what your
  own Stop does: the session is marked stopped, its tab and sidebar dot follow, its
  scrollback is kept, and it no longer starts again by itself at the next launch.
- **Fixed — the stop question said "The Conductor" when a Lead had asked.** It names who
  asked, says the question is answered "no" after 60 seconds, and an Allow given after that
  now says nothing was stopped instead of doing nothing in silence.
- **Fixed — each session an orchestrator started took the pane you were in.** A session
  started by a Conductor, a Lead or a phone now opens its tab without coming to the front.
  A session you start from a "Start it" card still opens in front.
- **Fixed — long messages disappeared after four seconds.** An error stays at least ten
  seconds and any message stays long enough to read. "Couldn't reopen its previous
  conversation" now also has an "Open session" button.
- **Fixed — clicking a link in a room's reply replaced the whole app with that page.** A web
  link now opens in your browser and a `#heading` link scrolls to it. A link to a file says
  that a room cannot open it, instead of loading a blank page with no way back.
- **Fixed — pressing Stop in a room printed "error: claude exited with signal 9".** The
  thread now ends with "stopped". A turn that ends with an error and no reply at all now
  shows that error instead of nothing.
- **Fixed — deleting a room left its running turn going.** The turn is stopped with the
  room, and Conduit's copy of the conversation is no longer written back after the delete.
- **Fixed — a room gave no sign that its reply had arrived.** A room whose turn ended while
  you were on another page is marked in the sidebar until you open it.
- **Fixed — text typed in a room was lost on leaving the page.** The unsent message is kept
  per room and is there when you come back.
- **Fixed — every diagram in a document on the phone was saved under the last one's name.**
  Each is now "diagram 1", "diagram 2" and so on. A document whose diagram library did not
  load says so under each diagram instead of showing bare code.
- **Fixed — the phone's update card cut its own instructions short.** A message such as
  "Allow Conduit to install apps on the page that just opened, then come back and tap
  Update again" was one truncated line. It is now shown in full. "Check now" no longer
  forgets a finished download: "Open the installer again" stays for that build.
- **Fixed — tapping "needs you" in the phone's "Since ..." line could show nothing.** The
  line counts every profile and the list shows one. When the session that needs you is in
  another profile, the tap now shows all profiles.
- **Fixed — a general chat's settings sheet on the phone dropped edits made while not connected.**
  Closing the sheet asked "Discard your changes?" only when Save could work, so with the
  link down it closed without asking. It now asks whenever there are unsaved changes, and
  says under Save why it is off. The new-chat sheet says "Not connected" instead of
  showing "Starting the chat…" with a spinner that could not finish.
- **Added — forget any paired computer from the phone's Connect screen.** Each computer in
  "Paired with this phone" has its own Forget, so one that is gone for good can be removed
  without switching to it first.
- **Fixed — the pairing QR stayed on screen after a phone had scanned it.** A code works
  once, so a second phone scanning the same picture was refused. Settings → Mobile now
  takes the code down the moment it is scanned, says which phone scanned it and what to do
  next, and then how the pairing ended, with "Pair another phone" for a new code.
- **Fixed — the phone's new-session sheet offered projects from other profiles.** The
  Sessions list shows one profile; its "+" sheet listed every profile's projects, so a
  session started in one of them did not appear in the list you went back to. The sheet now
  offers the same profile's projects, and says so when the profile has none.
- **Fixed — pictures in a chat on the phone could not be opened.** An image in a session
  chat or a general chat was a cropped square with no tap. Tapping it now opens it full
  screen, where it can be zoomed, saved and shared.
- **Fixed — a sudo request on the phone could cover the whole app with nothing to press.**
  The request stayed over every screen after the connection dropped, when neither button
  could work, and Android's back button meant Deny. It is now shown only while connected
  and comes back when the connection does; "Not now" (and back) sets it aside without
  answering, and a "sudo request waiting" chip brings it back.
- **Fixed — the phone said "Interrupted by you" when nothing was sent.** With the link to
  your computer down, Interrupt in a session's sheet wrote the interruption into the chat
  and showed the session as idle while the agent kept working. It now records an interrupt
  only when it went out, and the row is off, with the reason, while not connected.
- **Fixed — Compact, Clear and a command's Run vanished when the phone was not connected.**
  The session sheet closed as if the command had been sent. Those rows are now off while
  not connected, and a command that could not be sent keeps the sheet open and says so. A
  message whose send fails keeps its text and attachments in the composer, and a new
  session that could not be requested says "Not connected" at once instead of "it may have
  started" twelve seconds later.
- **Fixed — the session sheet on the phone went stale while open.** Interrupt stayed after
  the turn ended, and Compact and Clear were missing for a session opened before the list
  had loaded. The sheet now follows the session as it changes.
- **Added — Start, Restart and Delete in the phone's session sheet.** A stopped session can
  be started from its sheet, a running one restarted (which is how a changed model, effort
  or account is applied to a session that is mid-turn), and a session deleted without going
  back to the list. Delete keeps the conversation and any worktree on your computer.
- **Fixed — the `conduit` command could not be updated or removed.** A command installed
  by Conduit 0.57 to 0.60 was read as someone else's file, so Settings showed it as not
  installed and both Install and Remove refused with "already exists and was not written
  by Conduit". It is recognised again and updates in place.
- **Added — a card on the task board can be worked by hand.** Open a card to edit its title,
  its description (Markdown, drawn formatted) and its labels, delete it, release a session's
  claim on it (the panel says who holds it and whether the lease is still running), or start
  the staged workflow. If a session changed the same text while you were editing, the panel
  says so before your save replaces it.
- **Added — board columns can be changed.** The board's Columns button adds, renames,
  reorders and removes columns. Removing a column that holds cards asks which column they
  move to and moves them first. A card that names a column the board does not have now
  shows under "No column" instead of disappearing.
- **Added — a machine's saved password can be removed.** A machine that signs in with a
  password has a "Forget password" button in its form. Before, a saved password could only
  be replaced.
- **Added — the board can be turned off for a project's sessions.** Opening a project's
  board has always given the sessions started in it the board's task tools, with no way
  back. The board's toolbar and Settings → General now list that and can turn it off.
- **Fixed — adding a card could add it twice.** Pressing Enter in the new-card box could
  add the card a second time, and Escape could add it once.
- **Fixed — a damaged saved setting could blank the window.** A stored MCP server list of
  the wrong shape stopped Conduit at launch with an empty window, and a damaged canvas
  could break the canvas page. Saved settings are now read field by field: a bad value
  falls back to its default, and an MCP list that cannot be read is kept as a backup
  instead of being written over.
- **Fixed — no editor errors on Linux when Conduit was started from the desktop.** The
  project's type checker was looked for through zsh when the app had no `$SHELL`, and a
  stock Ubuntu has no zsh. It now uses the account's own shell, like every other lookup.
- **Fixed — the window could not be dragged by its empty header areas.** The blank part of
  a tab row, the sidebar's top strip and the welcome's top strip are drag areas, but the
  window was not allowed to start a drag. Main and profile windows now are.
- **Fixed — board actions failed without a word.** A card that could not be added, moved or
  answered at a gate now says why, in place, and the typed title is kept. A board that
  cannot be read says so instead of showing "Loading board" for good. A blocked card no
  longer offers Approve and Request changes buttons that could not work.
- **Added — room options on the desktop.** A room's composer now carries a chip naming its
  real agent and mode. It opens the room's options: agent (for a room with no messages
  yet), model, effort, research mode, which of your MCP servers it may use (names only) and
  which projects it can see. They were only settable from the phone.
- **Added — rename and delete a profile.** The profile bar has a menu for both. Deleting
  says first what happens to the profile's projects, rooms and open window.
- **Added — move a session to another project.** A session's menu has "Move to project".
  It is offered for a stopped session with no worktree that is not a Conductor, and says
  why otherwise.
- **Added — model, effort, endpoint and "sensitive" when making a session.** The New
  Session dialog takes a model id, a reasoning effort and a pooled endpoint for agents that
  accept them, and can mark the session sensitive before it first starts.
- **Added — pages in the View menu.** Now, Work, Docs, and (when switched on) Canvas, and
  Board and Continuity for the current project.
- **Added — Open project and Open workspace.** Where a project's name opens its Lead, the
  project's menu has "Open project" and the Lead page has "Open workspace".
- **Added — a button to bring back a hidden sidebar.** A narrow strip at the window's left
  edge shows it again.
- **Fixed — the default agent applies everywhere.** A session made without the dialog (the
  menu, a shortcut, the palette) starts on the agent chosen in Settings, not always Claude.
- **Fixed — shortcuts act on the page you see.** Close tab, new tab, next and previous tab,
  Quick Open and the other pane keys no longer act on a hidden project while a room, Now,
  Docs, an agent's chat, a Lead, the canvas or Home shows. Cmd+W there leaves the page.
  Menu items do nothing while the welcome covers the app.
- **Fixed — idle auto-stop and "the session on screen".** A hidden project's active tab no
  longer counts as on screen while another page shows, so it is stopped like any other.
- **Fixed — About says what the update check found.** Not checked yet, current as of a
  time, failed with the reason, or an update you postponed. An install that fails is
  explained in plain words.
- **Fixed — Help, "Conduit on GitHub" opens the repository.**
- **Fixed — the welcome and Home.** The welcome no longer says Now is where you start.
  Home's empty state has buttons: add a project, go to Now, open the last project. "Show it
  again" no longer brings back First steps after you hid it. First steps counts hired
  agents and its "Hire an agent" button works.
- **Fixed — Settings search and the command palette.** Search finds the controls on every
  page, the palette lists every Settings page, Settings opens on General and reopens on the
  page you left, and the Model endpoints page points at the Session tab's Model section.
- **Fixed — removals ask first.** Removing an agent account, a plugin or an MCP server now
  says what it costs before doing it.
- **Fixed — Open plugins folder opens the folder.** It used to do nothing.
- **Fixed — failures that were silent.** "Mark sensitive" that could not be saved no longer
  shows as applied. The product dialog, the Mobile page, Quick Open and "Detect accounts"
  say when something failed or found nothing.
- **Changed — "Use only this endpoint" on Local models.** The switch was labelled "Local
  only", which is not true for OpenRouter or a remote server.
- **Fixed — Copy and links in agent replies.** The Copy button on a code block in a hired
  agent's, a service's or a Lead's reply now copies the block (and says so if it could not).
  A link in a reply opens in your browser; no link there can move Conduit's own window any
  more.
- **Fixed — a service in trouble stays on the MCP page.** A connected service whose check
  failed used to vanish from Settings → MCP servers, and its only Disconnect button went
  with it. It now stays as a row that says why it is not working, with Check again and
  Disconnect. A connected service that has no row (the engine is off its usual port) is
  listed too.
- **Fixed — signing in to a service again.** A service that needs you to sign in again now
  has a Sign in button on its row in Settings → MCP servers; the message that sent you to
  the sidebar, where there was none, now names that page. No agent can be switched on for a
  service while it cannot answer.
- **Fixed — disconnecting a service asks first.** The ✕ on a service's row now says what is
  forgotten and how many agents lose it before anything is disconnected.
- **Fixed — a connected service reaches your agents without opening Settings.** A service
  connected from the sidebar was only added to the MCP list, and a disconnected one only
  taken out of your agents, once Settings → MCP servers was opened. Both now happen as soon
  as the service changes.
- **Fixed — Open plugins folder opens it.** Settings → Plugins: the button now shows the
  plugins folder in your file manager, and the page shows the folder's path with a Copy path
  button and says how a plugin is installed.
- **Fixed — removing a plugin asks first.** Remove now names the folder that will be deleted
  and waits for your answer, and warns when the plugin is in developer mode. A removal, or
  any other action on that page, that fails now says why on the page.
- **Fixed — a plugin command that fails says so.** A plugin's command that throws or fails
  after it was picked from the command palette or run by its hotkey now shows a line naming
  the command, instead of doing nothing.
- **Fixed — you are told when an agent changes a note, wherever you are.** The line saying
  an agent created or changed a note only appeared while the Docs page was open. It now
  appears on any page, with an Open button that shows the note in Docs, and the list of
  agent changes in Settings → Docs updates while that page is open.
- **Fixed — a search result in Docs opens at its line.** Clicking a matched line in Docs
  search now goes to that line: the editor selects it in Live Preview and Source, and
  Reading mode scrolls to the paragraph that holds it (or the heading above it) and marks it
  for a moment. A note that is already open is shown in its own tab, not a second one.
- **Fixed — a hired agent is told what it can do in Conduit.** A hired agent and a connected
  service were still briefed as if they were in Conduit Rooms: told to start sessions, ask a
  project's lead and make pages with tools they do not have here. They are now told what
  they have: the web, their notes and memory, the task tracker, and your notes when Settings
  → Docs lets hired agents in. The page-writing tool is no longer offered, because no screen
  showed what it made.
- **Fixed — wording left over from Conduit Rooms.** Sentences in the Agents screens that
  spoke of rooms, tagging, asking a lead or "this Mac" now say what is true in Conduit, on
  all three systems. A failed reply from a hired agent or a service no longer says "The lead
  could not start", and a service's own sign-in page names Conduit.
- **Fixed — what memory needs is said plainly.** The Hire dialog promised every agent a
  memory. An agent's memory needs Ollama running on this computer; without it nothing new is
  remembered. The dialog and the Memory tab now say so.
- **Fixed — a chat says when it lost the agents engine.** If the agents engine stopped while
  an agent, a service or a Lead was replying, the reply just stopped. The chat now says it
  lost touch and is reconnecting. A reply that finished while the connection was down is
  marked unread in the sidebar when it comes back.
- **Fixed — a machine open to all projects is not shown as unused.** In Settings → Machines,
  the access badge of a machine open to every project was dimmed like one no project can
  use.
- **Fixed — a sudo card no longer takes the keyboard from what you are typing.** On Linux,
  the card asking for your password appeared with its field focused. If you were typing to
  an agent, the rest of your text went into the field and Enter sent it to sudo as a
  password attempt. The field now takes focus only when you are not typing anywhere else.
- **Fixed — a question with several parts can go back a step.** A question card with more
  than one part moved on as soon as you picked an answer, with no way to change it. It now
  has Back.
- **Fixed — a decision or message opened from Activity closes with Esc and shows a readable
  time.** The detail window in the right column's Activity tab ignored Esc and printed the
  raw timestamp.
- **Fixed — Find in Files opens.** The Search tab in the right column, and Edit → Find in
  Files (⇧⌘F), went straight back to Files. They now show the search panel.
- **Fixed — a chat message to a stopped session is no longer lost.** In the rich session
  view, sending a message to a session that is stopped or still waiting from the last run
  used to clear the text and do nothing. Sending now starts the session and delivers the
  message; if it cannot be delivered, the text stays in the box with the reason under it.
  The box also says when the session is stopped.
- **Fixed — closing one file no longer switches off errors in another.** In a repository
  with nested projects (a `tsconfig.json` inside a package), closing the last file of one
  language server made files held by another server lose their errors and completion.
- **Fixed — a language server that stops says so.** The chip in the editor went on naming
  the server as running after it crashed. It now reads "Language server stopped" with
  "Start again" beside it; a failed start offers "Try again".
- **Fixed — the install line for a missing language server can be copied.** It was only in
  a tooltip. It is now shown beside "No language server" with Copy and "Check again".
- **Fixed — reopening a file reads it again.** A file that could not be read, was binary or
  was too large to edit kept that answer until Conduit was restarted, even after the file
  was fixed and its tab closed and reopened.
- **Fixed — completion details come from the right language server.** With a Rust and a
  TypeScript server both running, the documentation for a suggestion could be asked of the
  wrong one and come back empty.
- **Fixed — tab keys follow the tabs you can see.** Ctrl+Tab and ⌘1 to ⌘9 (Alt+1 to 9 on
  Windows and Linux) counted the hidden tabs of stopped sessions, so ⌘2 could land on a
  stopped session instead of the second tab in the row.
- **Fixed — the Activity tab stays on what you are reading.** It switched from Decisions to
  Jobs by itself when the first job started.
- **Fixed — the task board says when a change was refused.** A card that could not be
  added, moved or approved failed without a word; adding now also keeps the title you typed.
- **Fixed — Idle sessions stop while another page is open.** With Now, Docs, an agent chat, a Lead or the task board showing, the last project's open tabs counted as being watched and were never stopped by the idle rule. Only sessions actually drawn on screen are spared now.
- **Fixed — The canvas keeps its cards through a reload.** Reloading the app while the canvas was showing emptied the board, because cards were checked against a session list that had not loaded yet.
- **Fixed — Two windows no longer erase each other's canvas changes.** A card, note or section added in one window was lost the next time another window saved the board. Each window now takes in what the other saved and keeps its own pan and zoom.
- **Fixed — Fit and the zoom reset on the canvas keep things in view.** Fit could land the cards off to one side on a board laid out far from its origin, and resetting to 100% threw the view somewhere else. Both now work about the middle of the view.
- **Fixed — The canvas leaves the tab row and the Needs you list alone.** Scrolling over either panned the board instead, and dropping a session on the tab row also put a card on the board, half out of sight.
- **Fixed — Escape and Delete on the canvas stay out of dialogs.** With Settings or another dialog open over the canvas, Escape also left the canvas and Delete could take the selected cards off the board.
- **Fixed — A canvas card from another profile shows its summary.** In a profile window, a card whose session belongs to another profile had an empty body; it now shows status and activity like a zoomed-out card.
- **Fixed — Saving agent memory or a skill no longer overwrites what the agent just wrote.** The file is read again before a save; if it changed since you opened it, you are told and can still save yours. A stray click outside the editor, or a text selection dragged past its edge, no longer closes it and discards unsaved text, and switching session closes it rather than saving into the other session.
- **Fixed — The Agent profile never shows a connected service's address.** That address carries the service's key; the row now reads "connected service".
- **Fixed — Changing model, reasoning or account no longer starts a stopped session or moves you off its tab.** A stopped or not-yet-started session keeps the change for its next start. Applying to a running one restarts it with its tab still in front.
- **Fixed — The Subagents list keeps updating for background subagents.** It stopped reading once the main turn ended, so work that carried on in the background looked frozen.
- **Fixed — The Files tab shows files an agent adds, removes or renames.** The tree listed a folder once and kept that until Refresh, which also folded every folder shut. It now lists the affected folders again when the set of changed files moves, and open folders stay open. Files git ignores still need Refresh.
- **Fixed — Changes rows for renamed files and for names with spaces or accents open the right file.** Git writes those as `old -> new` or in quotes, and the row opened (and Discard was given) that text instead of the path.
- **Fixed — Changes never shows another session's files.** After switching session the previous folder's rows stayed up until the new read finished, and a click or Discard then acted in the new folder. The list says "Reading changes…" until the read for the folder on screen has landed.
- **Fixed — Renaming or deleting a folder asks about unsaved files inside it.** Only the folder itself was checked, so a delete took edited open files with it and a rename left their tabs on paths that were gone. Open tabs under a renamed folder now follow it.
- **Fixed — File tree paths on Windows.** New files, renames, moves and Reveal in tree built paths with a forward slash, which gave one file two tabs and made Reveal do nothing.

## 0.61.0 — 2026-12-09

- **Added — pages from your agents.** A hired agent, a connected service or a project's
  Lead can answer with a page: a plan laid out, options side by side, a diagram. A card
  under the reply opens it in a panel beside the chat, which you can widen, fill the
  window with, or step through when there are several. A page is sealed: it cannot send
  anything out or read anything on your computer, and may load scripts and fonts only from
  a short list of public libraries.
- **Added — a browser beside the chat.** Open it with the globe button in a chat's header
  or ⌥⌘B (Ctrl+Alt+B on Windows and Linux). Browse there yourself, or ask a hired agent
  to: you see its cursor move and can take over at any moment. It keeps its own sign-ins,
  apart from yours. It runs the Google Chrome on your computer through a small driver
  that Conduit downloads when you ask, from the welcome, Settings → General, or the panel
  itself; until both are there, the panel says what is missing.

- **Added — plugins can run in the background.** A full-access plugin can keep one program
  of its own running for as long as it is on and Conduit is open. It belongs to no single
  window, so closing a window does not stop it. The approval dialog shows the program and
  its environment, the files it runs are part of what you approve (and it runs the approved
  copy of them), and the Plugins page shows its state and log. A copy left running by a
  crash of Conduit is ended the next time Conduit starts.
- **Added — install a plugin from Git.** Settings → Plugins → Install from Git takes an
  https address. Nothing of the plugin runs until you turn it on and approve it; an update
  turns the plugin off and asks for approval again.
- **Added — plugins can equip your agents.** A full-access plugin can now give the coding
  agents in your sessions skills, MCP servers and tools of its own. The approval dialog
  lists what it gives them. Skills are part of what you approve: if they change, the plugin
  stops and asks again. Private sessions get no plugin servers or tools.
- **Added — plugins can use your computer.** A full-access plugin can now read and write
  files, run programs, call web services and keep secrets in the macOS Keychain. Programs
  it starts stop when the plugin is turned off or Conduit quits. Conduit's own settings
  folder stays off limits to it.
- **Added — language servers in the editor.** For TypeScript, JavaScript and Rust:
  completion as you type, hover, parameter hints, go to definition (F12 or ⌘-click, across
  files) and errors as you type. Conduit uses the server the project or your computer
  already has (`typescript-language-server`, TypeScript 7's own `tsc --lsp`,
  `rust-analyzer`) and says which line installs a missing one. Nothing starts until you
  press "Start language server" in a file's top row, once per project; Settings → General
  can make that always or never.
- **Added — outline and Go to Symbol.** The editor's top row shows the function or class
  the cursor is in; click it, or press ⇧⌘O, for a list of the file's symbols. Works for
  TypeScript, JavaScript, Rust, Python, Go, PHP, Ruby, Java, Kotlin, Swift, C# and Markdown
  headings, without a language server.
- **Added — see and revert one change.** Click a change stripe beside the line numbers to
  see what was there before, and "Revert this change" to put it back (undo works). ⌥F3 and
  ⇧⌥F3 step to the next and previous change in the file.
- **Added — blame a line.** Right-click, "Blame This Line": who last changed it, when, and
  the commit.
- **Added — search and replace across files.** Find in Files (⇧⌘F) is now a Search tab in
  the right column that stays open while you work. Options: match case, whole word,
  regular expression, and files to include or leave out. Results are grouped by file; the
  arrow keys step through them and the editor follows.
- **Added — replace.** One match, every match in a file, or every listed match, with the
  change previewed in each result line. An open file is changed through its editor, so
  undo works. A file that changed after the search ran is left alone and named.
- **Changed — search no longer needs `rg` or `grep`.** It runs inside Conduit, honours
  `.gitignore` in a repository, and searches unsaved edits as you see them.
- **Changed — a file clicked in the terminal opens beside it.** Ctrl/Cmd-clicking a file
  path in a terminal now opens the file in a pane to the right of that terminal instead of
  as a tab over it, so the agent and the file are on screen together. Further files join
  that pane as tabs; a file that is already open is brought to the front where it is.
- **Added — save automatically.** Settings → Formatting → "Save automatically": off, after
  a pause in typing, or when the editor loses focus. An automatic save skips formatting and
  whitespace cleanup. File → Auto Save turns it on and off, with a tick while it is on.
- **Added — compare before choosing.** When a file you are editing changes on disk, the
  banner offers Compare (the file on disk beside your unsaved text), Take theirs and Keep
  mine.
- **Fixed — a save could replace a file that had just changed on disk.** If an agent or a
  tool rewrote an open file and you saved within a second or two, your text silently
  replaced theirs. A save now leaves a changed file alone and shows the banner.
- **Changed — large files stay responsive.** Above 1 MB or 20,000 lines the editor turns
  off folding, bracket colouring, sticky scroll and word highlighting for that file.
- **Added — join a pane back.** "Join With Neighbouring Pane" on a tab's right-click menu
  (and "Join pane with the one beside it" in the command palette) moves a pane's tabs into
  the pane beside it, undoing a split.
- **Fixed — a save that could never happen again.** If cleaning up or formatting a file
  failed during a save, every later save of that file did nothing and said nothing. A save
  can no longer block itself, and one that fails says so in the window.
- **Added — panes split up and down, not only sideways.** Drag a tab or a session to any
  edge of a pane to split it that way, as deep as you like; drop in the middle to add it
  as a tab. A box shows exactly where it will land before you let go. Each pane has its own
  header, and the bars between panes drag in both directions (double-click one to even the
  two panes beside it).
- **Added — split and move between panes from the keyboard.** Cmd+\ splits the active tab
  to the right and Shift+Cmd+\ splits it down; Opt+Cmd+Arrow moves to the pane on that
  side (Ctrl+Alt in place of Cmd on Windows and Linux). "Split Right" and "Split Down" are
  in a tab's right-click menu, and the command palette adds "Even out all panes".
- **Added — tables in Live Preview.** A markdown table in a note is drawn as a table,
  with bold, links and tags inside its cells, instead of rows of pipes. Click a cell to
  edit: the table's source appears with the cursor on that row, and it is drawn again
  when you move out of it. Cells are not yet edited in place.
- **Fixed — the graph could stay blank behind another window.** It is now drawn shortly
  after a change even when the window is covered.

- **Added — agents can search and read your notes.** Settings → Docs → Agents lets
  coding sessions (Claude and Command Code, per project or every project) and root chats
  use the vault through the same index Docs keeps: search, list a folder, read a note,
  see what a note links to and what links to it, and list tags. Everything is off until
  you switch it on. A session still asks you before each call until you allow it there;
  private sessions never can; `.obsidian` and the vault's trash are out of reach. This
  is not a wall around the folder: a session with a shell can read any file you can.
- **Added — agents can write notes, and you can undo it.** An agent that may use the
  vault can create a note, add to the end of one, or rewrite one it has just read. A
  rewrite is refused if the note changed since the agent read it, so it never overwrites
  what you or Obsidian wrote in between; a note keeps its line endings. Root chats get a
  third setting, "Read and write" (a chat you can reach from your phone still only
  reads). Docs shows a notice when an agent changes a note, and Settings → Docs → Agents
  lists what agents changed, each with "Restore the text from before". Agents cannot
  delete or rename notes.
- **Changed — a hired agent's documents are your notes.** The agents you hire used to
  write documents into a store Conduit has no screen for. Their document tools now read
  and write your vault instead, so what an agent writes up is a note you can open in
  Docs (and undo from Settings → Docs → Agents). Settings → Docs → Agents → Hired agents
  is Off, Read, or Read and write; while it is off they have no document tools.

- **Changed — the command palette is easier to read.** Commands are set in the interface
  font with more room per row, group names read as headings, a row under "Settings" no
  longer repeats the word, and the keys that move, run and close are shown along the bottom.
- **Changed — a pane's header is two rows.** The top row holds only the tabs and scrolls
  sideways when there are many (a wheel or trackpad moves it, and it follows the tab you
  switch to). The row under it says which session the pane is showing: project, name,
  status and agent, with the context reading and model, the working folder and the Chat,
  Continuity, Board, Canvas and VS Code buttons on the right. Clicking the folder copies its path.
- **Changed — a session you turn off leaves the tab row.** Its tab comes back when the
  session is turned on again, and the pane moves to the nearest tab that is still on.
- **Added — agents and services on Windows and Linux.** Hired agents, their schedules and
  connected services now come with Conduit on all three systems. On Windows, an unsigned
  build is stopped by Smart App Control where that is switched on.
- **Fixed — another user of this computer could run commands through the `conduit` command.**
  The command passed Conduit's access token to `curl` as an argument, where anyone on the
  computer could read it from the process list while a `conduit wait` or `conduit run` was
  going, and then start jobs as you. The token now goes to `curl` on its standard input.
  Reinstall the command from Settings to get the new one (it will read as outdated).
- **Fixed — one stalled connection froze status, questions and the `conduit` command.** A
  program that opened a connection to Conduit, sent part of a request and then nothing
  stopped every status update, question card, permission card and `conduit` call until it
  let go. Requests are now read off the thread that accepts them.
- **Fixed — a session's status and results could be faked by anything that knew its id.** A
  session id is visible in the process list. Sessions now prove their reports with a key
  only they are given; a report without it can no longer file a worker's result or note or
  change which conversation a session resumes, and is ignored entirely once the session has
  shown its key. **Restart sessions that were running when you updated:** until then their
  status still shows, but a fleet worker's result or note is not filed and Claude sessions
  lose the fleet tools.
- **Added — full-access plugins.** A plugin folder can now ask to run as part of Conduit
  instead of in the sandbox. It can add commands to the palette, react to what sessions do
  and keep its own data. Conduit asks before turning one on, and asks again if its files
  change afterwards. Settings -> Plugins has a developer mode that reloads a plugin as you
  edit it, and "Restart without plugins" for when one misbehaves.
- **Added — plugins can add to the app.** A full-access plugin can now add its own page
  with a row in the sidebar, a tab in the right column, a page in Settings, an item above
  the sidebar's footer, entries in the session, project and file menus, and a theme. Each
  goes away when the plugin is turned off.
- **Added — ask an agent for a plugin.** Claude sessions started by Conduit carry a manual
  for writing Conduit plugins. Ask for one and the agent writes the folder; you turn it on.
- **Fixed — sandboxed plugins' commands.** A sandboxed plugin's commands now appear in the
  palette and run. They were accepted and then ignored.
- **Added — the graph in Docs.** The button beside the vault's name opens the whole vault
  as a graph in a tab: every note, the notes that are linked to but not written yet, and
  (when switched on) tags and attachments. Drag to move around, scroll or pinch to zoom,
  drag a note to move it, point at one to see what it links to, click to open it
  (⌘-click for a new tab). A click on a note that does not exist yet creates it.
- **Added — graph settings, starting from Obsidian's.** Filters (search with `tag:`,
  `path:`, `file:`, tags, attachments, existing files only, orphans), colour groups,
  display (arrows, text fade, node size, link thickness, and Animate, which replays the
  vault growing in the order its notes were made) and forces. The first graph uses the
  vault's own `.obsidian/graph.json`; changes are kept on this computer and never written
  back to that file.
- **Added — a note's own graph.** Beside each note, above its backlinks, and as a tab from
  the note's menu: the notes within one to five links of it, with switches for incoming,
  outgoing and neighbour links.

- **Added — project Lead.** Click a project's name to chat with its Lead. It reads the
  repository, starts and briefs sessions in that project, and tells you in the chat when one
  of them finishes or needs you. Private sessions stay out of its sight. macOS, with the
  agents engine; a project that has a Conductor session keeps it, and its Lead then only
  answers questions until you remove the Conductor from the Lead's chat.
- **Added — session cards in the Lead's chat.** A reply that started a session, or sent one
  more work, shows a card for it with what it is doing now. Click it to open that session.
- **Changed — folding a project.** A project is folded and unfolded with its arrow. Where
  the agents engine is available the name opens the Lead; elsewhere it still folds.
- **Changed — the Conductor option.** The New Session dialog no longer offers a Conductor
  where a project has a Lead to open. Existing Conductor sessions are untouched.
- **Changed — the right column has six tabs.** Files, Changes and History sit on top;
  Terminals, Session and Activity below. Session holds Model, Subagents (the old Agents tab)
  and Agent profile as collapsible sections. Activity holds Jobs, Decisions and Messages
  and appears only while there is something in it. Git is now History, beside Changes.
- **Changed — the To-dos panel is gone.** It was already unreliable, and keeping it alive
  meant Claude sessions were started with their own task tools switched off. They get those
  tools back. The phone's to-do card no longer appears for Claude sessions either.
- **Fixed — Files, Changes and History follow a worktree the agent enters.** When a session
  runs `EnterWorktree` (or leaves again), the three panels and the branch bar move to where
  the agent is working within a few seconds. Your shells stay where they are, so nothing
  running in them is interrupted.
- **Added — several shells per session.** Terminals shows a row per shell: add one with
  "+", rename it by double-clicking, expand or collapse it, close it (you are asked first
  unless you just made it and nothing is running in it). Shells are cleaned up with their
  session. On macOS and Linux, with tmux, they and what runs in them survive an app restart;
  on Windows the list survives and the processes do not.
- **Added — a short prompt in shells.** The shells beside a session show just the folder
  (`conduit %`) instead of your user and computer name as well. Only the system's standard
  prompt is shortened; one you set up yourself is left alone. zsh and bash on macOS; a
  distribution's own prompt on Linux is not changed. Switch it off under Settings →
  Terminal.
- **Fixed — a command running in a session's shell keeps the session alive.** Idle
  auto-stop only looked at the agent, so a dev server left running in the shell was stopped
  a few minutes after the agent finished its turn. A shell with something running in it now
  counts as work in progress.
- **Fixed — shells come back when a stopped session is started again.** They used to stay
  on "[process exited]" until the app was restarted.
- **Fixed — agents in a second Conduit.** With one Conduit already running (a dev build
  beside the installed app), the second one's agents engine stopped as it started. Each now
  finds a port of its own.
- **Added — a switch for agents and services.** Settings → General → "Agents and services".
  Off stops Conduit's agents engine and keeps it from starting: the Agents and Services
  sections leave the sidebar and schedules stop, and nothing is deleted. A service you had
  switched on for a coding agent stops answering until the switch is back on.
- **Fixed — the letter in an agent's badge sits in the middle.** It was drawn small in the
  bottom-left corner of its square.
- **Added — talk to a connected service.** A service you connected appears under
  Services in the sidebar and has a chat of its own: ask it what is going on there, or to
  do something, and it answers through the service's own tools. The "+" beside Services
  opens the same "Connect a service" catalogue. Servers you add by hand are no longer
  listed there; they are under Settings → MCP servers.
- **Added — connect a service, with sign-in.** Settings → MCP servers has a "Connect a
  service" button: pick from a catalogue of services run by the companies behind them (Sentry,
  Linear, Notion, Stripe and more), or add one by its address, and sign in on the service's
  own page when it asks. A connected service appears in the list and can be switched on for
  each of your agents; Conduit keeps the sign-in and renews it, so no token is written into
  an agent's settings. Remove it with the ✕ to disconnect it everywhere. Servers you add by
  hand work as before, under "Add a local server". A private Claude session cannot call a connected
  service; private sessions on other agents are not yet kept from one.
- **Added — Docs opens your Obsidian vault.** The Docs view finds the vault Obsidian already
  uses, asks which one when there are several, and offers to create one when there is none.
  Notes stay plain markdown files in your own folder, and Conduit never changes Obsidian's
  settings. Pick a different vault under Settings → Docs.
- **Added — Vault files and folders.** Browse the vault as a tree; create, rename, move (by
  dragging) and delete notes and folders. Deleted items go to the vault's own trash folder,
  where both apps can get them back.
- **Added — Notes drawn with Obsidian syntax.** Wikilinks, embedded images and notes, callouts,
  tags, highlights, task lists and properties are drawn as in Obsidian's reading view. A link
  opens the note it points to, and each note lists the notes that link to it.
- **Added — Edit notes in Docs.** Notes open in an editor with three modes: Live Preview
  (formatting drawn as you type, with the markdown shown where your cursor is), Source and
  Reading; ⌘E switches between editing and reading. Headings, bold and italic, highlights,
  code, links, tags, lists, task boxes you can tick, quotes, callouts and embedded images are
  drawn in place. Tables, embedded notes and properties show as markdown while editing and
  fully drawn in Reading.
- **Added — Notes save themselves, and never over someone else's change.** A note saves two
  seconds after you stop typing, when you switch away, and on ⌘S. If Obsidian or another app
  changed the note while you had unsaved edits, Docs asks whether to keep yours or load
  theirs; a note you only looked at is never rewritten, and line endings are kept as found.
- **Added — Tabs, backlinks and outline.** Open several notes in tabs (⌘-click a link, ⌘W to
  close), go back and forward within a tab, and see the notes that link here and this note's
  headings in a column beside it.
- **Added — Link and tag completion, pasted images.** Typing `[[` offers notes (then `#` for a
  heading in one) and `#` offers tags in use. Pasting an image saves it where the vault keeps
  attachments and embeds it; pasting a web address over selected text makes a link. Clicking
  a link to a note that does not exist creates it.
- **Added — Renaming a note updates its links.** Renaming or moving a note or folder rewrites
  the links that pointed at it, each in its own style, following the vault's "always update
  links" setting or asking first. Links that still work are left as written.
- **Added — Vault search, tags and quick switcher.** Search every note, browse by tag, and
  jump to a note by name with ⌘O. A note changed in Obsidian or any other app shows up within
  a couple of seconds.
- **Added — hire agents.** The Agents section is real: the "+" opens a dialog that
  drafts an agent from a name and what you want it for, and each agent you hire gets its own
  chat. From its row or its chat you can edit its persona and instructions, read its notes
  and memory, and let it go. This is Conduit Rooms' agent system, running on Rooms' engine
  inside Conduit.
- **Added — schedules for agents.** Give an agent work on a clock: every so many minutes, or
  daily at a time on the days you pick, or run it now. Its report lands in its chat. A
  scheduled agent uses your Claude plan each time it runs, and stops when Conduit quits.
- **Changed — Settings has a new, wider look.** The Settings window is larger, with every
  section visible in the list at once, a bigger title and more room for each page. It
  follows the design of Conduit Rooms.
- **Added — search in Settings.** A search box above the section list finds a page by what
  it holds: type "tmux", "telemetry" or "ssh" and the list narrows to the pages that
  mention it. Press `/` to jump to the box, Enter to open the first match, Escape to clear.
- **Changed — every setting shows its explanation.** The text that used to sit behind the
  (i) button is now always shown under the setting's name.
- **Changed — the section list follows the arrow keys.** Up and Down move through the
  Settings sections and the page follows.
- **Changed — a new welcome.** A new copy of Conduit opens on five short steps in place of
  the setup dialog: what Conduit is, what it needs on this computer and how to get anything
  missing, your first project, a theme and notifications, and the way in. It can be left at
  any step, and shown again from Settings → General. If you had already set Conduit up, you
  will not see it.
- **Added — the computer check.** The welcome names each program Conduit runs on, what it
  is for and what you go without, with a button or a line to paste for anything missing. It
  checks again when you come back from your terminal.
- **Added — first steps.** A short list at the top of Now of the first things worth doing,
  ticked as you do them. Put it away, or bring it back, from Settings → General.
- **Fixed — a question no longer goes unseen while you are in a room or on Now, Work or Docs.** If you had left a project in the Continuity view, a question a session asked while you were elsewhere could stay hidden for up to ten minutes, with no card anywhere and no menu in the session's terminal. It now shows as a card wherever you are.
- **Fixed — a session you cannot see no longer counts as the one in front of you.** On Now, Work, Docs or in a room, the last session's sidebar row stayed highlighted, its questions were sent to a terminal that was not on screen, and returning to the window cleared its "needs you".
- **Changed — pages are real pages.** Going to another project, a room, Now, or the canvas shows only that page, and your sessions keep running underneath. Coming back shows the session's current screen.
- **Changed — leaving a room or Now, Work or Docs returns to the page it covered.** That is the canvas, or the project in the view you left it in.
- **Changed — an agent's chat and a project's Lead are pages too.** Back and forward reach them like any other page, and leaving one returns to the page it covered. A project's shells in the right column belong to that project's page: going elsewhere leaves them running, and coming back shows them again.
- **Added — back and forward.** Go back to the page you were on and forward again, as in a browser: Cmd+[ and Cmd+] on macOS (they work inside a terminal), Alt+Left and Alt+Right on Windows and Linux (not inside a terminal, editor or text field), the mouse's side buttons, and Back and Forward in the View menu. Pages that no longer exist are skipped.
- **Changed — sessions that are not on screen no longer hold a terminal in memory.** Only the pages you are looking at keep terminals open; the sessions themselves keep running.
- **Changed — a session created in a project you are not looking at starts right away.** A session you or an agent create in another project no longer waits for you to open that project before it starts.
- **Changed — the sidebar leaves the canvas.** Clicking a project or session in the sidebar while on the canvas goes to that project.
- **Changed — opening a session or file takes you to the panes.** Opening a session or file in a project that is showing its task board or Continuity view switches it back to panes.
- **Changed — no session is "in front" on the canvas, task board or Continuity view.** A question or permission prompt from a session there shows as a card, and the session shows its badge and sends notifications, because you are not looking at its terminal.
- **Changed — a stopped session explains itself.** The first time its pane appears after a relaunch it shows the "session stopped" line, instead of a blank pane.
- **Changed — closing a tab or removing a card lets go of its terminal.** Reopening it shows the session's current screen.
- **Fixed — drafts survive going to another page.** Edits made in a diff review and an unsent draft in the rich session view are still there when you come back.
- **Fixed — a failed background start is retried.** A session that fails to start with no terminal open is tried again, up to three times ten seconds apart, and the failure is logged, instead of silently never starting.
- **Added — a project row says what the project is doing.** Each project in the sidebar now
  shows "needs you", "done" or "working" beside its name, also while it is collapsed, so a
  busy project no longer looks like an idle one.
- **Changed — projects that need you come first.** The project list orders itself: projects
  waiting on you, then finished, then working, then the rest. Your own drag order still
  decides between projects in the same state, and is kept as you left it.
- **Added — Quiet.** Projects with nothing running fold into a "Quiet" row at the bottom of
  the list with a count; click it to see them. The project you are in never folds away.
- **Added — Find or jump, and Now.** The top of the sidebar has a "Find or jump" bar that
  opens the command palette, and a "Now" view listing every session that needs you, has
  finished, or is working, across all projects; click one to go to it. The number beside
  Now is how many sessions are waiting on you. "Work" and "Docs" are placeholders for now.
- **Added — Products.** Group projects under a product from the "+" beside Projects: give it
  a name and tick the projects that belong to it. A product shows the most pressing status
  among its projects, lists the ones with something going on, and folds the rest behind
  "N quiet repos". Give it a colour or change its projects from its menu. Removing a product
  only removes the group; the projects and their sessions stay.
- **Added — drag to organise products.** Drag a project onto a product to put it in, onto a
  project inside one to place it there, or out beside a loose project to take it out. Drag a
  product to move it and everything in it. A project's menu can also move it between
  products.
- **Added — Services in the sidebar.** A section lists the MCP servers you have added;
  clicking one, or the "+", opens the Settings page that manages them.
- **Changed — a quieter project list.** The rules between projects are gone; one line now
  separates your products from the loose projects that are open, and the status control in
  the bottom bar is a square button like its neighbours.
- **Changed — HQ is now Rooms.** The section is called Rooms, each chat is marked with "#",
  and the "+" that makes a room or adds a project sits in its section's heading.
- **Changed — project colours are in the project menu itself.** Right-click a project and
  pick a colour swatch directly; click the chosen one again to go back to the automatic
  colour.
- **Fixed — a room no longer loses its conversation after a month.** Claude Code deletes
  a conversation's transcript after 30 days by default, and an older room then opened empty
  and started over on its next message. Conduit now keeps its own copy of each Claude room's
  conversation: the history stays visible, and the next message continues where the room
  left off. Existing rooms are copied on launch. A room whose transcript was already deleted
  before this version cannot be recovered. Antigravity rooms are unchanged.

## 0.60.2 — 2026-12-09

- **Fixed — The Android app still closed when a Markdown file was opened.** 0.60.1 fixed one
  iPhone-only setting in the formatted preview; a second one stopped the app the same way.
  Both are now iPhone-only, and a test checks every setting the preview passes against what
  Android accepts, so this class of crash fails the build instead of reaching a phone.
- **Changed — Tapping a file outside the session's folder says so.** The phone opens only files
  inside the folder a session works in. A path outside it, such as one in your home folder,
  used to answer "This can't be opened from the phone"; it now names the path and the reason.
- **Changed — Phone crashes show up in Settings → Diagnostics.** A crash in Android's native
  code was written to the log, but "Last error" kept saying "Never" and the crash sat in the
  middle of the shared file. The next start now counts it, it appears under recent errors, and
  a shared log opens with the app version and a list of recent errors. The log also notes when
  a document preview opens and when a file link is refused, so a crash shows what led to it.

## 0.60.1 — 2026-12-08

- **Fixed — The Android app closed when a Markdown file was opened.** The formatted preview
  passed an iPhone-only scrolling setting to Android, which stopped the app the moment a
  document opened. Markdown previews open again on Android; the iPhone was not affected.

## 0.60.0 — 2026-12-06

- **Added — Click a file name an agent mentions to open it.** In the rich session view, file
  paths in Claude's messages and in its tool lines ("read src/store.ts", "edited …") open the
  file in the editor, at the line when one is given (`src/a.ts:42`, `#L42`). A loose name
  works too: `store.ts` finds `src/store.ts` in the session's folder. Ctrl/Cmd-click in the
  terminal gains the same finder, and in a worktree session now opens the worktree's copy.
- **Added — Tap a file name in the phone chat to open it.** File names in an agent's replies
  and its tool lines are tappable on the phone and open in the file viewer, at the named line.
  A folder button in the chat header opens the session's files directly. Needs the computer
  updated to this version too; an older one still opens plain relative paths.
- **Added — Markdown opens formatted, with diagrams and pictures.** Markdown files open as a
  preview by default (Settings → General → "Open Markdown as preview"; Source is one click
  away). Mermaid diagrams are drawn, the file's own pictures show, links to other files open
  them, and `#section` links scroll. The same on the phone, where the page also pinch-zooms
  and has a text size control.
- **Added — Zoom and save pictures and diagrams.** Click an image, a diagram, or a picture in
  the chat to open it full window: zoom with the wheel or a pinch, drag to pan, and save it
  as PNG (diagrams also as SVG). On the phone: pinch, pan and double-tap to zoom, then save it
  to Photos through Share (iPhone) or to a folder (Android). An `.svg` file has a View button
  in the editor.
- **Added — Easier reading on the phone.** Code and documents have A−/A+ text size (pinch on
  code too), kept per phone. Images in the file viewer zoom in place and open full screen.
- **Fixed — Links in the rich session view no longer replace the app window.** A web link in
  Claude's message opened inside Conduit's own window, with no way back; it now opens in
  your browser.
- **Added — Claude sees the type errors its edits introduce.** After a Claude session edits a
  file, Conduit runs the project's own TypeScript checker in the background and tells Claude
  about the errors that edit caused, the way VS Code does, so it can fix them in the same turn.
  The same errors show as squiggles in Conduit's editor. Rust projects can opt in to
  `cargo check` too (off by default, because it makes an agent's own builds wait). Settings →
  General → "Check TypeScript for Claude" / "Check Rust for Claude".
- **Added — Review last turn.** Right-click a Claude session (in the sidebar or its tab) →
  "Review last turn" shows every file it changed since your last prompt as a read-only diff,
  so edits it made with auto-accept on no longer go unseen. Works without git.
- **Added — A better diff review.** When Claude asks you to approve an edit, the review now
  shows how many more are waiting ("1 of 3"), jumps straight to the first change, lets you
  step between changes, revert a single change from the margin arrow before keeping the rest,
  and switch between side-by-side and inline. ⌘↩ keeps, Esc rejects. "Answer in terminal"
  hides the review so you can answer Claude's own prompt instead.
- **Added — "Diff waiting" badges.** A session with a diff review waiting for you is marked in
  the sidebar and on its tab, so a review in a session you are not looking at is not missed.
- **Changed — Your editor selection goes only to the session you are looking at.** Selecting
  text in the editor used to tell every Claude session in the project, and Claude kept
  mentioning a file you had already closed. Now only the session in front of you is told, it
  forgets the selection when you close the file, and switching sessions moves it.
- **Fixed — Claude opening a file lands on the right line.** When Claude opens a file in
  Conduit's editor and names a passage, the editor now jumps to it.
- **Fixed — A restarted Claude session no longer leaves a dead diff review behind.** A review
  that was open when its session's connection dropped is cleared instead of waiting forever.

- **Fixed — Claude usage read 1% as 100%.** Low usage was misread, so a 5-hour window you
  had just started could show as "limit reached" on the phone, and the desktop meters were
  far too high early in each window (0.5% showed as 50%). Usage is now read as the
  percentage Claude reports.
- **Changed — the phone's "limit reached" notice can be closed.** It stays closed until
  that limit resets or another one is reached.

## 0.59.0 — 2026-12-02

- **Added — Agents can show you a file.** A Claude or Command Code session can now open a
  file in Conduit's editor, at a line if it helps, instead of only telling you its path.
  Ask "show me that file". Only files inside a project's folder can be opened.

## 0.58.0 — 2026-12-01

- **Added — sudo for sessions, unlocked from your phone (Linux).** When an agent or a
  session's shell runs `sudo`, Conduit shows a card on the computer and on your paired
  phone instead of failing with "a terminal is required". Type your password once, on
  either: sudo checks it and starts a small root helper, and the password is not kept
  anywhere. Sessions of that project then run `sudo` without asking until you press Lock
  now (Settings → Sessions), quit Conduit, or restart the computer. Another project asks
  for a one-tap Allow. Only processes running inside an unlocked project's sessions can
  use it; your own terminals outside Conduit still ask as they always did. On Android the
  request also arrives as a notification while the app is in the background (under the
  "permission" switch).

## 0.57.0 — 2026-12-01

- **Added — Conduit for Linux.** Each release now includes a `.deb` for Ubuntu 22.04+,
  Debian 12+ and their derivatives, and an `.AppImage` for other x86_64 distributions. It
  updates itself like the other desktops. Sessions run in a real terminal through your own
  login shell, survive a restart under tmux, and your phone pairs over Tailscale as it does
  on a Mac. See "Linux" in the README.
- **Fixed — Installed agents read as "not found" on Linux.** Conduit only looked where your
  login shell's PATH pointed, so Claude Code installed in `~/.local/bin` could be missed. It
  now also checks the usual install folders, and sessions start from them too. Installing
  Claude Code from Conduit on macOS and Linux now uses Anthropic's own installer, which does
  not need Node.js.
- **Fixed — Shortcut hints showed Mac keys on Windows and Linux.** The Continuity view, task
  board, canvas and Markdown preview hints now read `Ctrl+Shift+…` there.
- **Fixed — A broken port file could block every prompt on Linux.** On systems where `sh`
  is dash, a corrupt Conduit port file made the agent's hook fail in a way Claude Code reads
  as "block this prompt". The hook now ignores a broken file and uses the session's own port.
- **Fixed — Sessions failed to start when `$SHELL` was not set.** Conduit fell back to zsh,
  which a stock Linux does not have. It now uses your account's own shell, then bash.
- **Fixed — File and theme labels said "Finder" and "macOS" everywhere.** Windows now says
  "Reveal in File Explorer", Linux "Open containing folder", and the theme option
  "Auto · match system".
- **Fixed — Help → homepage did nothing on Windows.** It opens your browser now, as on macOS
  and Linux.
- **Added — Agents can operate Conduit.** Ask any Claude or Command Code session to list
  sessions and projects, check what a session is doing, stop or start a session, move a
  stopped session to another project, open a folder as a project, rename, recolour or
  reorder projects, and run something in the shell beside a session. Each change shows a
  short notice saying which session did it. The agent asks permission for each tool
  unless you have allowed it, private sessions are never shown to it, and there is no
  tool that deletes anything. Sessions started before this update get the tools the next
  time they start.

## 0.56.0 — 2026-11-29

- **Added — Start a session from a project search.** Type a project's name in the command
  palette (⌘K) and it now also offers "<project> >> New Session", which opens that project
  and starts a new session in it.
- **Fixed — Other accounts and apps on this computer can no longer drive your sessions.**
  The connection the phone app and the Matrix adapter use was open to anything running on
  the same computer: it could type into a session's terminal, read and write files in a
  session's folder, and approve a permission request. A local connection now has to show a
  token that only your account can read. Phones over Tailscale were already checked and are
  unchanged.
- **Fixed — An orchestrator's tools can no longer be used by knowing a session's id.** The
  addresses that give a Conductor and a root chat their tools now carry a key made for that
  one session or chat. A Conductor that was already running when you update loses its fleet
  tools until you restart that session.
- **Fixed — Opening a folder can no longer run a program its git settings name.** Conduit
  checks a folder's status and changes by itself; a folder that arrived with prepared git
  settings (not a clone) could have a program run by those checks. They are now run with
  those settings switched off.
- **Changed — The app window only runs Conduit's own code.** A content security policy
  blocks inline and remote scripts in the window, as a second guard behind the sanitizing
  that conversations, previews and messages already go through. Anything it blocks is
  written to the local log.
- **Changed — Web pages cannot post session status.** The local address agents report
  their status to now refuses requests from a browser, like the app's other local addresses.
- **Changed — Task cards say who wrote them.** When an agent reads a card, the reply now
  states that card text comes from you or from other sessions and grants no permission.
- **Changed — Matrix adapter.** It must run as the same user as Conduit; update it together
  with the app.
- **Changed — Phone app in the iOS Simulator.** It connects only to a debug desktop build
  started with `CONDUIT_BRIDGE_TRUST_LOOPBACK=1`.

## 0.55.0 — 2026-11-28

- **Added — Machines.** Give your agents other computers to work on without giving them a
  key or a password. In Settings → Machines, add a server, a build box or a computer from
  your tailnet, choose how Conduit signs in (as `ssh` on this computer already does, with one
  key file, or with a password kept in the macOS Keychain), and choose whether every
  project may use it or only the ones you search for and add. An agent in one of those
  projects names the machine and a command; Conduit signs in, runs it, and hands back what
  it printed. Private sessions never get a machine.
- **Added — Ask before each command.** A machine can be set to ask first: every command an
  agent sends there waits for your yes on a card, for five minutes, and is not run without it.
- **Added — A record of what ran.** Each machine keeps its latest 200 commands, who sent
  them, how they ended and what they printed. "Try the connection" signs in and tells you
  who you are there.
- **Added — Agents know they are in Conduit.** Claude sessions now carry a short skill that
  says they run inside Conduit and where the `conduit` command's manual is, and, in a project
  that was given a machine, a second one on how to use machines. Machine tools reach Claude
  sessions, and Command Code sessions in a worktree Conduit made.

## 0.54.0 — 2026-11-21

- **Added — Conduit Code as an agent.** Start Conduit Code (`npm install -g @conduitcode/cli`)
  sessions from the new-session dialog, with a model and a reasoning effort. A session picks its own conversation back up after a restart,
  and shows whether it is working or waiting for you, once the installed `conduit-code` is
  a version that reports its session to Conduit; an older one simply starts fresh each time.
- **Changed — `conduit` shares its name with Conduit Code.** If you also have Conduit Code
  (`npm install -g @conduitcode/cli`), `conduit` now does the same thing whichever of the
  two your terminal finds first: `conduit .`, `conduit <folder>`, `conduit run` and the
  other job commands go to this app, and everything else — `conduit` by itself,
  `conduit login`, `conduit --model …` — opens Conduit Code. Without Conduit Code
  installed nothing changes. Reinstall the command from Settings to get this.
- **Fixed — installing the `conduit` command where another one already sits in
  `/usr/local/bin`.** Conduit now installs its command in `~/.local/bin` instead of
  refusing.

## 0.53.0 — 2026-11-17

- **Added — Agent Teams for Claude sessions.** The new-session dialog has an "Agent Teams
  (Claude only)" box next to Conductor. A session created with it starts Claude with its
  experimental agent teams on: ask it for teammates and it leads them, with a shared task
  list and direct messages between them. Teammates run inside that session's terminal and
  share its folder. A team lead is never stopped automatically, because its teammates
  cannot be brought back.
- **Fixed — confirmations are waited for.** Deleting a session, deleting a chat, removing a
  project, stopping a working session and turning on auto-approve all asked "are you sure?"
  and then went ahead without waiting for the answer, so Cancel did nothing. Each now waits.
- **Fixed — the Conductor's request to stop a worker can be approved.** The prompt appeared,
  but the answer never reached the Conductor and the stop was refused after a minute.

## 0.52.0 — 2026-11-17

- **Changed — Settings → About is tidier.** Version, updates, source and the diagnostics
  figures share one aligned layout, labels no longer wrap, the log folder shows your home
  folder as `~`, and the buttons have room.

- **Added — About names the third-party screen rules.** Settings → About credits Herdr
  for the rule files used to read agent dialogs, with their license.

- **Added — Antigravity, Gemini and OpenCode sessions show when they are waiting on you.**
  Conduit reads the agent's own screen for a permission, question or folder-trust prompt
  and marks the session "needs you", for dialogs those agents' hooks never report. macOS
  and Linux, sessions running under tmux. The screen patterns are Herdr's (Apache-2.0).

- **Fixed — A Conductor's message to a worker could land inside what you were typing.**
  Text an agent sends into a session now waits until you have sent or cleared your own
  half-written message there, and tells the agent it was held if you never stop.
- **Fixed — Worker news could answer a Conductor's permission prompt.** The note that tells
  a Conductor a worker finished is no longer typed while the Conductor is on a question or
  a permission prompt.
- **Fixed — A busy Conductor never heard that a worker finished.** News that arrives while
  the Conductor is mid-turn is now kept and delivered when its turn ends, as one note
  covering every worker that reported.
- **Added — Conductors can wait for workers instead of polling.** A new `fleet_wait` tool
  returns when the workers stop running, or when the first one stops or reports a result.
- **Changed — A Conductor can no longer type into a worker that is asking a question.**
  `fleet_send` refuses a worker waiting on a question or permission prompt unless the
  Conductor says it means to answer it.
- **Changed — The "finished" dot clears once you have looked.** A session that finished while
  you were elsewhere keeps its dot until you open it; a few seconds after it is in front of
  you it reads as idle, so the dots that remain are the ones you have not seen.
- **Added — "Needs you" says what for.** A session waiting on a tool permission shows
  "approve?", one waiting on a question shows "question", with the full reason on hover.
- **Added — `conduit --skill` prints a manual for agents.** It teaches an agent to hand off
  slow commands, report its status and start sessions, and Conductors and workers are
  told it exists.

- **Added — Any program can report its own status.** `conduit report --state
  working|idle|blocked|error` (with an optional `--kind`, `--message` and `--seq`) moves a
  session's dot the same way a hooked agent does, for wrapper scripts, custom agents and
  agents whose own hooks are thin. Outside a Conduit session it does nothing.

- **Added — Agents can hand slow commands to Conduit.** `conduit run --bg -- <command>`
  starts a build, test run or install inside Conduit and returns at once; `conduit wait`,
  `conduit read`, `conduit jobs` and `conduit kill` follow it. The agent stays free to work
  and to be reached, and its own command rules still apply because it calls `conduit`
  through its normal shell. macOS and Linux; reinstall the command from Settings to get it.
- **Added — A Jobs tab shows those commands.** It appears in the right column while a
  project has jobs: what is running, for how long, live output, and a Stop button.
- **Changed — A session with a job still running is not stopped as idle.**
- **Added — See exactly what usage statistics are sent.** Settings → Privacy now shows
  whether this build is sending anything and why not, where it goes, how often, and the
  whole request as it is built.
- **Changed — Turning statistics off deletes the anonymous id.** A later opt-in starts
  with a new random id instead of resuming the old one.
- **Changed — `DO_NOT_TRACK` is honoured.** Setting it turns statistics off for that run.

## 0.51.2 — 2026-11-12

- **Fixed — The wheel walked your command history in the side terminal.** Scrolling there now
  scrolls the terminal's history, and scrolls `less`, `man` and other full-screen programs.
- **Fixed — Copying from a terminal after its agent exited did nothing.** Dragging to select
  in that shell now puts the selection on the clipboard when you let go. Copies made by an
  agent's own selection reach the clipboard too.
- **Fixed — A scrolled-back shell ignored typing, paste and right-click.** Scrolling up used
  to leave the terminal in a mode with a yellow position badge where keys did nothing.
  Typing or pasting now jumps back to the prompt and lands there, and the badge is gone.
- **Fixed — Right-click in a plain shell opened a Split / Kill menu.** It now only does what
  right-click does everywhere else in Conduit: copy the selection, or paste.

## 0.51.1 — 2026-11-08

- **Fixed — The tab bar disappeared in the tablet's side-by-side view.** Opening a session, a
  general chat or a session's files beside the list hid Sessions, Chats and Settings at the
  bottom. The bar now stays under the open pane, with the same badges, and the chat's composer
  still sits right above the keyboard.
- **Fixed — The phone's Update gave no sign of progress.** Downloading an update now shows a
  percentage, says when Android's installer has opened, and offers "Open the installer again"
  (no second download) if it was closed or hidden. Release notes show as plain text.

## 0.51.0 — 2026-11-08

- **Fixed — A model name could carry a command on Windows.** A model or effort with a line break
  in it, sent by an orchestrating chat or a Conductor when it starts a worker, could end the
  Windows launch line and run what followed as a separate command. Those values are now checked
  before a session is created, and line breaks never reach the launch line.
- **Fixed — Security updates across the app's dependencies.** The desktop moves to Tauri 2.12 and
  its updater plugin 2.14 (which replaces a vulnerable zip reader), with patched TLS, and the
  build and test tooling, the phone app's toolchain and the Matrix sidecar pick up patched
  versions of their libraries. A debug log line no longer prints an Antigravity account id.
- **Added — Pick the agent account from the phone.** Starting a session on the phone now has an
  Account choice (shown when the agent has accounts registered on the computer), each marked
  with whether it can work right now. When the default account is out of usage, a usable one is
  picked instead and the sheet says why.
- **Added — Move a session to another account, from the phone or the computer.** The session
  sheet's Account row moves it; an idle session restarts on the new account at once, a busy one
  at its next start. A Claude conversation comes with it: its transcript is copied to the new
  account, so the session resumes where it was instead of starting over.
- **Added — Tablets, landscape and split screen on the phone app.** The app rotates and follows
  its window (tablet, landscape, Android split-screen). On a wide window the session list stays
  beside the open chat, files or general chat, with the open row marked; drag the divider to
  resize it. Long chats keep a readable column on wide screens. Settings -> Appearance turns the
  side-by-side view off.
- **Added — Phone app updates without USB.** The app checks for a newer build when it opens and
  offers Update in Settings -> App, which downloads the APK and opens Android's installer.
- **Changed — One release for everything.** Each Conduit release now carries the macOS `.dmg`,
  the Windows `.msi`, the Android `.apk` and an unsigned iOS `.ipa` (install it with AltStore or
  Sideloadly), all built from the same version. The phone app takes its updates from these
  releases; a phone on build 100 or 101 needs this release's APK installed by hand once.
- **Fixed — The phone's usage meter could read "0%" on an account that could not work.** The
  chat header now shows whichever window is most spent, not always the 5-hour one, so an account
  at 0% of its 5 hours and 100% of its week reads 100%. Settings names the state in words
  ("Weekly limit reached · back Fri 3 PM"), the session list marks sessions whose account is out
  of usage, and a chat on a spent account says so above the composer with a Switch account
  button.

## 0.50.0 — 2026-11-01

- **Added — Session controls on the phone.** One sheet (the tune button in a chat's header)
  holds every session action: interrupt, switch the model (live, through the agent's own
  `/model`, where it has one), set the reasoning effort (an idle session restarts to apply it,
  keeping its conversation), rename, pin "keep running" so the idle auto-stop leaves it alone,
  Compact and Clear, open its files, and stop it. The "keep running" pin is now stored with the
  session, so the phone and the sidebar always agree (existing pins carry over). On a private
  session the controls the computer refuses are greyed out with "Private: control it on your
  computer". Antigravity's model list follows the session's account.
- **Added — Stop from the chat header.** While an agent is working, a red stop button in the
  session's header interrupts the turn in one tap.
- **Added — Commands and skills on the phone.** The session sheet lists its slash commands with
  a one-line description: Claude's useful built-ins, your own commands and skills (yours and
  the project's) and Antigravity's skills, plus which MCP servers the session loads.
- **Added — Usage on the phone.** Settings shows each account's plan usage, titled by account
  (Arlo, Personal) beside the agent's icon: the 5-hour and weekly windows as rings captioned
  "used", Antigravity's per-model pools and OpenRouter spend, named the same way as the desktop
  meter. It reuses what the computer last read, so checking never adds a request to a
  rate-limited usage service.
- **Added — Project files on the phone.** Browse a session's folder from its sheet or the folder
  button in the chat, read files (Markdown rendered), view images, edit and save text files, and
  save any file to a folder on the phone (each file has a "…" button) or share it. A file changed
  on your computer since you opened it is never overwritten. `.git` and other sessions' worktrees
  are hidden, links are never followed, and secrets such as `.env` or key files ask before they
  open and can't be edited from the phone. Private sessions stay closed.
- **Added — Antigravity chats on the phone.** Antigravity sessions open on the phone as a real
  conversation (messages, commands it ran, files it read and edited), read from Antigravity's own
  history on your computer, and "+" starts Antigravity sessions as well as Claude.
- **Added — Answer Antigravity's permission prompts.** When an Antigravity session asks "Run this
  command?", the phone and the desktop's permission cards show it with Allow and Deny, like
  Claude's. Only the request on screen gets a card, so an answer always goes to the command it
  names; answering in the terminal clears the card, and a request handed back when your phone
  drops comes back as a card later.
- **Added — Auto-approve for Antigravity sessions.** Switch it on in a session's sheet on the phone
  or from its right-click menu on the computer (both ask you to confirm) and Conduit answers every
  permission request from that session with Allow, commands and file edits included. Sessions
  with it on show an amber bolt. Antigravity's own auto mode still asks for every command, so
  Conduit answers for it.
- **Added — General chat on the phone.** The new Chats tab (your sessions are now under Sessions)
  is your computer's general chat: ask across your projects without a coding session. "+" starts
  a chat at once on Claude or Antigravity (remembering your pick). A new chat knows none of your
  projects until you attach profiles or projects from its settings, and it only sees and reads
  what is attached. Private sessions never reach the phone through a chat: no general chat can
  read a private session's files or the agents' transcripts, a chat used from the phone never
  peeks at one, and a chat on the computer that has peeked at one is not shown on the phone.
- **Added — Model, effort, deep research and MCP servers for a general chat.** Set from the
  chat's settings, applied from the next message; the desktop header shows non-default choices.
  Deep research makes the chat search widely, read its sources, cross-check, cite links and say
  what it could not verify. A Claude chat can load the MCP servers you set up for Claude Code,
  chosen per chat; the config file that carries their credentials is deleted after every turn.
- **Added — Antigravity general chats.** A general chat on Antigravity reads your projects and the
  web, keeps its conversation between messages, and shows its history on the phone and the
  computer. It cannot run commands or write files, and it has no Conduit tools.
- **Added — Your computer's web apps on your phone.** Anything running on your computer's
  `localhost` (a dev server, a container, an agent's preview) opens on a paired Android phone at
  the same `http://localhost:<port>`, with no change to the app or to Tailscale. The Apps tab
  lists what is running (a slow-starting dev server appears within about 30 seconds); switch on
  mirroring and tap one. Pages that call other local ports keep working, because every listed
  port is mirrored. Each connection goes through Conduit's link and needs the phone's pairing;
  while mirroring is on, other apps and web pages on the phone can reach the mirrored ports too,
  so debuggers (Chrome, Node, Electron, on any port), the Docker daemon and Ollama are never
  offered. The tab is hidden on iPhone, where mirroring isn't available. Turn it off under
  Settings → Mobile.
- **Added — Notifications on Android with the app closed or the screen off.** The phone keeps a
  light connection to your computer and notifies you when a session asks a question, needs a
  permission, finishes (once it has been quiet for 20 seconds, so pauses between steps don't
  count) or fails (Claude stopped on an API error such as a rate limit), and when a general chat
  replies or fails. Optional: when a running session is stopped, and when your computer has been
  out of reach for 10 minutes while Tailscale is on (never when you turn Tailscale off yourself).
  Notifications pop up, stack per computer, and open the chat when tapped; the "Notify me"
  switches in Settings choose which you get. The ongoing notification's Stop pauses them until
  you change a switch, resume in Settings, or restart the app.
- **Added — Read your chats offline.** The sessions list, the chats you've opened and your general
  chats are kept on the phone, so they open with Tailscale off or no signal, marked "Offline ·
  showing what was saved at …". Private sessions are never kept, the copy stays out of cloud
  backups, and forgetting a computer deletes it. Settings → Storage turns this off, shows the
  space used and clears it.
- **Added — Connect when you want.** Bringing Conduit back to the front, or tapping Retry,
  reconnects at once, a connection that silently died is noticed within about 35 seconds, and
  after a while away Sessions shows once what changed ("Since 2:05 PM: 2 finished, 1 needs you").
  Messages can't be sent while offline, and your draft stays.
- **Added — Diagnostics, kept local.** The computer writes errors, warnings and crashes to a log
  (`<data folder>/logs/conduit.log`, rotated at 2 MB) and Settings → About → Diagnostics shows
  this run's counts and latest errors, opens the logs folder and copies a redacted summary for a
  bug report. The phone has the same under Settings → Diagnostics, with Share log. Tokens,
  prompts, messages and file contents are kept out, and nothing is sent anywhere.
- **Changed — A crashing panel no longer blanks the app.** On the computer, an error in Settings,
  a palette, general chat, the task board or the Continuity view shows "Something went wrong in
  this panel" with Reload panel and Copy details while terminals keep running; the phone shows a
  recoverable "Something went wrong" screen instead of a blank one.
- **Changed — Name a new session from the phone, with or without a first message.** The "+" screen
  has a Title field, and the first message is optional: leave it empty and the agent waits for you.
- **Changed — Android reaches your computer by its Tailscale address first.** A Tailscale DNS
  hiccup no longer delays every reconnect; the computer's name is still tried as a fallback.
- **Changed — A failed turn wakes the Conductor**, so a worker that stops on a rate limit or sign-in
  error is noticed instead of sitting idle.
- **Fixed — Compact and Clear from the phone run at once.** They used to land in Claude's input box
  and wait for Enter (the command menu took it); slash commands typed in the composer get the same
  fix, and while a compact runs the header says "compacting…" instead of "idle".
- **Fixed — Phone chats cost the computer far less.** An open chat reads only what is new in the
  transcript instead of the whole file many times a second, very long conversations send only
  their newest messages, and the project list is re-sent only when it changed.
- **Fixed — General chat.** Turns no longer hang when the agent writes a lot of error output,
  stopping a chat no longer freezes the window, a chat started from the phone no longer stays
  "running" on the computer, and the chat is told exactly what it can use (files, the web, `gh`,
  its own notes) so it stops attempting shell commands that were always refused.
- **Fixed — The phone's lists and sheets.** A session deleted from the phone disappears at once
  (the list updates the moment anything changes on your computer), long sheets scroll, nothing
  hides behind the tab bar on Android, an open chat no longer goes blank on reconnect, code shows
  in a monospace font on Android, dim text is easier to read, buttons are easier to tap, line
  numbers follow your text size, and closing chat settings with unsaved changes asks first.

## 0.49.0 — 2026-10-31

- **Added — Send photos and files from the phone.** The composer's "+" now offers Photos,
  Camera and File. Each file goes to your computer as soon as you pick it, lands in the
  session's folder under `.conduit-uploads/` (ignored by git, cleared after a week), and the
  message hands it to the agent. Photos are shrunk on the phone first, so they send quickly
  on cellular. Up to 6 files per message, 10 MB each.
- **Changed — Steering has its own button.** Compact and clear moved from the composer's "+"
  to a button in the chat's header; Stop stays there while a turn runs.
- **Added — The phone app runs on Android.** Icons, the tab bar, the keyboard and the
  connection to your computer all work there now: every icon used to render blank, the
  keyboard covered the message box, and the app was not allowed the plain connection
  Tailscale carries (Tailscale encrypts it).
- **Added — Select sessions on the phone to stop or delete them.** Long-press a chat to
  start selecting, tap others to add them, then Stop or Delete from the top bar (Select all
  is there too). Deleting asks first and keeps the conversation history and any worktree
  folder on your computer; private sessions are never selectable.
- **Changed — The phone app says "your computer", not "your Mac".** Conduit runs on
  Windows and Linux too, and so did every message that told you to open something on your
  Mac. Settings → Mobile on the desktop says the same.
- **Fixed — Your own messages on the phone no longer show their time twice, or the
  `<pasted_content>` tags and blank lines Claude Code wraps around them.** The desktop's
  chat view shows them cleanly too.
- **Fixed — Android: the keyboard no longer covers the message box,** and the conversation
  no longer shows through around it. Replies with lists or tables stay inside their bubble.
- **Fixed — Windows: a `%` in a session's first message no longer garbles it.** A short
  task such as "raise coverage to 80%" reached the agent as "80^", and two `%` signs
  swallowed everything between them. `^` is no longer doubled either.
- **Fixed — Windows: the `conduit` command accepts accented and other non-English
  characters.** A `--name` or a folder such as `Café` was refused with "Conduit rejected
  the request". Reinstall the command from Settings to pick this up.
- **Fixed — Windows: the `conduit` command opens folders with `)` or `&` in their name.**
  `conduit "D:\app (v2)"` failed with "\app was unexpected at this time."
- **Fixed — Opening Conduit twice no longer starts a hidden second copy.** Launching it again
  (for example, right after an installer finished and opened it too) now brings the window
  that is already open to the front instead of running a second, windowless Conduit beside
  it that shared and could overwrite your projects and sessions.

## 0.48.1 — 2026-10-30

- **Fixed — Settings → Mobile reads Tailscale when Conduit is opened from the Dock.** It showed "Couldn't read Tailscale: unreadable status" because the Tailscale app's command-line tool started its window instead of answering; Conduit now asks it for the command-line answer.
- **Fixed — The phone's Connect screen no longer overflows.** It starts from the top after switching between scanning and typing an address, and after returning to the app.

## 0.48.0 — 2026-10-30

- **Added — Conduit for iPhone.** The app connects to your Mac over Tailscale, remembers it, and finds your other Macs on the same tailnet. It opens on a WhatsApp-style list of every session: each in its project's colour, with its agent, status, last message and an unread count, anything waiting on you on top, filterable by what needs you, what is running or one project, and switchable by profile. Open a chat to read the conversation as it happens and reply; it shows whether the session is working, waiting on you or idle, its model and how full its context is, and stays put while you scroll back. A banner drops in when another session asks a question or needs your permission (and, if you turn it on, when one finishes). Private sessions are listed but never previewed, and the Mac refuses to open them on a phone.
- **Added — Start a new chat from the phone.** "+" on the chat list picks a project and sends a first message to a new Claude session, named after that message. Other agents are listed but start on the Mac. A phone can start up to 10 new chats an hour.
- **Added — Stop, Compact and Clear from the phone.** The "+" beside the message field stops the current turn for any agent, and runs Claude's `/compact` or `/clear` (Clear asks first). After a Clear the chat follows the session into its new conversation.
- **Added — Session details on the phone.** Tap a chat's header for its project, agent, model, context use, branch and status.
- **Added — Copy a message on the phone.** Long-press a message to copy its text.
- **Changed — Session chat hides Claude Code's internal reminder lines.** The system reminders Claude Code adds to a conversation no longer appear as messages, on the desktop or the phone.
- **Changed — The phone app looks and feels like Conduit.** Chats read like a messenger — times, grouped bubbles, formatted replies, a composer that grows and shrinks — with Conduit's agent marks, project colours and Liquid Glass bars.
- **Added — Answer Claude from your phone.** When a session asks a question or needs permission to run a tool, your phone shows it straight away; tap an answer and every other screen clears it. Private sessions still only ask on your Mac.
- **Added — Allow or deny tool permissions from Conduit.** When Claude asks to run a tool, Conduit shows the request beside its question cards with Allow and Deny, and the terminal's own prompt stays available. Like the question cards, it appears only while the Continuity view is turned on (Settings → General) and Conduit is in front or the Continuity view is open; otherwise the request goes straight to the terminal (or to your phone, if one is connected). The card is hidden while you are looking at that session's terminal, and says where the request was handled if the phone, another window or the terminal got there first.
- **Fixed — A question or permission card no longer outlives its question.** When a session moves on while Conduit is holding one (you send a new message, the session ends, a tool finishes, or you press Esc or answer in the terminal), the card disappears within about a second instead of waiting ten minutes. A phone that goes to sleep, freezes or loses its connection stops holding questions within about half a minute, so the terminal can ask instead.
- **Changed — The phone uses far less mobile data while a chat is open.** The Mac no longer streams the raw terminal output to the phone, which never showed it — about 70 MB per working hour on cellular.
- **Added — A new chat that waits on your Mac says so.** If a chat started from the phone has not begun after 20 seconds — Claude is asking on the Mac whether to trust the folder — the chat shows "Trust this folder on your Mac to start" instead of looking busy forever.
- **Fixed — A denied or failed tool no longer reads "ran …".** In session chat on the desktop and the phone, a tool call refused in the terminal, by Conduit or by a permission rule reads "Denied", and one that errored reads "Failed".
- **Fixed — A phone answer the Mac could not accept no longer reads "Already answered".** The question card stays open and says "Couldn't send that answer — try a shorter one", so you can try again.
- **Fixed — A permission card no longer vanishes when a different tool finishes.** Only the requested tool finishing (or the turn ending) clears it.
- **Fixed — Tidier phone chat.** A private session's chat shows only its notice, with no typing indicator beneath it, and a question or permission card that appears while you are at the bottom of the chat is scrolled fully into view.
- **Fixed — A phone whose connection stalls is dropped cleanly.** A message to the phone that cannot be delivered within 10 seconds now ends that connection instead of being retried on it.

## 0.47.0 — 2026-10-30

- **Changed — Settings look and behave the same on every page.** Buttons, on/off switches, scope pickers, text fields and status badges now share one design across every Settings page, and on/off settings use switches instead of checkboxes. Inline actions such as "Add key" and "Remove" are real buttons rather than coloured text.
- **Changed — Orchestration settings are easier to read.** The page shows the one setting that works today at the top, keeps the planned limits and role rules folded away and grouped by the release that will use them, and shows a clear list of changes before you apply an imported policy file.
- **Added — Mobile access over Tailscale.** Settings → Mobile shows whether Tailscale is running, turns on mobile access, pairs a phone with a one-time QR code, and lists and revokes paired phones. A phone asking to pair shows a code prompt you approve on the Mac, even with Settings closed. The phone reaches this Mac from anywhere on your tailnet — never from the open network — and any paired phone can be revoked at once.
- **Changed — The mobile bridge no longer opens to the local network.** The old `CONDUIT_BRIDGE_TOKEN` setting is gone; the bridge listens only on this Mac and its Tailscale address.
- **Changed — Tool calls in session chat show what matters.** A failed call stays on its own line with its error, a file edit shows `+N −M` and a short diff, and only finished, successful calls fold into a one-line summary such as "Ran 2 shell commands, read 3 files" — on desktop and phone alike.
- **Fixed — Session chat no longer shows Claude's own messages as yours.** Background-task notices, messages from other sessions, scheduled check-ins, slash commands and loaded skills now appear as small notes instead of chat bubbles from you.
- **Added — Session chat shows compaction, questions and plans.** "Conversation compacted" and interruptions appear as dividers, AskUserQuestion prompts show their options, plans render as a card, and runs of tool calls collapse into one expandable line.

## 0.46.1 — 2026-10-29

- **Fixed — idle auto-stop no longer stops a session whose subagents are still working.**
  When an agent hands work to background subagents its own turn ends, and Conduit read that
  as finished and stopped the session five minutes later, taking the subagents with it.
  Conduit now checks for subagents that have not finished and leaves those sessions alone.
- **Fixed — a session waiting on your answer is no longer stopped as idle.** A question the
  agent asked, a plan waiting for approval or a permission prompt left unanswered for a
  minute was mistaken for a stuck turn, marked idle, and then stopped by idle auto-stop. It
  now shows as waiting on you, which auto-stop leaves alone unless you opt in.
- **Fixed — Windows: the `conduit` command's new options work.** With `--worktree`,
  `--name`, `--prompt-file` and friends the Windows command could run fragments of its own
  script, report "no Conduit answering" for a request Conduit had refused, or, with two
  runs started in the same second, send one run's request for the other.

## 0.46.0 — 2026-10-28

- **Added — `conduit` command opens named worktree sessions.** With `--agent`, `conduit` now also takes `--worktree <slug>` (run the session in its own worktree), `--name <text>` (name its tab) and `--prompt-file <file>` (send the file's text as the session's first message).
- **Fixed — plan usage for an account on your default `.claude` folder.** Registering `~/.claude` as a named account (to label it) left it unable to connect plan usage on macOS: "No sign-in found". It now reads the default sign-in, as an unnamed default always did.
- **Fixed — plan usage no longer goes blank when a Mac account's sign-in renews.** A Claude sign-in lasts a few hours; once it ran out the meter emptied for good until you reconnected by hand. Conduit now picks up the renewed sign-in on its own the next time a session on that account refreshes it, and says plainly when a sign-in has expired instead of calling the plan "unreachable".

## 0.45.0 — 2026-10-17

- **Fixed — idle auto-stop no longer stops an agent that is still working in the
  background.** An agent that started a background command (a dev server, a watcher, a CI
  watch it will be woken by) reports its turn as finished and waits; auto-stop took that
  as done and stopped the session five minutes later, killing the work. Conduit now checks
  whether the agent still has a command running under it and leaves those sessions alone.
- **Added — "Keep running" for a session.** Right-click a session and choose Keep running
  to exempt it from the idle auto-stop, for an agent waiting on something Conduit cannot
  see, like a remote job.

## 0.44.0 — 2026-10-16

- **Added — Settings → Sessions.** One place for when sessions start and stop by
  themselves: what happens when Conduit starts, idle auto-stop and its delay, whether
  sessions waiting on you or on screen are included, keeping Claude in the project folder,
  and (Windows) cleaning up stray NUL files.
- **Changed — Conduit starts only the agents that were still working.** Closing or
  restarting Conduit stops every session; on the next launch only a session whose agent
  was mid-task comes back by itself, in whichever project it lives. Every other session
  waits, showing where it left off, until you open it. This holds after a crash or an
  update too, because Conduit records each agent's activity as it happens. The old "start
  every session of the project I open" behaviour is still available in Settings →
  Sessions.
- **Added — idle sessions stop themselves.** Five minutes (configurable) after an agent
  finishes, its session is stopped to free memory: the agent and its MCP servers exit,
  the conversation and scrollback are kept. A working agent and a Conductor are never
  stopped; sessions on screen and sessions waiting on you are left alone unless you opt
  in.
- **Added — click or type to resume.** A stopped or not-yet-resumed session's pane now
  resumes when you click into it or press a key there, as well as when you open it.
- **Changed — terminals load when you first need them.** A session's terminal is created
  the first time it is shown or started, instead of one for every session in the sidebar
  at launch, which cuts Conduit's own memory with a long session list.
- **Fixed — Windows: Conduit could not see Claude working.** Claude runs its hooks through
  Git Bash, which never filled in the session id Conduit's hooks relied on, so every
  status update was discarded: status dots never moved, the quit warning and "Stop idle
  sessions" could not tell a working agent from an idle one, and conversations continued
  after `/clear` were not followed. Hooks now go through a small relay script that works
  under either shell.
- **Fixed — Windows: no more stray NUL files.** The same bug left an empty file named
  `NUL` in whatever folder an agent was working in. Settings → Sessions can remove the
  leftovers from every project.
- **Changed — Claude stays in the project folder.** Claude's shell now returns to the
  session's folder after every command, so a stray `cd /` or `cd ~` no longer moves the
  rest of the session outside the project. On by default; Settings → Sessions.
- **Fixed — session titles no longer start your MCP servers.** Naming a new session ran a
  full Claude with every MCP server you have configured, from Conduit's install folder,
  and could wait forever. It now loads no servers, leaves no transcript behind, runs in
  Conduit's own folder and gives up after 45 seconds.
- **Fixed — Windows: installing an update stops sessions cleanly.** The installer closes
  Conduit without running its normal shutdown, which could leave agents and MCP servers
  running in the background. Conduit now ends them itself before the installer starts.
- **Fixed — stopping a root chat stops it.** On Windows the Stop button ended only a
  wrapper process and the reply kept running to the end; quitting Conduit also left a
  replying chat running. Both now end the whole process tree.
- **Fixed — account-pinned sessions keep your developer tools.** Pinning a session to an
  account moves its home folder to that account's profile, which hid rustup, cargo and
  your global git identity from the agent. Those now keep pointing at your real home
  unless the profile has its own copy.
- **Fixed — Conduit's data folder no longer fills with leftovers.** Per-session files
  (spawn scripts, Conductor briefs, MCP configs) are removed with their session and swept
  at startup, and terminal snapshots are rewritten only when the output changed rather
  than every 20 seconds.
- **Fixed — Codex hooks no longer change your project.** Conduit passes hooks when it
  starts Codex and removes its old project hook entries. Review the hooks in an
  interactive Codex session; Codex silently skips untrusted fleet hooks.
- **Added — orchestration policy and context display.** Settings now offers versioned, scoped policy import and export with a preview. Optional context rings show session-attributed Claude and agy readings, and show Unknown when no reliable reading exists. Policy limits do not enforce behavior yet.
- **Fixed — Codex sessions use the chosen model.** Routed sessions now start with a
  supported model and reasoning effort; if a pin is rejected, Codex retries with its
  default while keeping session hooks and other launch settings.
- **Fixed — Stale Codex quota snapshots continue to guide routing; rollout discovery now stops after the newest 32 candidates.**
- **Added — Codex quota in the usage meter.** Recent local Codex rollout snapshots now
  show the five-hour and weekly limits and inform routing when a readable snapshot exists.
- **Fixed — Writing an IDE lock file avoids a Windows-only Clippy failure while retaining Unix file permissions.**
- **Fixed — Opening several sessions at once can no longer corrupt shared settings.** Sessions
  now start in the background, one at a time, so two launches never rewrite the same hook or
  account file at once; keys typed while a session is still starting are delivered once it
  is up instead of being lost.
- **Added — Edit a skill, not just read it.** The Agent tab's skills open like its memory
  documents do, and their `SKILL.md` can be edited in place. An edit takes effect on its own
  — Hermes rebuilds its prompt when the file changes — so tightening a skill's instructions
  no longer means leaving the app to find the file.
- **Added — Skills that are switched off now look switched off.** A skill disabled in
  Hermes' own config is dimmed and marked, read from the same file the agent reads. A skill
  the agent is quietly ignoring is exactly what you go looking for when it will not do
  something you expect. Turning one on or off is still done with `hermes skills config`;
  Conduit shows the state rather than owning it.
- **Fixed — Typing and tab switching no longer lag on Windows.** The Git panel's
  background refresh, file reads, session launches and similar work used to run on the same
  thread that delivers your keystrokes, so each refresh (four `git` processes, often half a
  second or more, several seconds in a large or cloud-synced repo) held typed text back
  until it finished. That work now runs in the background, a slow repo can no longer stack
  up refreshes behind each other, and busy terminals send their output in fewer, larger
  pieces — which matters most with many sessions open across several profiles.
- **Fixed — Opening a profile window no longer risks freezing Conduit on Windows.** The
  window was created on the UI thread, which WebView2 can deadlock on; it is now created
  in the background.
- **Added — Several endpoints per agent, and switching between them mid-conversation.**
  An agent is no longer pinned to one endpoint. Configure a local model *and* OpenRouter in
  Settings → Model endpoints, and the Model tab gets a row of buttons to move a running
  session between them — without restarting it, so the work in progress survives. That is
  the decision you actually make mid-task: is a local model enough for this bit, or is this
  one worth sending to a frontier model? Hermes switches live; agents that read their
  endpoint once at startup say so instead of offering a button that does nothing.
- **Added — A key per endpoint.** Each endpoint holds its own API key, so a keyed cloud
  endpoint and a keyless local one sit side by side without one being handed the other's
  credential. Keys are still held in memory for the session only and never written to disk.
- **Changed — A switched session stays switched.** The endpoint you move a session to is
  remembered, so restarting or resuming it comes back where you left it rather than quietly
  reverting to the agent's default with a model that endpoint may not serve.
- **Changed — `conduit --provider` now picks the endpoint.** It was accepted and ignored;
  it now starts the new session on the endpoint you named, which is what makes one agent
  able to launch another under conditions it chose.
- **Fixed — A private session cannot be routed out of its silo.** A local-only session
  under private mode is given only local endpoints, so its agent cannot switch itself to a
  cloud provider mid-conversation.
- **Added — Change a session's model without losing the conversation.** Switching model is
  a decision you make *during* a task — this part is mechanical, drop to something cheap;
  this part is hard, go back up — so it no longer restarts the session. Conduit sends the
  agent's own in-session command, which keeps the context by definition. Claude, Hermes and
  Command Code switch live; OpenCode's model picker cannot be driven from a command, so it
  still needs a restart and now says so instead of pretending.
- **Added — One-click model switching.** The Model tab offers the endpoint's best
  tool-capable models as buttons, so a mid-task change is a click rather than typing a
  40-character id out of several hundred.
- **Added — Start sessions with chosen conditions from the command line.**
  `conduit . --agent hermes --provider openrouter --model x-ai/grok-4 --effort high` — so an
  agent can launch other sessions under conditions it picked. A Hermes session running on a
  local model can start workers on OpenRouter, or on Claude, without you configuring
  anything in between. An unknown agent name is refused rather than quietly starting Claude.
- **Added — Edit what the agent remembers.** The Agent tab's memory documents are now
  editable, not just readable — including what the agent has worked out about you, which is
  the one you actually want to correct. A document too large to show in full refuses to save
  rather than risk truncating it.
- **Added — Manage links.** The Agent tab points at the editor that already owns each thing
  (MCP servers → Settings), rather than growing a second editor that could disagree with it.
- **Added — OpenRouter spend in the usage bar.** Sessions routed at OpenRouter now report
  what they have actually cost, beside the subscription meters. Unlike those, this is money
  rather than an allowance: a key with a spending cap shows `$12.40 of $50.00 · $37.60
  left`, and a key without one shows what you have spent and no bar — because there is no
  cap to draw it against. Each agent gets its own row, so Hermes and OpenCode on separate
  keys are counted separately.
- **Added — An Agent tab.** Beside Model: what the session's agent knows and what it can
  reach. For Hermes that is its memory — the persona you gave it, what it has worked out
  about you, and what it has remembered, each openable — plus its loaded skills and MCP
  servers. For Claude it lists the MCP servers that session will load. Sections an agent has
  no concept of are left out rather than shown empty.
- **Added — The Model tab says what it is running.** The model in use is shown with its
  context window, its price per million tokens in and out, and whether it supports tool
  calling. On a provider offering hundreds of near-identically-named models, that is the
  difference between a few cents and a few dollars per session.
- **Changed — Endpoint setup moved to Settings.** Base URL, API key and provider were
  set-and-forget controls sitting in a panel you open constantly, and they apply to every
  session on an agent rather than the one you are looking at. They now live in
  Settings → Model endpoints; the Model tab links to them and keeps only what genuinely
  varies per session.
- **Fixed — OpenRouter and local endpoints now actually connect.** A session pointed at an
  endpoint still opened its agent's "no inference provider is configured" wizard: the API
  key was passed in a way the agent's credential resolver never reads, so it saw no key at
  all. The key is now handed over in the variable each provider actually expects.
- **Fixed — Hermes sessions failed to start** with "uv trampoline failed to spawn Python
  child process" on machines where Windows stops following directory junctions.
- **Added — Pick a model instead of typing one.** Entering an endpoint's API key now loads
  its catalogue straight away and offers a filterable list showing each model's context
  window, price per million tokens, and whether it supports tool calling — sorted so
  tool-capable models come first. Previously all of OpenRouter's 400+ models showed none of
  that, because only one server's spelling of "context window" was understood.
- **Added — Settings changes apply themselves.** Changing a session's model, reasoning,
  account or endpoint no longer needs a manual restart: an idle session restarts itself on
  the new settings, and a session that is mid-turn waits until it finishes rather than
  throwing away work in flight.
- **Changed — Local and cloud endpoints are told apart.** The endpoint picker now groups
  servers running on your machine separately from cloud providers, names which kind the
  selected one is, and says where to get an API key. "Use only this endpoint" now spells out
  that it does not keep a cloud provider's traffic local.
- **Fixed — The right API key is used when two agents share an endpoint.** Keys were matched
  by URL alone, so putting OpenRouter on two agents could attach the wrong one.
- **Added — Hermes Agent.** Nous Research's Hermes joins Claude, Codex, Gemini, OpenCode,
  Antigravity and Command Code as a seventh agent you can start sessions with. It reports
  live status the way Claude does — busy, finished, and a real "needs you" badge when it
  asks to run a command — and reopens the same conversation when you restart a session.
  Install it in one click from Settings → Agents.
- **Added — Run any agent on OpenRouter.** OpenRouter joins the endpoint list beside
  Ollama, LM Studio, vLLM, llama.cpp and OpenWebUI, so an OpenCode or Hermes session can
  run on hundreds of hosted models behind one API key. Keys are held in memory for the
  session only and are never written to disk.
- **Added — Local models for Hermes.** Point Hermes at your own GPU the same way OpenCode
  already could. Conduit configures the session without touching your own Hermes settings.
- **Added — A Model tab.** A new tab beside Git shows what the selected session is actually
  running — its agent, model, reasoning level, account and endpoint — and lets you change
  any of them. It follows whichever session you select, offers only the controls that
  agent genuinely supports, and says plainly which changes need a restart (with a button
  to do it).
- **Added — Settings → Model endpoints.** One place to set the default endpoint each agent
  inherits, separate from the per-session Model tab.
- **Changed — Endpoint settings are now per agent.** Each agent keeps its own endpoint
  instead of sharing one slot. Existing OpenCode settings carry over untouched.
- **Fixed — A local-only session can no longer be routed to the cloud.** Marking a session
  local-only under private mode now refuses a non-local endpoint outright instead of
  accepting one that merely had "use only this endpoint" ticked.
- **Fixed — Numeric tab switching works on Windows and Linux.** Jumping to a tab by
  position was bound to Cmd+1..9 only, so off macOS there was no way to do it at all:
  Ctrl+digit has to reach the terminal untouched (Ctrl+3 is ESC, which interrupts a
  running agent) and the Windows key is reserved by the OS. Windows and Linux now use
  Alt+1..9, matching VS Code. 9 still jumps to the last tab.
- **Fixed — Save All and Toggle Word Wrap have keyboard shortcuts off macOS.** Both menu
  items were mac-only, leaving them mouse-only everywhere else. Save All is now
  Ctrl+Shift+S and Toggle Word Wrap is Alt+Z on Windows and Linux. Find and Replace stays
  deliberately unbound there: its usual Ctrl+H is backspace in a terminal, and Monaco's
  own editor-scoped Ctrl+H still works.

## 0.42.0 — 2026-10-12

- **Added — Continuity tables.** The Continuity view gains tabs for Decisions, Handoffs, Tasks, Files and Activity — everything your sessions record in Continuity, for this project only. Tasks shows a claim that has run past its expiry as expired rather than open. Files highlights a path two sessions are editing at once. Click any session's avatar to jump to it on the map.

## 0.41.0 — 2026-10-12

- **Added — Continuity view.** A live map of a project's sessions (⇧⌘K): each session is a
  little animal, linked to the sessions it talks to through Continuity, with a pulse every
  time one messages another. Sessions from other projects that message in appear as dimmed
  visitors. Click an avatar to read its conversation.
- **Added — Answer agent questions from the map.** When a Claude session asks you a
  multiple-choice question, it appears as a card next to its avatar (or in the corner when
  the view is closed) and you can answer it there. Answers are numbered so you can press
  1–N, Claude's own "(Recommended)" choice is tagged, multi-select questions use checkboxes
  with a Send button, and "Something else…" takes a typed answer. The card shows how long the
  question has been waiting, confirms "Sent to <session>" when you answer, and opens on
  whichever side of the avatar is clear. Open that session's terminal and the question moves
  back to the terminal as usual.
- **Changed — Canvas and Task board are now optional.** Both are off by default; turn them
  on in Settings → General. Your canvas layout and board cards are kept and come back when
  you switch them on.
- **Fixed — sessions no longer appear twice in Continuity.** Conduit sessions were being
  drawn as two avatars, and the Decisions and Messages panels attributed their rows through
  the checkout instead of the session. Each session now shows once and is credited with its
  own messages and decisions, including earlier rows written from its worktree. Restart a
  session to pick this up.

## 0.40.1 — 2026-10-08

- **Fixed — sessions pinned to another account now actually run under it.** A session
  assigned to a non-default account (per session, per project, or as the global default)
  silently ran under your normal login, because the account switch never reached the
  agent once the session was kept alive in the background. Restart any session you had
  pinned to another account to pick it up.
- **Fixed — Detect accounts finds `CLAUDE_CONFIG_DIR` profiles.** A second Claude login
  kept in its own folder (e.g. a `claude-work` alias that sets
  `CLAUDE_CONFIG_DIR=~/.claude-work`) is now offered by Detect accounts, not only
  profiles that keep a `.claude` folder inside.
- **Fixed — plan usage connects for those accounts on macOS.** Connect plan usage now
  finds such an account's sign-in in the Keychain, so its usage row fills in instead of
  staying "not connected".

## 0.40.0 — 2026-09-24

- **Changed — the session chat view speaks HQ's design language.** The rich session view
  is now the same condensed, centered conversation the root chat uses — warm accent
  bubbles for you, plain prose for the agent, quiet one-line tool calls — instead of a
  full-width wall of grey boxes and badges.
- **Added — permission mode from the chat.** The session chat's composer carries a mode
  chip showing Claude's current mode (normal / auto-accept / plan — read live from the
  hook stream) and clicking it cycles modes, the same Shift+Tab the terminal takes.
- **Added — the chat shows what the agent is doing.** While a session runs, the thread
  ends in a pulse plus the tool it is in right now ("Editing store.ts", "Compacting…"),
  so a working agent never looks stalled.
- **Changed — Insight blocks render as callouts.** The explanatory output style's
  `★ Insight` sections draw as accent cards instead of raw dash-rule chrome.
- **Fixed — chat and settings text is selectable.** Conversation threads (HQ and
  session chat) and settings explanations can be selected and copied; app chrome
  stays non-selectable like a native app.
- **Changed — profile windows carry their profile's name.** A second window is titled
  "Conduit (Streaming)" instead of a second bare "Conduit", so the window switcher and
  Mission Control can tell them apart.
- **Changed — Settings → General is scannable.** Every option is now a short one-line
  title with an (i) that unfolds the full explanation, instead of a wall of paragraphs.
  Notes you must see — restart requirements, a missing tmux, the CLI install path —
  stay visible without clicking.

## 0.39.0 — 2026-09-24

- **Added — Profiles can open in their own windows.** A new Settings → General option makes
  picking a profile open (or focus) a separate window pinned to it, Obsidian-style — run two
  profiles side by side. Each window shows and runs only its profile's projects; closing a
  window leaves its sessions running and they reattach warm when it reopens.
- **Fixed — closed-window terminals no longer go permanently silent.** A terminal whose
  window disappeared used to be unrecoverable after ~2000 dropped frames; it now detaches
  cleanly and reattaches on the next open.

## 0.38.0 — 2026-09-23

- **Added — Conduit is now a Claude Code IDE.** Claude sessions launched in Conduit
  connect back to the app the way they connect to VS Code: review Claude's proposed
  file changes in a side-by-side diff with Keep/Reject (edit the proposal right in the
  diff before keeping it), send editor selections to a session as context
  (right-click → "Send selection to Claude"), and let Claude open files in Conduit's
  editor. Each session gets its own private, authenticated connection, so the diff
  always lands on the session that asked. Toggle under Settings → General →
  "Announce as IDE"; applies to sessions started after the change.
- **Fixed — sessions now follow a conversation past `/clear`.** Restarting a session
  used to reopen the conversation from before your last `/clear` — the work since
  looked lost. Conduit now tracks the conversation Claude is actually in, resumes
  that one, and offers a one-time repair notice for sessions that drifted before the
  fix (your "lost" conversations are recoverable from it).
- **Fixed — sturdier saved state.** Conduit keeps a rolling backup of its own state
  file and recovers from a corrupted one instead of forgetting your projects.

## 0.37.0 — 2026-09-18

- **Added — Create a project without leaving Conduit.** File → New Project… (⌘⇧N, also
  in the command palette) prompts for a name and a location, creates the folder — git
  repository initialized by default — and opens it as a project. The location field
  remembers where you last created one.
- **Added — Clone a repository.** File → Clone Repository… takes a URL (the folder name
  fills in from it, editable), clones into your chosen location with live progress, and
  adds the clone as a project. A failing clone shows git's own error in the dialog.

## 0.36.1 — 2026-09-15

- **Fixed — Messages sent to a session now submit themselves.** A message handed to a
  running agent — by the Conductor's `fleet_send`, or by typing into the conversation
  pane — arrived in the agent's prompt box but sat there unsent, waiting for someone to
  press Enter. Short messages went through; anything long or multi-line did not.
- **Fixed — No more notifications from agents Conduit didn't start.** A `claude` launched
  from a terminal or another editor could reach Conduit's hook port and raise a Conduit
  notification for its own turns, labelled with the generic name "Session". Conduit now
  ignores events from sessions it doesn't own. Related: opening your home folder as a
  project used to install Conduit's hooks into Claude Code's machine-wide settings, which
  is how every agent on the machine ended up reporting in; Conduit refuses to install
  there now. If you hit this, clear the leftover hooks from
  `~/.claude/settings.local.json`.

## 0.36.0 — 2026-09-09

- **Added — One global orchestration board.** The canvas is now a single board spanning
  every project, built by hand: drag sessions onto it from the sidebar and arrange them
  where the layout actually means something. The old per-project canvas, which placed
  every session in a grid automatically, is gone — the board starts empty and holds only
  what you put on it.
- **Added — Sections.** Draw a titled, coloured box around a group of sessions and drag it
  to move everything inside at once. Sections can nest.
- **Added — Selection and undo.** Click or rubber-band select one or many cards, move them
  together, and undo/redo with Cmd/Ctrl+Z.
- **Added — An attention rail and edge markers.** A rail lists every session waiting on you
  across every project, sorted by how long it's been waiting, and markers along the board's
  edge point at waiting sessions that are currently off screen. Click either to fly the
  camera straight to it.
- **Fixed — Terminals are sharp at every zoom.** Zoomed text used to be a scaled bitmap —
  soft when magnified, rough when reduced. Terminals now redraw natively at the zoomed
  size instead of being stretched, and zooming a running agent no longer rewraps its
  output.
- **Changed — Zoomed-out cards say more.** A card too small to read as text now shows the
  session's live status, how long it's been waiting, its project, and its context use,
  instead of just a name.

## 0.35.0 — 2026-09-04

- **Added — the `conduit` command.** Open a project from your terminal the way `code .`
  does: `conduit .` opens the current folder, and `conduit . --agent claude` also starts
  one new session in it. If Conduit isn't running it launches first and then opens the
  project. Install or remove the command from Settings → General; it goes to
  `/usr/local/bin` when that's writable and `~/.local/bin` otherwise, and Settings tells
  you if that folder isn't on your PATH.

## 0.34.3 — 2026-09-03

- **Changed — A quieter tab strip.** A project used to announce itself three times on
  every tab: a coloured line along the top of the pane, a coloured bar down the left of
  the tab, and the tinted project name. Stacked with the selected tab's underline, one
  active tab read as a box drawn in four accent lines. Only the name chip remains — it is
  the one that tells you *which* project rather than just hinting at a colour.
- **Added — You can see which pane has focus.** The selected tab in the pane you are
  working in keeps its accent underline; selected tabs in other panes now draw theirs in
  a neutral grey, so exactly one accent underline is lit at a time. A single-pane layout
  looks exactly as it did.

## 0.34.2 — 2026-09-02

- **Fixed — Your agents are found again after an automatic update on Windows.** Updating
  through Conduit's own updater left every agent reading "not installed": the New Session
  dialog greyed out every agent tile *and* its Create button, so no new session could be
  started at all, and "Re-scan PATH" changed nothing. The Windows installer relaunches
  Conduit from a place that does not carry your PATH, and Conduit trusted what it was
  handed. It now reads your real PATH from Windows itself, so agent detection, the
  one-click installers, session auto-titling and MCP updates all find your agent CLIs
  however Conduit was started. Sessions already running were never affected.
- **Fixed — Shell panes scroll again on Windows.** The mouse wheel did nothing in a
  session's companion shell. The behaviour it was reaching for belongs to tmux, which
  Windows does not have and never will, so the gesture was being handed to a terminal
  that had no use for it while the pane's own scrollback sat right there. Wheel, drag
  selection and right-click now behave the way they do in any other Windows terminal.
  macOS is unchanged.

---

## 0.34.1 — 2026-08-31

- **Fixed — The terminal answers the mouse itself again.** Dragging in a shell pane
  no longer drops tmux into copy mode (the yellow `[0/27]` badge and a second cursor);
  it selects text, double-click takes a word, triple-click takes a line. Right-click
  no longer opens tmux's own Split / Kill menu — it copies the selection, or pastes
  when there is none. The wheel still scrolls the shell's full history, as before.

## 0.34.0 — 2026-08-31

- **Added — Root chat can work GitHub.** HQ chats may now use the `gh` CLI: triage pull
  requests and issues, read CI runs, comment, label. They are told to ask you before
  anything hard to reverse (merging, closing, creating), and the dangerous tail —
  `gh api`, `gh auth`, `gh secret`, repo deletion — is denied by tool policy outright.
- **Added — A scratchpad per root chat.** Each HQ chat gets a private working directory
  for drafts, notes, and files it builds while thinking. It is the only place besides
  memory a root chat can write — projects stay untouchable — and it is cleaned up when
  the chat is deleted.
- **Added — Root chats share a memory.** Ask any HQ chat to remember something and every
  other chat knows it on its next message: one shared memory directory, indexed by a
  MEMORY.md the chats maintain themselves, injected into each conversation as it starts.
- **Changed — HQ rows carry a chat glyph.** Chats in the sidebar now show a chat-bubble
  mark (accented while the chat is thinking), matching how sessions show their agent.

---

## 0.33.0 — 2026-08-29

- **Added — Stop a session without deleting it.** Closing a session's tab now shuts its agent
  down and frees the memory, instead of only hiding the tab. The session stays in the sidebar,
  dimmed; opening it again relaunches the agent, resumes the conversation where it left off,
  and replays the terminal as it was. Previously the only way to reclaim a finished session's
  memory was to delete it and lose its history. Right-click a session for Stop/Start, or a
  project for "Stop idle sessions" to reclaim everything that isn't mid-task. Stopping a
  session that's still working asks first, and stopped sessions stay stopped across restarts.
  A stopped session reopens exactly like one retired under memory pressure — same restore,
  nothing lost.
- **Added — Choose a session's MCP servers.** A new Claude session can launch with only the MCP
  servers it needs. Servers are otherwise loaded by every session that could use them, so
  trimming the list is a direct memory saving. Leave every box checked and nothing changes.
- **Fixed — Blank pane after resuming a session.** A resumed session sometimes came back empty
  or half-drawn until the window was resized. It now repaints itself on launch.
- **Fixed — Idle sessions are retired in whole sessions, not half of one.** The automatic
  memory budget counted each session twice (the agent and its companion shell), so its limit
  of 24 really meant twelve — and because companion shells sit idle longest, a round of
  cleanup could spend itself closing shells while the agents beside them, which hold nearly
  all the memory, survived. It now retires a session and its shell together, and a session
  you are looking at protects both halves.
- **Fixed — Memory pressure is read from macOS itself.** The cleanup asked whether memory was
  short by adding up page counts, which reported 7.4 GB free on a Mac sitting at 20.7 of
  24 GB with 7.8 GB of swap in use. It now reads the same pressure level Activity Monitor
  shows.
- **Changed — Automatic cleanup says so.** Retiring an idle session now writes a line to the
  log. It used to be silent, which made "the cleanup ran" impossible to tell apart from "the
  cleanup never ran".
- **Fixed — One unreadable value can no longer cost you every project.** Conduit stores a
  session's agent, role and confidentiality as short words. A word this build did not
  recognise — which is all it takes to open an older Conduit after using a newer one — made
  the whole saved workspace unreadable, which emptied the sidebar and shut down every running
  agent along with it. Unrecognised words now fall back to the safe default and everything
  around them survives.
- **Changed — The last OS dropdowns are gone.** The new-session dialog's task picker, both
  routing pickers and the Command Code panel's model, account and effort pickers drew the
  macOS menu instead of Conduit's own.

---

## 0.32.0 — 2026-08-27

- **Added — Project colours are yours to control.** Right-click a project and hover
  "Select color" for a flyout of ten named colours (or "Automatic" to clear), and a new
  toggle — Settings → General → "Color-code projects automatically" — turns the
  automatic colouring off entirely for people who prefer a quiet sidebar. Colours you
  pick stay either way, and each machine keeps its own preference.
- **Changed — A palette that belongs to the UI.** Automatic project colours now come from
  a curated set of ten warm, muted tones picked for Conduit's theme, instead of the raw
  colour wheel that produced neon lime and violet next to everything warm.
- **Fixed — ⌘K overlays the whole app.** The command palette rendered inline near the
  right panel instead of floating over everything with a dimmed backdrop, the way Quick
  Open and Search always did.

---

## 0.31.0 — 2026-08-27

- **Added — Profiles.** Named workspaces for the sidebar: a selector row below the
  add-project row switches between profiles, and the `+` beside it creates one. Projects
  and root chats created while a profile is active belong to it, and switching profiles
  shows only that profile's items — ideal for streaming, when client projects shouldn't
  be on screen. This filters visibility only: hidden sessions keep running, and the app
  reopens in the profile you left it in. The Default profile always exists; removing a
  profile returns its items to Default.
- **Changed — No more native dropdowns (or any system controls).** Every dropdown in the
  app — Settings (Terminal renderer, Formatting, Usage display, account defaults), the
  new-session dialog, the MCP add-server form, the local-models picker, and the new
  profile selector — now opens a Conduit-styled menu instead of the macOS popup.
  Checkboxes are drawn by the app everywhere (including the agy quota toggle), and
  number fields lose their system stepper, so no glossy OS control appears anywhere.
  The settings sweep also fixed toggle-label spacing, the oversized Terminal renderer
  hint, and bare text-buttons (Scan, Choose…, Set/Clear).
- **Changed — About.** Credits now read Uzair Hayat, Fahed Yasin, and Usman Kaisser
  at Arlo (arlo.fyi).

---

## 0.30.0 — 2026-08-25

- **Fixed — Starting a session with a task no longer fails on Windows.** Any agent handed an
  opening instruction — every worker the Conductor spawns, and any session launched from a
  worktree whose path contains a space — died at launch with "too many arguments. Expected 1
  argument but got 16." Windows was splitting the instruction into one argument per word
  before the agent ever saw it. The command now travels in a generated script file instead of
  on the command line, so the whole instruction arrives intact no matter how long it is or
  what it contains.
- **Fixed — Continuity's presence and coordination work again on Windows.** In the installed
  Windows app, none of continuity's hooks or its MCP tools ever ran: every session ended with
  a "Stop hook error … EISDIR … lstat 'C:'" and the rest failed silently, so no session
  reported its presence, file activity or handoffs. The plugin was being located through a
  path shape Node refuses to load from. Sessions started from a development build were never
  affected.
- **Added — Command Code can be orchestrated.** The Conductor could not spawn a Command Code
  worker at all: it was missing from the list of agents `fleet_spawn` accepts. It is now a
  first-class choice, which matters because Command Code reaches its ~58 models through a
  separate subscription — so it keeps working when your Claude window closes.
- **Added — Pick the model a spawned worker runs on.** Workers used to be limited to a coarse
  cheap/standard/hard tier, which for Command Code could not name most of its catalogue. A
  spawn can now pin one exact model (`claude-opus-5`, `google/gemini-3.7-flash`,
  `deepseek/deepseek-v4-flash`, `gpt-5.5`, `xai/grok-4.5`, …), and the three tiers now map to
  real Command Code models instead of being ignored — cheap deliberately lands on an
  open-source model so mechanical work stops spending a frontier budget.
- **Added — Command Code workers hand their results back.** A Command Code session could only
  be watched through its terminal output; it had no way to report what it did or to exchange
  notes with its peers. It now gets the same structured hand-back and project mailbox a Claude
  worker has, so the Conductor learns whether a worker succeeded instead of guessing from
  scraped text.

## 0.29.0 — 2026-08-23

- **Added — Drag a session straight into a pane.** Drag any session from the sidebar onto the
  workspace: drop it on the left or right third of a pane to split beside it, or in the
  middle (or on a tab strip) to add it to that pane. Sessions from other projects work the
  same way, which is what the previous release's cross-project panes were missing — until
  now the only way in was the right-click menu.

## 0.28.1 — 2026-08-23

- **Fixed — Usage meters no longer disagree with each other.** The collapsed summary reported
  an account's worst window while the expanded view showed every window, so one view said
  "79%" and the other showed 18%, 3% and 79% with no hint of the connection. The summary now
  names the window it is reporting, and the low-alert list, the sort order and the health dot
  all read the same windows the meters draw — so hiding a window no longer leaves the
  headline number describing one you cannot see.
- **Fixed — A rate-limited check no longer blanks your usage.** Claude's usage endpoint
  throttles, and Conduit was polling it once a minute for every account (plus your real
  `claude` sessions doing the same). A throttled check wiped that account's meters and, worse,
  drew it as a healthy green dot — so the panel changed its mind minute to minute. Conduit
  now keeps the last good reading, marks it "last known", and checks every five minutes
  instead of every minute. An account whose quota genuinely could not be read shows a hollow
  dot and "not read" rather than a clean bill of health.
- **Fixed — The single-account view no longer shows another account's numbers.** With two
  Claude accounts signed in, a session that didn't name one would display whichever account
  happened to sort first — different figures from the stacked view for the same session. It
  now asks you to pick one instead of guessing.

## 0.28.0 — 2026-08-23

- **Added — Split panes across projects.** Sessions from different projects can now sit
  side by side. Right-click any session in the sidebar and choose **Open beside <project>**
  to borrow it into the panes you are already looking at. The session stays where it lives:
  it keeps its own project, its own sidebar row and its own working directory, and closing
  the borrowed tab leaves it running.
- **Added — Tabs say which project they belong to.** As soon as a set of panes holds more
  than one project, every tab gains its project's name and colour, and a pane whose tabs are
  all one project wears that colour along its top edge. Panes holding a single project look
  exactly as they did. Each project's colour is derived from the project itself, so it is
  the same in every window and on every machine — and the sidebar's folder icon now carries
  it too, so the colour on a tab always has something to point back to.
- **Changed — Clicking a borrowed session focuses it where it is.** Selecting a session in
  the sidebar that is already visible in the panes on screen now focuses that tab instead of
  switching projects and tearing down the split.

## 0.27.0 — 2026-08-23

- **Changed — Usage meters read one way, everywhere.** The number and the bar used to point
  in opposite directions: a meter that said "62% left" drew a bar filled to 38%. Every meter
  now shows how much you have **used** — the number, the bar and the collapsed summary all
  agreeing — which is what `claude /usage` and the agents' own usage views show. Reset times
  read "resets 3:50pm" instead of a bare timestamp.
- **Added — "Meters show" preference (Settings → Usage display).** Prefer a fuel gauge? Switch
  the whole panel to "Amount left" and the number, the bar and the summary all flip together.
  Colour still warns on consumption either way, so a meter reading "8% left" is red whichever
  direction you read.
- **Changed — The same window is named the same thing across agents.** Claude reported
  "Current session" / "Current week (all)", Command Code "5-hour window" / "Weekly", and
  Antigravity its own variants, so a stacked panel read as unrelated kinds of limit. They are
  now all "5-hour", "Weekly" and "Weekly · Opus"; Antigravity keeps its pool prefix
  ("Gemini · Weekly") because those genuinely are separate quotas.
- **Changed — Sessions show their agent's real logo.** The coloured monogram tiles (C, x, G,
  o, A, c) are gone, replaced by each agent's actual brand mark — Claude, Codex, Gemini,
  opencode, Antigravity and Command Code — tinted to stay legible in both the dark and the
  light themes.
- **Added — A ring around the agent logo shows what the session is doing.** No ring means it
  has not started; a faint ring means it is loaded and waiting; a slow pulse means it is
  working; a faster amber pulse means it needs you; a green ring means it just finished. The
  animation respects your system's reduce-motion setting, and every state is spelled out in
  the tooltip rather than left to colour.

## 0.26.3 — 2026-08-23

- **Fixed — Command Code usage appears for accounts, not just the default profile.** An
  account tagged for Command Code stores one Claude-shaped config directory, and the usage
  meter was looking for Command Code's credentials inside it. It never found them, so the
  account was reported as signed out and left out of the panel entirely — while its
  sessions ran perfectly well on the signed-in profile. The meter and the session now
  resolve the profile through one shared function, so they cannot describe different
  accounts.

## 0.26.2 — 2026-08-23

- **Fixed — Command Code usage now actually appears in the usage bar.** The meter read
  Command Code's quota from an endpoint that reports billing-period *spend* rather than
  *limits* — it answered normally, just with no caps in it, so every poll parsed to nothing
  and the account was left out of the panel entirely. It now reads the real limits endpoint
  and draws the 5-hour and weekly windows like every other agent.

## 0.26.1 — 2026-08-23

- **Fixed — launch no longer opens whichever project is at the top.** Conduit used to
  select the first project in the sidebar every time it started, open its tabs and (with
  restore-on-open) spawn all of its sessions — so reordering the sidebar changed which
  project launched, and coming back to a specific session meant clicking away from one you
  never asked for. It now reopens the project you were actually last in.
- **Added — a launch preference.** Settings → General — *Reopen the last project on
  launch*, on by default. Turn it off to start with nothing selected and nothing spawned.
  A stale memory (the project was deleted) also starts empty rather than falling back to
  someone else's project.

## 0.26.0 — 2026-08-23

- **Added — Read a session as a conversation.** A new Chat button on each session tab
  swaps the terminal for a rendered view of what the agent is doing: your prompts and its
  replies as messages, tool calls as one-line rows, and a proper input box instead of a
  terminal prompt. The terminal keeps running underneath the whole time and is one click
  away — nothing is paused, restarted, or lost. Turn it on in Settings → General.
  Claude sessions only for now.

---

## 0.25.0 — 2026-08-23

- **Added — Tell Conduit which agent should do which kind of work.** Settings →
  Routing lets you say that planning goes to Opus, implementation to Sonnet, checks to
  Haiku, research to Antigravity, and bulk edits to a local model — globally or for one
  project. The new-session dialog then asks what the session is for and picks the agent and
  model for you.
- **Added — Fall back automatically when an agent runs out.** Each kind of work has an
  ordered list, so if your first choice isn't installed or its quota is spent, the next one
  takes the job and the dialog tells you why it switched. The defaults come from what each
  agent is actually good at, and always fall back to a *different* agent — a second
  model on the same subscription runs out at the same moment as the first.

---

## 0.24.0 — 2026-08-23

- **Added — Command Code is now a Conduit agent.** Install it in one click from Settings
  → Agents and run it in sessions like any other agent, with live session status, resume
  across restarts, MCP server management, and multi-account support.
- **Added — Command Code usage in the usage bar.** Its five-hour and weekly rolling
  windows sit alongside your Claude and Antigravity meters, so you can see which
  subscription has room before you start.
- **Added — A settings page for Command Code.** Settings → Command Code sets the
  model, reasoning effort, taste learning, and which cheap model handles its internal
  housekeeping — without having to open a session to reach `/config`. Your existing
  config file is preserved and backed up before the first change.

---

## 0.23.2 — 2026-08-23

- **Added — A Windows installer.** Releases now publish a Windows `.msi` alongside the
  macOS build, and the updater knows about it. The installer is not yet code-signed, so
  Windows will warn about an unrecognized app on first run.
- **Fixed — Conduit builds and runs on Windows again.** The Windows build had been
  broken for 76 commits behind a macOS-only CI gate. Windows is now compiled, linted, and
  tested on every change, so it cannot break silently again.
- **Fixed — Honest advice about session persistence on Windows.** Settings used to say
  sessions would survive a quit once you installed tmux, which cannot be done on Windows.
  It now says persistence isn't available there, and the nagging banner about it is gone.

---

## 0.23.1 — 2026-08-27

- **Fixed — Leaving a root chat no longer traps you there.** Clicking a session in the
  sidebar, a tab in the tab strip, or opening a file while a root chat was showing left
  the chat covering the terminals. Any of those now returns you to the workspace.

---

## 0.23.0 — 2026-08-26

- **Added — Root chat.** A new HQ section above your projects hosts persistent,
  read-only Claude chats for ideation and project management. A fresh chat opens as a
  centered home — greeting, composer, and your recent chats — and becomes a thread on
  the first message. Root chats know your registered projects, can read anything under
  your workspace root (Settings → General), and never write code, touch git, or run
  commands: the tool policy enforces it, not just the prompt. Conversations survive
  restarts and resume with full context; a busy chat guards quit like any running agent.

---

## 0.22.3 — 2026-08-24

- **Fixed — New terminals no longer open with a `getcwd` error.** Every freshly launched
  session greeted you with `shell-init: error retrieving current directory: getcwd: cannot
  access parent directories` before the agent appeared. The background tmux server had
  adopted the directory of the very first session it ever ran, and once that worktree was
  deleted every later terminal started in the missing directory. The server now runs from a
  directory that cannot be deleted, so new terminals start clean.

---

## 0.22.2 — 2026-08-18

- **Fixed — Collapsed projects no longer leave a stray line in the sidebar.** Folding a
  project away collapsed its sessions but left a short vertical stub of the indent guide
  hanging under the project name, along with a sliver of empty space. The guide now folds
  away with the rows it belongs to.

---

## 0.22.1 — 2026-08-16

- **Fixed — Deleting a session no longer takes the window down.** Closing a session tore its
  pane down in an order the WebGL renderer could not survive, and the error blanked Conduit
  behind the "Something went wrong" screen every time. Panes now shut their renderer down
  first, so deleting a session just deletes the session.
- **Fixed — Deleting a worktree session no longer leaves its worktree behind.** Conduit
  checked the worktree for uncommitted work while the agent was still writing to it, then
  handed git the stale answer; git refused to remove the directory and the session vanished
  anyway. The agent is stopped first, so the question is asked about a tree that has stopped
  moving.
- **Fixed — The window stays responsive while a session is deleted.** Stopping the agent,
  tearing down its tmux session, and deleting a worktree's files no longer run on the thread
  that draws the UI, so a large checkout no longer beachballs the app on its way out.

## 0.22.0 — 2026-08-15

- **Changed — Terminals draw on the GPU by default.** Panes now render through WebGL, which
  draws a whole screen in one pass instead of stamping glyphs one at a time on the CPU. Heavy
  output and fast scrolling stay smoother, and typing echoes with less delay.
- **Added — Settings → Terminal.** A new section with a **Renderer** choice: WebGL or Canvas.
  WebGL needs one GPU context per open pane and the system limits how many exist at once, so
  Canvas is there for anyone running a large fleet of sessions. Switching repaints every open
  pane immediately — sessions, scrollback, and running agents are untouched.
- **Fixed — A pane that loses its GPU context keeps drawing.** Past the system's context
  limit, an affected pane falls back to Canvas on its own instead of going blank, and your
  Renderer preference is left as you set it.

## 0.21.0 — 2026-08-14

- **Added — Continuity panels in the right column.** When continuity is installed and has
  run, two new tabs sit beside Terminal and Git: **Decisions** lists the calls your sessions
  have committed to, and **Messages** lists what they have said to each other. Each row is
  one line; clicking it opens the full recorded prose. Both are read-only and scoped to the
  current project — including sessions you started in a plain terminal inside the same
  checkout. Messages that reached this project as a broadcast from another one are dimmed
  and badged `ext`, so another repo's traffic never reads as your own. Without continuity,
  the tabs do not appear.

## 0.20.0 — 2026-08-10

- **Added — Command palette (⌘K).** Reach any action by typing its name: switch to a session
  (searchable by its branch), jump to another project, start a session with or without a
  worktree, toggle the board, canvas, sidebar, right panel or maximized pane, zoom, and open
  any Settings page directly. Matching is loose, so "tgcv" finds Toggle Canvas.
- **Added — Search past conversations.** Type three or more characters in the palette and it
  also searches every transcript Conduit can reach, showing the surrounding sentence. Enter
  jumps to that session; a conversation whose session no longer exists says so instead.
- **Added — Right-click the canvas.** Add a session or a sticky note exactly where you
  clicked, instead of wherever the next free slot happens to be. Notes are free text you can
  drag, resize, and delete like anything else on the plane, and they are saved with the
  project's layout.
- **Added — Notes can say which session they are about.** Right-click a note to link it to a
  session: a dashed line joins the two on the canvas and the note carries that session's
  name, so a note still says what it belongs to when the card is off-screen. It is a label
  only — nothing about a link is sent to the agent. Deleting the session keeps the note and
  drops just the link.
- **Added — Context-window meter.** Every session tab now shows how full its context window
  is, amber past 70% and red past 90%, with the token counts and the model in its tooltip.
- **Added — Agents panel.** When a session fans out into subagents you can finally see them:
  the right panel's new Agents tab shows each one's activity — what it said, the tools it
  ran, and a one-line summary of each result.
- **Added — Terminals survive a reboot, not just a quit.** Recent output is kept on disk and
  replayed when a session comes back with no live tmux to reattach to, so a terminal is no
  longer blank after a restart of the machine.
- **Added — Abandoned sessions are retired.** Sessions kept running by persistence used to
  accumulate indefinitely. They are now retired when the machine is genuinely short of
  memory (or the count has run away), never merely because they are old, and never while
  attached or recently used. A retired session reopens exactly like one that survived a
  reboot.
- **Fixed — Finished sessions no longer sit on "needs input".** Claude's idle notification
  fires after every completed turn, and Conduit was treating it as a request for attention.
  Notifications are now told apart, so only the ones that genuinely want you raise a badge.
- **Fixed — A session interrupted with Esc no longer shows as running forever.** The same
  idle signal now retires a turn that ended without a stop event, and a 20-minute watchdog
  catches the rest (a killed CLI, a slept machine). A Conductor that died mid-turn could
  previously never be woken again.
- **Fixed — A finished turn stays finished.** A late tool event arriving behind the end of a
  turn no longer flips the session back to running with nothing left to clear it.
- **Fixed — tmux is no longer missing in silence.** When session persistence is on but tmux
  isn't installed, Conduit now says so and offers the right install command for the machine
  instead of failing quietly.

## 0.19.0 — 2026-08-10

- **Added — Sessions keep running after you quit.** Each session now runs inside tmux, so
  agents keep working when Conduit is closed and the next launch reattaches to the live
  session instead of replaying the conversation. Scrollback and anything mid-run survive
  too, including for agents that have no resume of their own. On by default where tmux is
  installed; Settings → General has the toggle, and the quit prompt now says the agent will
  keep running rather than that it will be stopped.
- **Added — Canvas view.** A third way to look at a project, next to the terminals and the
  board: every session as a card on a pan/zoom plane you can arrange spatially. Drag cards
  where you want them, zoom with pinch or ⌘-scroll, Fit to bring everything back into view,
  and double-click a card to open that session. Positions are remembered per project.
- **Fixed — Sessions no longer go silent after a restart.** Status badges, the To-dos panel,
  and usage could stop updating for a session if Conduit restarted onto a different port.
  Hook events now resolve the port when they fire rather than when the session started, so a
  session recovers on its own.

## 0.18.0 — 2026-07-24

- **Added — Bundled formatter fallback.** Format Document now works even when a project has
  no prettier installed: Conduit falls back to a bundled prettier, loaded on demand (kept
  out of the initial bundle, so it costs nothing until first used). Projects with their own
  prettier and config are unchanged and always take precedence.
- **Added — Format on save.** Opt-in (Settings → Formatting), off by default. Formats the
  document on every save for supported file types (prettier, rustfmt, gofmt); other files
  save instantly as before.
- **Added — Format button.** A Format button in the editor toolbar for formatter-eligible
  files, alongside the existing Edit → Format Document menu item.
- **Added — Formatting settings.** A Settings → Formatting page with global prettier rules
  (print width, indentation, quotes, semicolons, trailing commas, end of line) used by the
  bundled fallback; a project's own `.prettierrc` overrides them.
- **Fixed — Silent Format Document.** Formatting outcomes now surface as an in-app message
  instead of doing nothing — missing prettier, read-only or oversized files, and
  already-formatted buffers all report clearly.

## 0.17.2 — 2026-07-24

- **Changed — worktree sessions show a git-branch icon instead of the branch name.**
  A session running on its own worktree now carries a small branch icon in the sidebar
  rather than the truncated `worktree-…` text, which was crowding the session name. Hover
  the icon to see the full branch name; it also remains visible in the Files panel and the
  terminal.

## 0.17.1 — 2026-07-19

- **Fixed — panels and the companion shell now follow the session's real directory.**
  Files, Changes, Git, and the right-panel terminal all bind to one confirmed
  per-session directory: the session's worktree once it exists on disk, the project
  root otherwise. The companion shell no longer lands in the home directory when it
  opens before a worktree has been created — it waits for the directory, and respawns
  into the right place if the worktree is later deleted (falling back to the project
  root) or recreated.
- **Fixed — Escape no longer exits fullscreen.** Pressing Escape (in the terminal, a
  dialog, or anywhere else) no longer drops the app out of macOS fullscreen; Escape
  keeps its in-app meaning only.

## 0.17.0 — 2026-07-17

- **Added — handoffs & presence on the board.** Cards now show a **presence dot** for who's live
  on them and a **↪ badge** when another session has handed the work off with context. Click a card
  to open a detail panel with the incoming handoff — what was done, suggested next steps, and the
  handed-over state — plus the card's body, claim, labels, and comments. Reads Continuity live; if
  it isn't running the board just shows no dots/badges.

## 0.16.0 — 2026-07-17

- **Added — session coordination (Continuity).** Board-enabled projects now bundle Continuity:
  each Claude session gets its own identity and can hand off work — with the context it built up
  and suggested next steps — to another session, and reports presence so you can tell who's live.
  Zero-config (local SQLite); needs Node ≥22.5 and is skipped gracefully otherwise, so nothing
  changes if Node is absent. Surfacing this on the cards (presence dots, handoff badges) comes next.

## 0.15.0 — 2026-07-17

- **Added — stage-gate cards on the task board.** Any board card can now opt into a full
  delivery workflow — discovery → requirements → UX → architecture → plan → build → verify.
  The agent that claims a workflow card is handed that stage's role briefing inline (planner,
  UX, architect, or implementer), writes the stage's artifact into `.conduit/work-items/`, and
  reports the outcome to advance the card. An enforced state machine keeps the pipeline honest:
  an agent can't skip your sign-off — the card stops for you at requirements clarification and
  at final verification, where you Approve or send it back from the board. Each project also
  gets a shared knowledge bundle in `.conduit/knowledge/` (decisions, patterns, anti-patterns,
  domain, components) that the role agents read before proposing and promote to as work lands.
- **Changed — board UX.** The board is now a **workspace tab** (not a floating overlay): a
  **Board** button in the tab strip opens it full-width below the strip while terminals stay alive.
  Columns stretch to fill the width, cards use the app's palette, and "+ Add" lives inside each
  column beneath its cards.

## 0.14.0 — 2026-07-16

- **Added — project task board.** Every project now has a Kanban board stored in its own
  repo under `.conduit/board/` (git-shared with your team, one file per card). Open it as a
  full-screen view with ⇧⌘B, then drag cards between columns and add cards inline — the
  terminals keep running underneath. Live agent sessions in the project claim, move, and
  comment on cards through new `task_*` MCP tools, so a fleet coordinates on shared work
  without stepping on each other: a claimed card can't be double-worked, and card ownership
  is shown right on the board. Off until you open a board in a project.

## 0.13.0 — 2026-07-14

- **Added — rename projects in the sidebar.** Give a project any display name you
  like: right-click its header (or open the ⋯ menu) and choose Rename, or just
  double-click the project name to edit it in place. Enter saves, Escape cancels.
  This renames the sidebar label only — the folder on disk is never touched.

## 0.12.2 — 2026-07-13

- **Changed — sidebar project headers highlight on hover only.** The faint
  background fill behind each project title no longer shows at rest; it now
  appears on hover, so the header list reads cleaner and unselected groups sit
  flat.
- **Fixed — security: patched vulnerable bundled dependencies.** Updated transitive
  dependencies flagged by security advisories. In the desktop app: the HTML
  sanitizer used by the code editor (DOMPurify 3.2.7 → 3.4.12) and the build
  toolchain (esbuild 0.27.7 → 0.28.1). In the mobile companion: the Markdown,
  link-detection, and UUID libraries (markdown-it 10 → 14.3.0, linkify-it 2.2.0 →
  5.0.2, uuid 7.0.3 → 11.1.1). No behavior changes; closes 20 Dependabot alerts.

## 0.12.0 — 2026-07-13

- **Added — auto-updates (macOS).** Conduit now checks GitHub Releases in the
  background and via Settings → About, and installs signed + notarized updates on
  your consent. This is the first self-updating build — update to it once by hand;
  future versions update in place.

## 0.11.0 — 2026-07-13

- **Added — sidebar drag-and-drop reordering.** Drag a project header to reorder
  projects, or drag a session row to reorder sessions within their project; an
  accent line previews the drop position and the order persists across launches.
  Project headers also got a clearer visual hierarchy: a header slab, bolder
  names, group separators, and an indent guide nesting sessions under their
  project.
- **Fixed — plan-usage connections self-heal.** "Connect plan usage" no longer
  reports a missing sign-in when the saved token is merely expired or the network
  blips: connecting now just verifies credentials exist, and the usage poll
  re-reads the on-disk token (never the macOS Keychain) and retries, so bars
  recover on their own after Claude Code refreshes a token. Transient failures no
  longer disconnect an account or block reconnection on the next launch.

## 0.10.3 — 2026-07-13

- **Changed — Settings control polish.** The glossy native macOS checkboxes, range
  sliders, and account/select dropdowns in Settings are replaced with
  theme-matched controls: custom-drawn checkmarks on accent fills, a themed slider
  track and thumb, and a hand-drawn select chevron. Scoped to the settings and
  dialog toggles so Markdown-preview task-list boxes and the agy accent toggle are
  untouched.

## 0.10.2 — 2026-07-13

- **Fixed — clipboard paste into the terminal.** WKWebView on macOS 26 gates
  `navigator.clipboard.readText()` behind a native consent popup that the
  canvas-rendered xterm can't satisfy, so browser-side paste silently failed
  (copy still worked). Conduit now reads the OS clipboard on the Rust side and
  hands the text to the terminal; a clipboard image is encoded to a temp PNG whose
  path is pasted, matching how Claude Code's TUI attaches image files.

## 0.10.1 — 2026-07-13

- **Fixed — usage meter fill direction and color.** Remaining-mode bars drew the
  remaining amount as a full bar, so "95% left" rendered as a 95%-full bar that
  read like consumption; the fill now tracks the used amount (label still shows
  "% left") so every bar fills in the same direction. The discrete amber/red
  health tiers are replaced by a smooth color-mix ramp from the agent's base color
  toward muted red as the bar approaches full, with onset derived from the
  Settings low-threshold preference.

## 0.10.0 — 2026-07-12

- **Added — session restore on startup.** Reopen where you left off: opening a
  project eagerly relaunches all of its sessions (gated by a new
  `restoreSessionsOnOpen` setting, default on; other projects stay lazy). Claude
  resumes via `--resume`; agy resumes via `agy --conversation=<uuid>`, with the
  conversation id captured from agy's own status-line payload (race-free per
  session) or an unambiguous spawn-time baseline, and persisted so stale ids
  self-clear and re-capture. Claude + agy today; Codex, OpenCode, and Gemini
  deferred.
- **Added — safe-shutdown guard.** Quitting the app or closing a single session
  now prompts for confirmation whenever an agent is still running, cross-checked
  against a live PTY so stale or deleted-session statuses can't false-prompt;
  confirming hard-kills the process while keeping history. agy activity reaches
  the guard through its status-line `agent_state`, since it fires no Claude-style
  lifecycle hooks.

## 0.9.0 — 2026-07-12

- **Added — multiple accounts, assignable per session and per project.** Accounts
  are now agent-aware (Claude + agy) and carry which agents they're signed in
  for. Set per-agent global defaults and per-project defaults; a resolver chain
  (session → project default → global default → env) picks the account at spawn.
  A `ProviderAdapter::account_env` seam centralizes the account→env redirect and
  is the single extension point a future multi-account agent implements.
- **Added — all-accounts usage bar.** A unified usage panel replaces the two
  agent-gated panels and shows every registered account's quota at once — Claude
  usage fetched per account (per-account token cache), agy snapshots keyed by the
  posting session's resolved account — driven by user-selectable view preferences
  (layout, window filters, sort, low-usage threshold). Polling runs at the app
  root so every account refreshes regardless of the selected agent or sidebar
  state.
- **Added — account assignment UI.** Settings → Agent accounts (agent tags plus
  per-agent and per-project defaults), a new-session account picker, a right-click
  "Account" submenu, and a per-session chip in the sidebar. Account discovery is
  generalized to any `<profile>/.claude` under home.

## 0.8.0 — 2026-07-12

- **Added — Antigravity (agy) usage bar.** A violet sidebar meter for agy
  sessions, sourcing quota from agy's own status-line command hook (its documented
  extension surface — avoiding the ToS-forbidden direct API access). Because agy
  execs status-line commands without a shell, Conduit ships a helper script
  (`conduit-usage.bat` / `.sh`) that posts agy's JSON to the local hook server and
  echoes the response back as agy's status line. The quota map is parsed into
  Gemini / Claude&GPT pools (Weekly + 5-hour remaining) plus plan tier and context
  window; config is synced into the session's resolved home and written
  atomically, and quota-less ticks are dropped so they can't clobber a good
  snapshot.
- **Fixed — Windows terminal and paths.** Path base/parent names now split on both
  `/` and `\` (Rust emits native backslash paths), fixing the agy worktree "not a
  valid branch name" bug and garbled editor tab names. Terminal copy/paste and
  click-to-open-path are now cross-platform (Ctrl+C / Ctrl+Shift+C / Ctrl+V and
  Ctrl+Click on Windows/Linux, Cmd on macOS).

## 0.7.0 — 2026-07-10

- **Added — markdown preview.** A "Preview" button in the editor breadcrumb (and
  ⇧⌘V) overlays the still-mounted editor with the active buffer rendered as HTML,
  re-rendered live from the shared model (150 ms debounce); ⇧⌘V returns to source
  and ⌘S saves from either. Rendering goes through `marked` (GFM) behind a strict
  DOM-whitelist sanitizer that is the security boundary since the webview ships
  `csp:null` — script/iframe and non-whitelisted attributes are stripped and URL
  schemes policed; anchor clicks route through the external opener rather than
  navigating the webview.
- **Added — editor tier-2 polish.** Eleven VS Code-parity features with zero new
  dependencies: a dirty-state quit/close guard (round-trips to a Rust `DirtyGuard`
  only when there are unsaved changes) plus Save All; tab navigation (⌃Tab /
  ⌃⇧Tab, ⌘1–9, ⌘⇧T to reopen closed tabs); italic **preview tabs** that replace
  each other until pinned; a tab context menu and Reveal in Finder/Tree;
  breadcrumb status chips (Ln/Col, indentation, clickable LF/CRLF); word wrap,
  synchronized editor+terminal font zoom, and Clean Whitespace on Save; maximize
  editor group (⇧⌘M) as a geometry-only override that never unmounts keep-alive
  panes; and image preview for binary raster files.
- **Added — editor tier-3.** Diff with HEAD (side-by-side overlay whose modified
  side is the live buffer, with gutter change stripes); Quick Open (⌘P) fuzzy file
  palette over `git ls-files`; Find in Files (⌘⇧F) via `rg --json` with git-grep /
  grep fallbacks; Format Document (⇧⌥F) piping the buffer through project-local
  prettier / rustfmt / gofmt as one undo-preserving edit; Discard to HEAD
  (confirm-guarded `git restore` / delete); and hot exit — dirty buffers are
  backed up to app-data and restored as dirty on relaunch, so ⌘Q backs up and
  quits silently. Shells out to git/rg/grep and the project's own formatter per
  the lean-dependencies doctrine.

## 0.6.1 — 2026-07-08

- **Fixed — full local Claude usage.** The local-consumption meter now reports the
  full local Claude usage instead of an undercounted figure.

## 0.6.0 — 2026-07-08

- **Added — terminal-to-editor navigation.** Cmd-click file paths in any terminal
  to open them in Conduit's editor, including absolute, home-relative, explicit
  relative, and workspace-relative paths with optional `:line` or `:line:col`
  suffixes. Matching paths reveal the target line in Monaco, and terminal
  Cmd+Left / Cmd+Right now jump to the start/end of the input line.
- **Added — orchestration v2.** The Conductor now coordinates a capability-aware,
  cost-conscious fleet across agent types with project-scoped missions, structured
  worker handback, reactive wakeups, per-session effort/model routing, worker
  mailbox notes, and usage tallying.
- **Added — local OpenCode models.** OpenCode sessions can run against local or
  self-hosted OpenAI-compatible endpoints such as Ollama, LM Studio, vLLM,
  llama.cpp, and OpenWebUI, with live server/model detection, context/output
  limits, API-key handling, local-only pinning, and tool-calling probes.
- **Added — one-click agent installs.** Missing agent CLIs can now be installed
  from Settings or onboarding, using each provider's known installer and
  re-detecting availability afterward.
- **Added — private mode trust boundaries.** Sensitive sessions can be marked as
  siloed so they remain visible on desktop but are withheld from remote streaming
  and other agents, with fleet read/send policy gates and a local sensitivity
  scanner.
- **Changed — editor polish.** Monaco editor behavior now explicitly pins the
  bundled editor contributions, adds themed bracket-pair guides, routes editor
  links through the native external opener, renders selected whitespace, and adds
  Find and Replace to the Edit menu.
- **Changed — Settings organization.** Settings now uses grouped navigation for
  coding agents, local models, MCP servers, accounts, privacy/security, and about
  content as the configuration surface has grown.
- **Fixed — OpenCode local model setup.** Hardened loopback endpoints, proxy
  bypassing, API-key attachment, stale probe state, limit schema generation,
  model picker stability, and theme variables for the Local Models panel.
- **Fixed — editor reveal edge cases.** Terminal path reveals clamp invalid
  columns, clear stale pending reveals when leaving a tab, and avoid opening a
  path after a terminal has been disposed.

## 0.5.0 — 2026-07-03

- **Added — in-app code editor (Monaco).** Open any file from the tree into a full
  Monaco editor and edit it in place: Cmd+S save-to-disk, per-tab unsaved-changes dots
  with a close-guard, theme-synced syntax highlighting, a VS Code-style language
  selector, and read-only banners for binary/oversized files. Editors live in the same
  keep-alive split-pane system as the terminals.
- **Added — smart reload.** When a `claude` agent (or anything else) edits a file you
  have open on disk, a clean buffer silently refreshes with your undo history intact,
  while a buffer with unsaved edits shows a non-blocking "changed on disk — reload /
  keep mine" banner; deletions get their own banner. Your own saves never trigger it.
- **Added — file management in the tree.** Right-click to create files/folders (inline
  name rows), rename, or delete (with a confirm), and **drag-and-drop to move** files and
  folders between directories. Only the touched folders re-list, so expansion state is
  preserved.
- **Added — VS Code-style tabs and splits.** Drag a tab sideways to reorder it, or drag
  it onto a pane's left/right edge to split into a new column (drop on the center to move
  it into that group). The old split button is gone.
- **Added — native Conduit menu bar.** A real macOS menu wired to app actions — New
  Session (⌘T), Open Project (⌘O), Save (⌘S), Close Tab (⌘W), Find (⌘F), toggle the
  sidebar/right panel, switch theme, open Settings/About — plus standard Edit clipboard
  items and a Quit that shuts sessions down cleanly.
- **Changed — native app feel.** Text selection is now disabled across the app chrome
  (kept where it's useful — the editor, the terminal, and inputs). The old read-only file
  preview was replaced by the Monaco editor and its `react-syntax-highlighter` dependency
  dropped.
- **Fixed — in-app drag and drop.** Disabled the webview's native drag-drop handler,
  which had been swallowing HTML5 drop events, so tab and file-tree drag-and-drop work.

## 0.4.0 — 2026-06-30

- **Added — mobile companion (read + prompt).** A React Native (Expo) app that shows
  each agent as a **chat feed** rather than a raw terminal mirror: a live project list
  with per-session running status, full transcript history with live tailing, hook
  status surfaced inline, Markdown-formatted messages, and a prompt box to talk to a
  session from your phone. The desktop stays the source of truth — the phone is a thin
  live view over a WebSocket bridge.
- **Added — dev LAN access for the companion.** Set `CONDUIT_BRIDGE_TOKEN` and the
  bridge binds your LAN (reachable from a phone on the same Wi-Fi) **and** requires a
  matching token on every connection, so transport and auth flip together — the LAN is
  never open unauthenticated. Left unset, the bridge stays loopback-only (unchanged). A
  trusted-network dev shortcut ahead of the full QR/X25519 pairing.

## 0.3.0 — 2026-06-30

- **Added — the Conductor.** Each project can now have one **Conductor**: a Claude
  session you talk to in plain language that knows what your whole fleet is doing and
  orchestrates it for you. It sees every session's live status, to-dos, and branch, can
  peek at a worker's recent output on demand, and can act — **spawn** a new worker,
  **send** it input, or **stop** it. Workers the Conductor spawns are always isolated in
  their own git worktree and branch, so parallel agents never share a working tree.
  Stopping a worker asks you to confirm first. The Conductor shows a ◆ badge in the
  sidebar and runs from the New Session dialog's "Conductor" toggle.

## 0.2.0 — 2026-06-30

- **Added — multiple agent CLIs.** Beyond Claude Code, Conduit now runs **OpenAI
  Codex**, **Google Gemini**, and **OpenCode** in their own keep-alive terminals. Pick
  a global default agent and override it per session from the New Session dialog; a
  first-run onboarding wizard and a Settings panel detect which agent binaries are on
  your `PATH`. Live per-session status (running · tool activity · done) lights up for
  every agent.
- **Added — OpenCode support.** OpenCode joins as a first-class agent. Because it has
  no shell-hook config like the others, Conduit installs a small status plugin into the
  project so its tool activity and idle/done status surface in the sidebar just like
  Claude, Codex, and Gemini. (Managing OpenCode's MCP servers from the matrix is coming
  in a later release.)
- **Added — shared MCP server matrix.** Define an MCP server once and toggle it per
  agent (Claude, Codex, Gemini) from Settings; Conduit registers it through each
  agent's own `mcp` CLI at user scope.
- **Added — collapsible projects.** Click a project header in the sidebar to
  collapse it (a disclosure chevron shows the state). Collapsed projects still keep
  active work in view — the selected session and any session that's running, needs
  you, compacting, or done stays visible; idle sessions fold away. Collapse state
  persists across launches.
- **Fixed — tab focus lands on the agent.** Switching between Claude sessions now
  focuses the agent terminal instead of the side-panel shell, so you no longer start
  typing in the wrong terminal.

## 0.1.0

- Initial Tauri v2 release (rebuilt from the original native macOS SwiftUI app).
