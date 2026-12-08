# The welcome: Conduit Rooms' first-run, in Conduit

Date: 2026-12-08. Status: awaiting approval. Branch `feat/welcome`
(worktree `.claude/worktrees/welcome`).

## The short version

- **What:** the four-step setup modal (`src/components/Onboarding.tsx`) is replaced by
  the welcome Conduit Rooms opens on: a full-window, five-step flow that ends with you in
  your first project, plus a "First steps" list at the top of Now.
- **Source:** `~/ooozzy/conduit-rooms/apps/desktop/src/features/welcome/` (about 1,300
  lines) and `styles/welcome.css`. Read it side by side while building; it is the visual
  reference, and the measure of "done" is that the two look like the same hand made them.
- **How:** the logic files are copied and adapted; the screens are rewritten in Conduit's
  own CSS (`theme.css`) on Conduit's store; the facts about the computer come from one new
  Rust command.
- **Copy describes the Conduit that ships in this release** (the revamp: Rooms, hired
  agents, the new sidebar), not today's `main`.

## Intent

The founder finds Rooms' welcome beautiful and Conduit's weak. A new person's first two
minutes should show what Conduit is for (agents working together, and you over them),
get the computer ready with the exact fix for anything missing, and leave them inside a
project with something to do next.

## Goals

1. A full-window welcome in place of the app on first run: Welcome, This computer, Your
   project, Look and notifications, Ready.
2. A machine check that names each missing thing, says what it is for, what you go
   without, and how to put it right (a button where Conduit can install it, a line to
   paste where it cannot). It rechecks when the window regains focus.
3. A "First steps" list on Now, ticked from what really exists.
4. Works on macOS, Windows and Linux, with wording and fix commands per platform.
5. Can be shown again from Settings, and changes nothing already set up when it is.

## Non-goals

- Tailwind. A sibling branch (`feat/settings-rooms`) is bringing a `tw:`-prefixed
  Tailwind to Conduit; this work does not depend on it (see Approaches).
- Rooms' sidecar facts endpoint, its Ollama rows (message routing, agent memory) and its
  Chrome row. Conduit ships none of what they gate. If `feat/agents` needs an Ollama row
  for agent memory, it adds one row to `setupRows.ts`.
- Rooms' `ProjectStep` "mirrored from Conduit" branch and its switch.
- The phone app.
- Changing what `detect_agents` or the one-click installer do.

## Anti-goals

- **Nothing in the welcome may promise something the release does not contain.** No
  project leads, no "tag a lead with @", no multi-lead rooms: the hired-agents design
  lists those as not shipping.
- **The welcome must never mount, wrap or unmount a terminal.** It covers the app as a
  sibling layer, as `Onboarding` does today; `.term-stack` stays mounted underneath
  (keep-alive rule).
- **Looking must not read a secret.** The Claude sign-in check asks whether a login
  exists; it never reads the token (Secrets rule in `CLAUDE.md`).
- **A person who already set Conduit up must not see the welcome after updating.**
- A first-steps row must never show as undone for a moment and then tick: it draws
  nothing until it knows.

## Constraints

- State that is per-machine UI memory lives in `localStorage`, never `state.json`.
- The Rust command spawns processes, so it is `#[tauri::command(async)]`.
- `not(windows)` code must hold for Linux: no `/Applications`, no zsh, no `open`.
- Pure logic is colocated-tested (`foo.ts` / `foo.test.ts`) and must import without
  `store.ts`.
- Reduced motion (`prefers-reduced-motion`) is honoured: the preview shows its end state,
  steps do not slide.

## Approaches

1. **Rewrite the screens in Conduit's CSS; copy the logic. (Chosen.)** Independent of
   every other branch in the revamp, runs on all three platforms, and works when the
   agents sidecar is absent. Cost: each Tailwind class in Rooms' markup is translated by
   hand, and fidelity is checked by eye against Rooms.
2. **Paste Rooms' files and use Tailwind.** Nearly verbatim and pixel-true. When this was
   weighed it meant waiting on `feat/agents`, whose design forbids Tailwind outside agent
   screens, and taking facts from a macOS-only sidecar. Since then `feat/settings-rooms`
   has started a `tw:`-prefixed Tailwind whose token names match Rooms' (`bg-panel`,
   `text-note`, `rounded-card`); it is uncommitted. If that lands first, the screens could
   be re-expressed in it cheaply, and the logic, state and Rust below would not change.
   Not a reason to wait.
