/**
 * One message on a page of its own, where the system's selection handles run across paragraphs,
 * lists, tables and code. The page is the document view (components/DocView.tsx): it reaches no
 * network and cannot navigate.
 */
import * as Clipboard from "expo-clipboard";
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DocView } from "../components/DocView";
import { ScreenHeader } from "../components/form";
import { usePrefs } from "../data/PrefsProvider";
import { copyText } from "../logic/bubbleMenu";
import type { SelectTextProps } from "../navigation";
import { useTheme } from "../theme/ThemeContext";
import { TYPE } from "../theme/type";

export function SelectTextScreen({ route, navigation }: SelectTextProps) {
  const { role, text, sessionId } = route.params;
  const { palette: p } = useTheme();
  const { prefs } = usePrefs();
  const insets = useSafeAreaInsets();
  const [copied, setCopied] = useState(false);
  return (
    <View style={{ flex: 1, backgroundColor: p.panelBg }}>
      <ScreenHeader title="Select text" onBack={() => navigation.goBack()} />
      <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 6 }}>
        <Text style={{ flex: 1, color: p.textMid, fontSize: TYPE.footnote }}>Press and hold a word, then drag the handles.</Text>
        <Pressable
          onPress={() => void Clipboard.setStringAsync(copyText(role, text)).then(() => setCopied(true)).catch(() => undefined)}
          accessibilityRole="button"
          accessibilityLabel="Copy the whole message"
          style={({ pressed }) => ({ minHeight: 48, justifyContent: "center", paddingHorizontal: 10, opacity: pressed ? 0.6 : 1 })}
        >
          <Text style={{ color: p.accent, fontSize: TYPE.footnote, fontWeight: "600" }}>{copied ? "Copied" : "Copy all"}</Text>
        </Pressable>
      </View>
      <View style={{ flex: 1, paddingBottom: insets.bottom }}>
        <DocView sessionId={sessionId} path="" source={text} plain={role === "user"} textScale={prefs.docTextScale} />
      </View>
    </View>
  );
}
