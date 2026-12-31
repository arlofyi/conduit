# Phone messages that never disappear

Status: APPROVED by the owner, 2026-12-31 (after one builder review against the code and one
visual review). Phone alerts were added to step 1 the same day and have their own design,
`2026-12-31-phone-alerts-design.md`; they are built first.

This is step 1 of the phone work. The main part is message delivery. Two small parts go with
it: copying part of a message, and an approval that cannot be missed. Resizing the chat has
its own design (`2026-12-31-chat-size-and-overview-design.md`). Items marked **(call)** were
decided by the author, not the owner.

## Intent

The owner types long messages to Conduit on his phone. Some vanish. Some arrive but never
show on the phone. He wants everything he sends (text, files, later audio) kept on the
phone first, then sent, with a visible confirmation that the computer has it, and to sync
later by itself when Tailscale or the network was down.

Voice (step 2) and the widget (step 4) both send through what is built here.

## Why messages disappear today

Read from the code; not yet reproduced on a phone. Reproducing each one is the first task
of the plan.

1. **The session was already stopped.** The desktop stops a session `autoStopMinutes` (5 by
   default) after its agent finishes (`src/sessionLifecycle.ts`). Sessions on the desktop's
   screen, pinned, busy, Conductors and Agent Teams leads are spared; a chat open on a phone
   is not. The
   phone's `input` frame then reaches `pty.write_human`, which answers "no such session",
   and `bridge.rs` drops that answer (`let _ =`). The phone has already cleared the box.
2. **The connection was dead but looked alive.** `BridgeClient.send` answers true while the
   socket is OPEN. A vanished route is noticed after `STALE_MS` (35 s).
3. **The session was still starting.** Opening a stopped chat starts it, and text typed at
   an agent that is still loading is lost or split into lines (see the header of
   `src/sessionSendRule.ts`).
4. **The draft was never saved.** It is component state in `Composer.tsx` and in
   `NewChatScreen.tsx`: leaving the screen or losing the app loses it.
5. **It arrived but is not shown.** Claude records a message typed while it is working as an
   `attachment` line of type `queued_command`, and `transcript::parse_line` ignores
   `attachment` lines. In this project's transcripts, 2 of 2 such human messages (and 9 of 9
   from other agents) exist only in that form. The desktop's rich session view has the same
   gap, because it uses the same parser.
6. **The general chat refuses it.** `send_turn` refuses a message while a turn is running.
   The box is already empty, and the next `history` removes the bubble.

7. **The agent has exited** and left a plain shell in its terminal. The message is not lost:
   it could RUN as a command. The desktop's Now page guards against this
   (`nowList.ts replyRefusal`); the phone path does not.

The desktop already has a send that starts a stopped or parked session and says in words
what went wrong: `sendToSession` (`src/sessionSend.ts`). The phone does not use it. It is a
starting point, not the whole answer: it types as soon as a process exists, ready or not;
it cannot deliver to a freshly started Gemini or Conduit Code; and it sends Enter with no
wait for files or slash commands.

## Goals

- A message the owner pressed Send on is never lost silently. It is delivered, or it is on
  the phone with a plain reason and a way to act.
- A message is never delivered twice by Conduit's own retries.
- He can write and send with no connection, to an existing chat (with files), a new session
  or the general chat. It goes by itself once connected.
- He can see, per message, how far it got.
- Text he has not sent survives leaving the chat, closing the app and a restart.
- A message sent while the agent is busy appears in the chat, on the phone and in the
  desktop's rich session view.

## Non-goals

- Sending while Conduit on the phone is fully closed. See "Known limits".
- Queuing answers to questions, permissions or sudo requests. A late answer could approve
  something else, so those still need a live connection.
- Working when the computer is off. The message waits.
- Any server between the phone and the computer.
- Files in a new session's first message or in the general chat. Neither takes them today
  **(call)**.
- Voice, the widget, Now, Since and offline docs (steps 2 to 5).

## Anti-goals

- A tick that is not true. "With the agent" is shown only on evidence.
- Text pasted into a menu the agent is showing, where Enter would answer it, or into a
  shell, where Enter would run it.
- Message text in any log, or a private session's text written to disk.

## Approaches

