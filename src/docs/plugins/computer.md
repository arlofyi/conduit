---
title: Use the computer · Conduit docs
description: Read and write files, run programs, make HTTP requests and keep secrets from a Conduit plugin, with every limit and refusal.
lede: A plugin reaches the computer through this.app, with the person's own rights. Files, programs, HTTP and secrets, each with the limits Conduit enforces.
label: Use the computer
order: 4
summary: Files, programs, HTTP requests and secrets, with every limit and refusal.
---

# Use the computer

`this.app` reaches the computer Conduit runs on. Every call on this page returns a promise.

## Before you call anything

Call these with `await` inside `try` and `catch`. A refusal arrives as a plain string that says what went wrong. A bad argument arrives as a `TypeError`. One helper shows either:

```js
function message(e) {
  return String((e && e.message) || e);
}

try {
  await this.app.fs.writeText("~/notes/today.md", text);
} catch (e) {
  this.app.toast(message(e), "error");
}
```

> [!IMPORTANT]
> Every call here is refused while the plugin is off, while its files differ from what the person approved (unless Developer mode is on for it), and in a launch without plugins. Conduit checks on each call, in Rust, not once at start.

## Paths

A path is absolute (`/Users/me/notes.md`, `C:\Users\me\notes.md`) or starts with `~/` for the home folder. A relative path is refused, and so is `~other/x`.

`this.app.paths()` gives three folders to build paths from:

```js
const p = await this.app.paths();
// p.plugin  the plugin's own folder
// p.home    the person's home folder
// p.temp    the temp folder
const file = p.plugin + "/cache.json"; // on Windows paths use "\\"
```

## Files

Availability: macOS · Linux · Windows

```js
const p = await this.app.paths();

const text = await this.app.fs.readText("~/notes/today.md");
const bytes = await this.app.fs.readBytes(p.plugin + "/icon.png"); // a Uint8Array

await this.app.fs.mkdir(p.plugin + "/out");                        // creates missing parents
await this.app.fs.writeText(p.plugin + "/out/today.txt", text);
await this.app.fs.writeBytes(p.plugin + "/out/icon.png", bytes);

const entries = await this.app.fs.list("~/notes");       // [{ name, isDir, isFile, isSymlink }], sorted by name
const info = await this.app.fs.stat("~/notes/today.md"); // { isDir, isFile, isSymlink, size, modifiedMs } or null

await this.app.fs.remove(p.plugin + "/out", { recursive: true });
```

| Call | Behaviour worth knowing |
| --- | --- |
| `fs.readText` | Needs UTF-8 text. Anything else is an error that says to use `fs.readBytes`. |
| `fs.readText`, `fs.readBytes` | Read only a regular file. A folder, a pipe or a device is refused. |
| `fs.writeText`, `fs.writeBytes` | Replace the whole file at once and keep an existing file's permissions. The folder must exist. A read-only file is refused. |
| `fs.list`, `fs.stat` | Report a link as a link and do not follow it. `fs.stat` answers `null` when nothing is there. |
| `fs.mkdir` | Creates missing parents. |
| `fs.remove` | Takes a file, a link (never what it points at) or an empty folder. A folder with anything in it needs `{ recursive: true }`. |

A write to a symlinked file writes through the link: the file it points to gets the new contents and the link stays a link. A dotfiles-managed `~/.zshrc` keeps pointing at its repository.

### What is refused

| You try to | Conduit answers |
| --- | --- |
| Write, `mkdir` or `remove` inside Conduit's data folder, outside your own plugin folder | `Conduit's own data folder is off limits to plugins, apart from the plugin's own folder` |
| Write to a path containing `..` | Refused. |
| `remove` the home folder, a filesystem root, or a folder that contains Conduit's data folder | Refused. |
| Read or write more than 16 MiB | Refused. |

> [!CAUTION]
> Do not write your own `manifest.json`, `main.js`, `styles.css`, skills or listed `files`. Approval is pinned to them, so the plugin stops and asks the person again. Keep settings in `saveData`, and other files in a subfolder of the plugin's folder.

> [!NOTE]
> These guards prevent accidents. They are not a sandbox. A full-access plugin is trusted code, which is why approval exists. Conduit's data folder holds `state.json`, the approvals and tokens: do not read them either.

## Running a program to its end

Availability: macOS · Linux · Windows

`this.app.exec` runs a program and returns its output when it finishes.

```js
const r = await this.app.exec("git", ["status", "--short"], { cwd: "~/code/site", timeoutMs: 20000 });
if (r.code !== 0) this.app.toast(r.stderr || "git failed", "error");

const sorted = await this.app.exec("sort", [], { stdin: "b\na\n" });
```

The result:

| Field | Meaning |
| --- | --- |
| `code` | The exit code. `null` when the program was killed. On Windows a killed program reports a number, so check `timedOut` there. |
| `stdout`, `stderr` | The output, as text. |
| `timedOut` | True when the time ran out and the program was killed. |
| `truncated` | True when output passed 4 MiB per stream and the rest was dropped. |

The options:

| Option | Meaning |
| --- | --- |
| `cwd` | Working directory. Defaults to the plugin's own folder. It must exist. |
| `env` | Extra environment variables. Setting `PATH` here replaces it. |
| `stdin` | Text written to the program's input, then closed. |
| `timeoutMs` | Default 60000, at most 600000. |

