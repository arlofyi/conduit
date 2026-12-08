// One of everything a full-access plugin can add to the app. Plain CommonJS, no build
// step: `require("react")` is the app's own React, so components are plain functions
// returning `h(...)`. Every element carries a `hello-views-` class: plugin markup shares
// the page with the app, so nothing here may use a bare or app-owned class name.
const { Plugin } = require("conduit");
const React = require("react");
const h = React.createElement;

function HomePage() {
  return h("div", { className: "hello-views-page", "data-hello-views": "page" }, "Hello from a plugin page");
}

function HelloTab(props) {
  return h("div", { className: "hello-views-tab", "data-hello-views": "tab" }, "Hello tab for " + props.projectId);
}

function HelloSettings() {
  return h("div", { className: "hello-views-settings", "data-hello-views": "settings" }, "Hello settings");
}

function HelloStatus() {
  return h("span", { className: "hello-views-status", "data-hello-views": "status" }, "hello");
}

module.exports = class HelloViews extends Plugin {
  onload() {
    // A page, and a sidebar row that opens it (and is highlighted while it shows).
    this.addPage({ id: "home", title: "Hello", component: HomePage });
    this.addSidebarItem({ id: "home", label: "Hello", page: "home" });

    // A tab in the right column's top strip, beside Files, Changes and History.
    this.addRightTab({ id: "tab", label: "Hello", zone: "top", component: HelloTab });

    // A page in Settings, found by its label or keywords.
    this.addSettingsPage({ id: "hello", label: "Hello", keywords: "hello example plugin", component: HelloSettings });

    // A small item above the sidebar's footer.
    this.addStatusItem({ id: "status", component: HelloStatus });

    // An entry in a session's right-click menu.
    this.addContextMenuItem({
      id: "say-hello",
      target: "session",
      label: "Say hello",
      run: (t) => {
        if (t.kind === "session") this.app.toast("Hello, " + t.sessionId);
      },
    });

    // A theme: the default dark theme with a red accent.
    this.addTheme({ id: "red", label: "Hello Red", appearance: "dark", cssVars: { "--accent": "#ff5555" } });
  }
};