3. **Restyle the existing modal.** Cheap, and loses the full window, the machine check
   and the real-state checklist, which are what make Rooms' good. Dropped.

## The design

### Where it sits and when it shows

`App.tsx:1268` renders `<Welcome />` where it renders `<Onboarding />`. Root element is a
fixed, full-window layer above everything, on `--panel-bg`, with a drag strip of
`--titlebar-h` at the top. Content is one centred column, 560 px wide and 536 px tall,
as in Rooms.

Shown when `welcomedAt` is unset. State, in `localStorage`:

- `conduit.welcomedAt`: ISO time the welcome was left (by finishing or by "Skip setup").
- `conduit.firstStepsHidden`: `"1"` once the list on Now is put away.

Migration: on load, if the old `conduit.agentSetupComplete` is `"1"` and `welcomedAt` is
unset, set `welcomedAt` to now and `firstStepsHidden` to `"1"`. `agentSetupComplete` and
`completeAgentSetup` are then replaced in the store by `welcomedAt`, `leaveWelcome()`,
`showWelcomeAgain()`, `firstStepsHidden`, `setFirstStepsHidden()`. Both values are store
state that is read from `localStorage` at creation and written through on every change,
exactly as `agentSetupComplete` is today; components read the store, never
`localStorage`. The decision of what
to show is a pure function in `src/welcome/welcomeState.ts`, tested.

Leaving sets `welcomedAt` and clears `firstStepsHidden`. "Show it again" (Settings →
General) clears `welcomedAt` only.

### Files

```
src/welcome/
  Welcome.tsx        shell: progress marks, Skip setup, keyed step with slide
  HelloStep.tsx      app icon, pitch, FleetPreview
  FleetPreview.tsx   the played-once scene (Rooms' RoomPreview, re-scripted)
  MachineStep.tsx    rows, fixes, Install, Check again, recheck on focus
  ProjectStep.tsx    add first folder / list of projects
  LookStep.tsx       theme, notifications, usage statistics
  ReadyStep.tsx      three tips, the way in
  StepParts.tsx      Step, StepFooter
  StateMark.tsx      tick / ring
  FirstSteps.tsx     the list on Now
  setupRows.ts       facts -> rows        (+ .test.ts)
  stepList.ts        progress -> steps    (+ .test.ts)
  welcomeState.ts    show/migrate rules   (+ .test.ts)
  welcome.css        everything visual, imported once
src-tauri/src/setup_facts.rs   the facts command (+ tests for the pure parts)
```

`Onboarding.tsx` and the `.wizard*` rules in `theme.css` are deleted. `AgentList`,
`McpMatrix` and `TelemetryToggle` stay; Settings uses them.

### Step 1: Welcome

App icon (44 px), title "Welcome to Conduit", then:

> Run many coding agents side by side, each in its own session. Put a Conductor over
> them, talk it through in a Room, or hire an agent that works on a schedule.

Below it, `FleetPreview`: Rooms' miniature conversation, same beats and same motion
(lines hold their place from the start; typing dots, then the words), re-scripted to
something this release does:

- **You**, in a project called `invites`: "Add invite-by-email. API and web."
- **Conductor** (Claude glyph): "Two sessions. Codex takes the API, Claude takes the
  form. I will check they agree on the call."
- **api** (Codex glyph): "Done. POST /invites takes emails and one role, returns who was
  invited and who was already a member."
- **web** (Claude glyph): "Form sends them in one call and lists anyone skipped. Matches
  the API."

Speakers are drawn with `AgentGlyph`, not Rooms' letter avatars. Footer: "Setting up
takes about two minutes." and **Get started**.

### Step 2: Getting this computer ready

Title per platform: "Getting this Mac ready" on macOS, "Getting this computer ready"
elsewhere (`platform.ts`). One list, needed first:

| Row | Needed | Purpose line | Without it |
| --- | --- | --- | --- |
| Claude Code | yes | Most sessions, the Conductor and Rooms run on it. | No Room can answer. Sessions on other agents still start. |
| tmux (not Windows) | yes | Keeps a session running after you close Conduit. | Sessions end when Conduit quits. |
| Git | no | Shows what a session changed, and gives it a worktree of its own. | A session works straight in your folder. |
| curl (Linux only) | yes | Sessions report their status through it. | No status dots, questions or notifications. |

