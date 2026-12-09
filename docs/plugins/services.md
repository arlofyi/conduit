
# Background programs

## Listing the files you ship

A plugin that ships a program lists it under `files` in the manifest. Listed files are part of what the person approves, exactly as `main.js` is.

```json
{ "files": ["service.sh", "lib/protocol.js"] }
```

| Rule | Detail |
| --- | --- |
| Path | Relative to the plugin folder, written with `/`. Each part uses only letters, digits, `.`, `_` and `-`. |
| Not allowed | A `.` or `..` part, a leading `/`, a part ending in `.`, or a symbolic link anywhere on the way. |
| Cannot be listed | `data.json`, `.conduit-source.json` and `manifest.json`. |
| Duplicates | A path listed twice is refused. Upper and lower case count as the same. |
| Editing one | Stops the plugin and asks for approval again. |

### What runs is the approved copy

When the person approves the plugin, Conduit copies every listed file, byte for byte as hashed, into its own data folder. `${pluginDir}/<a listed file>` in a `command`, `args` or `env` value names that copy, not the file in your live folder.

```text
<data folder>/plugin-agent/<id>/<hash>/files/service.sh     what runs
<data folder>/plugins/<id>/service.sh                       what you edit
```

So what runs is exactly what the person approved, even if the live folder is edited a moment later.

| You write | Result |
| --- | --- |
| `"command": "sh"` | Allowed: a program name found on the person's `PATH`. |
| `"command": "${pluginDir}/run.sh"` | Allowed, when `run.sh` is listed. |
| `"command": "/usr/local/bin/tool"` or `"./tool"` | Refused: it would run a file the approval does not cover. |
| `"args": ["--config", "${pluginDir}/config.json"]` | Allowed. |
| `"args": ["--config=${pluginDir}/config.json"]` | Refused: `${pluginDir}` must start the value. Write two values. |
| `"args": ["${pluginDir}"]` | Refused: `node ${pluginDir}` would run an unlisted `index.js`. |
| `"env": { "PATH": "..." }` | Refused. |

A program finds its files through two environment variables:

| Variable | Holds | Covered by approval |
| --- | --- | --- |
| `CONDUIT_PLUGIN_FILES` | The folder of approved copies. Set when you list files. | yes |
| `CONDUIT_PLUGIN_DIR` | Your live plugin folder. | no |

> [!WARNING]
> **Listing covers only what is listed.** It does not cover files a listed program reads or runs afterwards: its `node_modules`, data files in your live folder, another program it starts, or a literal absolute path typed into an argument. Bundle what you need into listed files, and keep data in `saveData`.

## A service

Availability: macOS · Linux · Windows built but never run

A plugin whose manifest has a `service` gets one program that Conduit keeps running for as long as the plugin is on and approved.

```json title="manifest.json"
{
  "id": "hello-service",
  "name": "Hello service",
  "version": "1.0.0",
  "description": "Keeps a small background program running and talks to it.",
  "minAppVersion": "0.60.1",
  "main": "main.js",
  "runtime": "app",
  "apiVersion": 1,
  "files": ["service.sh"],
  "service": {
    "command": "sh",
    "args": ["${pluginDir}/service.sh"]
  }
}
```

```sh title="service.sh"
#!/bin/sh
# Answers each line X on its input with "echo:X". It exits when its input closes,
# which is how Conduit tells a service to go, and starts no other program.
echo ready
while IFS= read -r line; do
  printf 'echo:%s\n' "$line"
done
```

The approval dialog shows the command line and environment as written, so the person sees what will run.

> Figure: The approval dialog for a plugin with a skill and a service. Wording is Conduit's; the plugin is illustrative. The approval dialog. Its heading is "Turn on" followed by the plugin's name. It says: "This plugin runs with full access to Conduit and to this computer as you. It can read every session, including private ones, and any file you can. Only turn on code you trust." If the plugin gives agents anything it lists that, for example "1 skill: deploy". If it has a background program it shows the command line, for example sh ${pluginDir}/service.sh, and its environment. The two buttons are Cancel and Turn on.

## How a service runs

| Question | Answer |
| --- | --- |
| Which window owns it? | None. It runs while the plugin is on, approved and unchanged and Conduit is open. Closing a window does not stop it. Closing the last window quits Conduit, which does. |
| What does it run? | The approved copy of your listed files. |
| Working directory | The person's home folder, not the plugin folder. |
| `PATH` | The person's login-shell `PATH`. |
| Can agents call it? | No. It gets no token and no address of Conduit's, and it is not an MCP server. Register a tool with `addTool` whose handler talks to it. |
| When is the plugin checked? | Before every start, including a restart after a crash, and every 30 s while it runs. An edited plugin's service is stopped at the next check, and the edited program never starts. |
| How is it stopped? | SIGTERM, then SIGKILL after 3 s, to its whole process group. At quit, and on Windows, it is ended at once. |

Its environment is Conduit's own, minus `npm_config_prefix`, plus your `env` and these:

| Variable | Holds |
| --- | --- |
| `CONDUIT_PLUGIN_ID` | The plugin's id. |
| `CONDUIT_PLUGIN_FILES` | The folder of approved copies, when you list files. |
| `CONDUIT_PLUGIN_DIR` | Your live plugin folder. |
| `CONDUIT_PLUGIN_DATA` | The path of the plugin's `data.json`. |
| `CONDUIT_PARENT_PID` | Conduit's process id. |

