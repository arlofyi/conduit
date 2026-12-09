// A full-access plugin that equips coding agents: a skill (see skills/hello) and one tool.
// Plain CommonJS, no build step; `this.addTool` is described in conduit.d.ts.
const { Plugin } = require("conduit");

module.exports = class HelloAgents extends Plugin {
  async onload() {
    this.addTool({
      name: "greet",
      description: "Greet a person by name.",
      inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      run: (args) => `Hello, ${String((args && args.name) || "there")}, from a plugin`,
    });
    // addTool throws on a bad definition, so reaching this line means onload ran past it.
    this.addCommand({ id: "tool-ready", label: "Hello agents: tool ready", run: () => {} });
  }
};
