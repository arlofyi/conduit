/**
 * A Markdown file, formatted, in a WebView: pinch to zoom, text size from the toolbar, the
 * file's own pictures fetched from the computer, Mermaid diagrams drawn, and every link,
 * file name, picture and diagram tappable. The page itself is built by logic/docHtml.ts;
 * read its header for why the WebView may never reach the network or navigate.
 */
import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { Directory, File, Paths } from "expo-file-system";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Platform, useWindowDimensions, View } from "react-native";
import { MarkdownIt } from "react-native-markdown-display";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { useLive } from "../bridge/LiveProvider";
import { loadMermaidLib } from "../data/mermaidLib";
import { diag } from "../data/diagnostics";
import { buildDocHtml, hasMermaid, injectImage, injectScale, installDocRules, parseDocMessage, type DocTheme, type MdParser } from "../logic/docHtml";
import { imageMime, joinDocPath } from "../logic/fileLinks";
import { parentPath } from "../logic/files";
import { safeLink } from "../logic/links";
import type { RootStackParamList } from "../navigation";
import { hq } from "../theme/hq";
import { useTheme } from "../theme/ThemeContext";
import { confirmOpen } from "./AssistantMarkdown";
import { useFileLink } from "./FileLinkContext";

/** A picture inside a document larger than this is left as its alt text. */
const DOC_IMAGE_MAX = 8 * 1024 * 1024;

// One parser for every document, with the document rules installed (html off: a file's raw
// HTML is shown as text). react-native-markdown-display re-exports markdown-it.
const PARSER = MarkdownIt({ html: false, typographer: true, linkify: false }) as unknown as MdParser;
installDocRules(PARSER);

let shot = 0;
/** Write a page-posted picture (`data:image/...;base64,`) to the cache for the image viewer. */
function cachePicture(dataUrl: string): { uri: string; mime: string } {
  const m = /^data:(image\/[a-z.+-]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) throw new Error("not a picture");
  const ext = m[1] === "image/jpeg" ? "jpg" : m[1].split("/")[1];
  const dir = new Directory(Paths.cache, "conduit-view");
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, `picture-${Date.now()}-${++shot}.${ext}`);
  file.create({ overwrite: true });
  file.write(m[2], { encoding: "base64" });
  return { uri: file.uri, mime: m[1] };
}

