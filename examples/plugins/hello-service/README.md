# hello-service

A full-access ("app runtime") plugin with a **background program**. Conduit keeps
`service.sh` running for as long as the plugin is on and approved and Conduit is open (it
belongs to no single window, so closing a window does not stop it; quitting Conduit does),
and restarts it if it exits (waiting longer each time, and giving up as `failed` after
repeated exits).

- **`manifest.json`** lists `service.sh` under `files` (so it is part of what you approve:
  editing it makes Conduit stop the plugin and ask again) and names the program:
  `sh ${pluginDir}/service.sh`. A service's `command` is a program name found on PATH, or
  `${pluginDir}/<a listed file>`. `${pluginDir}/<a listed file>` names the APPROVED copy
  Conduit keeps of that file (`<data dir>/plugin-agent/hello-service/<hash>/files/`), not
  the live folder, so an edit made after approval never runs. That copy's folder is the
  `CONDUIT_PLUGIN_FILES` environment variable; the live plugin folder (for unlisted data,
  which the approval does not cover) is `CONDUIT_PLUGIN_DIR`.
- **`service.sh`** prints `ready`, then answers each line `X` with `echo:X`. It exits when
  its input closes, which is how Conduit (and a Conduit that died) tells a service to go. (A
  copy that ignores that after a crash is ended when Conduit next starts.)
- **`main.js`** adds two palette commands. `Hello service: ping` sends `ping` and shows the
  reply in a toast; `Hello service: state` shows the service's state.

The Plugins page shows the service's state, a Restart button and its log (what it writes to
standard error).

This needs `sh`, so it works on macOS and Linux, not Windows.

Install: copy this folder into `<data dir>/plugins/hello-service`, open Settings -> Plugins,
switch it on and approve it. It runs as part of Conduit with full access, so read `main.js`
and `service.sh` first.

The manual an agent reads to write a plugin like this is
`src-tauri/resources/conduit-plugin/skills/conduit-plugins/SKILL.md`.
`e2e/plugin-service.e2e.ts` drives this example in the real window.
