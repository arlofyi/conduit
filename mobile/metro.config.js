// Metro config: Expo's defaults, plus the diagram library for the phone's document viewer.
//
// The viewer (src/components/DocView.tsx) draws Mermaid diagrams inside a WebView that may
// not touch the network, so the library ships INSIDE the app. It is copied from
// node_modules on every bundle (dev server, `expo run`, release builds all load this file)
// into a gitignored asset, and read back as text at runtime. `.txt` keeps Metro from
// treating it as source: it is a few MB and runs only in the WebView, never in Hermes.
const fs = require("fs");
const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const VENDOR = path.join(__dirname, "assets", "vendor", "mermaid.min.js.txt");

function vendorMermaid() {
  const src = require.resolve("mermaid/dist/mermaid.min.js", { paths: [__dirname] });
  const from = fs.statSync(src);
  let to = null;
  try {
    to = fs.statSync(VENDOR);
  } catch {
    // first bundle
  }
  if (to && to.size === from.size && to.mtimeMs >= from.mtimeMs) return;
  fs.mkdirSync(path.dirname(VENDOR), { recursive: true });
  fs.copyFileSync(src, VENDOR);
}
vendorMermaid();

const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push("txt");
module.exports = config;
