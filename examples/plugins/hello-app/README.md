# hello-app

The smallest full-access ("app runtime") plugin: one palette command, `Hello: count`, that
counts how often you run it, keeps the count in its own `data.json`, and shows it in a toast.

Install: copy this folder into `<data dir>/plugins/hello-app`, open Settings -> Plugins,
switch it on and approve it. It runs as part of Conduit with full access, so read
`main.js` first. Approval is pinned to the files: edit any of them and Conduit asks again
(or turn on Developer mode to have it reload as you edit).

The types for `require("conduit")` are in `src/plugins/app/conduit.d.ts`.