- **A. An outbox on the phone, an inbox on the computer, an id on every message. CHOSEN**
  (the owner's own proposal, made exact). Survives a dropped link on either side and cannot
  double-send. Needs new frames and storage on both sides.
- **B. Only repair the current path:** report the write error, save drafts, show queued
  messages. Much smaller, but still nothing offline, and a retry after a lost reply could
  send twice.
- **C. A cloud relay both sides talk to.** Would accept messages while the computer is off.
  Puts his messages on a third party's server and needs one to be run and paid for.

## What he sees

```
   ┌──────────────────────────────┐
   │ Refactor the login page and  │
   │ run the tests        14:05 ◷ │
   └──────────────────────────────┘
     Saved on phone, waiting for your computer
```

The state is an icon beside the time: ◷ waiting, ✓ on your computer, ‖ held, ✓✓ with the
agent, ? unsure, ! not sent. Each has its own shape, so none depends on colour. The words
appear under the message only when a state lasts more than 2 seconds **(call)**, so an
ordinary send never makes the chat jump. "Not sent" and "Unsure" always show words, with
their buttons on a row of their own, 48 dp high. Once the agent has replied, the ticks go.

| State | Shown | True when |
|---|---|---|
| Waiting | Saved on phone | it is written to the phone's storage |
| Sending files | Sending 2 of 3 files | an upload is in progress |
| On computer | On your computer | the computer has written it to ITS storage and said so |
| Held | On your computer, waiting: *reason* | see the table under "Handing over" |
| With the agent | double tick | the agent's own record shows it (see "Confirming") |
| Unsure | Typed in, but not picked up yet | see "Unsure" |
| Not sent | *plain reason* | the computer refused it, or could not deliver it |

- The bubble appears the moment he presses Send, always.
- A waiting or held message can be deleted, or put back in the box to edit. Once the
  computer has started handing it over, it cannot be taken back, and the options go away.
- Send and "+" work offline. The placeholder says "Will send when connected".
- The chats list marks a chat with waiting messages, and the offline strip says how many
  wait in total.
- When the agent's record of the message arrives, it replaces the phone's bubble. There is
  one bubble, never two.

## Behaviour

### On the phone

- **Outbox.** Pressing Send writes the message, its id (random, made by the phone), its
  target and copies of its files to storage, and only then clears the box. If that write
  fails, the box keeps the text and says so.
- **Separate from the offline copy.** The outbox and drafts are not part of
  `conduit-offline`. Turning off "keep chats", or iOS clearing its cache, must not delete
  them. On Android they stay out of Google backup, as the offline copy does.
- **Per computer.** Each paired computer has its own outbox. Forgetting a computer with
  waiting messages asks first and says how many. If the computer revokes the phone, waiting
  messages stay readable and copyable.
- **Order.** Messages to one chat go in the order he sent them. One that is waiting, held or
  Unsure keeps later ones in that chat behind it; one that failed, or that a busy agent has
  queued, does not. Different chats do not wait for each other.
- **Reconnecting.** The phone first asks the computer about every unsettled id, then sends
  only those the computer does not know.
- **Age.** Waiting messages are sent however old they are **(call)**: he can see and delete
  them, and asked for them to sync. The bubble keeps the time he pressed Send.
- **Drafts.** One per chat, plus the new-session form and each general chat. Saved shortly
  after he stops typing, and on leaving. Text for a private session is kept in memory only.
- **Limits.** Files as today (6 per message, 10 MB each). At most 50 waiting messages per
  computer **(call)**; the 51st is refused with the reason and stays in the box.

### On the computer

- **Inbox.** A message frame is checked, written to the inbox, and only then answered "on
  your computer". The inbox is its own file under the data directory (never `state.json`),
  0600, following the `mobile-devices.json` rules for unreadable files. Text is removed once
  a message is settled; ids are kept 30 days so a late retry is recognised.
- **Never twice.** The same id from the same phone is answered with its current state and
  does nothing else. For a new session, the answer names the session already made.
- **A crash in the middle.** The inbox records "handing over" before anything is typed. On
  the next start, a message left there is looked for in the agent's record. Found: with the
  agent. Not found: Unsure, for him to decide. It is never typed again automatically.
- **Private sessions** are refused before anything is stored.
- **Handing over.** The computer writes the text and its Enter itself, with the waits files
  and slash commands need, so a dropped link cannot split them. Sending never changes what
  the desktop is showing. What happens depends on the session:

  | The session | What happens |
  |---|---|
  | Agent ready or working | typed in |
  | Stopped, parked or not started | started, with the message as its first prompt; for agents that take none, started, then typed once ready |
  | Agent still loading | held until it reports it is ready |
  | Agent exited, shell left behind | the agent is started again in its conversation, with the message **(call)**; never typed into the shell |
  | Asking a question or permission | held: "it is asking you something" |
  | Someone is typing at the computer | held until they send, clear or leave it for a minute (the existing input gate) |
  | Agent left, but another program runs in its terminal | held: "something else is running in its terminal"; never typed into, never stopped **(review)** |
  | A message from another phone is unsure there | held until that phone answers it **(review)** |
  | Needs his yes to start | held: "it waits for your yes on the computer" |

  A held message goes by itself when the reason ends. An agent that never reports ready
  makes the message Not sent after 60 s, with the reason.
- **Confirming.** For Claude and Antigravity, "with the agent" means the text is found in
  the conversation's own record, as a normal or a queued message. A busy agent takes a
  queued message at its next step, which can be minutes, so meanwhile the line says "Waiting
  for the agent's next step". For agents whose conversation the phone cannot show, and for
  slash commands (which are recorded differently, or not at all), the last state is "Typed
  into *agent*", never a double tick and never Unsure.
- **Unsure.** The agent is not working and the text has not appeared 30 s after it was typed,
  or Conduit stopped in the middle of typing. He chooses: **Press Enter** (only after a real
  typing, and only while no menu shows), **Send again**, or **It's fine**, which settles it.
  Later messages in that chat wait for his choice, because the first text may still be
  sitting in the agent's box.
- **General chat.** A message sent while a turn is running is held and becomes the next
  turn, in order. The existing hourly limits hold a message rather than refuse it.
- **New session.** The first message and the session's settings travel together under one
  id. The existing limit of 10 new sessions an hour holds rather than refuses.

### Two fixes that also help phones already installed

- **A chat open on a phone counts as in use.** The idle auto-stop leaves a session alone
  while a connected phone has it open. The new app says when it leaves a chat; an installed
  one does not, so there the last chat opened counts while the app is in front. A phone in
  the background does not count.
- **Queued messages are shown.** `queued_command` records written by a person become
  ordinary user bubbles. Those from other agents and background tasks do not become "you
  said" bubbles.

### Opening a stopped chat only reads it

Today opening a stopped chat on the phone starts its agent and switches the desktop to that
session. Instead it shows the conversation and starts nothing; sending a message starts it
**(call)**. This keeps the desktop where he left it and saves the laptop's memory. The cost:
the first message to a stopped session takes a few seconds longer to be picked up. The
session sheet's Start stays for starting it on purpose.

### Older versions

- The computer announces the new messages in `hello`. With an older computer a new phone
  still saves drafts, but Send works only while connected, as today, and nothing is retried
  by itself, because that computer cannot recognise a repeat. A sent message stays on the
  phone, marked "Sent, not confirmed. Update Conduit on this computer", with Copy, until it
  shows up in the chat.
- An older phone keeps using `input`, unchanged. All new frames are added to
  `bridge_protocol_released.json`; none is edited.

## Copying part of a message

Today a long press copies the whole message, and Claude's prose cannot be selected at all.

- A long press opens a small menu: **Copy**, **Select text**.
- **Select text** opens that one message on its own page, with formatting, where the
  system's normal selection handles work across paragraphs, lists, tables and code.
- For both sides' messages, in session chats and general chats.

Selection on its own page, not inside the list **(call)**: a message is drawn as many
separate pieces of text, and Android selects within one piece only.

## An approval that cannot be missed

Today, with a chat open and scrolled up, a new approval or question raises no banner
(`banner.ts` leaves out the chat on screen). The only signs are a small count on the "Jump to
latest" button and the state in the header.

- While a live approval or question in this chat is off screen, a bar sits above the message
  box: "Approval needed · Bash · Show". Tapping it brings the card into view. It never
  approves anything itself.
- The Approve and Deny buttons grow from 38 to 48 dp (`PendingCards.tsx`).

## Known limits

- **Messages go only while the phone app is open** (and for the moment after leaving it). A
  message written offline waits until Conduit is opened again with a connection. Sending
  from the background needs the Android watcher to read the outbox, which step 4 (the
  widget) builds; the outbox is therefore stored in a form native code can read. Until then,
  leaving the app with waiting messages posts one notification: "2 messages waiting to
  send" **(call)**.
- **A slash command that opens a menu** (`/model` with nothing after it) can leave a menu
  Conduit does not know about, and the next message could answer it.
- iOS gets the same behaviour from the shared code, but is not tested here.

## How it is checked

Each is an automated test unless marked.

- Every cause in "Why messages disappear" has a test that fails before the change.
- The link is cut at each step (before the frame, after the frame but before the reply, in
  the middle of a file, before the Enter): the message arrives exactly once.
- The same id sent twice, and again after the computer restarts: delivered once.
- Conduit is killed between "handing over" and "with the agent": the result is found or
  Unsure, never a second delivery.
- A session stopped while he types: the message starts it and arrives whole, on several
  lines.
- The agent is showing a permission menu: nothing is typed until it is answered.
- The agent has exited: nothing reaches the shell; the agent starts again and gets it.
- Two messages while the first is Unsure: the second is not typed.
- Opening a stopped chat starts nothing and leaves the desktop's page alone.
- Five messages offline to two chats: all arrive, in order within each chat.
- A private session: refused, and its text is in no file on either side.
- Neither side's log contains message text.
- An approval that arrives while he is scrolled up shows the bar, and Show reaches the card.
- An older computer: no ticks, no automatic retry, and the text stays on the phone until
  the chat shows it.
- **By hand, on the owner's Vivo X200 Pro:** a ten-minute message; Tailscale off and on;
  the app closed and reopened; copying half a paragraph.

## Left to the builder

Frame and file names, the storage format, how the phone matches its bubble to the agent's
record, the icon drawings and exact spacing.
