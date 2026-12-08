// A full-access plugin is plain CommonJS: no build step. `require("conduit")` gives the
// Plugin base class; `this.app` is the app object (see conduit.d.ts for every member).
const { Plugin } = require("conduit");

module.exports = class HelloApp extends Plugin {
  async onload() {
    // loadData reads this plugin's own data.json; it is null until the first save.
    const saved = await this.loadData();
    let count = saved && typeof saved.count === "number" ? saved.count : 0;

    this.addCommand({
      id: "count",
      label: "Hello: count",
      run: async () => {
        count += 1;
        await this.saveData({ count });
        this.app.toast(`Hello from a plugin (${count})`);
      },
    });
  }
};