Claude Code has three states: missing; installed with no sign-in found ("Start it once
and sign in: `claude`"); ready ("v2.1.x · signed in"). Any other agent that is installed
is named in one line under the list: "Also found: Codex, Gemini. A session can run any of
them." Under that, a quiet link, "More agents", opens Settings → Agents after the
welcome is left; the welcome does not embed `AgentList`.

Fixes: a missing agent with an `install_command` gets an **Install** button that calls
the store's existing `installAgent`, with the same line shown beneath for pasting. tmux
takes its line from `tmux::install_hint_here()`. Git: `xcode-select --install` on macOS,
the distro line on Linux, a link to git-scm.com on Windows. Each command sits in a
one-line box with a copy button.

**Check again** re-runs the command; so does the window regaining focus. While the first
read is out, six skeleton rows hold the rows' height. If the command fails: an error
notice, "Conduit could not look at this computer. … You can go on, and check later in
Settings.", with **Try again**. The forward button reads **Continue**, or **Continue
anyway** (secondary) when Claude Code is missing. Nothing here blocks.

### Step 3: Your project

No projects: "Add your first project. A project is a folder with your code in it.
Sessions work inside it." A path field with **Choose folder** (`plugin-dialog`), a name
field filled from the folder, **Skip for now**, **Add project**. It calls the store's
`addProject`; it does not offer create-new or clone (those stay in `NewProjectDialog`,
reachable later from the sidebar).

Projects already here (the "show it again" case): the first five, each with its colour
(`resolveProjectColor`), name and path; "and N more, in the sidebar"; **Add a folder**;
**Continue**.

### Step 4: Make it yours

- **Theme.** The three themes and Auto as cards drawn from `THEMES[id].cssVars` (panel,
  sidebar, accent), calling `setThemePref`. The window changes as you pick.
- **Notifications.** Rooms' four wordings by permission state (granted / default / denied
  / unavailable), "session" for "lead"; **Allow notifications** when undecided, a green
  "Allowed" when granted. Uses the Tauri notification plugin's permission calls.
- **Usage statistics.** The paragraph from today's last step, verbatim, with
  `TelemetryToggle`. It must stay in the welcome: it is the only place a new person is
  told before the first ping.

### Step 5: You are set

With a project: "Start by opening <name> and starting a session in it." Button **Open
<name>**. Without: "Conduit is ready. Add a project from the sidebar when you have one."
Button **Open Conduit**.

Three tips: **⌘K** (Ctrl+K off macOS) "Find anything"; the Now icon, "Now is home: what
is waiting on you, what is running, and a short list of first steps"; the Rooms icon,
"Rooms: a chat over all your projects. Ask it what is half done, or to hand work to a
session."

Finishing: `leaveWelcome()`, then select the project added on step 3 (else the first).
No session is started and no dialog is opened for the person.

### First steps, on Now

At the top of `NowView`, above the groups, until put away. Header: "First steps", "2 of
5", a thin bar, a close button. Rows are 40 px: mark, title, why (dropped when narrow),
then **Done**, a waiting note, or the button. The next undone, unblocked row is lit and
carries the filled button.

| Step | Why | Done when | Waits on | Button does |
| --- | --- | --- | --- | --- |
| Add a project | A folder with your code in it. | any project | | opens the add-project menu |
| Start a session | An agent working in the project. | any session in any project | a project | selects first project, opens New Session |
| Ask a Room something | A chat over all your projects. | any root chat exists | | `addRootChat()` |
| Put a Conductor over a project | It starts sessions and checks their work. | any session with `role: Conductor` | a project | opens New Session with Conductor chosen |
| Hire an agent | It works on a schedule, and knows every project. | hired-agent count > 0 | | opens the hire dialog |

"Hire an agent" is included only when the hired-agents feature is present; `firstSteps`
takes `agents: number | null` and leaves the row out for `null`. Until `feat/agents`
merges, this branch passes `null`. Wiring the count and the dialog is a few lines for
whichever branch merges second.

All done: "That is all of them. Conduit is yours." and **Put this away**. Settings →
General gets a "Show first steps on Now" switch beside "Show it again".

### The facts command

`setup_facts` in `src-tauri/src/setup_facts.rs`, registered in `lib.rs`, async:

```
SetupFacts {
  claude:  { installed, version, signIn: "found" | "not_found" | "api_key" },
  tmux:    { installed, version } | null,   // null on Windows
  git:     { installed, version },
  curl:    { installed } | null,            // Some on Linux only
  otherAgents: [{ id, label }],             // installed, not Claude
  platform: "macos" | "windows" | "linux",
}
```

