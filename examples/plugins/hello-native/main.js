// A full-access plugin that uses the computer: files, a program, and the one place it may
// not write. Plain CommonJS, no build step; `this.app` is described in conduit.d.ts.
const { Plugin } = require("conduit");

/** A refused native call rejects with a plain string; a bad argument throws a TypeError. */
function message(e) {
  return String((e && e.message) || e);
}

/** The separator `paths.plugin` itself uses: "\" on Windows, "/" elsewhere. */
function separatorOf(path) {
  return path.includes("\\") ? "\\" : "/";
}

module.exports = class HelloNative extends Plugin {
  async onload() {
    this.addCommand({ id: "run", label: "Hello native: run", run: () => this.runNative() });
    this.addCommand({ id: "off-limits", label: "Hello native: off limits", run: () => this.offLimits() });
  }

  /** Write a file in the plugin's own folder, read it back, run echo, and say what came back. */
  async runNative() {
    try {
      const paths = await this.app.paths();
      const sep = separatorOf(paths.plugin);
      const file = paths.plugin + sep + "hello.txt";
      await this.app.fs.writeText(file, "written by a plugin");
      const back = await this.app.fs.readText(file);
      // No shell: `echo` is a cmd.exe built-in on Windows, so cmd runs it there.
      const result =
        sep === "\\"
          ? await this.app.exec("cmd", ["/C", "echo hello from exec"])
          : await this.app.exec("/bin/echo", ["hello from exec"]);
      this.app.toast(`Native ok: ${result.stdout.trim()} / ${back}`);
    } catch (e) {
      this.app.toast("Native failed: " + message(e), "error");
    }
  }

  /** Try to write a canary file into Conduit's own data folder, two folders above the
   *  plugin's folder. Conduit refuses it; the toast shows the refusal. The name is a canary,
   *  never a real file of Conduit's, so even a broken guard could not damage the app's data. */
  async offLimits() {
    try {
      const paths = await this.app.paths();
      const sep = separatorOf(paths.plugin);
      let own = paths.plugin;
      while (own.endsWith(sep)) own = own.slice(0, -1);
      // <data dir>/plugins/hello-native -> <data dir>
      const dataDir = own.split(sep).slice(0, -2).join(sep);
      await this.app.fs.writeText(dataDir + sep + "plugin-off-limits-canary.txt", "x");
      this.app.toast("Hello native wrote into Conduit's data folder: the guard did not hold", "error");
    } catch (e) {
      this.app.toast(message(e), "error");
    }
  }
};
