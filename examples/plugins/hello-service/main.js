// A full-access plugin with a background program (service.sh). Plain CommonJS, no build step;
// `this.app.service` is described in conduit.d.ts.
const { Plugin } = require("conduit");

module.exports = class HelloService extends Plugin {
  async onload() {
    // The next line the service prints, or a timeout.
    const nextLine = (ms) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => { off(); reject(new Error("The service did not answer.")); }, ms);
        const off = this.app.service.onMessage((line) => { clearTimeout(timer); off(); resolve(line); });
      });

    this.addCommand({
      id: "ping",
      label: "Hello service: ping",
      run: async () => {
        try {
          const answer = nextLine(5000);
          await this.app.service.send("ping");
          this.app.toast(await answer);
        } catch (e) {
          this.app.toast(String((e && e.message) || e), "error");
        }
      },
    });

    this.addCommand({
      id: "state",
      label: "Hello service: state",
      run: async () => {
        const s = await this.app.service.status();
        this.app.toast("Service: " + s.state);
      },
    });
  }
};