## Restarts

> Figure: A service that keeps exiting is slowed down, then left alone. The five states of a plugin's background program. Off: the plugin is off, unapproved or changed. Starting: Conduit has checked the plugin again and is launching the program. Running: the program is up. When it exits, with any exit code, the state is backoff: Conduit waits 1 second, then 2, 4, 8 and so on up to 60 seconds, and starts it again. A run of 60 seconds or more resets the wait to 1 second. Five exits within 300 seconds make it failed, where it stays until the person turns the plugin off and on, approves it again, or presses Restart (or the plugin calls restart).

A service that exits, with any exit code, is started again after 1 s, then 2, 4, 8 and so on up to 60 s. A run of 60 s or more starts the delay over. Five exits within 300 s mark it `failed`. It then stays stopped until the person turns the plugin off and on, approves it again, or presses **Restart** on the Plugins page, or until your plugin calls `restart()`.

> [!CAUTION]
> **Write your service to exit when its standard input closes.** If Conduit crashes or is force-killed, it cannot stop your service at that moment. Conduit holds the only write end of the service's input, so that input closes when Conduit dies. A service that reads until end of input, like the example above, goes with it. You can also watch `CONDUIT_PARENT_PID`.
>
> On macOS and Linux a copy that survives a crash is ended the next time Conduit starts. On Windows nothing is recorded, so a survivor runs until it exits by itself.

## Talking to it

The protocol is lines of UTF-8 text, each ended by a newline. Conduit reads none of the content: what the lines mean is yours.

| Direction | How |
| --- | --- |
| Service to plugin | What it prints to standard output reaches `onMessage`, line by line. |
| Plugin to service | `send(line)` writes one line to its standard input. |
| Service log | What it prints to standard error. The last 64 KiB are shown under **Show log** on the Plugins page. |

```js title="main.js"
const { Plugin } = require("conduit");

module.exports = class HelloService extends Plugin {
  async onload() {
    this.registerEvent(this.app.service.onStatus((s) => {
      if (s.state === "failed" && this.app.window.isMain) this.app.toast("The service failed", "error");
    }));

    this.addCommand({
      id: "ping",
      label: "Hello service: ping",
      run: async () => {
        let timer;
        let off = () => {};
        const answer = new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error("The service did not answer.")), 5000);
          off = this.app.service.onMessage((line) => { if (line.startsWith("echo:")) resolve(line); });
        });
        answer.catch(() => {}); // reported below, never left unobserved
        try {
          await this.app.service.send("ping");
          this.app.toast(await answer);
        } catch (e) {
          this.app.toast(String((e && e.message) || e), "error");
        } finally {
          clearTimeout(timer);
          off();
        }
      },
    });
  }
};
```

`this.app.service` has six members:

| Member | Behaviour |
| --- | --- |
| `status()` | Answers `{ state, pid, restarts, sinceMs, lastExit, droppedLines }`. `state` is `off`, `starting`, `running`, `backoff` or `failed`. `sinceMs` is when the state last changed, in milliseconds since the Unix epoch. |
| `recent()` | The most recent output lines Conduit holds. |
| `send(line)` | Writes one line. Refused when the service is not running, when the line holds a newline, or when it is over 1 MiB. |
| `restart()` | Restarts the service, including one marked `failed`. |
| `onMessage(cb)` | One call per output line. Returns the function that removes the listener. |
| `onStatus(cb)` | As `onMessage`, for status changes. |

> [!WARNING]
> **A line arrives once per window.** A plugin open in three windows receives each line three times. Do side effects, such as a toast, a file write or a reply, only where `this.app.window.isMain` is true.

Two more things to plan for:

- **Catch up with `recent()`.** Output is not queued for a window where the plugin is not running yet. Lines that arrive while the plugin restarts are not delivered to `onMessage`. Call `recent()` in `onload` to read what you missed.
- **Without a `service` in the manifest**, `status()` says `off` and `send` and `restart` reject.

## Developer mode

In Developer mode the service runs a copy made of your current files. When you edit a listed file it is restarted on a fresh copy within the 30 s re-check, or at once when you press **Rescan** on the Plugins page.

## Limits

| What | Limit |
| --- | --- |
| Files listed | 64 |
| One listed file | 4 MiB |
| Listed files together | 16 MiB |
| Services per plugin | 1 |
| One line | 1 MiB (longer is dropped and counted in `droppedLines`; `send` refuses it) |
| Lines delivered to windows | 200 per second (more are counted in `droppedLines` and still kept for `recent()`) |
| Lines kept for `recent()` | 200, and 256 KiB together |
| Log kept | 64 KiB of standard error |
| Restart delay | 1 s at first, 60 s at most |
| A run that resets the delay | 60 s |
| Exits before `failed` | 5, within 300 s |
| Time to stop before SIGKILL | 3 s |
| Re-check of the files | Every 30 s |

## Platforms

The example `service.sh` needs `sh`, so it works on macOS and Linux. Windows is built but has never run a service: write a service for it in a program that exists there, such as `node`.
