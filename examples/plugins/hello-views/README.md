# hello-views

A full-access ("app runtime") plugin that adds one of each kind of UI a plugin can add,
through `addPage`, `addSidebarItem`, `addRightTab`, `addSettingsPage`, `addStatusItem`,
`addContextMenuItem` and `addTheme` (it adds no palette command; `examples/plugins/hello-app`
shows `addCommand`):

- a page, `Hello from a plugin page`, and a sidebar row `Hello` that opens it;
- a tab `Hello` in the right column's top strip, showing the open project's id;
- a Settings page `Hello`;
- a status item, `hello`, above the sidebar's footer, and a second status item, `broken`,
  whose component throws on purpose: its slot stays empty and the failure is reported once,
  while `hello` and the rest of the sidebar keep working;
- `Say hello` in a session's right-click menu, which shows a toast with the session's id;
- a theme, `Hello Red`: the default dark theme with a red accent.

Turn it off and every one of them goes away.

Install: copy this folder into `<data dir>/plugins/hello-views`, open Settings -> Plugins,
switch it on and approve it. It runs as part of Conduit with full access, so read
`main.js` first. Approval is pinned to the files: edit any of them and Conduit asks again
(or turn on Developer mode to have it reload as you edit).

It is plain CommonJS with no build step: `require("react")` returns the app's own React,
and components are functions returning `React.createElement(...)`. Every element it draws
has a `hello-views-` class, because plugin markup shares the page with the app.

The types for `require("conduit")` are in `src/plugins/app/conduit.d.ts`; the manual an
agent reads to write a plugin like this is
`src-tauri/resources/conduit-plugin/skills/conduit-plugins/SKILL.md`.
