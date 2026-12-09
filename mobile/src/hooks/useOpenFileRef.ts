/**
 * Tap a file name an agent wrote -> open it. The computer finds it in the session's folder
 * (`fsresolve`, which also turns `store.ts` into `src/store.ts` and an absolute path into the
 * phone's relative one); a folder opens the browser, a file the viewer at its line.
 */
import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { useCallback, useRef } from "react";
import { Alert } from "react-native";
import { useLive } from "../bridge/LiveProvider";
import { diag } from "../data/diagnostics";
import { fallbackPath, openFailedText } from "../logic/fileOpen";
import { TIMEOUT } from "../logic/files";
import type { RootStackParamList } from "../navigation";

export function useOpenFileRef(sessionId: string | null): ((token: string) => void) | null {
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const { fsResolve } = useLive();
  const busy = useRef(false);
  const open = useCallback(
    (token: string) => {
      if (!sessionId || busy.current) return;
      busy.current = true;
      void fsResolve(sessionId, token)
        .then((r) => {
          if (r.ok) {
            if (r.dir) navigation.navigate("Files", { sessionId, path: r.path });
            else navigation.navigate("FileView", { sessionId, path: r.path, line: r.line ?? undefined });
            return;
          }
          // An older computer never answers: a plain relative path still opens as written.
          const fb = r.error === TIMEOUT ? fallbackPath(token) : null;
          if (fb) {
            navigation.navigate("FileView", { sessionId, path: fb.path, line: fb.line ?? undefined });
            return;
          }
          diag.info("files", "link.refused", r.error);
          Alert.alert("Can't open this file", openFailedText(token, r.error));
        })
        .finally(() => {
          busy.current = false;
        });
    },
    [sessionId, fsResolve, navigation],
  );
  return sessionId ? open : null;
}