- Agents come from `agent::detect_agents()`; Claude's version from `claude --version`
  run the way a session would find it (login shell plus `posix_path_fallback`).
- tmux from `tmux::find_tmux()` and `-V`; git via `git::command` and `--version`.
- Sign-in: `api_key` when `ANTHROPIC_API_KEY` is set in the login environment; else
  `found` when `<default Claude config dir>/.credentials.json` exists or, on macOS,
  `security find-generic-password -s "Claude Code-credentials"` exits 0 (no `-w`: nothing
  is read and no prompt is raised); else `not_found`. It looks at the default account
  only. A login that has expired still reads as found; the row says "signed in", not
  "working".
- Each probe has its OWN 4 s deadline and they run in parallel. A probe that times out or
  fails reads as not installed for that row alone; the command itself still answers. It
  errors only when it cannot run at all.
- Version parsing and the sign-in decision are pure functions with tests. Nothing is
  logged beyond a `diag::warn` naming the probe that failed.

Install lines the frontend shows come from data Rust already owns
(`AgentInfo.install_command`, `tmux::install_hint_here`), passed through in the facts or
the existing agent list; the frontend holds no install command of its own except the Git
ones above.

### Visual language

`welcome.css` only, scoped under `.welcome` and `.first-steps`, built on Conduit's
variables so all three themes carry. Values taken from Rooms:

- Sizes: title 26 px/600/-0.02em on step 1, 20 px/600/-0.01em on the others; lead 13 px
  `--text-mid`; names 12.5 px; notes 11.5 px; labels 11 px.
- Radii: 6 control, 8 card, 12 the preview panel. Hairlines are `--border` at 70%.
  Raised surfaces are `--sidebar-bg` at 55–70% over the panel.
- Progress: one 4 px mark per step, 6 px wide, the current one 24 px in `--accent`,
  passed ones in accent at 34%.
- Motion: a step arrives over 320 ms from 16 px on the side you are heading to
  (`cubic-bezier(0.22, 1, 0.36, 1)`); a tick pops in; a fix box rises in; the first-steps
  bar grows from the left over 600 ms. Opacity and transform only.
- The step body scrolls inside a stable gutter and fades at its bottom edge; the footer
  is 30 px and never moves between steps.
- Buttons are local classes (`.welcome-btn`, `.primary`, `.ghost`), 30 px tall, not the
  app's `.dialog-actions` buttons.

Focus goes to each step's forward button as it arrives. An `aria-live` line announces
"Step 2 of 5: This computer".

## Verification

- `pnpm test`, `pnpm exec tsc --noEmit`, `pnpm build`; `cargo fmt`, `clippy`, `test`.
- By hand, isolated (`CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri dev`, which also
  gives a clean `localStorage`): the whole flow on a fresh profile; with tmux hidden from
  PATH; each theme; reduced motion; "Show it again" with projects present; an old profile
  with `agentSetupComplete` set does not see it.
- Side by side with Rooms' welcome at the same window size.
- The existing e2e specs must not meet the welcome: `wdio.conf.ts` (or the specs'
  setup) seeds `welcomedAt` where it seeded the old flag, if it did; otherwise each spec
  starts on the welcome and must skip it. The builder checks which.

## Left to the builder

- Exact class names and the translation of each Rooms utility class.
- Whether the theme cards reuse `ThemeSwitcher`'s `Swatches` or draw their own.
- How the first-steps buttons reach the sidebar's add-project menu and the New Session
  dialog, which are component state today. `addProject`, `addRootChat` and
  `selectProject` are store actions already; for the two dialogs, add one small
  `pendingCommand` slot to the store that the owning component consumes and clears.

## Settled by review (the author's calls, not the founder's)

- `@tauri-apps/plugin-notification` is in `Cargo.toml` but not `package.json`. Add the JS
  package and the permission to the capability file. "Unavailable" is what the step shows
  if the call throws.
- Linux Git lines cover the package managers `tmux::install_hint` already covers
  (apt, dnf, pacman, and whatever else it lists), chosen the same way. An unrecognised
  distro gets a link to git-scm.com.
- Settings → Agents exists (`SettingsTab` `"agents"`, `initialTab` on `Settings`). "More
  agents" leaves the welcome and opens it there.
- `CHANGELOG.md` bullets under `## Unreleased`; a "Where the welcome lives" section in
  `CLAUDE.md`.
