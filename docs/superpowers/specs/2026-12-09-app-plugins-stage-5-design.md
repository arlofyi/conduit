# App plugins, stage 5: a plugin's own background process, and install from a git URL

Date: 2026-12-09. Status: written and ruled on by the agent while the owner was away (the
owner asked for all five stages to be built overnight). Every call below marked **Ruling**
is the agent's and is the owner's to overturn. Parent design:
`2026-12-09-app-plugins-design.md`, which says of this stage only "needs its own design".

## What this stage is for

Stages 1 to 4 give a plugin the window, the computer, and the agents. Three things are
still out of reach:

1. **Work that outlives a window.** Plugin code runs inside a window. Close the last
   window on macOS and it stops, although sessions keep running. A plugin that bridges to
   a chat service, watches a queue, or serves a local API needs something that keeps
   going. Stage 3's `spawn` cannot do it: its processes belong to the window that started
   them and are killed with it.
2. **Trust in what that work runs.** Approval covers the manifest, the main file, the
   stylesheet and (stage 4) the declared skills. A program the plugin ships beside them is
   not covered, so an agent that can write the plugins folder could replace it after the
   person approved. Stage 4 documents this as a known limit for MCP server scripts.
3. **Getting a plugin onto the machine.** Today a plugin is a folder the person copies by
   hand.

## What this stage is not

- **Not plugin-supplied agent adapters or usage meters.** The parent design names them as
  the reason for a background process. They need core changes this stage does not make:
  `AgentId` is a persisted enum (see CLAUDE.md on why an unknown value there must never
  fail to parse), every adapter is a Rust trait object, and the usage meter's rows are
  built per known agent. A service is the primitive those would stand on. **Ruling:**
  deferred to a later stage with its own design; cost if wrong: the service exists with
  no first-party consumer of the kind the parent design imagined.
- **Not a marketplace, ratings, signatures, or automatic updates.** Install is one
  repository address the person types. An update is something the person asks for.
- **Not a build system.** The repository must contain the plugin as it runs (`main.js`
  built). Conduit runs no `npm install` and no build script.

## Part A. Files the approval covers

A manifest may list extra files:

```json
"files": ["service.js", "lib/protocol.js", "bin/helper.sh"]
```

- Paths are relative to the plugin folder, `/`-separated, each segment
  `^[A-Za-z0-9._-]+$`, no `.` or `..` segment, no leading `/`. At most 64 entries, each
  file at most 4 MiB, 16 MiB in all. A listed file must be a regular file reached through
  real directories (no symlink in any component), as for skills.
- They join the approval hash: `content_hash_v3` = the v2 computation, then the ASCII
  bytes `files-v3`, then each path and its bytes, length-prefixed, in manifest order.
  A manifest with no `files` hashes exactly as before (v1 or v2), so no existing approval
  is lost.
- **A service's program must be covered** (Part B): its `command` is either a bare
  program name found on PATH (`node`, `python3`, `sh`) or `${pluginDir}/<a listed file>`;
  and every argument or env value that contains `${pluginDir}/` must name a listed file
  (or the plugin folder itself, `${pluginDir}` alone). Validation refuses the manifest
  otherwise. So what a service runs from the plugin folder is what was approved.
- **Stage 4's MCP servers get the same rule.** A contributed stdio server whose command
  or arguments name a file under `${pluginDir}/` must list it in `files`. **Ruling:**
  this tightens stage 4 before it has shipped; an already written manifest that points at
  an unlisted file becomes invalid and says why. Cost if wrong: a plugin author adds one
  line.
- What it still does not cover: files a covered program reads at run time (its own
  `node_modules`, data files). The manual says so. A plugin that wants those covered
  bundles them into one file.

## Part B. The service

```json
"service": {
  "command": "node",
  "args": ["${pluginDir}/service.js"],
  "env": { "MODE": "bridge" }
}
```

Only for `"runtime": "app"`. One per plugin.

### Who owns it

