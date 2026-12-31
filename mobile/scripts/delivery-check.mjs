#!/usr/bin/env node
/**
 * Does every message arrive, exactly once? A phone that cuts its own link on purpose, against a
 * real Conduit (a debug build) and a stand-in agent that writes down what it is given.
 *
 *   node scripts/delivery-check.mjs --app ../src-tauri/target/debug/conduit-tauri
 *
 * The phone's half is the app's own code (logic/outbox*.ts); only the socket is this file's.
 * Everything else happens in a temporary home folder: no real session, account or transcript is
 * read or written. Needs Linux, tmux and a display (`xvfb-run` will do).
 *
 *   --only <words>   run the scenarios whose name contains the words
 *   --keep           leave the temporary folder, to look at
 */
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.argv[2] === "--agent") await agent(process.argv.slice(3));
else await main();

// ---------------------------------------------------------------- the stand-in agent

/** `claude`, as far as Conduit can tell: hooks, a transcript, a box that takes a paste. */
async function agent(args) {
  const home = process.env.HOME;
  const log = (o) => fs.appendFileSync(path.join(home, "received.jsonl"), `${JSON.stringify(o)}\n`);
  if (args.includes("--version")) return void console.log("2.1.312 (Claude Code)");
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const cwd = process.cwd();
  const conversation = flag("--resume") ?? flag("--session-id") ?? randomUUID();
  const dir = path.join(home, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  const transcript = path.join(dir, `${conversation}.jsonl`);
  fs.mkdirSync(dir, { recursive: true });
  const record = (o) =>
    fs.appendFileSync(transcript, `${JSON.stringify({ uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: conversation, cwd, ...o })}\n`);

  if (args.includes("-p")) {
    // one turn of a general chat: the message arrives on standard input
    const text = fs.readFileSync(0, "utf8");
    log({ where: "chat", conversation, text });
    record({ type: "user", message: { role: "user", content: text } });
    await sleep(400);
    const answer = { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Noted." }] } };
    record(answer);
    console.log(JSON.stringify(answer));
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Noted." }));
    return;
  }

  const hooks = [flag("--settings"), path.join(cwd, ".claude/settings.local.json")].flatMap((f) => {
    try {
      return [JSON.parse(fs.readFileSync(f, "utf8")).hooks ?? {}];
    } catch {
      return [];
    }
  });
  const fire = (event, body) => {
    const commands = new Set(hooks.flatMap((h) => (h[event] ?? []).flatMap((e) => e.hooks ?? [])).map((h) => h.command));
    for (const c of commands)
      spawnSync("sh", ["-c", c], { input: JSON.stringify({ session_id: conversation, transcript_path: transcript, cwd, hook_event_name: event, ...body }), timeout: 5000 });
  };

  const take = async (text, how) => {
    log({ where: how, session: process.env.CONDUIT_SESSION_ID, text });
    record({ type: "user", origin: { kind: "human" }, message: { role: "user", content: text } });
    fire("UserPromptSubmit", { prompt: text });
    await sleep(120);
    record({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Noted." }] } });
    fire("Stop", {});
  };

  await sleep(400); // a real one takes a while to be ready
  fire("SessionStart", { source: flag("--resume") ? "resume" : "startup" });
  log({ where: "ready", pid: process.pid, text: "" });
  process.stdin.setRawMode?.(true);
  process.stdout.write("\x1b[?2004h> ");

  let turn = Promise.resolve();
  const values = new Set(["--settings", "--session-id", "--resume", "--mcp-config", "--plugin-dir", "--append-system-prompt-file", "--model", "--effort", "--disallowedTools", "--allowedTools"]);
  const words = args.filter((a, i) => !a.startsWith("--") && !values.has(args[i - 1]));
  if (words.length > 0) turn = turn.then(() => take(words.join(" "), "first").catch(() => undefined));

  let box = "";
  let pasting = false;
  let buf = "";
  process.stdin.on("data", (d) => {
    buf += d.toString("utf8");
    for (;;) {
      if (pasting) {
        const end = buf.indexOf("\x1b[201~");
        if (end < 0) return;
        box += buf.slice(0, end).replace(/\r/g, "\n");
        buf = buf.slice(end + 6);
        pasting = false;
        // Leaves between the paste and the Enter, as an agent that crashes would.
        if (!args.includes("--resume") && box.includes("LEAVE-NOW")) {
          log({ where: "left", text: box });
          fire("SessionEnd", {});
          process.exit(0);
        }
        continue;
      }
      const start = buf.indexOf("\x1b[200~");
      // a terminal's own replies are not something he typed
      const plain = (start < 0 ? buf : buf.slice(0, start)).replace(/\x1b\[[?>\d;]*[a-zA-Z]/g, "");
      buf = start < 0 ? "" : buf.slice(start + 6);
      for (const ch of plain) {
        if (ch === "\x03" || ch === "\x04") {
          fire("SessionEnd", {});
          process.exit(0);
        }
        if (ch === "\r") {
          const text = box;
          box = "";
          if (text.trim()) turn = turn.then(() => take(text, "typed"));
        } else box += ch;
      }
      if (start < 0) return;
      pasting = true;
    }
  });
  await new Promise(() => undefined);
}

// ---------------------------------------------------------------- the check

async function main() {
  const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
  const app = path.resolve(arg("--app") ?? path.join(HERE, "../../src-tauri/target/debug/conduit-tauri"));
  const only = arg("--only");
  if (!fs.existsSync(app)) throw new Error(`no app at ${app}`);

  // The phone's own TypeScript, read as it is.
  const ts = require("typescript");
  registerHooks({
    resolve(spec, ctx, next) {
      if (spec.startsWith(".") && ctx.parentURL?.endsWith(".ts") && !path.extname(spec)) {
        const at = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec);
        for (const f of [`${at}.ts`, `${at}.tsx`, `${at}/index.ts`]) if (fs.existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
      }
      return next(spec, ctx);
    },
    load(url, ctx, next) {
      if (!/\.tsx?$/.test(url)) return next(url, ctx);
      const opts = { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } };
      return { format: "module", shortCircuit: true, source: ts.transpileModule(fs.readFileSync(fileURLToPath(url), "utf8"), opts).outputText };
    },
  });
  const src = (f) => import(pathToFileURL(path.join(HERE, "../src", f)).href);
  const [{ OutboxSync }, { OutboxStore }, { mergeOutbox, chatKeyOf }, { mapHistory, appendWire }, wire] = await Promise.all([
    src("logic/outboxSync.ts"),
    src("logic/outboxStore.ts"),
    src("logic/outbox.ts"),
    src("bridge/live.ts"),
    src("bridge/protocol.ts"),
  ]);
  const WebSocket = require("ws");

  // ---- a home of its own ----
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "conduit-delivery-"));
  const name = `ConduitTauri-delivery-${process.pid}`;
  const dataDir = path.join(home, ".local/share", name);
  const project = path.join(home, "project");
  const bin = path.join(home, "bin");
  for (const d of [bin, project, path.join(home, "run")]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec '${process.execPath}' '${fileURLToPath(import.meta.url)}' --agent "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, ".bash_profile"), `PROMPT_COMMAND='printf x >> "$HOME/prompts"'\n`);
  const env = {
    HOME: home,
    PATH: `${bin}:/usr/bin:/bin`,
    SHELL: "/bin/bash",
    USER: "delivery",
    LANG: "C.UTF-8",
    TERM: "xterm-256color",
    XDG_RUNTIME_DIR: path.join(home, "run"),
    CONDUIT_DATA_DIR_NAME: name,
    CONDUIT_DISABLE_TELEMETRY: "1",
    CONTINUITY_DB_PATH: path.join(home, "none.db"),
    GDK_BACKEND: "x11",
    LIBGL_ALWAYS_SOFTWARE: "1",
    WEBKIT_DISABLE_DMABUF_RENDERER: "1",
    ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
    ...(process.env.XAUTHORITY ? { XAUTHORITY: process.env.XAUTHORITY } : {}),
  };
  const read = (f) => {
    try {
      return fs.readFileSync(f, "utf8");
    } catch {
      return "";
    }
  };
  const until = async (what, test, ms = 20_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await test();
      if (v) return v;
      if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`);
      await sleep(50);
    }
  };

  // ---- the computer ----
  let conduit = null;
  const out = fs.openSync(path.join(home, "app.log"), "a");
  const portOf = async (pid) => {
    const line = execFileSync("ss", ["-ltnpH"], { encoding: "utf8" }).split("\n").filter((l) => l.includes(`pid=${pid},`));
    const ports = line.map((l) => Number(/127\.0\.0\.1:(\d+)/.exec(l)?.[1])).filter((p) => p >= 8455 && p <= 8474);
    return ports[0];
  };
  const start = async () => {
    fs.rmSync(path.join(dataDir, "bridge-token"), { force: true });
    fs.rmSync(path.join(dataDir, "cli-token"), { force: true });
    const child = spawn(app, [], { env, cwd: home, stdio: ["ignore", out, out] });
    conduit = { child, port: await until("Conduit to start", () => (read(path.join(dataDir, "bridge-token")) ? portOf(child.pid) : null), 40_000) };
  };
  const stop = async (signal) => {
    const { child } = conduit;
    if (child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((r) => child.once("exit", r));
    child.kill(signal);
    await Promise.race([gone, sleep(8000).then(() => child.kill("SIGKILL"))]);
    await gone;
  };

  // ---- the phone ----
  const outbox = path.join(home, "phone");
  const nodeFs = {
    read: async (p) => (fs.existsSync(path.join(outbox, p)) ? read(path.join(outbox, p)) : null),
    write: (p, text) => {
      const at = path.join(outbox, p);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(`${at}.tmp`, text);
      fs.renameSync(`${at}.tmp`, at);
    },
    copyIn: (uri, p) => {
      const at = path.join(outbox, p);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.copyFileSync(uri, at);
    },
    uri: (p) => path.join(outbox, p),
    list: (d) => (fs.existsSync(path.join(outbox, d)) ? fs.readdirSync(path.join(outbox, d), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name) : []),
    listDirs: (d) => (fs.existsSync(path.join(outbox, d)) ? fs.readdirSync(path.join(outbox, d), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []),
    remove: (p) => fs.rmSync(path.join(outbox, p), { force: true }),
    removeDir: (p) => fs.rmSync(path.join(outbox, p), { recursive: true, force: true }),
  };

  class Phone {
    feeds = new Map();
    views = null;
    uploads = new Map();
    heard = [];
    /** how often a session with a process answered an `attach` */
    sizes = 0;
    cuts = 0;
    /** (direction, frame) => "before" | "after" | falsy */
    cut = () => null;
    /** his clock, hours out */
    skew = -7 * 3_600_000;
    on = false;

    constructor() {
      this.boot();
    }

    /** The app is opened: what it knows is what it wrote down. */
    boot() {
      const now = () => Date.now() + this.skew;
      this.store = new OutboxStore(nodeFs, { newId: randomUUID, now });
      this.sync = new OutboxSync({
        mac: "computer",
        store: this.store,
        send: (f) => this.send(f),
        upload: (s, f) => this.upload(s, f),
        legacy: () => false,
        toBox: () => undefined,
        changed: () => undefined,
        now,
      });
    }

    async connect() {
      this.on = true;
      await this.store.load("computer");
      const ws = new WebSocket(`ws://127.0.0.1:${conduit.port}`);
      this.ws = ws;
      ws.on("error", () => undefined);
      ws.on("close", () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.sync.dropped();
        for (const done of this.uploads.values()) done({ lost: true });
        if (this.on) setTimeout(() => this.on && !this.ws && void this.connect(), 150);
      });
      ws.on("message", (d) => this.ws === ws && this.hear(JSON.parse(String(d))));
    }

    leave() {
      this.on = false;
      this.kill();
    }

    /** The link goes without a word, as it does in a lift. */
    kill() {
      this.cuts++;
      this.ws?.terminate();
    }

    send(f) {
      if (this.ws?.readyState !== 1) return false;
      const how = this.cut("send", f);
      if (how === "before") this.kill();
      else this.ws.send(JSON.stringify(f), () => how === "after" && this.kill());
      return true;
    }

    hear(m) {
      if (this.cut("hear", m)) return this.kill();
      if (m.type === "hello") {
        this.takes = m.messages === 1;
        this.send(wire.authMsg(read(path.join(dataDir, "bridge-token")).trim()));
      } else if (m.type === "authOk") {
        this.send(wire.listMsg());
        for (const s of this.feeds.keys()) this.send(wire.attachMsg(s, true));
        this.sync.connected(this.takes);
      } else if (m.type === "projects") this.views = m;
      else if (m.type === "messageStates") {
        this.heard.push(...m.items);
        this.sync.states(m.items);
      } else if (m.type === "history" && this.feeds.has(m.sessionId)) this.feeds.set(m.sessionId, mapHistory(m.items));
      else if (m.type === "chat" && this.feeds.has(m.sessionId)) this.feeds.set(m.sessionId, appendWire(this.feeds.get(m.sessionId), m.item ?? m));
      else if (m.type === "uploadProgress") this.uploads.get(m.requestId)?.({});
      else if (m.type === "uploadResult") this.uploads.get(m.requestId)?.({ end: m });
      else if (m.type === "size") this.sizes++;
      else if (m.type === "rootChatCreated") this.chat = m.chat.id;
      this.look();
    }

    /** What the chat screen does with each feed: a message the chat shows is let go of. */
    look() {
      for (const [s, feed] of this.feeds) {
        const mine = this.sync.messages().filter((m) => chatKeyOf(m) === s || m.sessionId === s || m.target.id === s);
        const { settled } = mergeOutbox(feed, mine, { live: true, now: Date.now() + this.skew });
        if (settled.length > 0) this.sync.settle(settled);
      }
    }

    async upload(sessionId, file) {
      const data = fs.readFileSync(this.store.uriOf("computer", file)).toString("base64");
      const requestId = randomUUID();
      const size = 64 * 1024;
      const n = Math.max(1, Math.ceil(data.length / size));
      for (let i = 0; i < n; i++) {
        const answer = new Promise((r) => this.uploads.set(requestId, r));
        if (!this.send(wire.uploadMsg(sessionId, requestId, file.name, data.slice(i * size, (i + 1) * size), i, i === n - 1))) return { ok: false, error: "", lost: true };
        const a = await Promise.race([answer, sleep(15_000).then(() => ({ lost: true }))]);
        this.uploads.delete(requestId);
        if (a.lost) return { ok: false, error: "", lost: true };
        if (a.end) return a.end.ok ? { ok: true, path: a.end.path } : { ok: false, error: a.end.error };
      }
      return { ok: false, error: "no answer", lost: true };
    }

    async say(target, text, files = []) {
      const r = await this.sync.add({ target, text, files });
      if (!r.ok) throw new Error(r.error);
      return r.id;
    }
  }

  // ---- what arrived ----
  const received = () => read(path.join(home, "received.jsonl")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const got = (text) => received().filter((r) => r.where !== "left" && r.text.includes(text));
  const said = [];
  const tag = (words = "") => {
    const t = `zq${randomUUID().slice(0, 8)} ${words}`.trim();
    said.push(t.split(" ")[0]);
    return t;
  };
  const same = (a, b, what) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: wanted ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
  };
  /** It is there once, and stays there once. */
  const once = async (text, ms = 25_000) => {
    await until(`"${text.slice(0, 20)}" to arrive`, () => got(text).length > 0, ms);
    await sleep(700);
    same(got(text).length, 1, `times "${text.slice(0, 20)}" arrived`);
    same(got(text)[0].text, text, "its words");
  };
  const empty = (phone, ms = 25_000) => until("the phone to let go of everything", () => phone.sync.messages().length === 0, ms);
  /** Cut once, at the first frame that fits. */
  const cutAt = (phone, dir, fits, how = "before") => {
    let done = false;
    phone.cut = (d, f) => {
      if (done || d !== dir || !fits(f)) return null;
      done = true;
      return how;
    };
    return () => done;
  };

  const scenarios = [];
  const scenario = (what, run) => (!only || what.includes(only)) && scenarios.push([what, run]);
  let session = null;
  let first = null;
  let phone = null;
  const to = () => ({ t: "session", id: session });
  /** The session is open at the desk: its terminal is Conduit's again, as after a restart. */
  const open = async () => {
    const at = phone.sizes;
    await until("the session to be open", async () => {
      phone.send(wire.attachMsg(session));
      await sleep(500);
      return phone.sizes > at;
    });
  };

  scenario("the link goes before the frame leaves", async () => {
    const cut = cutAt(phone, "send", (f) => f.type === "message");
    const text = tag("before the frame");
    await phone.say(to(), text);
    await once(text);
    same(cut(), true, "the link was cut");
    await empty(phone);
  });

  scenario("the link goes after the frame, before the answer", async () => {
    const cut = cutAt(phone, "send", (f) => f.type === "message", "after");
    const text = tag("after the frame");
    await phone.say(to(), text);
    await once(text);
    same(cut(), true, "the link was cut");
    await empty(phone);
  });

  scenario("the answer is lost on the way back", async () => {
    const cut = cutAt(phone, "hear", (f) => f.type === "messageStates");
    const text = tag("the answer is lost");
    await phone.say(to(), text);
    await once(text);
    same(cut(), true, "the link was cut");
    await empty(phone);
  });

  scenario("the link goes in the middle of a file", async () => {
    const file = path.join(home, "photo one.bin");
    fs.writeFileSync(file, Buffer.alloc(200_000, 7));
    const cut = cutAt(phone, "send", (f) => f.type === "upload" && f.seq === 2, "after");
    const words = tag("look at this");
    await phone.say(to(), words, [{ name: "photo one.bin", kind: "file", uri: file }]);
    await until("the message with its file", () => got(words).length > 0, 30_000);
    await sleep(700);
    same(got(words).length, 1, "times it arrived");
    same(cut(), true, "the link was cut");
    const at = /@(\.conduit-uploads\/\S+)/.exec(got(words)[0].text)?.[1];
    same(fs.readFileSync(path.join(project, at)).equals(fs.readFileSync(file)), true, "the file is whole");
    await empty(phone);
  });

  scenario("the link goes between the paste and the Enter", async () => {
    const file = path.join(home, "note.txt");
    fs.writeFileSync(file, "x");
    const cut = cutAt(phone, "hear", (f) => f.type === "messageStates" && f.items.some((i) => i.state === "typing"));
    const words = tag("before the Enter");
    await phone.say(to(), words, [{ name: "note.txt", kind: "file", uri: file }]);
    await until("the message", () => got(words).length > 0, 30_000);
    await sleep(700);
    same(got(words).length, 1, "times it arrived");
    same(cut(), true, "the link was cut");
    await empty(phone);
  });

  scenario("the same two words, twice", async () => {
    const text = tag();
    await phone.say(to(), text);
    await phone.say(to(), text);
    await until("both", () => got(text).length >= 2, 30_000);
    await sleep(700);
    same(got(text).length, 2, "times it arrived");
    await empty(phone);
  });

  scenario("a message ten minutes long", async () => {
    const text = `${tag("a long one")}\n\n${Array.from({ length: 120 }, (_, i) => `${i + 1}. A line with "quotes", $HOME, \`ticks\` and é ✓ 漢字.`).join("\n")}\n\nthe end`;
    await phone.say(to(), text);
    await once(text);
    await empty(phone);
  });

  scenario("thirty messages on a link that keeps going", async () => {
    let seed = 20261231;
    const chance = (p) => (seed = (seed * 48271) % 2147483647) / 2147483647 < p;
    const before = phone.cuts;
    phone.cut = (d) => (chance(d === "send" ? 0.12 : 0.04) ? (chance(0.5) ? "before" : "after") : null);
    const texts = [];
    for (let i = 0; i < 30; i++) {
      texts.push(tag(`number ${i + 1}`));
      await phone.say(to(), texts[i]);
      // now and then the app itself is closed and opened again
      if (i % 10 === 9) {
        phone.leave();
        phone.boot();
        await phone.connect();
      }
      await sleep(chance(0.3) ? 200 : 5);
    }
    await until("all thirty", () => texts.every((t) => got(t).length > 0), 90_000);
    phone.cut = () => null;
    await sleep(1000);
    const order = received().map((r) => texts.indexOf(r.text)).filter((i) => i >= 0);
    same(order, texts.map((_, i) => i), "what arrived, in order");
    if (phone.cuts - before < 5) throw new Error("the link was hardly cut");
    await empty(phone);
  });

  scenario("the agent leaves between the paste and the Enter", async () => {
    // At the shell it leaves behind, an Enter would run whatever is on the line. The shell
    // counts its prompts: one when it starts, one more for every Enter.
    const prompts = () => read(path.join(home, "prompts")).length;
    const before = prompts();
    const file = path.join(home, "leave.txt");
    fs.writeFileSync(file, "x");
    const text = `LEAVE-NOW ${tag()}`;
    const id = await phone.say(to(), text, [{ name: "leave.txt", kind: "file", uri: file }]);
    const m = await until("it to be marked unsure", () => phone.sync.messages().find((x) => x.id === id && x.state === "unsure"));
    await sleep(1500);
    same(received().filter((x) => x.where === "left").length, 1, "times the agent left");
    same(prompts() - before, 1, "prompts the shell showed");
    same(!!m.canEnter, false, "Press Enter is offered");
    phone.sync.act(id, "again");
    // sent again as a new message, it starts the agent, which takes it
    await until("it to arrive", () => got(text).length > 0, 30_000);
    await sleep(700);
    same(got(text).length, 1, "times it arrived");
    phone.sync.settle(phone.sync.messages().map((x) => x.id));
  });

  scenario("the agent crashes, and the next message starts it", async () => {
    const pid = received().filter((x) => x.pid).at(-1).pid;
    process.kill(pid, "SIGKILL");
    const text = tag("after a crash");
    await phone.say(to(), text);
    await once(text, 40_000);
    same(got(first).length, 1, "times the session's first message arrived");
    await empty(phone);
  });

  const key = (data) => phone.send({ type: "input", session_id: session, data });
  const tmux = (...args) => spawnSync("tmux", ["-L", `conduit-${name.replace(/[^a-zA-Z0-9]/g, "-")}`, ...args], { env, encoding: "utf8" });

  scenario("he runs something where the agent was, and a server beside it", async () => {
    await open();
    tmux("new-session", "-d", "-s", `cdt-${session}__term`, "sleep 600");
    const beside = () => tmux("has-session", "-t", `=cdt-${session}__term`).status === 0;
    same(beside(), true, "the server runs");
    key("\x04");
    await sleep(1500);
    const program = `sleep 60${process.pid}`;
    const runs = () => spawnSync("pgrep", ["-fx", program]).status === 0;
    key(`${program}\r`);
    await until("it to run", runs);
    const text = tag("after the program");
    const id = await phone.say(to(), text);
    await until("it to wait for the program", () => phone.sync.messages().find((x) => x.id === id && x.state === "held" && x.reason === "busy"));
    await sleep(3000);
    same(got(text).length, 0, "times it arrived meanwhile");
    same(runs(), true, "the program goes on");
    // not Ctrl-C: an agent that was killed leaves its terminal in raw mode
    spawnSync("pkill", ["-fx", program]);
    await once(text, 40_000);
    same(beside(), true, "the server beside it goes on");
    tmux("kill-session", "-t", `=cdt-${session}__term`);
    await empty(phone);
  });

  scenario("an older phone opens a stopped session and types at once", async () => {
    phone.send(wire.sessionActionMsg(randomUUID(), "stop", [session]));
    await until("it to stop", () => tmux("has-session", "-t", `=cdt-${session}`).status !== 0);
    await sleep(500);
    const text = tag("typed at once");
    const starts = received().filter((x) => x.where === "ready").length;
    phone.send(wire.attachMsg(session));
    key(`\x1b[200~${text}\x1b[201~`);
    await until("the agent to be ready", () => received().filter((x) => x.where === "ready").length > starts);
    await sleep(500);
    key("\r");
    await once(text);
  });

  scenario("three messages while Conduit is closed", async () => {
    await stop("SIGTERM");
    const texts = [tag("one"), tag("two"), tag("three")];
    for (const t of texts) await phone.say(to(), t);
    same(phone.sync.messages().map((m) => m.state), ["waiting", "waiting", "waiting"], "on the phone");
    phone.leave();
    phone.boot();
    await start();
    await phone.connect();
    for (const t of texts) await once(t, 40_000);
    same(received().map((x) => texts.indexOf(x.text)).filter((i) => i >= 0), [0, 1, 2], "their order");
    await empty(phone);
  });

  scenario("Conduit restarts between two sends of one id", async () => {
    const text = tag("one id");
    const id = randomUUID();
    const frame = { type: "message", id, sessionId: session, text };
    phone.send(frame);
    await until("it to arrive", () => got(text).length > 0, 30_000);
    await stop("SIGTERM");
    await start();
    phone.heard = [];
    await until("the link", () => phone.sync.link === "on");
    phone.send(frame);
    const s = await until("an answer", () => phone.heard.find((i) => i.id === id));
    if (!["typed", "with"].includes(s.state)) throw new Error(`it says ${s.state}`);
    await sleep(3000);
    same(got(text).length, 1, "times it arrived");
  });

  const killWhile = async (id) => {
    await until("it to be on its way", () => phone.heard.some((i) => i.id === id && i.state === "typing"), 30_000);
    await stop("SIGKILL");
    await start();
  };

  scenario("Conduit is killed while a message is being typed", async () => {
    const files = Array.from({ length: 4 }, (_, i) => {
      const uri = path.join(home, `f${i}.txt`);
      fs.writeFileSync(uri, "x");
      return { name: `f${i}.txt`, kind: "file", uri };
    });
    const words = tag("killed");
    await open();
    const id = await phone.say(to(), words, files);
    await killWhile(id);
    // The agent lives on in tmux, with the words on its line or without them. Nobody can know
    // which, so nothing is typed again: he is asked.
    await until("it to be marked unsure", () => phone.sync.messages().find((x) => x.id === id && x.state === "unsure"));
    await sleep(2000);
    same(got(words).length, 0, "times it arrived by itself");
    await open(); // he opens the session at the desk, and presses Enter
    phone.send({ type: "input", session_id: session, data: "\r" });
    await sleep(3000);
    if (got(words).length === 0) phone.sync.act(id, "again"); // it had not got that far
    await until("it to arrive", () => got(words).length > 0);
    await sleep(700);
    same(got(words).length, 1, "times it arrived");
    await empty(phone);
  });

  scenario("Conduit is killed while it starts a session for a message", async () => {
    await stop("SIGTERM");
    await start();
    const text = tag("killed at the start");
    const id = await phone.say(to(), text);
    await killWhile(id);
    // It may have gone with the start, or not: then he is asked, and sends it again.
    await until("a verdict", () => got(text).length > 0 || phone.sync.messages().find((x) => x.id === id && x.state === "unsure"));
    await sleep(2000);
    if (got(text).length === 0) phone.sync.act(id, "again");
    await once(text, 40_000);
    await empty(phone);
  });

  scenario("a general chat", async () => {
    phone.chat = null;
    phone.send(wire.rootChatCreateMsg("r1", null, null));
    const chat = await until("the chat", () => phone.chat);
    const cut = cutAt(phone, "send", (f) => f.type === "message", "after");
    const a = tag("first for the chat");
    const b = tag("second for the chat");
    await phone.say({ t: "chat", id: chat }, a);
    await phone.say({ t: "chat", id: chat }, b);
    await once(a);
    await once(b);
    same(cut(), true, "the link was cut");
    await until("both to be with the chat", () => phone.sync.messages().every((m) => m.state === "with"));
    phone.sync.settle(phone.sync.messages().map((m) => m.id));
  });

  // ---- run ----
  let failed = 0;
  const t0 = Date.now();
  try {
    await start();
    const hook = await until("the hook port", () => /CONDUIT_HOOK_PORT=(\d+)/.exec(read(path.join(dataDir, "hook-endpoint.sh")))?.[1]);
    const token = await until("the command token", () => read(path.join(dataDir, "cli-token")).trim());
    phone = new Phone();
    await phone.connect();
    // The window adds the folder; it may not be listening yet.
    const seen = await until(
      "the project",
      async () => {
        const p = phone.views?.projects?.find((x) => x.name === "project");
        if (p) return p;
        await fetch(`http://127.0.0.1:${hook}/open`, { method: "POST", headers: { "X-Conduit-Token": token }, body: JSON.stringify({ path: project }) }).catch(() => undefined);
        await sleep(1500);
        return null;
      },
      40_000,
    );
    // Every run starts with a new session, made by a message whose first frame never leaves.
    cutAt(phone, "send", (f) => f.type === "message");
    first = tag("- starts with a dash");
    const id = await phone.say({ t: "new", projectId: seen.id, agent: "claude", name: "delivery", account: "" }, first);
    session = await until("the session", () => phone.sync.messages().find((m) => m.id === id)?.sessionId, 30_000);
    phone.feeds.set(session, []);
    phone.send(wire.attachMsg(session, true));
    await once(first, 40_000);
    await empty(phone);
    console.log(`ok    a new session, with the link cut (${((Date.now() - t0) / 1000).toFixed(1)} s from nothing)`);

    for (const [what, run] of scenarios) {
      const t = Date.now();
      try {
        await run();
        console.log(`ok    ${what} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
      } catch (e) {
        failed++;
        console.log(`FAIL  ${what}: ${e.message}`);
        for (const m of phone.sync.messages()) console.log(`      on the phone: ${m.state} ${m.reason ?? ""}`);
        phone.sync.settle(phone.sync.messages().map((m) => m.id));
      }
      phone.cut = () => null;
      if (!phone.on) await phone.connect();
      await until("the link", () => phone.sync.link === "on").catch(() => undefined);
    }

    // Nobody's words are left lying about: not in a log, the inbox or the outbox.
    phone.leave();
    await stop("SIGTERM");
    const places = [path.join(home, "app.log"), path.join(dataDir, "phone-inbox.json"), path.join(dataDir, "logs"), outbox];
    const files = places.flatMap((p) => (!fs.existsSync(p) ? [] : fs.statSync(p).isDirectory() ? fs.readdirSync(p, { recursive: true }).map((f) => path.join(p, String(f))) : [p])).filter((f) => fs.statSync(f).isFile());
    const left = files.filter((f) => said.some((t) => read(f).includes(t)));
    if (left.length > 0) {
      failed++;
      console.log(`FAIL  words left in ${left.map((f) => path.relative(home, f)).join(", ")}`);
    } else console.log(`ok    no message's words in ${files.length} files (logs, inbox, outbox)`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${e.stack}`);
  } finally {
    phone?.leave();
    if (conduit) await stop("SIGKILL").catch(() => undefined);
    spawnSync("tmux", ["-L", `conduit-${name.replace(/[^a-zA-Z0-9]/g, "-")}`, "kill-server"], { env });
    if (process.argv.includes("--keep") || failed > 0) console.log(`left at ${home}`);
    else fs.rmSync(home, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : `all passed in ${((Date.now() - t0) / 1000).toFixed(0)} s, link cut ${phone.cuts} times`);
  process.exit(failed ? 1 : 0);
}