export function DocView({
  sessionId,
  path,
  source,
  textScale,
}: {
  sessionId: string;
  /** the document's own path (relative to the session folder): pictures and links are relative to it */
  path: string;
  source: string;
  textScale: number;
}) {
  const { palette: p } = useTheme();
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const { fsDownload } = useLive();
  const openFile = useFileLink();
  const { fontScale } = useWindowDimensions();
  const web = useRef<WebView>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const needsDiagrams = useMemo(() => hasMermaid(source), [source]);
  // A breadcrumb written synchronously in the first render, BEFORE the native WebView is
  // created: a crash there kills the process, and this line is what says what it was doing.
  // Size and diagram flag only -- never the path or the text.
  useState(() => {
    diag.info("doc", "open", `${source.length} chars${needsDiagrams ? " mermaid" : ""} ${Platform.OS}`);
    return null;
  });
  // undefined = still loading the library; null = none (no diagrams, or it failed to load)
  const [lib, setLib] = useState<string | null | undefined>(needsDiagrams ? undefined : null);
  useEffect(() => {
    if (!needsDiagrams) return;
    void loadMermaidLib().then((l) => alive.current && setLib(l));
  }, [needsDiagrams]);

  const theme: DocTheme = useMemo(() => {
    const h = hq(p);
    return {
      dark: p.appearance === "dark",
      bg: p.panelBg,
      surface: p.sidebarBg,
      text: p.textBright,
      textMid: p.textMid,
      textDim: p.textDim,
      border: p.border,
      accent: p.accent,
      code: h.code,
    };
  }, [p]);

  // The size the page starts at; later A-/A+ changes are injected, so the reader keeps their
  // place instead of the page reloading to the top.
  const scale = textScale * fontScale;
  const firstScale = useRef(scale);
  const html = useMemo(
    () => (lib === undefined ? null : buildDocHtml({ bodyHtml: PARSER.render(source), theme, textScale: firstScale.current, mermaidLib: lib })),
    [source, theme, lib],
  );
  useEffect(() => {
    web.current?.injectJavaScript(injectScale(scale));
  }, [scale]);

  const docDir = parentPath(path);
  const loadImages = useCallback(
    async (srcs: string[]) => {
      for (const src of srcs) {
        if (!alive.current) return;
        const rel = joinDocPath(docDir, src).replace(/^\/+/, "");
        const mime = imageMime(rel);
        let url: string | null = null;
        if (mime) {
          let tooBig = false;
          const r = await fsDownload(sessionId, rel, {
            isCancelled: () => !alive.current || tooBig,
            onProgress: (_got, total) => {
              tooBig = total > DOC_IMAGE_MAX;
            },
          });
          if (r.ok) {
            try {
              url = `data:${mime};base64,${await new File(r.uri).base64()}`;
            } catch (e) {
              diag.warn("files", "doc.imageRead", e);
            }
          }
        }
        if (alive.current) web.current?.injectJavaScript(injectImage(src, url));
      }
    },
    [docDir, fsDownload, sessionId],
  );

  const onMessage = useCallback(
    (e: WebViewMessageEvent) => {
      const m = parseDocMessage(e.nativeEvent.data);
      if (!m) return;
      switch (m.t) {
        case "ready":
          // A reload (theme change) asks again; the scale may have moved since the page was built.
          web.current?.injectJavaScript(injectScale(scale));
          void loadImages(m.images);
          return;
        case "file":
          openFile?.(m.token);
          return;
        case "link": {
          if (safeLink(m.href).ok) {
            confirmOpen(m.href);
            return;
          }
          // A link to another file of the project, relative to this document.
          const [target, frag] = m.href.split("#");
          const rel = joinDocPath(docDir, target).replace(/^\/+/, "");
          const line = /^L(\d+)/.exec(frag ?? "")?.[1];
          if (rel) navigation.navigate("FileView", { sessionId, path: rel, line: line ? Number(line) : undefined });
          return;
        }
        case "image":
          try {
            const pic = cachePicture(m.data);
            navigation.navigate("ImageView", { uri: pic.uri, name: m.name, mime: pic.mime });
          } catch (err) {
            diag.error("files", "doc.pictureFailed", err);
            Alert.alert("Couldn't open the picture", err instanceof Error ? err.message : String(err));
          }
          return;
        case "error":
          Alert.alert("Couldn't open the diagram", m.message);
          return;
      }
    },
    [docDir, loadImages, navigation, openFile, scale, sessionId],
  );

  if (!html) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator color={p.textMid} />
      </View>
    );
  }
  return (
    <WebView
      ref={web}
      style={{ flex: 1, backgroundColor: p.panelBg }}
      source={{ html }}
      originWhitelist={["about:*", "data:*"]}
      // Never leave the page: links are posted to React Native, which decides.
      onShouldStartLoadWithRequest={(r) => r.url.startsWith("about:") || r.url.startsWith("data:")}
      onMessage={onMessage}
      javaScriptEnabled
      domStorageEnabled={false}
      cacheEnabled={false}
      incognito
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      setSupportMultipleWindows={false}
      javaScriptCanOpenWindowsAutomatically={false}
      mediaPlaybackRequiresUserAction
      // Pinch-zoom. Android draws no +/- buttons; text size is the page's own (fontScale is
      // already in `scale`), so the system must not scale it again.
      setBuiltInZoomControls
      setDisplayZoomControls={false}
      textZoom={100}
      scalesPageToFit={Platform.OS === "android"}
      allowsBackForwardNavigationGestures={false}
      allowsLinkPreview={false}
      // Both iOS only. WebView.ios.tsx normalizes them ("none" -> ["none"], "normal" -> a
      // number); WebView.android.tsx hands props to its native view as-is, where these are a
      // ReadableArray and a Double, and a mistyped prop is a ClassCastException on the main
      // thread that kills the app the moment a document opens (0.60.0 and 0.60.1, measured on
      // a phone). Any prop added here must match RNCWebViewNativeComponent.ts's type exactly.
      dataDetectorTypes={Platform.OS === "ios" ? ["none"] : undefined}
      decelerationRate={Platform.OS === "ios" ? "normal" : undefined}
    />
  );
}
