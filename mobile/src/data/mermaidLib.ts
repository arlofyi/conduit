/**
 * The vendored Mermaid build, as text, for the document viewer's WebView (metro.config.js
 * copies it into the app; see there). Loaded once, on the first document that has a
 * diagram, and kept: it is a few MB of text and re-reading it per document is waste.
 */
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import { diag } from "./diagnostics";

let loading: Promise<string | null> | null = null;

export function loadMermaidLib(): Promise<string | null> {
  loading ??= (async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const asset = Asset.fromModule(require("../../assets/vendor/mermaid.min.js.txt"));
      await asset.downloadAsync();
      if (!asset.localUri) return null;
      return await new File(asset.localUri).text();
    } catch (e) {
      diag.error("files", "mermaid.loadFailed", e);
      loading = null;
      return null;
    }
  })();
  return loading;
}
