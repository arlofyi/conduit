/** The menu on a held message: Copy, or its own page to select a part of it. */
import { useNavigation, type NavigationProp } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import React from "react";
import { Modal, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ChatRole } from "../data/types";
import { bubbleMenu, copyText, type BubbleAction } from "../logic/bubbleMenu";
import type { RootStackParamList } from "../navigation";
import { useTheme } from "../theme/ThemeContext";
import { TYPE } from "../theme/type";
import { Icon } from "./Glass";

export interface HeldBubble {
  role: ChatRole;
  text: string;
}

export function BubbleMenu({
  held,
  sessionId,
  onClose,
  onCopied,
}: {
  held: HeldBubble | null;
  /** the session it is from, whose files its pictures are; absent in a general chat */
  sessionId?: string;
  onClose: () => void;
  onCopied: () => void;
}) {
  const { palette: p } = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const choose = (action: BubbleAction) => {
    if (!held) return;
    onClose();
    if (action === "select") navigation.navigate("SelectText", { ...held, sessionId });
    else Clipboard.setStringAsync(copyText(held.role, held.text)).then(onCopied).catch(() => undefined);
  };
  return (
    <Modal visible={held !== null} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable style={{ flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.35)" }} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
        <View
          accessibilityRole="menu"
          style={{ margin: 10, marginBottom: Math.max(insets.bottom, 10) + 4, borderRadius: 16, backgroundColor: p.sidebarBg, borderWidth: 1, borderColor: p.border, paddingVertical: 6 }}
        >
          {held ? (
            <Text numberOfLines={1} style={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 8, color: p.textMid, fontSize: TYPE.footnote }}>
              {copyText(held.role, held.text).trim().split("\n")[0]}
            </Text>
          ) : null}
          {held
            ? bubbleMenu(held.role).map((e) => (
                <Pressable
                  key={e.action}
                  onPress={() => choose(e.action)}
                  accessibilityRole="menuitem"
                  android_ripple={{ color: p.selectionBg }}
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, minHeight: 52, paddingHorizontal: 16, opacity: pressed ? 0.7 : 1 })}
                >
                  <Icon name={e.action === "copy" ? "doc.on.doc" : "text.cursor"} size={20} color={p.accent} />
                  <Text style={{ color: p.textBright, fontSize: TYPE.callout }}>{e.label}</Text>
                </Pressable>
              ))
            : null}
        </View>
      </Pressable>
    </Modal>
  );
}