> [!WARNING]
> **There is no shell.** `command` is a program and `args` its arguments, passed exactly as given. Pipes, globs, `~`, `$VAR`, `&&` and redirects mean nothing. To use them, run a shell yourself, and put nothing you did not choose inside the `-c` string:
>
> `this.app.exec("/bin/sh", ["-c", "ls *.md | wc -l"], { cwd: "~/notes" })`
>
> On Windows a built-in such as `echo` or `dir` needs `this.app.exec("cmd", ["/C", "dir"])`.

A program named without a folder is found on the person's login-shell `PATH`, so `git`, `node` or `brew` work as they do in their terminal.

## Running a program you stream

Availability: macOS · Linux · Windows

`this.app.spawn` starts a program and hands you its output while it runs.

```js
const proc = await this.app.spawn("tail", ["-f", "/var/log/system.log"]);
proc.onStdout((chunk) => this.app.log(chunk));
proc.onStderr((chunk) => this.app.log("err: " + chunk));
proc.onExit((code) => this.app.log("ended with " + code)); // null when it was killed
this.register(() => proc.kill());
```

To feed a program and read its answer:

```js
const jq = await this.app.spawn("jq", [".name"]);
jq.onStdout((out) => this.app.toast(out.trim()));
await jq.write('{"name": "Conduit"}');
await jq.end(); // closes its input; a filter such as jq or cat finishes only then
```

| Member | Behaviour |
| --- | --- |
| `onStdout`, `onStderr` | Output may arrive before you attach. The first handler gets everything held so far, in order. A second handler gets only later chunks. |
| `onExit` | Called once, after all output, and at once if the program already ended. `null` means killed. |
| `write(text)` | Sends text to the program's input. An error after `end()`. |
| `end()` | Closes the program's input. |
| `kill()` | Ends the program and everything it started. Does nothing if it already ended. |

`spawn` takes `cwd` and `env` only. `stdin` and `timeoutMs` are a `TypeError` there: write with `proc.write` and stop with `proc.kill`.

> [!IMPORTANT]
> **Programs stop with the plugin.** A program still running is killed when the plugin is turned off or removed, when the window that started it closes, and when Conduit quits. A program that a finished program left in the background (`sh -c "server &"`) is not tracked and keeps running, so do not do that. For a program that should outlive a window, use a [background program](/docs/plugins/services/).

`exec` and `spawn` share one limit of 8 running programs per plugin. Past it both are refused until one ends.

## The network

Availability: macOS · Linux · Windows

`this.app.http.fetch` makes a request without the browser's rules: no CORS. It goes through curl.

```js
const token = await this.app.secrets.get("api-token");
const res = await this.app.http.fetch("https://api.example.com/items", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
  body: JSON.stringify({ name: "x" }),
  timeoutMs: 10000,
});
if (res.status !== 200) throw new Error("HTTP " + res.status);
const items = JSON.parse(res.body);
```

The answer is `{ status, headers, body, base64 }`. Header names are lower-case.

| Rule | Detail |
| --- | --- |
| Schemes | `http://` and `https://` only. |
| Status codes | A 404 or 500 is a normal answer. An error means no answer: no network, a timeout, a body over the limit. |
| Bodies | The `body` you send is a string. A response is text unless you ask for `responseType: "base64"`, which you need for anything binary. |
| Redirects | Followed, up to 5. An `https` request only follows `https` redirects. A POST redirected by 301, 302 or 303 arrives as a GET. |
| `HEAD` | Returns no body and cannot carry one. |
| Headers | A header with an empty value is refused. The person's `~/.curlrc` is ignored. |

> [!WARNING]
> On a redirect to another host, only `Authorization` and `Cookie` are dropped. Every other header you set is sent to the new host too. So a credential belongs in `Authorization`, never in a header of your own such as `X-Api-Key`.

## Secrets

Availability: macOS only · An error on Windows and Linux for now

```js
await this.app.secrets.set("api-token", token);
const saved = await this.app.secrets.get("api-token"); // null when there is none
await this.app.secrets.delete("api-token");
```

Secrets are kept in the macOS Keychain, filed under the plugin's id. Each plugin sees only its own.

- A name is letters, digits, `.`, `_` or `-`, at most 64 characters.
- An empty value is refused: delete the secret instead.
- A value holds about 1.9 KiB.
- On Windows and Linux every secrets call is an error for now. Say so in the plugin and offer another way, or none.

> [!CAUTION]
> Never put a token in a command line, a URL or a file. A command line is visible to every program on the computer, and a URL ends up in logs. Keep it in `this.app.secrets`, send it in an `Authorization` header, and never log it.

## Limits

| What | Limit |
| --- | --- |
| File read or write | 16 MiB |
| `exec` output | 4 MiB per stream |
| Program timeout | 60 s by default, 600 s at most |
| Running programs | 8 per plugin, `exec` and `spawn` together |
| HTTP body, request or response | 16 MiB |
| HTTP timeout | 30 s by default, 300 s at most |
| Redirects followed | 5 |
| Secret value | About 1.9 KiB |

## What has not been run

The Windows and Linux halves of this code are compiled and linted by Conduit's CI but were written on macOS. If a call misbehaves there, [report it](https://github.com/arlofyi/conduit/issues).
