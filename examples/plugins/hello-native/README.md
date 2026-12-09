# hello-native

A full-access ("app runtime") plugin that uses the computer through `this.app`, with two
palette commands:

- `Hello native: run` writes `hello.txt` (the text `written by a plugin`) into its own
  folder with `fs.writeText`, reads it back with `fs.readText`, runs `echo` with `exec`
  (`/bin/echo` on macOS and Linux, `cmd /C echo` on Windows), and shows
  `Native ok: hello from exec / written by a plugin` in a toast.
- `Hello native: off limits` tries to write `plugin-off-limits-canary.txt` into Conduit's
  own data folder, two folders above its own folder. Conduit refuses, and the toast shows
  the refusal: Conduit's data folder is off limits to plugins, apart from the plugin's own
  folder. The file is a canary, not one of Conduit's own, so a broken guard could never
  damage the app's data.

Install: copy this folder into `<data dir>/plugins/hello-native`, open Settings -> Plugins,
switch it on and approve it. It runs as part of Conduit with full access to Conduit and to
this computer, so read `main.js` first. Approval is pinned to `manifest.json`, `main.js`
and `styles.css`: edit any of them and Conduit asks again (or turn on Developer mode to have
it reload as you edit). The `hello.txt` it writes is not one of them.

It is plain CommonJS with no build step. The types for `this.app` are in
`src/plugins/app/conduit.d.ts`; the manual an agent reads to write a plugin like this, with
every limit, is `src-tauri/resources/conduit-plugin/skills/conduit-plugins/SKILL.md`.
`e2e/plugin-native.e2e.ts` drives this example in the real window.
