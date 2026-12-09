// A full-access plugin with a background program (service.sh). Plain CommonJS, no build step;
// `this.app.service` is described in conduit.d.ts.
const { Plugin } = require("conduit");

module.exports = class HelloService extends Plugin {
  async onload() {
    this.addCommand({
      id: "ping",
      label: "Hello service: ping",
      run: async () => {
        // Wait for the service's next "echo:" line; the timer and the listener are cleared
        // on every path (answer, timeout, a rejected send).
        let timer;
        let off = () => {};
        const answer = new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error("The service did not answer.")), 5000);
          off = this.app.service.onMessage((line) => { if (line.startsWith("echo:")) resolve(line); });
        });
        answer.catch(() => {}); // a rejection is reported below, never left unobserved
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