Rust, not a window. `plugin_service.rs` keeps a registry `id -> Service` and one
supervisor thread per running service. A service runs exactly while its plugin passes
`plugin_app::may_run` (enabled, approved or developer mode, files unchanged) and Conduit
is not in a no-plugins launch.

`sync(store)` makes the registry match that rule: it starts what should run and is not
running, stops what is running and should not be, and restarts one whose approved hash
changed. It is called:

- once at startup, after the store loads (not in safe mode);
- after `approve_app_plugin`, `set_plugin_enabled`, `remove_plugin`, the developer-mode
  switch, and the all-plugins switch, from those commands themselves, so no window has to
  remember;
- by a `plugin_service_sync` command the Plugins page calls on Rescan (files may have
  changed on disk);
- every 30 s from the supervisor's own tick, which is what notices an edited file while
  no window is open: the service of a plugin whose files no longer match its approval is
  stopped. **Ruling:** 30 s, because the check reads and hashes every enabled plugin with
  a service; cost if wrong: an edited plugin's old (approved) program keeps running up to
  30 s longer than it should. It never runs the edited one.

It is stopped, with its whole process group, on quit, before an update
(`prepare_for_update`), and when the plugin stops qualifying. Stop is SIGTERM, then
SIGKILL after 3 s; at quit, SIGKILL at once (as stage 3's `kill_all_now`).

### How it runs

- No shell. `command` resolved on the login-shell PATH stage 3 already caches
  (`plugin_proc::user_path`). Working directory: the plugin folder.
- Environment: the app's, minus `npm_config_prefix`, plus the manifest's `env` (after
  `${pluginDir}` expansion), plus `CONDUIT_PLUGIN_ID`, `CONDUIT_PLUGIN_DIR` and
  `CONDUIT_PLUGIN_DATA` (the plugin's `data.json` path).
- Unix: its own process group and `jobs::close_inherited_fds` before exec. Windows:
  `CREATE_NO_WINDOW`; ended outright (no signal exists).
- **It gets no token and no address of Conduit's.** It is a program the person approved,
  running as the person; it reaches Conduit only through its own plugin's window code
  (below). **Ruling:** no service-to-Conduit API in this stage. Cost if wrong: a service
  that must act while no window is open can still do anything a program can, but cannot
  call Conduit's own commands until a later stage adds a door for it.

### Restarts

A service that exits is restarted after 1 s, then 2, 4, 8, … capped at 60 s. A run that
lasted 60 s resets the delay. Five exits inside five minutes and it is marked `failed`
and left alone until the next `sync` that has a reason to start it (the person turns the
plugin off and on, re-approves, or presses Restart). Exit code 0 is still an exit: a
service is meant to stay up.

### Talking to it

Lines of UTF-8 text, each at most 1 MiB, newline-terminated.

- The service's **stdout** lines go to the plugin's window code:
  `app.service.onMessage((line) => …)` in every window where the plugin runs (event
  `plugin-service`, payload `{ id, kind: "line", line }`). A line over the limit is
  dropped and counted. With no window open, lines are not queued: the last 200 are kept
  (at most 256 KiB) and a window that starts later may read them with
  `app.service.recent()`.
- The window writes to the service's **stdin**: `app.service.send(line)` (gated like
  every native command; refused when the service is not running).
- **stderr** is the service's log: the last 64 KiB are kept in memory and shown on the
  Plugins page. Never written to `conduit.log` (it may contain anything).
- `app.service.status()` → `{ state: "off" | "starting" | "running" | "backoff" |
  "failed", pid?, restarts, since, lastExit? }`, and `app.service.onStatus(cb)`.
  `app.service.restart()` asks for a restart (gated).

Messages are the plugin's own protocol; Conduit reads none of it.

### What the person sees

The approval dialog gains, when the manifest has a service: **"It runs a program in the
background for as long as it is on, even with every window closed:"** and the command
line as it will run (after expansion), in a monospace box. The Plugins row shows the
service's state, a Restart button, and a "Show log" disclosure with the stderr tail.

## Part C. Install from a git URL

Settings → Plugins → **Install from Git…** takes an address and an optional branch or
tag.

- **`https://` only.** No `ssh`, `git://`, `file://`, or local path from the UI.
  **Ruling:** cost if wrong: a private repository reachable only over ssh cannot be
  installed this way; the person clones it by hand into the plugins folder, as today.
- Conduit runs the system `git` (no library), with a 120 s limit, no terminal prompt
  (`GIT_TERMINAL_PROMPT=0`), no credential helper prompt, hooks off, no submodules, one
  branch, depth 1, into `plugins/.staging-<uuid>`:
  `git -c core.hooksPath=<empty dir> -c protocol.allow=never -c protocol.https.allow=always
  -c credential.helper= clone --depth 1 --single-branch --no-tags [--branch <ref>] --
  <url> <dir>`. A repository that needs a password fails with a plain message.
- Then, before anything is put in place: the `.git` folder is removed; the tree is walked
  and refused if it holds any symlink, more than 5,000 files or more than 64 MiB; the
  manifest at the repository root is read and validated; its `id` must not belong to an
  installed plugin.
- A file `.conduit-source.json` (`{ url, ref, commit, installedAt }`) is written into the
  folder. It is not part of the approval hash and is never executed or shown to agents.
- The staging folder is renamed to `plugins/<id>`. A rename never replaces: if the name
  was taken meanwhile, the install fails and the staging folder is deleted.
- **The plugin arrives switched off and unapproved.** The person turns it on through the
  same approval dialog as any other plugin, which shows what it will run. Install never
  runs a line of the plugin.
- **Update** (a row installed this way shows "Update"): clones again the same way,
  checks the manifest `id` is unchanged, moves the old folder aside, moves the new one in,
  carries `data.json` over, and deletes the old folder. The plugin's service and window
  code are stopped first. Because its files changed, **it needs approval again**; nothing
  of the new version runs until then. If any step fails the old folder is put back.
- Leftover `.staging-*` and `.old-*` folders are removed at startup.
- There is no agent tool for installing a plugin, and none is added to app control.
  **Ruling:** installing code is the person's act. Cost if wrong: an agent that writes a
  plugin still places it by writing the folder, as it can today; approval is what gates
  it either way.

## Constraints carried over

- `state.json` gains no field. A service's state is runtime only.
- No new crate. No Rust HTTP client (git does the network).
- Every command that can wait is an `async fn` on the blocking pool.
- Windows and Linux arms for everything that spawns; only macOS is compiled locally.
- Nothing logs a service's lines, its stderr, a manifest's env values, or a repository
  address with credentials in it (an address containing `@` before the host is refused).
- Safe mode starts no service and offers no install.
- The service is never given to a private session, a session, or an agent: it is not an
  MCP server. A plugin that wants agents to reach its service registers tools (stage 4)
  whose handlers talk to it.

## Testing

- Pure, unit-tested: path grammar for `files`, the v3 hash (no files keeps v1/v2; an
  edit, rename or reorder moves it), the "covered program" rule for services and MCP
  servers, backoff arithmetic, the line splitter (partial lines, over-long lines,
  invalid UTF-8), the recent-lines ring, git argv construction, address validation, the
  tree walk limits.
- Integration (Rust, one at a time, as `tests/cli_jobs.rs`): a stand-in service (a shell
  script) through start, a line each way, a crash and restart, stop by SIGTERM, and "the
  group dies with it"; an install from a local repository through a test-only seam that
  allows a `file://` address.
- One e2e spec: an example plugin with a service is approved; the dialog shows the
  background-program sentence; its row reads "running"; a palette command sends a line
  and shows the reply; turning the plugin off ends the process.

## Open, and said so

- A service on Windows and Linux is compiled by CI only. Nothing there has run one.
- Whether the 30 s re-check is the right cost has not been measured on a machine with
  many plugins.
- The install path against a real remote (redirects, a slow host, a huge repository cut
  off by the limit) is tested only against a local repository.

## Changed during implementation

The sections above are the design as ruled before the code. These are the places the code
differs, each with the reason.

- **A service's working directory is the user's home folder**, not the plugin folder: the
  folder is only reachable as `CONDUIT_PLUGIN_DIR`, so a program cannot mistake it for a
  place to write.
- **`${pluginDir}` alone (the folder) is refused in args and env values, the variable may
  appear only at the START of a value, and `env` may not set `PATH`.** `node ${pluginDir}`
  would run an unlisted `index.js` and `NODE_PATH=${pluginDir}` would load unlisted files.
- **A command is a bare program name or `${pluginDir}/<a listed file>`**, also for stage 4's
  MCP servers; an absolute or relative path is refused, since it would run an unlisted file.
  `CONDUIT_PLUGIN_DIR` is given to the program instead of the folder form.
- **`files` may not list `data.json`, `.conduit-source.json` or `manifest.json`** (Conduit
  writes the first two; the manifest is hashed already).
- **Approval is re-checked before every start**, including a restart after a crash, not
  only at sync and every 30 s: a crashed service must not come back as an edited program.
- **`CONDUIT_PARENT_PID` is given to a service**, so it can notice that Conduit died.
- **The status field is `sinceMs`, epoch milliseconds** (when the state last changed), not a
  duration.
- **The approval dialog shows the command as written** (`${pluginDir}` unexpanded) and the
  environment as `NAME=value` (each value cut at 80 characters), for the service and for
  each contributed stdio server, in the dialog and on the Plugins row. Names alone hid what
  the person was approving (a value can point a program at another file).
- **Line events to windows are capped at 200 per second per service**; extra lines are
  counted as dropped and still kept for `recent()`, so a chatty service cannot flood the
  window thread that carries keystrokes.
- **Services are killed at quit by a `closed` flag** checked at start and again after the
  spawn, and a service mid-stop is killed too: otherwise a start racing a quit could leave a
  process behind.
- **A crash survivor is ended at the next launch** (reversing an earlier "no startup
  sweep"). Each spawn records `{ pid, startTime }` in `<dataDir>/plugin-services/<id>.json`;
  at startup a recorded process that is alive with the same start time and leads its own
  process group has its group SIGKILLed before the first sync. macOS and Linux; Windows
  records nothing. A service should still exit on end of input, which ends it at once.
- **A service runs as long as it is on and Conduit is open, not "even with every window
  closed".** Closing the last window is the quit path, which stops every service; a service
  belongs to no single window, so closing one window does not stop it.
- **What a plugin program runs is the approved copy.** `${pluginDir}/<listed file>` expands
  to `<dataDir>/plugin-agent/<id>/<hash>/files/<path>` (the content-addressed snapshot,
  which now also holds the listed files, mode 0o700), for services and stdio MCP servers
  alike, never to the live folder. An agent's CLI relaunches a stdio server on reconnect for
  the life of a session, long after the hash check, so expanding to the live folder ran
  whatever was there by then. `CONDUIT_PLUGIN_DIR` stays the live folder (unlisted data,
  not covered) and `CONDUIT_PLUGIN_FILES` names the copy's folder. Only listed files are
  copied.
- **A service's working directory without a home folder is an empty folder under the data
  directory**, never the plugin folder; its PATH never comes from the manifest.
- **A stale record is dropped at install.** A record whose plugin folder is gone is removed
  before a git install, so an old approval never covers the new files.
- **The descriptor's manifest is parsed from the hashed bytes**, so the dialog cannot show
  one manifest while approving another's hash.
- **An update turns the plugin off and clears developer mode before the swap**, for every
  kind of plugin (not only "needs approval again"): the old approval must not cover new
  code, and a developer-mode plugin would otherwise run it at once. A failure before the
  swap changes nothing; one after it restores the old files, leaves the plugin off, and says so.
- **git runs with every `GIT_*` variable removed and an empty home folder**, besides the
  planned options, so the person's shell setup and git config cannot widen what runs.
- **This computer's own addresses are refused** (`localhost`, `127.x`, `::1` and odd numeric
  spellings): a clone would reach services on the person's own machine.
